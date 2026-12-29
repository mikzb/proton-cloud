import chokidar, { type FSWatcher } from 'chokidar';
import type { DetectedPrefix } from '../../shared/types.js';
import { ConfigStore } from '../config/configStore.js';
import { SyncEngine } from './syncEngine.js';
import { EventBus } from './eventBus.js';

export class WatcherService {
  private configStore: ConfigStore;
  private syncEngine: SyncEngine;
  private eventBus: EventBus;
  private scanPrefixesFn: () => Promise<DetectedPrefix[]>;

  private watchers = new Map<string, FSWatcher>();
  private debounceTimers = new Map<string, NodeJS.Timeout>();
  private scheduleTimer: NodeJS.Timeout | null = null;

  constructor(
    configStore: ConfigStore,
    syncEngine: SyncEngine,
    eventBus: EventBus,
    scanPrefixesFn: () => Promise<DetectedPrefix[]>
  ) {
    this.configStore = configStore;
    this.syncEngine = syncEngine;
    this.eventBus = eventBus;
    this.scanPrefixesFn = scanPrefixesFn;
  }

  getStatus(): {
    autoWatchActive: boolean;
    watchedPrefixCount: number;
    schedulerActive: boolean;
    scheduleIntervalMin: number;
  } {
    const cfg = this.configStore.getConfig();
    return {
      autoWatchActive: cfg.autoWatchEnabled && cfg.mode !== 'hub' && this.watchers.size > 0,
      watchedPrefixCount: this.watchers.size,
      schedulerActive: this.scheduleTimer !== null,
      scheduleIntervalMin: cfg.scheduleIntervalMin,
    };
  }

  async reconcile(): Promise<void> {
    await this.stopWatchers();
    this.stopScheduler();

    const cfg = this.configStore.getConfig();
    if (cfg.mode === 'hub') {
      return;
    }

    if (cfg.autoWatchEnabled && cfg.selectedAppIds.length > 0) {
      try {
        const prefixes = await this.scanPrefixesFn();
        const selected = prefixes.filter((p) => cfg.selectedAppIds.includes(p.appId));

        for (const prefix of selected) {
          this.watchPrefix(prefix, cfg.autoWatchDebounceSec);
        }
      } catch {
        // Don't crash server if initial watch scan fails
      }
    }

    if (cfg.scheduleIntervalMin > 0) {
      const intervalMs = cfg.scheduleIntervalMin * 60 * 1000;
      this.scheduleTimer = setInterval(() => {
        void this.runScheduledSync();
      }, intervalMs);
    }
  }

  private watchPrefix(prefix: DetectedPrefix, debounceSec: number): void {
    const watcher = chokidar.watch(prefix.prefixPath, {
      ignoreInitial: true,
      followSymlinks: false,
      persistent: true,
      awaitWriteFinish: {
        stabilityThreshold: 1500,
        pollInterval: 300,
      },
      ignored: (filePath) => {
        return (
          filePath.includes('pfx.lock') ||
          filePath.includes('dosdevices') ||
          filePath.endsWith('.tmp') ||
          filePath.endsWith('.DS_Store')
        );
      },
    });

    const triggerDebounced = () => {
      const existing = this.debounceTimers.get(prefix.appId);
      if (existing) clearTimeout(existing);

      const timer = setTimeout(() => {
        this.debounceTimers.delete(prefix.appId);
        void this.syncEngine.enqueueBackup(prefix, { trigger: 'watch' });
      }, debounceSec * 1000);

      this.debounceTimers.set(prefix.appId, timer);
    };

    watcher.on('add', triggerDebounced);
    watcher.on('change', triggerDebounced);
    watcher.on('unlink', triggerDebounced);
    watcher.on('error', () => {
      // Ignore transient filesystem watch errors
    });

    this.watchers.set(prefix.appId, watcher);
  }

  private async runScheduledSync(): Promise<void> {
    const cfg = this.configStore.getConfig();
    if (cfg.selectedAppIds.length === 0) return;

    try {
      const prefixes = await this.scanPrefixesFn();
      const selected = prefixes.filter((p) => cfg.selectedAppIds.includes(p.appId));
      if (selected.length === 0) return;

      const act = await this.configStore.addActivity({
        type: 'watch',
        status: 'info',
        message: `Scheduled sync checking ${selected.length} selected prefix(es)`,
      });
      this.eventBus.emitActivity(act);

      for (const prefix of selected) {
        await this.syncEngine.enqueueBackup(prefix, { trigger: 'schedule' });
      }
    } catch {
      // Ignore scheduled run errors
    }
  }

  async stopWatchers(): Promise<void> {
    for (const timer of this.debounceTimers.values()) {
      clearTimeout(timer);
    }
    this.debounceTimers.clear();

    const closers = Array.from(this.watchers.values()).map((w) => w.close().catch(() => {}));
    this.watchers.clear();
    await Promise.all(closers);
  }

  stopScheduler(): void {
    if (this.scheduleTimer) {
      clearInterval(this.scheduleTimer);
      this.scheduleTimer = null;
    }
  }

  async shutdown(): Promise<void> {
    await this.stopWatchers();
    this.stopScheduler();
  }
}
