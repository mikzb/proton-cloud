import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createProtonCloudApp, type ProtonCloudInstance } from '../server/app.js';
import {
  createExportPackageStream,
  importPackageFile,
  inspectPackageFile,
} from '../server/storage/packageService.js';

const tempDirs: string[] = [];
const instances: ProtonCloudInstance[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (instances.length > 0) {
    await instances.pop()!.shutdown();
  }
  while (tempDirs.length > 0) {
    await fsp.rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => {});
  }
});

describe('Portable .pcloud.tar Package Export & Import', () => {
  it('exports verified package from Hub A, inspects and imports into Hub B with conflict policies', async () => {
    const work = await makeTempDir('pcloud-pkg-');
    const hubAData = path.join(work, 'hub-a');
    const hubBData = path.join(work, 'hub-b');
    const steamRoot = path.join(work, 'steam');

    // Create two prefixes
    for (const [appId, name, content] of [
      ['374320', 'DARK SOULS III', 'DS3_SAVE_DATA'],
      ['3111111111', 'Chrono Modded', 'CHRONO_SAVE_DATA'],
    ]) {
      const saveFile = path.join(
        steamRoot,
        'steamapps',
        'compatdata',
        appId,
        'pfx',
        'drive_c',
        'save.dat'
      );
      await fsp.mkdir(path.dirname(saveFile), { recursive: true });
      await fsp.writeFile(saveFile, content);
      if (Number(appId) < 0x80000000) {
        await fsp.writeFile(
          path.join(steamRoot, 'steamapps', `appmanifest_${appId}.acf`),
          `"AppState" { "appid" "${appId}" "name" "${name}" }`
        );
      }
    }

    const hubA = await createProtonCloudApp({
      dataDir: hubAData,
      disableMdns: true,
      disableDefaultSteamRoots: true,
      extraSteamRoots: [steamRoot],
    });
    instances.push(hubA);
    await hubA.configStore.updateConfig({
      deviceName: 'Hub-Alpha',
      enableOnlineCloudCheck: false,
    });

    const scanA = await (await import('../server/steam/steamDetector.js')).scanLocalPrefixes({
      config: hubA.configStore.getConfig(),
      cloudDetector: hubA.cloudDetector,
      extraSteamRoots: [steamRoot],
      disableDefaultSteamRoots: true,
    });

    for (const p of scanA.prefixes) {
      const res = await hubA.syncEngine.enqueueBackup(p);
      expect(res.status).toBe('backed-up');
    }

    // Export package from Hub A
    const pkgPath = path.join(work, 'transfer.pcloud.tar');
    const { stream, manifest, cleanup } = await createExportPackageStream(hubA.hubStore, {
      scope: 'all',
      hubId: hubA.configStore.getConfig().deviceId,
      hubName: 'Hub-Alpha',
    });
    await pipeline(stream, fs.createWriteStream(pkgPath));
    await cleanup();

    expect(manifest.totalGames).toBe(2);
    expect(manifest.totalSnapshots).toBe(2);

    // Spin up clean Hub B
    const hubB = await createProtonCloudApp({
      dataDir: hubBData,
      disableMdns: true,
      disableDefaultSteamRoots: true,
    });
    instances.push(hubB);

    // Inspect on Hub B -> 2 new, 0 existing
    const preview1 = await inspectPackageFile(pkgPath, hubB.hubStore);
    expect(preview1.totalNewSnapshots).toBe(2);
    expect(preview1.totalExistingSnapshots).toBe(0);

    // Import into Hub B
    const imp1 = await importPackageFile(pkgPath, hubB.hubStore, 'skip-existing', 5);
    expect(imp1.importedCount).toBe(2);
    expect(imp1.failedCount).toBe(0);

    // Inspect again -> 0 new, 2 existing
    const preview2 = await inspectPackageFile(pkgPath, hubB.hubStore);
    expect(preview2.totalNewSnapshots).toBe(0);
    expect(preview2.totalExistingSnapshots).toBe(2);

    // Re-import with skip-existing -> 2 skipped
    const imp2 = await importPackageFile(pkgPath, hubB.hubStore, 'skip-existing', 5);
    expect(imp2.skippedCount).toBe(2);
    expect(imp2.importedCount).toBe(0);

    // Re-import with overwrite -> 2 overwritten
    const imp3 = await importPackageFile(pkgPath, hubB.hubStore, 'overwrite', 5);
    expect(imp3.overwrittenCount).toBe(2);

    // Verify Hub B can restore a prefix directly from imported snapshot!
    const restoreTarget = path.join(work, 'restored-on-b', '374320');
    await hubB.syncEngine.restoreSnapshot({
      appId: '374320',
      targetPrefixPath: restoreTarget,
    });
    const restoredSave = await fsp.readFile(
      path.join(restoreTarget, 'pfx', 'drive_c', 'save.dat'),
      'utf8'
    );
    expect(restoredSave).toBe('DS3_SAVE_DATA');
  });
});
