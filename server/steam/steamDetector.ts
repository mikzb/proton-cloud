import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import type {
  AppConfig,
  DetectedPrefix,
  GameSource,
  PrefixScanResponse,
  SteamLibraryInfo,
  VaultOverview,
} from '../../shared/types.js';
import { extractLibraryPaths, parseAppManifest } from './vdfParser.js';
import { parseShortcutsVdf, type SteamShortcut } from './binaryVdfParser.js';
import { CloudSyncDetector } from './cloudSyncDetector.js';
import { inspectPrefixStats } from '../storage/archiver.js';
import { expandHomeDir, pathExists } from '../utils/fsAtomic.js';

const KNOWN_RUNTIME_APP_IDS = new Set([
  '0',
  '228980',  // Steamworks Common Redistributables
  '858280',  // Proton 3.7
  '961940',  // Proton 3.16
  '1054830', // Proton 4.2
  '1070560', // Steam Linux Runtime - Soldier
  '1113280', // Proton 4.11
  '1245040', // Proton 5.0
  '1391110', // Steam Linux Runtime - Soldier (variant)
  '1420170', // Proton 5.13
  '1493710', // Proton Experimental
  '1580130', // Proton 6.3
  '1628350', // Steam Linux Runtime 3.0 (sniper)
  '1887720', // Proton 7.0
  '2180100', // Proton Hotfix
  '2348590', // Proton 8.0
  '2805730', // Proton 9.0
  '3658110', // Proton 10.0
]);

const RUNTIME_NAME_PATTERN = /^(Proton\b|Steam Linux Runtime|Steamworks Common Redistributables)/i;

export function getDefaultSteamCandidateRoots(): string[] {
  const home = os.homedir();
  const candidates: string[] = [];

  if (process.platform === 'linux') {
    candidates.push(
      path.join(home, '.local', 'share', 'Steam'),
      path.join(home, '.steam', 'steam'),
      path.join(home, '.steam', 'root'),
      path.join(home, '.var', 'app', 'com.valvesoftware.Steam', '.local', 'share', 'Steam'),
      path.join(home, 'snap', 'steam', 'common', '.local', 'share', 'Steam')
    );
  } else if (process.platform === 'darwin') {
    candidates.push(
      path.join(home, 'Library', 'Application Support', 'Steam')
    );
  } else if (process.platform === 'win32') {
    const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const pf = process.env['ProgramFiles'] || 'C:\\Program Files';
    candidates.push(
      path.join(pf86, 'Steam'),
      path.join(pf, 'Steam')
    );
  }

  return candidates;
}

async function resolveRealPathSafe(p: string): Promise<string> {
  try {
    return await fs.realpath(p);
  } catch {
    return path.resolve(p);
  }
}

async function readAppManifestsInLibrary(libraryPath: string): Promise<Map<string, { name: string }>> {
  const map = new Map<string, { name: string }>();
  const steamappsDir = path.join(libraryPath, 'steamapps');
  let entries;
  try {
    entries = await fs.readdir(steamappsDir, { withFileTypes: true });
  } catch {
    return map;
  }

  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (!/^appmanifest_\d+\.acf$/i.test(entry.name)) continue;
    try {
      const content = await fs.readFile(path.join(steamappsDir, entry.name), 'utf8');
      const parsed = parseAppManifest(content);
      if (parsed) {
        map.set(parsed.appId, { name: parsed.name });
      }
    } catch {
      // Ignore unreadable manifest
    }
  }
  return map;
}

async function readAllShortcuts(steamRoots: string[]): Promise<Map<string, SteamShortcut>> {
  const map = new Map<string, SteamShortcut>();
  for (const root of steamRoots) {
    const userdataDir = path.join(root, 'userdata');
    let users;
    try {
      users = await fs.readdir(userdataDir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const user of users) {
      if (!user.isDirectory() || !/^\d+$/.test(user.name)) continue;
      const shortcutsPath = path.join(userdataDir, user.name, 'config', 'shortcuts.vdf');
      try {
        const buf = await fs.readFile(shortcutsPath);
        const shortcuts = parseShortcutsVdf(buf);
        for (const sc of shortcuts) {
          map.set(sc.appId, sc);
        }
      } catch {
        // No shortcuts.vdf for this user
      }
    }
  }
  return map;
}

async function isValidPrefixDir(dirPath: string): Promise<boolean> {
  if (await pathExists(path.join(dirPath, 'pfx'))) return true;
  if (await pathExists(path.join(dirPath, 'drive_c'))) return true;
  if (await pathExists(path.join(dirPath, 'version'))) return true;
  return false;
}

export async function scanLocalPrefixes(options: {
  config: AppConfig;
  cloudDetector: CloudSyncDetector;
  vaultOverview?: VaultOverview | null;
  forceCloudRefresh?: boolean;
  extraSteamRoots?: string[];
  disableDefaultSteamRoots?: boolean;
}): Promise<PrefixScanResponse> {
  const { config, cloudDetector, vaultOverview, forceCloudRefresh } = options;

  const rawSteamRoots = [
    ...(options.extraSteamRoots ?? []),
    ...config.steamRootOverrides.map(expandHomeDir),
    ...(options.disableDefaultSteamRoots ? [] : getDefaultSteamCandidateRoots()),
  ];

  // Also treat customFolders that look like a full Steam root (have steamapps/ or userdata/) as Steam roots
  const resolvedSteamRoots: string[] = [];
  const seenSteamRoots = new Set<string>();

  async function addSteamRootIfExists(candidate: string): Promise<void> {
    if (!(await pathExists(candidate))) return;
    const real = await resolveRealPathSafe(candidate);
    if (seenSteamRoots.has(real)) return;
    seenSteamRoots.add(real);
    resolvedSteamRoots.push(real);
  }

  for (const root of rawSteamRoots) {
    await addSteamRootIfExists(root);
  }

  const customExpanded = config.customFolders
    .map((f) => f.trim())
    .filter(Boolean)
    .map(expandHomeDir);

  for (const folder of customExpanded) {
    if (
      (await pathExists(path.join(folder, 'steamapps'))) ||
      (await pathExists(path.join(folder, 'userdata')))
    ) {
      await addSteamRootIfExists(folder);
    }
  }

  // Discover all Steam libraries via libraryfolders.vdf + Steam roots themselves
  const libraries: SteamLibraryInfo[] = [];
  const seenCompatPaths = new Set<string>();

  async function registerLibrary(
    libPath: string,
    compatPath: string,
    source: 'auto' | 'manual'
  ): Promise<void> {
    const resolvedCompat = await resolveRealPathSafe(compatPath);
    if (seenCompatPaths.has(resolvedCompat)) return;
    seenCompatPaths.add(resolvedCompat);
    const exists = await pathExists(compatPath);
    libraries.push({
      path: libPath,
      compatdataPath: compatPath,
      source,
      exists,
      prefixCount: 0,
    });
  }

  for (const steamRoot of resolvedSteamRoots) {
    // Register root's own steamapps/compatdata
    const ownCompat = path.join(steamRoot, 'steamapps', 'compatdata');
    if (await pathExists(ownCompat)) {
      const isCustom = customExpanded.some(
        (f) => path.resolve(f) === path.resolve(steamRoot)
      );
      await registerLibrary(steamRoot, ownCompat, isCustom ? 'manual' : 'auto');
    }

    // Parse libraryfolders.vdf
    const vdfCandidates = [
      path.join(steamRoot, 'steamapps', 'libraryfolders.vdf'),
      path.join(steamRoot, 'config', 'libraryfolders.vdf'),
    ];
    for (const vdfPath of vdfCandidates) {
      try {
        const content = await fs.readFile(vdfPath, 'utf8');
        const libPaths = extractLibraryPaths(content);
        for (const lp of libPaths) {
          const compat = path.join(lp, 'steamapps', 'compatdata');
          await registerLibrary(lp, compat, 'auto');
        }
      } catch {
        // File not present
      }
    }
  }

  // Register manual container folders (that weren't already registered via steamapps/compatdata)
  for (const folder of customExpanded) {
    const resolved = path.resolve(folder);
    if (await pathExists(path.join(resolved, 'steamapps', 'compatdata'))) {
      await registerLibrary(resolved, path.join(resolved, 'steamapps', 'compatdata'), 'manual');
    } else {
      await registerLibrary(resolved, resolved, 'manual');
    }
  }

  // Gather metadata across all discovered Steam roots & libraries
  const allManifests = new Map<string, { name: string }>();
  for (const lib of libraries) {
    const m = await readAppManifestsInLibrary(lib.path);
    for (const [k, v] of m.entries()) {
      allManifests.set(k, v);
    }
  }

  const allShortcuts = await readAllShortcuts(resolvedSteamRoots);
  const localRemoteCacheApps = await cloudDetector.findLocalRemoteCacheAppIds(resolvedSteamRoots);
  const selectedSet = new Set(config.selectedAppIds);

  const remoteByAppId = new Map(
    (vaultOverview?.games ?? []).map((g) => [g.appId, g])
  );

  const prefixes: DetectedPrefix[] = [];
  const seenAppIds = new Set<string>();

  for (const lib of libraries) {
    if (!lib.exists) continue;

    // Check if the manual folder ITSELF is a single prefix directory
    if (lib.source === 'manual' && (await isValidPrefixDir(lib.compatdataPath))) {
      const appId = path.basename(lib.compatdataPath);
      if (!seenAppIds.has(appId)) {
        seenAppIds.add(appId);
        lib.prefixCount++;
        const prefix = await buildDetectedPrefix({
          appId,
          prefixPath: lib.compatdataPath,
          libraryPath: lib.path,
          isManualLibrary: true,
          allManifests,
          allShortcuts,
          localRemoteCacheApps,
          selectedSet,
          remoteByAppId,
          cloudDetector,
          enableOnlineCloudCheck: config.enableOnlineCloudCheck,
          forceCloudRefresh,
        });
        prefixes.push(prefix);
      }
      continue;
    }

    let entries;
    try {
      entries = await fs.readdir(lib.compatdataPath, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      // Ignore hidden directories, staging dirs, and pre-restore backups
      if (
        entry.name.startsWith('.') ||
        entry.name.includes('.pre-restore-') ||
        entry.name.includes('.staging-')
      ) {
        continue;
      }

      const prefixPath = path.join(lib.compatdataPath, entry.name);
      const isNumeric = /^\d+$/.test(entry.name);
      const validStructure = await isValidPrefixDir(prefixPath);

      if (!isNumeric && !validStructure) {
        continue;
      }

      const appId = entry.name;
      if (seenAppIds.has(appId)) continue;
      seenAppIds.add(appId);
      lib.prefixCount++;

      const prefix = await buildDetectedPrefix({
        appId,
        prefixPath,
        libraryPath: lib.path,
        isManualLibrary: lib.source === 'manual',
        allManifests,
        allShortcuts,
        localRemoteCacheApps,
        selectedSet,
        remoteByAppId,
        cloudDetector,
        enableOnlineCloudCheck: config.enableOnlineCloudCheck,
        forceCloudRefresh,
      });
      prefixes.push(prefix);
    }
  }

  // Sort: Non-Steam & No-Cloud first, then alphabetically by name
  prefixes.sort((a, b) => {
    if (a.source === 'runtime' && b.source !== 'runtime') return 1;
    if (b.source === 'runtime' && a.source !== 'runtime') return -1;
    if (a.selected !== b.selected) return a.selected ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  return {
    libraries,
    prefixes,
    scannedAt: new Date().toISOString(),
  };
}

async function buildDetectedPrefix(args: {
  appId: string;
  prefixPath: string;
  libraryPath: string;
  isManualLibrary: boolean;
  allManifests: Map<string, { name: string }>;
  allShortcuts: Map<string, SteamShortcut>;
  localRemoteCacheApps: Set<string>;
  selectedSet: Set<string>;
  remoteByAppId: Map<string, VaultOverview['games'][number]>;
  cloudDetector: CloudSyncDetector;
  enableOnlineCloudCheck: boolean;
  forceCloudRefresh?: boolean;
}): Promise<DetectedPrefix> {
  const {
    appId,
    prefixPath,
    libraryPath,
    isManualLibrary,
    allManifests,
    allShortcuts,
    localRemoteCacheApps,
    selectedSet,
    remoteByAppId,
    cloudDetector,
    enableOnlineCloudCheck,
    forceCloudRefresh,
  } = args;

  const manifest = allManifests.get(appId);
  const shortcut = allShortcuts.get(appId);
  const numericId = /^\d+$/.test(appId) ? Number(appId) : NaN;

  let source: GameSource;
  let name: string;
  let exePath: string | undefined;

  if (KNOWN_RUNTIME_APP_IDS.has(appId) || (manifest && RUNTIME_NAME_PATTERN.test(manifest.name))) {
    source = 'runtime';
    name = manifest?.name ?? `Steam Runtime / Proton (${appId})`;
  } else if (shortcut) {
    source = 'non-steam';
    name = shortcut.appName;
    exePath = shortcut.exe;
  } else if (Number.isFinite(numericId) && numericId >= 0x80000000) {
    source = 'non-steam';
    name = `Non-Steam Game (${appId})`;
  } else if (manifest) {
    source = 'steam';
    name = manifest.name;
  } else if (isManualLibrary && !/^\d+$/.test(appId)) {
    source = 'manual';
    name = appId;
  } else if (/^\d+$/.test(appId)) {
    source = 'steam';
    name = `Steam App ${appId}`;
  } else {
    source = 'manual';
    name = appId;
  }

  const [stats, cloudInfo] = await Promise.all([
    inspectPrefixStats(prefixPath),
    cloudDetector.resolve({
      appId,
      source,
      localRemoteCacheApps,
      enableOnlineLookup: enableOnlineCloudCheck,
      forceRefresh: forceCloudRefresh,
    }),
  ]);

  if (cloudInfo.name && (name.startsWith('Steam App ') || name === appId)) {
    name = cloudInfo.name;
    if (RUNTIME_NAME_PATTERN.test(name)) {
      source = 'runtime';
    }
  }

  const remoteGame = remoteByAppId.get(appId);
  let syncState: DetectedPrefix['syncState'] = 'never';
  let lastSyncedAt: string | undefined;
  let latestRemoteSnapshotId: string | undefined;
  let remoteSnapshotCount: number | undefined;

  if (remoteGame && remoteGame.latestSnapshot) {
    lastSyncedAt = remoteGame.latestSnapshot.createdAt;
    latestRemoteSnapshotId = remoteGame.latestSnapshot.snapshotId;
    remoteSnapshotCount = remoteGame.snapshotCount;
    syncState =
      remoteGame.latestSnapshot.contentFingerprint === stats.contentFingerprint
        ? 'synced'
        : 'modified';
  }

  return {
    appId,
    name,
    source,
    cloudSync: cloudInfo.cloudSync,
    cloudSyncReason: cloudInfo.reason,
    prefixPath,
    libraryPath,
    sizeBytes: stats.sizeBytes,
    fileCount: stats.fileCount,
    lastModified: stats.lastModified,
    contentFingerprint: stats.contentFingerprint,
    headerImageUrl: cloudInfo.headerImageUrl,
    exePath,
    selected: selectedSet.has(appId),
    isLocked: stats.isLocked,
    syncState,
    lastSyncedAt,
    latestRemoteSnapshotId,
    remoteSnapshotCount,
  };
}
