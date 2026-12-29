export type OperatingMode = 'combined' | 'hub' | 'agent';

export type GameSource = 'steam' | 'non-steam' | 'manual' | 'runtime';

export type CloudSyncStatus = 'supported' | 'unsupported' | 'unknown';

export type PrefixSyncState = 'never' | 'synced' | 'modified' | 'syncing' | 'error';

export type ImportConflictPolicy = 'skip-existing' | 'merge-new' | 'overwrite';

export interface SteamLibraryInfo {
  path: string;
  compatdataPath: string;
  source: 'auto' | 'manual';
  exists: boolean;
  prefixCount: number;
}

export interface DetectedPrefix {
  appId: string;
  name: string;
  source: GameSource;
  cloudSync: CloudSyncStatus;
  cloudSyncReason: string;
  prefixPath: string;
  libraryPath: string;
  sizeBytes: number;
  fileCount: number;
  lastModified: string;
  contentFingerprint: string;
  headerImageUrl?: string;
  exePath?: string;
  selected: boolean;
  isLocked: boolean;
  syncState: PrefixSyncState;
  lastSyncedAt?: string;
  latestRemoteSnapshotId?: string;
  remoteSnapshotCount?: number;
}

export interface SnapshotRecord {
  snapshotId: string;
  appId: string;
  gameName: string;
  source: GameSource;
  cloudSync: CloudSyncStatus;
  headerImageUrl?: string;
  deviceId: string;
  deviceName: string;
  platform: string;
  createdAt: string;
  rawSizeBytes: number;
  archiveSizeBytes: number;
  fileCount: number;
  sha256: string;
  contentFingerprint: string;
  notes?: string;
}

export interface VaultGameSummary {
  appId: string;
  gameName: string;
  source: GameSource;
  cloudSync: CloudSyncStatus;
  headerImageUrl?: string;
  snapshotCount: number;
  latestSnapshot: SnapshotRecord;
  totalArchiveBytes: number;
  snapshots: SnapshotRecord[];
}

export interface VaultOverview {
  hubId: string;
  hubName: string;
  platform: string;
  totalGames: number;
  totalSnapshots: number;
  totalArchiveBytes: number;
  games: VaultGameSummary[];
}

export interface AppConfig {
  mode: OperatingMode;
  deviceId: string;
  deviceName: string;
  port: number;
  vaultDir: string;
  /** When mode === 'agent' or targeting a remote hub in 'combined' mode */
  useRemoteHub: boolean;
  remoteHubUrl: string;
  remoteHubToken: string;
  /** Token required by remote LAN peers connecting to THIS hub */
  hubAccessToken: string;
  requireLanToken: boolean;
  /** Manually added Steam roots or compatdata container folders */
  customFolders: string[];
  /** Explicit override for Steam root paths if desired */
  steamRootOverrides: string[];
  /** AppIDs selected by the user for backup / auto-watch */
  selectedAppIds: string[];
  /** Max snapshots to keep per game on this Hub */
  retentionCount: number;
  /** Watcher / scheduler */
  autoWatchEnabled: boolean;
  autoWatchDebounceSec: number;
  scheduleIntervalMin: number;
  /** Allow querying store.steampowered.com API for native Steam Cloud status */
  enableOnlineCloudCheck: boolean;
}

export interface DiscoveredHub {
  name: string;
  host: string;
  addresses: string[];
  port: number;
  url: string;
  hubId?: string;
  platform?: string;
}

export interface SyncJobEvent {
  jobId: string;
  type: 'backup' | 'restore' | 'export' | 'import' | 'scan' | 'watch';
  appId?: string;
  gameName?: string;
  phase: 'queued' | 'fingerprinting' | 'packing' | 'uploading' | 'downloading' | 'verifying' | 'extracting' | 'complete' | 'skipped' | 'error';
  percent: number;
  bytesProcessed?: number;
  totalBytes?: number;
  message: string;
  timestamp: string;
  status: 'running' | 'success' | 'skipped' | 'error';
}

export interface ActivityLogEntry {
  id: string;
  timestamp: string;
  type: 'backup' | 'restore' | 'export' | 'import' | 'scan' | 'watch' | 'system';
  status: 'info' | 'success' | 'warning' | 'error';
  appId?: string;
  gameName?: string;
  message: string;
  details?: string;
}

export interface PackageManifestEntry {
  appId: string;
  snapshotId: string;
  blobPath: string;
  record: SnapshotRecord;
}

export interface PackageManifest {
  format: 'proton-cloud-package';
  version: 1;
  exportedAt: string;
  sourceHubId: string;
  sourceHubName: string;
  sourcePlatform: string;
  totalGames: number;
  totalSnapshots: number;
  totalArchiveBytes: number;
  entries: PackageManifestEntry[];
}

export interface PackageInspectResult {
  manifest: PackageManifest;
  games: Array<{
    appId: string;
    gameName: string;
    source: GameSource;
    snapshotCount: number;
    existingCount: number;
    newCount: number;
    totalArchiveBytes: number;
  }>;
  totalNewSnapshots: number;
  totalExistingSnapshots: number;
}

export interface PackageImportResult {
  importedCount: number;
  skippedCount: number;
  overwrittenCount: number;
  failedCount: number;
  errors: string[];
}

export interface SystemStatus {
  version: string;
  mode: OperatingMode;
  deviceId: string;
  deviceName: string;
  platform: string;
  arch: string;
  port: number;
  lanUrls: string[];
  uptimeSec: number;
  hubTargetLabel: string;
  isRemoteHub: boolean;
  autoWatchActive: boolean;
  watchedPrefixCount: number;
  schedulerActive: boolean;
  scheduleIntervalMin: number;
  activeJobCount: number;
  vaultDir: string;
}

export interface PrefixScanResponse {
  libraries: SteamLibraryInfo[];
  prefixes: DetectedPrefix[];
  scannedAt: string;
}
