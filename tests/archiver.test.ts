import { describe, it, expect, afterEach } from 'vitest';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  inspectPrefixStats,
  packPrefixToTarGz,
  unpackTarGzToPrefix,
} from '../server/storage/archiver.js';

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

describe('Cross-Platform Full Prefix Archiver', () => {
  it('preserves Unix symlinks (including dosdevices/z: -> /) without traversing root, excludes pfx.lock, and restores with safety backup', async () => {
    const workDir = await makeTempDir('pcloud-archiver-');
    const srcPrefix = path.join(workDir, 'compatdata', '99999');
    const dosDevices = path.join(srcPrefix, 'pfx', 'dosdevices');
    const saveDir = path.join(srcPrefix, 'pfx', 'drive_c', 'users', 'steamuser', 'Saves');

    await fsp.mkdir(dosDevices, { recursive: true });
    await fsp.mkdir(saveDir, { recursive: true });
    await fsp.writeFile(path.join(srcPrefix, 'version'), '9.0-202\n');
    await fsp.writeFile(path.join(srcPrefix, 'pfx.lock'), '');
    await fsp.writeFile(path.join(saveDir, 'slot1.sav'), 'ORIGINAL_SAVE_V1');

    if (process.platform !== 'win32') {
      await fsp.symlink('../drive_c', path.join(dosDevices, 'c:'));
      await fsp.symlink('/', path.join(dosDevices, 'z:'));
    }

    const stats1 = await inspectPrefixStats(srcPrefix);
    expect(stats1.fileCount).toBeGreaterThanOrEqual(2);
    expect(stats1.contentFingerprint).toMatch(/^[a-f0-9]{64}$/);

    // Pack full prefix
    const archivePath = path.join(workDir, 'snapshot.tar.gz');
    const packed = await packPrefixToTarGz(srcPrefix, archivePath);
    expect(packed.archiveSizeBytes).toBeGreaterThan(0);
    expect(packed.sha256).toMatch(/^[a-f0-9]{64}$/);

    // Mutate local save to simulate newer/corrupted state
    await fsp.writeFile(path.join(saveDir, 'slot1.sav'), 'CORRUPTED_SAVE_V2');
    const stats2 = await inspectPrefixStats(srcPrefix);
    expect(stats2.contentFingerprint).not.toBe(stats1.contentFingerprint);

    // Reject tampered SHA-256
    await expect(
      unpackTarGzToPrefix(archivePath, srcPrefix, { expectedSha256: '0'.repeat(64) })
    ).rejects.toThrow(/integrity check failed/i);

    // Restore cleanly with safety backup
    const restored = await unpackTarGzToPrefix(archivePath, srcPrefix, {
      expectedSha256: packed.sha256,
      createSafetyBackup: true,
    });

    expect(restored.safetyBackupPath).toBeTruthy();
    const restoredContent = await fsp.readFile(path.join(saveDir, 'slot1.sav'), 'utf8');
    expect(restoredContent).toBe('ORIGINAL_SAVE_V1');

    // Verify safety backup preserved the pre-restore file
    const safetyContent = await fsp.readFile(
      path.join(restored.safetyBackupPath!, 'pfx', 'drive_c', 'users', 'steamuser', 'Saves', 'slot1.sav'),
      'utf8'
    );
    expect(safetyContent).toBe('CORRUPTED_SAVE_V2');

    // Verify pfx.lock was NOT packed
    await expect(fsp.lstat(path.join(srcPrefix, 'pfx.lock'))).rejects.toThrow();

    // Verify symlinks restored verbatim
    if (process.platform !== 'win32') {
      expect(await fsp.readlink(path.join(dosDevices, 'c:'))).toBe('../drive_c');
      expect(await fsp.readlink(path.join(dosDevices, 'z:'))).toBe('/');
    }
  });
});
