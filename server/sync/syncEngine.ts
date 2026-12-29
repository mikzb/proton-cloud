import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type {
  DetectedPrefix,
  SnapshotRecord,
  SyncJobEvent,
  VaultOverview,
} from '../../shared/types.js';
import { ConfigStore } from '../config/configStore.js';
import { HubStore } from '../storage/hubStore.js';
import {
  inspectPrefixStats,
  packPrefixToTarGz,
  unpackTarGzToPrefix,
  type UnpackResult,
} from '../storage/archiver.js';
import { EventBus } from './eventBus.js';

export interface BackupResult {
  appId: string;
  gameName: string;
  status: 'backed-up' | 'skipped' | 'error';
  snapshot?: SnapshotRecord;
  message: string;
}

export interface RestoreResult {
  appId: string;
  snapshotId: string;
  restoredPath: string;
  safetyBackupPath?: string;
  warnings: string[];
}

export class SyncEngine {
  private configStore: ConfigStore;
  private hubStore: HubStore;
  private eventBus: EventBus;
  private queue: Promise<void> = Promise.resolve();

  constructor(configStore: ConfigStore, hubStore: HubStore, eventBus: EventBus) {
    this.configStore = configStore;
    this.hubStore = hubStore;
    this.eventBus = eventBus;
  }

  isUsingRemoteHub(): boolean {
    const cfg = this.configStore.getConfig();
    return (cfg.mode === 'agent' || cfg.useRemoteHub) && Boolean(cfg.remoteHubUrl);
  }

  private getRemoteHeaders(extra?: Record<string, string>): Record<string, string> {
    const cfg = this.configStore.getConfig();
    const headers: Record<string, string> = { ...(extra ?? {}) };
    if (cfg.remoteHubToken) {
      headers['X-Hub-Token'] = cfg.remoteHubToken;
    }
    return headers;
  }

  async fetchTargetVaultOverview(): Promise<VaultOverview | null> {
    const cfg = this.configStore.getConfig();
    if (!this.isUsingRemoteHub()) {
      return this.hubStore.getOverview(cfg.deviceId, cfg.deviceName);
    }

    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 5000);
      const res = await fetch(`${cfg.remoteHubUrl}/api/hub/games`, {
        headers: this.getRemoteHeaders(),
        signal: controller.signal,
      });
      clearTimeout(timeout);
      if (!res.ok) return null;
      return (await res.json()) as VaultOverview;
    } catch {
      return null;
    }
  }

  async testRemoteHubConnection(
    url: string,
    token: string
  ): Promise<{ ok: boolean; hubName?: string; platform?: string; totalGames?: number; error?: string }> {
    const cleanUrl = url.trim().replace(/\/+$/, '');
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 5000);
      const res = await fetch(`${cleanUrl}/api/hub/games`, {
        headers: token ? { 'X-Hub-Token': token } : {},
        signal: controller.signal,
      });
      clearTimeout(timeout);

      if (res.status === 401 || res.status === 403) {
        return { ok: false, error: 'Authentication failed: invalid Hub Pairing Token.' };
      }
      if (!res.ok) {
        return { ok: false, error: `Hub responded with HTTP ${res.status}` };
      }

      const data = (await res.json()) as VaultOverview;
      return {
        ok: true,
        hubName: data.hubName,
        platform: data.platform,
        totalGames: data.totalGames,
      };
    } catch (err) {
      return {
        ok: false,
        error: `Could not reach Hub at ${cleanUrl}: ${(err as Error).message}`,
      };
    }
  }

  /**
   * Serializes backup jobs cleanly through a queue so disk & LAN bandwidth aren't saturated.
   */
  enqueueBackup(prefix: DetectedPrefix, options?: { force?: boolean; trigger?: 'manual' | 'watch' | 'schedule' }): Promise<BackupResult> {
    let resolveResult!: (r: BackupResult) => void;
    const resultPromise = new Promise<BackupResult>((resolve) => {
      resolveResult = resolve;
    });

    this.queue = this.queue
      .then(async () => {
        const res = await this.runBackup(prefix, options);
        resolveResult(res);
      })
      .catch((err) => {
        resolveResult({
          appId: prefix.appId,
          gameName: prefix.name,
          status: 'error',
          message: (err as Error).message,
        });
      });

    return resultPromise;
  }

  private emitJobUpdate(
    jobId: string,
    partial: Omit<SyncJobEvent, 'jobId' | 'timestamp'>
  ): void {
    this.eventBus.emitJob({
      jobId,
      timestamp: new Date().toISOString(),
      ...partial,
    });
  }

  private async runBackup(
    prefix: DetectedPrefix,
    options?: { force?: boolean; trigger?: 'manual' | 'watch' | 'schedule' }
  ): Promise<BackupResult> {
    const cfg = this.configStore.getConfig();
    const jobId = crypto.randomUUID();
    const trigger = options?.trigger ?? 'manual';
    const tmpArchive = path.join(
      os.tmpdir(),
      `protoncloud-pack-${prefix.appId}-${process.pid}-${crypto.randomBytes(4).toString('hex')}.tar.gz`
    );

    try {
      this.emitJobUpdate(jobId, {
        type: 'backup',
        appId: prefix.appId,
        gameName: prefix.name,
        phase: 'fingerprinting',
        percent: 5,
        message: `Inspecting ${prefix.name} prefix...`,
        status: 'running',
      });

      const freshStats = await inspectPrefixStats(prefix.prefixPath);

      // Deduplication check against target Hub
      if (!options?.force) {
        const existingOverview = await this.fetchTargetVaultOverview();
        const remoteGame = existingOverview?.games.find((g) => g.appId === prefix.appId);
        if (remoteGame && remoteGame.latestSnapshot.contentFingerprint === freshStats.contentFingerprint) {
          const msg = `No changes detected since last backup (${remoteGame.latestSnapshot.snapshotId})`;
          this.emitJobUpdate(jobId, {
            type: 'backup',
            appId: prefix.appId,
            gameName: prefix.name,
            phase: 'skipped',
            percent: 100,
            message: msg,
            status: 'skipped',
          });
          const act = await this.configStore.addActivity({
            type: trigger === 'watch' ? 'watch' : 'backup',
            status: 'info',
            appId: prefix.appId,
            gameName: prefix.name,
            message: `Skipped unchanged backup for ${prefix.name}`,
          });
          this.eventBus.emitActivity(act);
          return {
            appId: prefix.appId,
            gameName: prefix.name,
            status: 'skipped',
            snapshot: remoteGame.latestSnapshot,
            message: msg,
          };
        }
      }

      // Pack full prefix into PAX .tar.gz
      this.emitJobUpdate(jobId, {
        type: 'backup',
        appId: prefix.appId,
        gameName: prefix.name,
        phase: 'packing',
        percent: 15,
        bytesProcessed: 0,
        totalBytes: freshStats.sizeBytes,
        message: `Archiving full prefix (${freshStats.fileCount} files)...`,
        status: 'running',
      });

      const packed = await packPrefixToTarGz(prefix.prefixPath, tmpArchive, (bytesWritten) => {
        const pct = freshStats.sizeBytes > 0
          ? Math.min(65, 15 + Math.round((bytesWritten / freshStats.sizeBytes) * 50))
          : 40;
        this.emitJobUpdate(jobId, {
          type: 'backup',
          appId: prefix.appId,
          gameName: prefix.name,
          phase: 'packing',
          percent: pct,
          bytesProcessed: bytesWritten,
          totalBytes: freshStats.sizeBytes,
          message: `Compressing prefix (${(bytesWritten / (1024 * 1024)).toFixed(1)} MB written)...`,
          status: 'running',
        });
      });

      const snapshotMeta = {
        appId: prefix.appId,
        gameName: prefix.name,
        source: prefix.source,
        cloudSync: prefix.cloudSync,
        headerImageUrl: prefix.headerImageUrl,
        deviceId: cfg.deviceId,
        deviceName: cfg.deviceName,
        platform: process.platform,
        rawSizeBytes: freshStats.sizeBytes,
        fileCount: freshStats.fileCount,
        contentFingerprint: freshStats.contentFingerprint,
        expectedSha256: packed.sha256,
        notes: trigger === 'manual' ? undefined : `Triggered by ${trigger}`,
      };

      let savedRecord: SnapshotRecord;

      if (!this.isUsingRemoteHub()) {
        this.emitJobUpdate(jobId, {
          type: 'backup',
          appId: prefix.appId,
          gameName: prefix.name,
          phase: 'verifying',
          percent: 85,
          bytesProcessed: packed.archiveSizeBytes,
          totalBytes: packed.archiveSizeBytes,
          message: 'Verifying SHA-256 and committing to local Hub Vault...',
          status: 'running',
        });

        savedRecord = await this.hubStore.saveSnapshotFromFile(
          snapshotMeta,
          tmpArchive,
          cfg.retentionCount
        );
      } else {
        this.emitJobUpdate(jobId, {
          type: 'backup',
          appId: prefix.appId,
          gameName: prefix.name,
          phase: 'uploading',
          percent: 70,
          bytesProcessed: 0,
          totalBytes: packed.archiveSizeBytes,
          message: `Uploading ${(packed.archiveSizeBytes / (1024 * 1024)).toFixed(1)} MB to ${cfg.remoteHubUrl}...`,
          status: 'running',
        });

        const fileStream = fs.createReadStream(tmpArchive);
        const webStream = Readable.toWeb(fileStream) as ReadableStream;

        const uploadUrl = `${cfg.remoteHubUrl}/api/hub/snapshots/${encodeURIComponent(prefix.appId)}`;
        const response = await fetch(uploadUrl, {
          method: 'POST',
          headers: this.getRemoteHeaders({
            'Content-Type': 'application/gzip',
            'Content-Length': String(packed.archiveSizeBytes),
            'X-Snapshot-Meta': Buffer.from(JSON.stringify(snapshotMeta), 'utf8').toString('base64'),
          }),
          body: webStream,
          // @ts-expect-error Node fetch requires duplex: 'half' when streaming request bodies
          duplex: 'half',
        });

        if (!response.ok) {
          const errText = await response.text().catch(() => '');
          throw new Error(`Remote Hub upload failed (HTTP ${response.status}): ${errText}`);
        }

        savedRecord = (await response.json()) as SnapshotRecord;
      }

      this.emitJobUpdate(jobId, {
        type: 'backup',
        appId: prefix.appId,
        gameName: prefix.name,
        phase: 'complete',
        percent: 100,
        bytesProcessed: savedRecord.archiveSizeBytes,
        totalBytes: savedRecord.archiveSizeBytes,
        message: `Backed up ${prefix.name} (${(savedRecord.archiveSizeBytes / (1024 * 1024)).toFixed(2)} MB compressed)`,
        status: 'success',
      });

      const act = await this.configStore.addActivity({
        type: trigger === 'watch' ? 'watch' : 'backup',
        status: 'success',
        appId: prefix.appId,
        gameName: prefix.name,
        message: `Backed up ${prefix.name} (${savedRecord.snapshotId})`,
        details: `Raw ${(savedRecord.rawSizeBytes / (1024 * 1024)).toFixed(2)} MB -> Compressed ${(savedRecord.archiveSizeBytes / (1024 * 1024)).toFixed(2)} MB | SHA-256 ${savedRecord.sha256.slice(0, 12)}`,
      });
      this.eventBus.emitActivity(act);

      return {
        appId: prefix.appId,
        gameName: prefix.name,
        status: 'backed-up',
        snapshot: savedRecord,
        message: 'Backup completed successfully',
      };
    } catch (err) {
      const msg = (err as Error).message;
      this.emitJobUpdate(jobId, {
        type: 'backup',
        appId: prefix.appId,
        gameName: prefix.name,
        phase: 'error',
        percent: 100,
        message: `Backup failed: ${msg}`,
        status: 'error',
      });
      const act = await this.configStore.addActivity({
        type: 'backup',
        status: 'error',
        appId: prefix.appId,
        gameName: prefix.name,
        message: `Backup failed for ${prefix.name}`,
        details: msg,
      });
      this.eventBus.emitActivity(act);

      return {
        appId: prefix.appId,
        gameName: prefix.name,
        status: 'error',
        message: msg,
      };
    } finally {
      await fsp.rm(tmpArchive, { force: true }).catch(() => {});
    }
  }

  async restoreSnapshot(options: {
    appId: string;
    snapshotId?: string;
    targetPrefixPath: string;
    gameName?: string;
    createSafetyBackup?: boolean;
  }): Promise<RestoreResult> {
    const cfg = this.configStore.getConfig();
    const jobId = crypto.randomUUID();
    const tmpDownload = path.join(
      os.tmpdir(),
      `protoncloud-restore-${options.appId}-${process.pid}-${crypto.randomBytes(4).toString('hex')}.tar.gz`
    );

    try {
      const overview = await this.fetchTargetVaultOverview();
      const game = overview?.games.find((g) => g.appId === options.appId);
      if (!game) {
        throw new Error(`No backups found in Hub Vault for AppID ${options.appId}`);
      }

      const snapshot = options.snapshotId
        ? game.snapshots.find((s) => s.snapshotId === options.snapshotId)
        : game.latestSnapshot;

      if (!snapshot) {
        throw new Error(`Snapshot ${options.snapshotId} not found for AppID ${options.appId}`);
      }

      const displayName = options.gameName ?? snapshot.gameName;

      this.emitJobUpdate(jobId, {
        type: 'restore',
        appId: options.appId,
        gameName: displayName,
        phase: 'downloading',
        percent: 20,
        message: `Fetching snapshot ${snapshot.snapshotId}...`,
        status: 'running',
      });

      let archivePath: string;
      let shouldDeleteArchive = false;

      if (!this.isUsingRemoteHub()) {
        archivePath = this.hubStore.getBlobPath(snapshot.appId, snapshot.snapshotId);
      } else {
        const dlUrl = `${cfg.remoteHubUrl}/api/hub/snapshots/${encodeURIComponent(snapshot.appId)}/${encodeURIComponent(snapshot.snapshotId)}/download`;
        const res = await fetch(dlUrl, {
          headers: this.getRemoteHeaders(),
        });
        if (!res.ok || !res.body) {
          throw new Error(`Failed downloading snapshot from Hub (HTTP ${res.status})`);
        }
        await pipeline(
          Readable.fromWeb(res.body as unknown as import('node:stream/web').ReadableStream),
          fs.createWriteStream(tmpDownload)
        );
        archivePath = tmpDownload;
        shouldDeleteArchive = true;
      }

      this.emitJobUpdate(jobId, {
        type: 'restore',
        appId: options.appId,
        gameName: displayName,
        phase: 'extracting',
        percent: 65,
        message: `Verifying SHA-256 and restoring to ${options.targetPrefixPath}...`,
        status: 'running',
      });

      let unpackRes: UnpackResult;
      try {
        unpackRes = await unpackTarGzToPrefix(archivePath, options.targetPrefixPath, {
          expectedSha256: snapshot.sha256,
          createSafetyBackup: options.createSafetyBackup ?? true,
        });
      } finally {
        if (shouldDeleteArchive) {
          await fsp.rm(tmpDownload, { force: true }).catch(() => {});
        }
      }

      this.emitJobUpdate(jobId, {
        type: 'restore',
        appId: options.appId,
        gameName: displayName,
        phase: 'complete',
        percent: 100,
        message: `Restored ${displayName} (${snapshot.snapshotId})`,
        status: 'success',
      });

      const act = await this.configStore.addActivity({
        type: 'restore',
        status: 'success',
        appId: options.appId,
        gameName: displayName,
        message: `Restored ${displayName} from snapshot ${snapshot.snapshotId}`,
        details: unpackRes.safetyBackupPath
          ? `Safety backup saved to ${unpackRes.safetyBackupPath}`
          : undefined,
      });
      this.eventBus.emitActivity(act);

      return {
        appId: options.appId,
        snapshotId: snapshot.snapshotId,
        restoredPath: unpackRes.restoredPath,
        safetyBackupPath: unpackRes.safetyBackupPath,
        warnings: unpackRes.warnings,
      };
    } catch (err) {
      const msg = (err as Error).message;
      this.emitJobUpdate(jobId, {
        type: 'restore',
        appId: options.appId,
        gameName: options.gameName,
        phase: 'error',
        percent: 100,
        message: `Restore failed: ${msg}`,
        status: 'error',
      });
      const act = await this.configStore.addActivity({
        type: 'restore',
        status: 'error',
        appId: options.appId,
        gameName: options.gameName,
        message: `Restore failed for AppID ${options.appId}`,
        details: msg,
      });
      this.eventBus.emitActivity(act);
      throw err;
    }
  }
}
