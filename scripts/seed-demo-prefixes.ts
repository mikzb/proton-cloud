import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serializeShortcutsVdf, computeShortcutAppId } from '../server/steam/binaryVdfParser.js';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const demoSteamDir = path.join(rootDir, '.demo-steam');

async function createMockPrefix(
  compatDir: string,
  appId: string,
  saveRelPath: string,
  saveContent: string,
  extraFiles?: Record<string, string>
) {
  const prefixDir = path.join(compatDir, appId);
  const pfxDir = path.join(prefixDir, 'pfx');
  const dosDevicesDir = path.join(pfxDir, 'dosdevices');
  const savePath = path.join(pfxDir, 'drive_c', saveRelPath);

  await fsp.mkdir(dosDevicesDir, { recursive: true });
  await fsp.mkdir(path.dirname(savePath), { recursive: true });

  await fsp.writeFile(path.join(prefixDir, 'version'), '9.0-202\n', 'utf8');
  await fsp.writeFile(
    path.join(pfxDir, 'user.reg'),
    'WINE REGISTRY Version 2\n[Software\\\\ProtonCloudDemo]\n"AppId"="' + appId + '"\n',
    'utf8'
  );
  await fsp.writeFile(savePath, saveContent, 'utf8');

  if (extraFiles) {
    for (const [rel, body] of Object.entries(extraFiles)) {
      const full = path.join(pfxDir, 'drive_c', rel);
      await fsp.mkdir(path.dirname(full), { recursive: true });
      await fsp.writeFile(full, body, 'utf8');
    }
  }

  // Create realistic Proton Unix symlinks (skipped only on Windows where colons aren't allowed)
  if (process.platform !== 'win32') {
    const cLink = path.join(dosDevicesDir, 'c:');
    const zLink = path.join(dosDevicesDir, 'z:');
    await fsp.rm(cLink, { force: true }).catch(() => {});
    await fsp.rm(zLink, { force: true }).catch(() => {});
    await fsp.symlink('../drive_c', cLink);
    await fsp.symlink('/', zLink);
  }
}

async function main() {
  await fsp.rm(demoSteamDir, { recursive: true, force: true });

  const steamappsDir = path.join(demoSteamDir, 'steamapps');
  const compatDir = path.join(steamappsDir, 'compatdata');
  const userConfigDir = path.join(demoSteamDir, 'userdata', '12345678', 'config');

  await fsp.mkdir(compatDir, { recursive: true });
  await fsp.mkdir(userConfigDir, { recursive: true });

  // 1. libraryfolders.vdf pointing to this demo Steam root
  const libraryFoldersVdf = `"libraryfolders"
{
  "0"
  {
    "path"    "${demoSteamDir.replace(/\\/g, '\\\\')}"
    "label"   "Demo Steam Library"
  }
}
`;
  await fsp.writeFile(path.join(steamappsDir, 'libraryfolders.vdf'), libraryFoldersVdf, 'utf8');

  // 2. Steam Game WITH native Steam Cloud (Darkest Dungeon / Hollow Knight - 367520)
  await fsp.writeFile(
    path.join(steamappsDir, 'appmanifest_367520.acf'),
    `"AppState"
{
  "appid" "367520"
  "name" "Hollow Knight"
  "installdir" "Hollow Knight"
}
`,
    'utf8'
  );
  // Local remotecache.vdf proves Steam Cloud is active offline
  const remoteCacheDir = path.join(demoSteamDir, 'userdata', '12345678', '367520');
  await fsp.mkdir(remoteCacheDir, { recursive: true });
  await fsp.writeFile(
    path.join(remoteCacheDir, 'remotecache.vdf'),
    `"367520"
{
  "ChangeNumber" "42"
  "user1.dat"
  {
    "root" "0"
    "size" "1024"
  }
}
`,
    'utf8'
  );
  await createMockPrefix(
    compatDir,
    '367520',
    'users/steamuser/AppData/LocalLow/Team Cherry/Hollow Knight/user1.dat',
    JSON.stringify({ geo: 2450, bench: 'Dirtmouth', completion: 88 }, null, 2)
  );

  // 3. Steam Game WITHOUT native Steam Cloud (Dark Souls III - 374320)
  await fsp.writeFile(
    path.join(steamappsDir, 'appmanifest_374320.acf'),
    `"AppState"
{
  "appid" "374320"
  "name" "DARK SOULS III"
  "installdir" "DARK SOULS III"
}
`,
    'utf8'
  );
  await createMockPrefix(
    compatDir,
    '374320',
    'users/steamuser/AppData/Roaming/DarkSoulsIII/0110000100000001/DS30000.sl2',
    'DARK_SOULS_III_SAVE_SLOT_1_SOUL_LEVEL_92_FIRELINK_SHRINE\n',
    {
      'users/steamuser/AppData/Roaming/DarkSoulsIII/GraphicsConfig.xml':
        '<config><resolution>1920x1080</resolution></config>\n',
    }
  );

  // 4. Non-Steam External Games via Binary shortcuts.vdf
  const nonSteamExe1 = '"/home/deck/Games/ChronoTriggerPC/chrono.exe"';
  const nonSteamName1 = 'Chrono Trigger (Modded Non-Steam)';
  const nonSteamId1 = computeShortcutAppId(nonSteamExe1, nonSteamName1);

  const nonSteamExe2 = '"/home/deck/Games/GOG/Diablo2/Diablo II.exe"';
  const nonSteamName2 = 'Diablo II (GOG Offline)';
  const nonSteamId2 = computeShortcutAppId(nonSteamExe2, nonSteamName2);

  const shortcutsBuf = serializeShortcutsVdf([
    {
      appName: nonSteamName1,
      exe: nonSteamExe1,
      startDir: '"/home/deck/Games/ChronoTriggerPC/"',
      tags: ['RPG', 'Non-Steam'],
    },
    {
      appName: nonSteamName2,
      exe: nonSteamExe2,
      startDir: '"/home/deck/Games/GOG/Diablo2/"',
      tags: ['ARPG', 'GOG'],
    },
  ]);
  await fsp.writeFile(path.join(userConfigDir, 'shortcuts.vdf'), shortcutsBuf);

  await createMockPrefix(
    compatDir,
    nonSteamId1,
    'users/steamuser/Documents/My Games/ChronoMod/save_01.json',
    JSON.stringify({ era: '12000 BC', party: ['Crono', 'Frog', 'Magus'], level: 47 }, null, 2)
  );

  await createMockPrefix(
    compatDir,
    nonSteamId2,
    'users/steamuser/Saved Games/Diablo II/Paladin.d2s',
    'D2S_CHARACTER_SAVE_ACT_IV_HELL_DIFFICULTY\n'
  );

  // 5. Proton Runtime prefix (should be classified as 'runtime' and hidden by default)
  await createMockPrefix(
    compatDir,
    '1493710',
    'users/steamuser/runtime_marker.txt',
    'Proton Experimental runtime prefix\n'
  );

  console.log('Created demo Steam library with realistic Proton prefixes at:');
  console.log(`  ${demoSteamDir}`);
  console.log('');
  console.log('Included prefixes:');
  console.log(`  - Hollow Knight (367520) — Steam Game WITH native Steam Cloud`);
  console.log(`  - DARK SOULS III (374320) — Steam Game WITHOUT native Steam Cloud`);
  console.log(`  - ${nonSteamName1} (${nonSteamId1}) — Non-Steam shortcut`);
  console.log(`  - ${nonSteamName2} (${nonSteamId2}) — Non-Steam shortcut`);
  console.log(`  - Proton Experimental (1493710) — Runtime (hidden by default)`);
  console.log('');
  console.log('Add this folder in ProtonCloud -> My Prefixes -> "Add Folder" to test!');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
