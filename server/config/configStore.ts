import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import type { ActivityLogEntry, AppConfig } from '../../shared/types.js';
import { ensureDir, expandHomeDir, readJsonSafe, writeJsonAtomic } from '../utils/fsAtomic.js';

export function getDefaultDataDir(): string {
  if (process.env.PROTON_CLOUD_DATA_DIR) {
    return path.resolve(expandHomeDir(process.env.PROTON_CLOUD_DATA_DIR));
  }
  return path.join(os.homedir(), '.proton-cloud');
}

export function createDefaultConfig(dataDir: string): AppConfig {
  const envPort = process.env.PORT ? Number(process.env.PORT) : 4780;
  return {
    mode: 'combined',
    deviceId: crypto.randomUUID(),
    deviceName: os.hostname(),
    port: Number.isFinite(envPort) && envPort > 0 ? envPort : 4780,
    vaultDir: path.join(dataDir, 'vault'),
    useRemoteHub: false,
    remoteHubUrl: '',
    remoteHubToken: '',
    hubAccessToken: crypto.randomBytes(16).toString('hex'),
    requireLanToken: true,
    customFolders: [],
    steamRootOverrides: [],
    selectedAppIds: [],
    retentionCount: 5,
    autoWatchEnabled: false,
    autoWatchDebounceSec: 60,
    scheduleIntervalMin: 0,
    enableOnlineCloudCheck: true,
  };
}

export class ConfigStore {
  readonly dataDir: string;
  private configPath: string;
  private activityPath: string;
  private config: AppConfig;
  private activity: ActivityLogEntry[] = [];
  private loaded = false;

  constructor(dataDir?: string) {
    this.dataDir = dataDir ? path.resolve(expandHomeDir(dataDir)) : getDefaultDataDir();
    this.configPath = path.join(this.dataDir, 'config.json');
    this.activityPath = path.join(this.dataDir, 'activity.json');
    this.config = createDefaultConfig(this.dataDir);
  }

  async load(): Promise<AppConfig> {
    if (this.loaded) return this.config;
    await ensureDir(this.dataDir);

    const defaults = createDefaultConfig(this.dataDir);
    const saved = await readJsonSafe<Partial<AppConfig> | null>(this.configPath, null);
    if (saved) {
      this.config = {
        ...defaults,
        ...saved,
        customFolders: Array.isArray(saved.customFolders) ? saved.customFolders : defaults.customFolders,
        steamRootOverrides: Array.isArray(saved.steamRootOverrides)
          ? saved.steamRootOverrides
          : defaults.steamRootOverrides,
        selectedAppIds: Array.isArray(saved.selectedAppIds)
          ? saved.selectedAppIds
          : defaults.selectedAppIds,
      };
    } else {
      this.config = defaults;
      await writeJsonAtomic(this.configPath, this.config);
    }

    const savedActivity = await readJsonSafe<ActivityLogEntry[]>(this.activityPath, []);
    this.activity = Array.isArray(savedActivity) ? savedActivity.slice(0, 200) : [];
    this.loaded = true;
    return this.config;
  }

  getConfig(): AppConfig {
    return this.config;
  }

  async updateConfig(patch: Partial<AppConfig>): Promise<AppConfig> {
    await this.load();
    const next: AppConfig = {
      ...this.config,
      ...patch,
      deviceId: this.config.deviceId, // preserve stable deviceId
    };

    if (next.vaultDir) {
      next.vaultDir = path.resolve(expandHomeDir(next.vaultDir));
    }
    if (next.retentionCount < 1) next.retentionCount = 1;
    if (next.retentionCount > 100) next.retentionCount = 100;
    if (next.autoWatchDebounceSec < 5) next.autoWatchDebounceSec = 5;
    if (next.scheduleIntervalMin < 0) next.scheduleIntervalMin = 0;

    // Normalize remote URL trailing slash
    if (next.remoteHubUrl) {
      next.remoteHubUrl = next.remoteHubUrl.trim().replace(/\/+$/, '');
    }

    this.config = next;
    await writeJsonAtomic(this.configPath, this.config);
    return this.config;
  }

  async regenerateHubToken(): Promise<string> {
    const token = crypto.randomBytes(16).toString('hex');
    await this.updateConfig({ hubAccessToken: token });
    return token;
  }

  getActivityLog(limit = 100): ActivityLogEntry[] {
    return this.activity.slice(0, limit);
  }

  async addActivity(entry: Omit<ActivityLogEntry, 'id' | 'timestamp'>): Promise<ActivityLogEntry> {
    await this.load();
    const full: ActivityLogEntry = {
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      ...entry,
    };
    this.activity.unshift(full);
    if (this.activity.length > 200) {
      this.activity = this.activity.slice(0, 200);
    }
    await writeJsonAtomic(this.activityPath, this.activity).catch(() => {});
    return full;
  }

  getCloudCachePath(): string {
    return path.join(this.dataDir, 'cloud-cache.json');
  }
}
