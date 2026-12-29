import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import type {
  AppConfig,
  ImportConflictPolicy,
  SystemStatus,
} from '../shared/types.js';
import { ConfigStore } from './config/configStore.js';
import { CloudSyncDetector } from './steam/cloudSyncDetector.js';
import { scanLocalPrefixes } from './steam/steamDetector.js';
import { HubStore, type SaveSnapshotInput } from './storage/hubStore.js';
import {
  createExportPackageStream,
  importPackageFile,
  inspectPackageFile,
  writeStreamToTempFile,
} from './storage/packageService.js';
import { EventBus } from './sync/eventBus.js';
import { LanDiscoveryService } from './sync/lanDiscovery.js';
import { SyncEngine } from './sync/syncEngine.js';
import { WatcherService } from './sync/watcherService.js';
import { getLanAddresses, pathExists } from './utils/fsAtomic.js';

export interface CreateAppOptions {
  dataDir?: string;
  disableMdns?: boolean;
  disableDefaultSteamRoots?: boolean;
  extraSteamRoots?: string[];
  clientDistDir?: string;
}

export interface ProtonCloudInstance {
  app: Express;
  configStore: ConfigStore;
  hubStore: HubStore;
  cloudDetector: CloudSyncDetector;
  syncEngine: SyncEngine;
  watcherService: WatcherService;
  lanDiscovery: LanDiscoveryService;
  eventBus: EventBus;
  shutdown: () => Promise<void>;
}

const APP_VERSION = '1.0.0';

export async function createProtonCloudApp(
  options: CreateAppOptions = {}
): Promise<ProtonCloudInstance> {
  const startedAt = Date.now();
  const configStore = new ConfigStore(options.dataDir);
  const initialConfig = await configStore.load();

  const hubStore = new HubStore(initialConfig.vaultDir);
  await hubStore.load();

  const cloudDetector = new CloudSyncDetector(configStore.getCloudCachePath());
  await cloudDetector.load();

  const eventBus = new EventBus();
  const syncEngine = new SyncEngine(configStore, hubStore, eventBus);
  const lanDiscovery = new LanDiscoveryService(options.disableMdns);

  const scanHelper = async (forceCloudRefresh = false) => {
    const cfg = configStore.getConfig();
    const overview = await syncEngine.fetchTargetVaultOverview();
    return scanLocalPrefixes({
      config: cfg,
      cloudDetector,
      vaultOverview: overview,
      forceCloudRefresh,
      extraSteamRoots: options.extraSteamRoots,
      disableDefaultSteamRoots: options.disableDefaultSteamRoots,
    });
  };

  const watcherService = new WatcherService(
    configStore,
    syncEngine,
    eventBus,
    async () => (await scanHelper(false)).prefixes
  );

  const app = express();
  app.use(cors());

  // Apply JSON body parser only to non-binary streaming endpoints
  const jsonParser = express.json({ limit: '10mb' });
  app.use((req, res, next) => {
    const ct = (req.headers['content-type'] ?? '').toLowerCase();
    if (
      ct.startsWith('application/gzip') ||
      ct.startsWith('application/octet-stream') ||
      ct.startsWith('application/x-tar') ||
      req.path.startsWith('/api/hub/snapshots/') ||
      req.path === '/api/packages/inspect' ||
      req.path === '/api/packages/import'
    ) {
      return next();
    }
    return jsonParser(req, res, next);
  });

  // Strict X-Hub-Token middleware for LAN Hub-to-Peer routes
  const requireHubAuth = (req: Request, res: Response, next: NextFunction) => {
    const cfg = configStore.getConfig();
    if (cfg.mode === 'agent') {
      res.status(403).json({ error: 'This instance is in Agent-only mode and does not accept Hub requests.' });
      return;
    }
    if (!cfg.requireLanToken) {
      next();
      return;
    }
    const provided = req.header('X-Hub-Token') ?? (req.query.token as string | undefined);
    if (!provided || provided !== cfg.hubAccessToken) {
      res.status(401).json({ error: 'Unauthorized: valid X-Hub-Token required.' });
      return;
    }
    next();
  };

  // --- SYSTEM & STATUS ---
  app.get('/api/status', (_req, res) => {
    const cfg = configStore.getConfig();
    const lanIps = getLanAddresses();
    const watchStatus = watcherService.getStatus();
    const isRemote = syncEngine.isUsingRemoteHub();

    const status: SystemStatus = {
      version: APP_VERSION,
      mode: cfg.mode,
      deviceId: cfg.deviceId,
      deviceName: cfg.deviceName,
      platform: process.platform,
      arch: process.arch,
      port: cfg.port,
      lanUrls: lanIps.map((ip) => `http://${ip}:${cfg.port}`),
      uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
      hubTargetLabel: isRemote ? cfg.remoteHubUrl : `Local Vault (${cfg.deviceName})`,
      isRemoteHub: isRemote,
      autoWatchActive: watchStatus.autoWatchActive,
      watchedPrefixCount: watchStatus.watchedPrefixCount,
      schedulerActive: watchStatus.schedulerActive,
      scheduleIntervalMin: watchStatus.scheduleIntervalMin,
      activeJobCount: eventBus.getActiveJobCount(),
      vaultDir: cfg.vaultDir,
    };
    res.json(status);
  });

  app.get('/api/events', (_req, res) => {
    eventBus.addClient(res);
  });

  app.get('/api/activity', (req, res) => {
    const limit = Number(req.query.limit ?? 100);
    res.json({ entries: configStore.getActivityLog(Number.isFinite(limit) ? limit : 100) });
  });

  app.get('/api/config', (_req, res) => {
    res.json(configStore.getConfig());
  });

  app.put('/api/config', async (req, res) => {
    try {
      const prev = configStore.getConfig();
      const patch = req.body as Partial<AppConfig>;
      const updated = await configStore.updateConfig(patch);

      if (updated.vaultDir !== prev.vaultDir) {
        await hubStore.setVaultDir(updated.vaultDir);
      }

      // Reconcile mDNS advertising when mode changes
      if (updated.mode === 'agent') {
        lanDiscovery.stopAdvertising();
      } else if (prev.mode === 'agent' || prev.deviceName !== updated.deviceName) {
        lanDiscovery.startAdvertising({
          hubId: updated.deviceId,
          hubName: updated.deviceName,
          port: updated.port,
        });
      }

      await watcherService.reconcile();
      res.json(updated);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/config/regenerate-token', async (_req, res) => {
    const token = await configStore.regenerateHubToken();
    res.json({ hubAccessToken: token });
  });

  app.get('/api/lan/discover', async (_req, res) => {
    const hubs = await lanDiscovery.discoverHubs(2000);
    res.json({ hubs });
  });

  app.post('/api/hub/test-connection', async (req, res) => {
    const { url, token } = req.body as { url?: string; token?: string };
    if (!url) {
      res.status(400).json({ ok: false, error: 'Hub URL is required.' });
      return;
    }
    const result = await syncEngine.testRemoteHubConnection(url, token ?? '');
    res.json(result);
  });

  // --- LOCAL PREFIX DETECTION & SYNC (SENDER / AGENT) ---
  app.get('/api/local/prefixes', async (_req, res) => {
    try {
      const scan = await scanHelper(false);
      res.json(scan);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post('/api/local/rescan', async (req, res) => {
    try {
      const { refreshCloud } = (req.body ?? {}) as { refreshCloud?: boolean };
      const scan = await scanHelper(Boolean(refreshCloud));
      const act = await configStore.addActivity({
        type: 'scan',
        status: 'info',
        message: `Scanned ${scan.libraries.length} library location(s); found ${scan.prefixes.length} prefix(es)`,
      });
      eventBus.emitActivity(act);
      res.json(scan);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.put('/api/local/selection', async (req, res) => {
    try {
      const { selectedAppIds } = req.body as { selectedAppIds?: string[] };
      if (!Array.isArray(selectedAppIds)) {
        res.status(400).json({ error: 'selectedAppIds array is required.' });
        return;
      }
      const unique = Array.from(new Set(selectedAppIds.map(String)));
      const updated = await configStore.updateConfig({ selectedAppIds: unique });
      await watcherService.reconcile();
      res.json({ selectedAppIds: updated.selectedAppIds });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/local/sync', async (req, res) => {
    try {
      const { appIds, force } = (req.body ?? {}) as { appIds?: string[]; force?: boolean };
      const scan = await scanHelper(false);
      const cfg = configStore.getConfig();
      const targetIds =
        Array.isArray(appIds) && appIds.length > 0 ? new Set(appIds) : new Set(cfg.selectedAppIds);

      const targets = scan.prefixes.filter((p) => targetIds.has(p.appId));
      if (targets.length === 0) {
        res.status(400).json({ error: 'No matching local prefixes selected to back up.' });
        return;
      }

      const results = [];
      for (const prefix of targets) {
        const r = await syncEngine.enqueueBackup(prefix, { force: Boolean(force), trigger: 'manual' });
        results.push(r);
      }

      res.json({ results });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post('/api/local/restore', async (req, res) => {
    try {
      const { appId, snapshotId, targetPrefixPath, createSafetyBackup } = (req.body ?? {}) as {
        appId?: string;
        snapshotId?: string;
        targetPrefixPath?: string;
        createSafetyBackup?: boolean;
      };

      if (!appId) {
        res.status(400).json({ error: 'appId is required.' });
        return;
      }

      let resolvedTarget = targetPrefixPath;
      let gameName: string | undefined;

      if (!resolvedTarget) {
        const scan = await scanHelper(false);
        const existing = scan.prefixes.find((p) => p.appId === appId);
        if (existing) {
          resolvedTarget = existing.prefixPath;
          gameName = existing.name;
        } else {
          // Restore onto a machine where this prefix doesn't exist yet
          const firstLib = scan.libraries.find((l) => l.exists);
          if (!firstLib) {
            res.status(400).json({
              error:
                'No local Steam compatdata library or custom folder found. Specify targetPrefixPath or add a custom folder first.',
            });
            return;
          }
          resolvedTarget = path.join(firstLib.compatdataPath, appId);
        }
      }

      const result = await syncEngine.restoreSnapshot({
        appId,
        snapshotId,
        targetPrefixPath: resolvedTarget,
        gameName,
        createSafetyBackup,
      });

      res.json(result);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // --- LOCAL UI VAULT PROXY (talks to Local Hub OR Remote LAN Hub transparently) ---
  app.get('/api/vault/overview', async (_req, res) => {
    try {
      const overview = await syncEngine.fetchTargetVaultOverview();
      if (!overview) {
        res.status(502).json({ error: 'Could not connect to configured remote Hub.' });
        return;
      }
      res.json(overview);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.delete('/api/vault/snapshots/:appId/:snapshotId', async (req, res) => {
    try {
      const { appId, snapshotId } = req.params;
      if (!syncEngine.isUsingRemoteHub()) {
        const deleted = await hubStore.deleteSnapshot(appId, snapshotId);
        if (!deleted) {
          res.status(404).json({ error: 'Snapshot not found.' });
          return;
        }
        res.json({ deleted: true });
        return;
      }
      const cfg = configStore.getConfig();
      const upstream = await fetch(
        `${cfg.remoteHubUrl}/api/hub/snapshots/${encodeURIComponent(appId)}/${encodeURIComponent(snapshotId)}`,
        {
          method: 'DELETE',
          headers: cfg.remoteHubToken ? { 'X-Hub-Token': cfg.remoteHubToken } : {},
        }
      );
      res.status(upstream.status).json(await upstream.json().catch(() => ({})));
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.delete('/api/vault/games/:appId', async (req, res) => {
    try {
      const { appId } = req.params;
      if (!syncEngine.isUsingRemoteHub()) {
        const count = await hubStore.deleteGame(appId);
        res.json({ deletedCount: count });
        return;
      }
      const cfg = configStore.getConfig();
      const upstream = await fetch(
        `${cfg.remoteHubUrl}/api/hub/games/${encodeURIComponent(appId)}`,
        {
          method: 'DELETE',
          headers: cfg.remoteHubToken ? { 'X-Hub-Token': cfg.remoteHubToken } : {},
        }
      );
      res.status(upstream.status).json(await upstream.json().catch(() => ({})));
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.get('/api/vault/snapshots/:appId/:snapshotId/download', async (req, res) => {
    try {
      const { appId, snapshotId } = req.params;
      if (!syncEngine.isUsingRemoteHub()) {
        const snap = await hubStore.getSnapshot(appId, snapshotId);
        if (!snap) {
          res.status(404).json({ error: 'Snapshot not found.' });
          return;
        }
        const blobPath = hubStore.getBlobPath(appId, snapshotId);
        if (!(await pathExists(blobPath))) {
          res.status(404).json({ error: 'Snapshot archive missing on disk.' });
          return;
        }
        res.setHeader('Content-Type', 'application/gzip');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="proton-${appId}-${snapshotId}.tar.gz"`
        );
        fs.createReadStream(blobPath).pipe(res);
        return;
      }

      const cfg = configStore.getConfig();
      const upstream = await fetch(
        `${cfg.remoteHubUrl}/api/hub/snapshots/${encodeURIComponent(appId)}/${encodeURIComponent(snapshotId)}/download`,
        {
          headers: cfg.remoteHubToken ? { 'X-Hub-Token': cfg.remoteHubToken } : {},
        }
      );
      if (!upstream.ok || !upstream.body) {
        res.status(upstream.status).json({ error: 'Failed downloading from remote Hub.' });
        return;
      }
      res.setHeader('Content-Type', 'application/gzip');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="proton-${appId}-${snapshotId}.tar.gz"`
      );
      const { Readable } = await import('node:stream');
      Readable.fromWeb(upstream.body as unknown as import('node:stream/web').ReadableStream).pipe(res);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // --- HUB-TO-PEER LAN API (Token-Protected) ---
  app.get('/api/hub/games', requireHubAuth, async (_req, res) => {
    const cfg = configStore.getConfig();
    const overview = await hubStore.getOverview(cfg.deviceId, cfg.deviceName);
    res.json(overview);
  });

  app.get('/api/hub/games/:appId/snapshots', requireHubAuth, async (req, res) => {
    const snapshots = await hubStore.getGameSnapshots(req.params.appId);
    res.json({ appId: req.params.appId, snapshots });
  });

  app.post('/api/hub/snapshots/:appId', requireHubAuth, async (req, res) => {
    try {
      const metaHeader = req.header('X-Snapshot-Meta');
      if (!metaHeader) {
        res.status(400).json({ error: 'Missing X-Snapshot-Meta header.' });
        return;
      }
      const meta = JSON.parse(
        Buffer.from(metaHeader, 'base64').toString('utf8')
      ) as SaveSnapshotInput;

      meta.appId = req.params.appId;
      const cfg = configStore.getConfig();
      const saved = await hubStore.saveSnapshotFromStream(meta, req, cfg.retentionCount);

      const act = await configStore.addActivity({
        type: 'backup',
        status: 'success',
        appId: saved.appId,
        gameName: saved.gameName,
        message: `Received snapshot for ${saved.gameName} from ${saved.deviceName}`,
        details: `${(saved.archiveSizeBytes / (1024 * 1024)).toFixed(2)} MB | SHA-256 ${saved.sha256.slice(0, 12)}`,
      });
      eventBus.emitActivity(act);

      res.status(201).json(saved);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.get('/api/hub/snapshots/:appId/:snapshotId/download', requireHubAuth, async (req, res) => {
    const { appId, snapshotId } = req.params;
    const snap = await hubStore.getSnapshot(appId, snapshotId);
    if (!snap) {
      res.status(404).json({ error: 'Snapshot not found.' });
      return;
    }
    const blobPath = hubStore.getBlobPath(appId, snapshotId);
    if (!(await pathExists(blobPath))) {
      res.status(404).json({ error: 'Snapshot file missing on disk.' });
      return;
    }
    res.setHeader('Content-Type', 'application/gzip');
    res.setHeader('X-Snapshot-SHA256', snap.sha256);
    fs.createReadStream(blobPath).pipe(res);
  });

  app.delete('/api/hub/snapshots/:appId/:snapshotId', requireHubAuth, async (req, res) => {
    const deleted = await hubStore.deleteSnapshot(req.params.appId, req.params.snapshotId);
    if (!deleted) {
      res.status(404).json({ error: 'Snapshot not found.' });
      return;
    }
    res.json({ deleted: true });
  });

  app.delete('/api/hub/games/:appId', requireHubAuth, async (req, res) => {
    const deletedCount = await hubStore.deleteGame(req.params.appId);
    res.json({ deletedCount });
  });

  // --- PORTABLE EXPORT / IMPORT PACKAGES (.pcloud.tar) ---
  app.post('/api/packages/export', async (req, res) => {
    try {
      const cfg = configStore.getConfig();
      const { appIds, scope } = (req.body ?? {}) as {
        appIds?: string[];
        scope?: 'latest' | 'all';
      };

      const { stream, manifest, cleanup } = await createExportPackageStream(hubStore, {
        appIds,
        scope: scope === 'all' ? 'all' : 'latest',
        hubId: cfg.deviceId,
        hubName: cfg.deviceName,
      });

      const stamp = new Date().toISOString().slice(0, 10);
      const filename = `protoncloud-export-${stamp}-${manifest.totalGames}games.pcloud.tar`;

      res.setHeader('Content-Type', 'application/x-tar');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('X-Package-Snapshots', String(manifest.totalSnapshots));

      const act = await configStore.addActivity({
        type: 'export',
        status: 'success',
        message: `Exported package with ${manifest.totalGames} game(s) / ${manifest.totalSnapshots} snapshot(s)`,
        details: filename,
      });
      eventBus.emitActivity(act);

      res.on('close', () => {
        void cleanup();
      });

      stream.pipe(res);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/packages/inspect', async (req, res) => {
    let tmpFile: string | null = null;
    try {
      tmpFile = await writeStreamToTempFile(req, 'protoncloud-inspect-pkg');
      const inspectResult = await inspectPackageFile(tmpFile, hubStore);
      res.json(inspectResult);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    } finally {
      if (tmpFile) {
        await fsp.rm(tmpFile, { force: true }).catch(() => {});
      }
    }
  });

  app.post('/api/packages/import', async (req, res) => {
    let tmpFile: string | null = null;
    try {
      const rawPolicy = String(req.query.policy ?? 'skip-existing');
      const policy: ImportConflictPolicy =
        rawPolicy === 'merge-new' || rawPolicy === 'overwrite' ? rawPolicy : 'skip-existing';

      tmpFile = await writeStreamToTempFile(req, 'protoncloud-import-pkg');
      const cfg = configStore.getConfig();
      const result = await importPackageFile(tmpFile, hubStore, policy, cfg.retentionCount);

      const act = await configStore.addActivity({
        type: 'import',
        status: result.failedCount > 0 ? 'warning' : 'success',
        message: `Imported package: ${result.importedCount} new, ${result.overwrittenCount} overwritten, ${result.skippedCount} skipped`,
        details: result.errors.length > 0 ? result.errors.join('; ') : undefined,
      });
      eventBus.emitActivity(act);

      res.json(result);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    } finally {
      if (tmpFile) {
        await fsp.rm(tmpFile, { force: true }).catch(() => {});
      }
    }
  });

  // --- STATIC PRODUCTION CLIENT ---
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const candidateClientDirs = [
    options.clientDistDir,
    path.resolve(currentDir, '../../client'),           // when compiled to dist/server/server
    path.resolve(currentDir, '../dist/client'),         // when running via tsx server/index.ts
  ].filter(Boolean) as string[];

  for (const dir of candidateClientDirs) {
    if (await pathExists(path.join(dir, 'index.html'))) {
      app.use(express.static(dir));
      app.get('*', (req, res, next) => {
        if (req.path.startsWith('/api/')) return next();
        res.sendFile(path.join(dir, 'index.html'));
      });
      break;
    }
  }

  // Start background services
  if (initialConfig.mode !== 'agent') {
    lanDiscovery.startAdvertising({
      hubId: initialConfig.deviceId,
      hubName: initialConfig.deviceName,
      port: initialConfig.port,
    });
  }
  await watcherService.reconcile();

  const shutdown = async () => {
    lanDiscovery.stopAdvertising();
    await watcherService.shutdown();
    eventBus.closeAll();
  };

  return {
    app,
    configStore,
    hubStore,
    cloudDetector,
    syncEngine,
    watcherService,
    lanDiscovery,
    eventBus,
    shutdown,
  };
}
