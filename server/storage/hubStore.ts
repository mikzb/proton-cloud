import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type {
  CloudSyncStatus,
  GameSource,
  SnapshotRecord,
  VaultGameSummary,
  VaultOverview,
} from '../../shared/types.js';
import { ensureDir, pathExists, readJsonSafe, writeJsonAtomic } from '../utils/fsAtomic.js';

interface VaultIndexFile {
  version: 1;
  snapshots: SnapshotRecord[];
}

export interface SaveSnapshotInput {
  snapshotId?: string;
  appId: string;
  gameName: string;
  source: GameSource;
  cloudSync: CloudSyncStatus;
  headerImageUrl?: string;
  deviceId: string;
  deviceName: string;
  platform: string;
  createdAt?: string;
  rawSizeBytes: number;
  fileCount: number;
  contentFingerprint: string;
  expectedSha256?: string;
  notes?: string;
}

export function sanitizeIdSegment(input: string): string {
  const clean = input.replace(/[^a-zA-Z0-9._-]/g, '_');
  if (!clean || clean === '.' || clean === '..') {
    throw new Error(`Invalid identifier segment: ${input}`);
  }
  return clean;
}

export class HubStore {
  private vaultDir: string;
  private indexPath: string;
  private blobsDir: string;
  private snapshots: SnapshotRecord[] = [];
  private loaded = false;

  constructor(vaultDir: string) {
    this.vaultDir = vaultDir;
    this.indexPath = path.join(vaultDir, 'index.json');
    this.blobsDir = path.join(vaultDir, 'blobs');
  }

  getVaultDir(): string {
    return this.vaultDir;
  }

  async setVaultDir(newVaultDir: string): Promise<void> {
    this.vaultDir = newVaultDir;
    this.indexPath = path.join(newVaultDir, 'index.json');
    this.blobsDir = path.join(newVaultDir, 'blobs');
    this.loaded = false;
    await this.load();
  }

  async load(): Promise<void> {
    if (this.loaded) return;
    await ensureDir(this.blobsDir);
    const data = await readJsonSafe<VaultIndexFile>(this.indexPath, {
      version: 1,
      snapshots: [],
    });
    this.snapshots = Array.isArray(data.snapshots) ? data.snapshots : [];
    this.loaded = true;
  }

  private async persist(): Promise<void> {
    await writeJsonAtomic(this.indexPath, {
      version: 1,
      snapshots: this.snapshots,
    } satisfies VaultIndexFile);
  }

  getBlobPath(appId: string, snapshotId: string): string {
    const safeApp = sanitizeIdSegment(appId);
    const safeSnap = sanitizeIdSegment(snapshotId);
    return path.join(this.blobsDir, safeApp, `${safeSnap}.tar.gz`);
  }

  async getAllSnapshots(): Promise<SnapshotRecord[]> {
    await this.load();
    return [...this.snapshots].sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );
  }

  async getGameSnapshots(appId: string): Promise<SnapshotRecord[]> {
    await this.load();
    return this.snapshots
      .filter((s) => s.appId === appId)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }

  async getSnapshot(appId: string, snapshotId: string): Promise<SnapshotRecord | undefined> {
    await this.load();
    return this.snapshots.find((s) => s.appId === appId && s.snapshotId === snapshotId);
  }

  async getLatestSnapshot(appId: string): Promise<SnapshotRecord | undefined> {
    const snaps = await this.getGameSnapshots(appId);
    return snaps[0];
  }

  async hasMatchingFingerprint(appId: string, fingerprint: string): Promise<SnapshotRecord | undefined> {
    const latest = await this.getLatestSnapshot(appId);
    if (latest && latest.contentFingerprint === fingerprint) {
      return latest;
    }
    return undefined;
  }

  async getOverview(hubId: string, hubName: string): Promise<VaultOverview> {
    await this.load();
    const byApp = new Map<string, SnapshotRecord[]>();
    for (const snap of this.snapshots) {
      const list = byApp.get(snap.appId) ?? [];
      list.push(snap);
      byApp.set(snap.appId, list);
    }

    const games: VaultGameSummary[] = [];
    let totalArchiveBytes = 0;

    for (const [appId, list] of byApp.entries()) {
      list.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
      const latest = list[0];
      const gameArchiveBytes = list.reduce((acc, s) => acc + s.archiveSizeBytes, 0);
      totalArchiveBytes += gameArchiveBytes;

      games.push({
        appId,
        gameName: latest.gameName,
        source: latest.source,
        cloudSync: latest.cloudSync,
        headerImageUrl: latest.headerImageUrl,
        snapshotCount: list.length,
        latestSnapshot: latest,
        totalArchiveBytes: gameArchiveBytes,
        snapshots: list,
      });
    }

    games.sort(
      (a, b) =>
        new Date(b.latestSnapshot.createdAt).getTime() -
        new Date(a.latestSnapshot.createdAt).getTime()
    );

    return {
      hubId,
      hubName,
      platform: process.platform,
      totalGames: games.length,
      totalSnapshots: this.snapshots.length,
      totalArchiveBytes,
      games,
    };
  }

  /**
   * Streams an incoming .tar.gz payload to disk, verifies SHA-256 if provided,
   * commits metadata atomically, and enforces retentionCount.
   */
  async saveSnapshotFromStream(
    meta: SaveSnapshotInput,
    sourceStream: NodeJS.ReadableStream,
    retentionCount: number,
    options?: { allowOverwriteId?: boolean }
  ): Promise<SnapshotRecord> {
    await this.load();

    const snapshotId =
      meta.snapshotId ??
      `snap-${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomBytes(3).toString('hex')}`;
    const blobPath = this.getBlobPath(meta.appId, snapshotId);
    await ensureDir(path.dirname(blobPath));

    const tmpPath = `${blobPath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    const hash = crypto.createHash('sha256');
    let archiveSizeBytes = 0;

    const meter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        hash.update(chunk);
        archiveSizeBytes += chunk.length;
        cb(null, chunk);
      },
    });

    try {
      await pipeline(sourceStream, meter, fs.createWriteStream(tmpPath));
      const actualSha = hash.digest('hex');

      if (meta.expectedSha256 && actualSha !== meta.expectedSha256) {
        throw new Error(
          `Snapshot SHA-256 mismatch: expected ${meta.expectedSha256}, received ${actualSha}`
        );
      }

      await fsp.rename(tmpPath, blobPath);

      const record: SnapshotRecord = {
        snapshotId,
        appId: meta.appId,
        gameName: meta.gameName,
        source: meta.source,
        cloudSync: meta.cloudSync,
        headerImageUrl: meta.headerImageUrl,
        deviceId: meta.deviceId,
        deviceName: meta.deviceName,
        platform: meta.platform,
        createdAt: meta.createdAt ?? new Date().toISOString(),
        rawSizeBytes: meta.rawSizeBytes,
        archiveSizeBytes,
        fileCount: meta.fileCount,
        sha256: actualSha,
        contentFingerprint: meta.contentFingerprint,
        notes: meta.notes,
      };

      if (options?.allowOverwriteId) {
        this.snapshots = this.snapshots.filter(
          (s) => !(s.appId === record.appId && s.snapshotId === record.snapshotId)
        );
      }
      this.snapshots.push(record);
      await this.pruneRetention(record.appId, retentionCount);
      await this.persist();

      return record;
    } catch (err) {
      await fsp.rm(tmpPath, { force: true }).catch(() => {});
      throw err;
    }
  }

  /**
   * Saves a snapshot from an already-created local .tar.gz file (e.g. local Combined mode or package import).
   */
  async saveSnapshotFromFile(
    meta: SaveSnapshotInput,
    sourceFilePath: string,
    retentionCount: number,
    options?: { allowOverwriteId?: boolean }
  ): Promise<SnapshotRecord> {
    return this.saveSnapshotFromStream(
      meta,
      fs.createReadStream(sourceFilePath),
      retentionCount,
      options
    );
  }

  async pruneRetention(appId: string, retentionCount: number): Promise<number> {
    if (retentionCount <= 0) return 0;
    const gameSnaps = this.snapshots
      .filter((s) => s.appId === appId)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    if (gameSnaps.length <= retentionCount) return 0;

    const toDelete = gameSnaps.slice(retentionCount);
    const deleteIds = new Set(toDelete.map((s) => s.snapshotId));

    for (const snap of toDelete) {
      const blobPath = this.getBlobPath(snap.appId, snap.snapshotId);
      await fsp.rm(blobPath, { force: true }).catch(() => {});
    }

    this.snapshots = this.snapshots.filter(
      (s) => !(s.appId === appId && deleteIds.has(s.snapshotId))
    );
    return toDelete.length;
  }

  async deleteSnapshot(appId: string, snapshotId: string): Promise<boolean> {
    await this.load();
    const exists = this.snapshots.some((s) => s.appId === appId && s.snapshotId === snapshotId);
    if (!exists) return false;

    const blobPath = this.getBlobPath(appId, snapshotId);
    await fsp.rm(blobPath, { force: true }).catch(() => {});
    this.snapshots = this.snapshots.filter(
      (s) => !(s.appId === appId && s.snapshotId === snapshotId)
    );
    await this.persist();
    return true;
  }

  async deleteGame(appId: string): Promise<number> {
    await this.load();
    const matching = this.snapshots.filter((s) => s.appId === appId);
    if (matching.length === 0) return 0;

    const appBlobDir = path.join(this.blobsDir, sanitizeIdSegment(appId));
    await fsp.rm(appBlobDir, { recursive: true, force: true }).catch(() => {});
    this.snapshots = this.snapshots.filter((s) => s.appId !== appId);
    await this.persist();
    return matching.length;
  }

  async blobExists(appId: string, snapshotId: string): Promise<boolean> {
    return pathExists(this.getBlobPath(appId, snapshotId));
  }
}
