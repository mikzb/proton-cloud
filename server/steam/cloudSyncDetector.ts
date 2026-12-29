import fs from 'node:fs/promises';
import path from 'node:path';
import type { CloudSyncStatus, GameSource } from '../../shared/types.js';
import { hasActiveRemoteCache } from './vdfParser.js';
import { readJsonSafe, writeJsonAtomic } from '../utils/fsAtomic.js';

export interface CloudCacheEntry {
  appId: string;
  cloudSync: CloudSyncStatus;
  reason: string;
  name?: string;
  headerImageUrl?: string;
  checkedAt: string;
}

type CloudCacheStore = Record<string, CloudCacheEntry>;

const CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const STEAM_CLOUD_CATEGORY_ID = 23;

export class CloudSyncDetector {
  private cachePath: string;
  private cache: CloudCacheStore = {};
  private loaded = false;
  private lastFetchAt = 0;

  constructor(cachePath: string) {
    this.cachePath = cachePath;
  }

  async load(): Promise<void> {
    if (this.loaded) return;
    this.cache = await readJsonSafe<CloudCacheStore>(this.cachePath, {});
    this.loaded = true;
  }

  private async save(): Promise<void> {
    await writeJsonAtomic(this.cachePath, this.cache);
  }

  /**
   * Scans Steam userdata directories for local remotecache.vdf files to detect
   * active Steam Cloud sync 100% offline.
   */
  async findLocalRemoteCacheAppIds(steamRoots: string[]): Promise<Set<string>> {
    const cloudAppIds = new Set<string>();

    for (const root of steamRoots) {
      const userdataDir = path.join(root, 'userdata');
      let userEntries;
      try {
        userEntries = await fs.readdir(userdataDir, { withFileTypes: true });
      } catch {
        continue;
      }

      for (const userEntry of userEntries) {
        if (!userEntry.isDirectory() || !/^\d+$/.test(userEntry.name)) continue;
        const userPath = path.join(userdataDir, userEntry.name);
        let appEntries;
        try {
          appEntries = await fs.readdir(userPath, { withFileTypes: true });
        } catch {
          continue;
        }

        for (const appEntry of appEntries) {
          if (!appEntry.isDirectory() || !/^\d+$/.test(appEntry.name)) continue;
          const remoteCachePath = path.join(userPath, appEntry.name, 'remotecache.vdf');
          try {
            const content = await fs.readFile(remoteCachePath, 'utf8');
            if (hasActiveRemoteCache(content)) {
              cloudAppIds.add(appEntry.name);
            }
          } catch {
            // No remotecache.vdf for this app
          }
        }
      }
    }

    return cloudAppIds;
  }

  async resolve(options: {
    appId: string;
    source: GameSource;
    localRemoteCacheApps: Set<string>;
    enableOnlineLookup: boolean;
    forceRefresh?: boolean;
  }): Promise<{
    cloudSync: CloudSyncStatus;
    reason: string;
    name?: string;
    headerImageUrl?: string;
  }> {
    await this.load();

    const { appId, source, localRemoteCacheApps, enableOnlineLookup, forceRefresh } = options;

    if (source === 'non-steam') {
      return {
        cloudSync: 'unsupported',
        reason: 'Non-Steam shortcut (no native Steam Cloud)',
      };
    }

    if (source === 'runtime') {
      return {
        cloudSync: 'unsupported',
        reason: 'Steam runtime / compatibility tool',
      };
    }

    if (source === 'manual' && !/^\d+$/.test(appId)) {
      return {
        cloudSync: 'unsupported',
        reason: 'Manual prefix folder (non-numeric ID)',
      };
    }

    // Unsigned 32-bit IDs >= 2^31 are Steam non-Steam shortcut IDs
    const numericId = Number(appId);
    if (Number.isFinite(numericId) && numericId >= 0x80000000) {
      return {
        cloudSync: 'unsupported',
        reason: 'Non-Steam shortcut AppID range (no native Steam Cloud)',
      };
    }

    const cached = this.cache[appId];
    const cacheValid =
      cached &&
      !forceRefresh &&
      Date.now() - new Date(cached.checkedAt).getTime() < CACHE_TTL_MS;

    // Tier 2: Local remotecache.vdf proves Steam Cloud is active offline
    if (localRemoteCacheApps.has(appId)) {
      return {
        cloudSync: 'supported',
        reason: 'Local Steam Cloud cache detected (remotecache.vdf)',
        name: cached?.name,
        headerImageUrl: cached?.headerImageUrl,
      };
    }

    if (cacheValid && cached) {
      return {
        cloudSync: cached.cloudSync,
        reason: cached.reason,
        name: cached.name,
        headerImageUrl: cached.headerImageUrl,
      };
    }

    if (!enableOnlineLookup) {
      return {
        cloudSync: 'unknown',
        reason: 'Offline mode (online Steam Store check disabled)',
        name: cached?.name,
        headerImageUrl: cached?.headerImageUrl,
      };
    }

    // Tier 3: Steam Storefront API lookup (throttled & cached)
    try {
      const waitMs = Math.max(0, 350 - (Date.now() - this.lastFetchAt));
      if (waitMs > 0) {
        await new Promise((r) => setTimeout(r, waitMs));
      }
      this.lastFetchAt = Date.now();

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 5000);
      const url = `https://store.steampowered.com/api/appdetails?appids=${encodeURIComponent(appId)}&filters=basic,categories`;
      const res = await fetch(url, {
        signal: controller.signal,
        headers: { 'User-Agent': 'ProtonCloud/1.0' },
      });
      clearTimeout(timeout);

      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }

      const json = (await res.json()) as Record<
        string,
        {
          success: boolean;
          data?: {
            name?: string;
            header_image?: string;
            categories?: Array<{ id: number; description: string }>;
          };
        }
      >;

      const entry = json[appId];
      if (!entry || !entry.success || !entry.data) {
        const result: CloudCacheEntry = {
          appId,
          cloudSync: 'unknown',
          reason: 'AppID not listed on Steam Store (delisted or custom)',
          checkedAt: new Date().toISOString(),
        };
        this.cache[appId] = result;
        await this.save();
        return result;
      }

      const categories = entry.data.categories ?? [];
      const hasCloud = categories.some((c) => c.id === STEAM_CLOUD_CATEGORY_ID);

      const result: CloudCacheEntry = {
        appId,
        cloudSync: hasCloud ? 'supported' : 'unsupported',
        reason: hasCloud
          ? 'Steam Store API: Native Steam Cloud supported'
          : 'Steam Store API: No native Steam Cloud support',
        name: entry.data.name,
        headerImageUrl: entry.data.header_image,
        checkedAt: new Date().toISOString(),
      };

      this.cache[appId] = result;
      await this.save();
      return result;
    } catch {
      return {
        cloudSync: cached?.cloudSync ?? 'unknown',
        reason: 'Could not reach Steam Store API (offline or rate-limited)',
        name: cached?.name,
        headerImageUrl: cached?.headerImageUrl,
      };
    }
  }
}
