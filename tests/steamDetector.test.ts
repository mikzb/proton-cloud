import { describe, it, expect, afterEach } from 'vitest';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createDefaultConfig } from '../server/config/configStore.js';
import { CloudSyncDetector } from '../server/steam/cloudSyncDetector.js';
import { scanLocalPrefixes } from '../server/steam/steamDetector.js';
import { computeShortcutAppId, serializeShortcutsVdf } from '../server/steam/binaryVdfParser.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

describe('Steam Detector & Offline Cloud Classifier', () => {
  it('auto-detects Steam, Non-Steam, Runtime, and Manual prefixes with accurate Cloud Sync badges', async () => {
    const root = await makeTempDir('pcloud-steam-');
    const steamRoot = path.join(root, 'Steam');
    const secondLib = path.join(root, 'SDCardLib');
    const manualFolder = path.join(root, 'ManualPrefixes');
    const dataDir = path.join(root, 'appdata');

    // Primary Steam library + libraryfolders.vdf pointing to secondLib
    await fsp.mkdir(path.join(steamRoot, 'steamapps', 'compatdata', '367520', 'pfx', 'drive_c'), {
      recursive: true,
    });
    await fsp.mkdir(path.join(steamRoot, 'steamapps', 'compatdata', '1493710', 'pfx'), {
      recursive: true,
    });
    await fsp.mkdir(path.join(secondLib, 'steamapps', 'compatdata', '374320', 'pfx', 'drive_c'), {
      recursive: true,
    });

    await fsp.writeFile(
      path.join(steamRoot, 'steamapps', 'libraryfolders.vdf'),
      `"libraryfolders"
{
  "0" { "path" "${steamRoot.replace(/\\/g, '\\\\')}" }
  "1" { "path" "${secondLib.replace(/\\/g, '\\\\')}" }
}
`
    );

    // Manifests
    await fsp.writeFile(
      path.join(steamRoot, 'steamapps', 'appmanifest_367520.acf'),
      `"AppState" { "appid" "367520" "name" "Hollow Knight" }`
    );
    await fsp.writeFile(
      path.join(secondLib, 'steamapps', 'appmanifest_374320.acf'),
      `"AppState" { "appid" "374320" "name" "DARK SOULS III" }`
    );

    // remotecache.vdf for Hollow Knight (proves Steam Cloud offline)
    await fsp.mkdir(path.join(steamRoot, 'userdata', '999', '367520'), { recursive: true });
    await fsp.writeFile(
      path.join(steamRoot, 'userdata', '999', '367520', 'remotecache.vdf'),
      `"367520" { "ChangeNumber" "5" "save.dat" { "root" "0" } }`
    );

    // Non-Steam shortcut in Binary VDF
    const exe = '"/games/modded/game.exe"';
    const name = 'Modded RPG';
    const nonSteamId = computeShortcutAppId(exe, name);
    await fsp.mkdir(path.join(steamRoot, 'userdata', '999', 'config'), { recursive: true });
    await fsp.writeFile(
      path.join(steamRoot, 'userdata', '999', 'config', 'shortcuts.vdf'),
      serializeShortcutsVdf([{ appName: name, exe }])
    );
    await fsp.mkdir(
      path.join(steamRoot, 'steamapps', 'compatdata', nonSteamId, 'pfx', 'drive_c'),
      { recursive: true }
    );
    await fsp.writeFile(
      path.join(steamRoot, 'steamapps', 'compatdata', nonSteamId, 'pfx', 'drive_c', 'save.bin'),
      'non-steam-save-data'
    );

    // Manual custom prefix folder
    await fsp.mkdir(path.join(manualFolder, 'custom-wine-rpg', 'pfx', 'drive_c'), {
      recursive: true,
    });
    await fsp.writeFile(
      path.join(manualFolder, 'custom-wine-rpg', 'pfx', 'drive_c', 'slot1.sav'),
      'manual-save'
    );

    const config = createDefaultConfig(dataDir);
    config.enableOnlineCloudCheck = false;
    config.customFolders = [manualFolder];

    const cloudDetector = new CloudSyncDetector(path.join(dataDir, 'cloud-cache.json'));
    const scan = await scanLocalPrefixes({
      config,
      cloudDetector,
      extraSteamRoots: [steamRoot],
      disableDefaultSteamRoots: true,
    });

    expect(scan.libraries.length).toBe(3);

    const byId = new Map(scan.prefixes.map((p) => [p.appId, p]));
    expect(byId.get('367520')?.source).toBe('steam');
    expect(byId.get('367520')?.cloudSync).toBe('supported');

    expect(byId.get('374320')?.source).toBe('steam');
    expect(byId.get('374320')?.cloudSync).toBe('unknown'); // offline mode

    expect(byId.get(nonSteamId)?.source).toBe('non-steam');
    expect(byId.get(nonSteamId)?.name).toBe('Modded RPG');
    expect(byId.get(nonSteamId)?.cloudSync).toBe('unsupported');

    expect(byId.get('1493710')?.source).toBe('runtime');

    expect(byId.get('custom-wine-rpg')?.source).toBe('manual');
    expect(byId.get('custom-wine-rpg')?.cloudSync).toBe('unsupported');
  });
});
