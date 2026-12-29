import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import * as tar from 'tar';
import { ensureDir, pathExists } from '../utils/fsAtomic.js';

export interface PrefixStats {
  sizeBytes: number;
  fileCount: number;
  lastModified: string;
  contentFingerprint: string;
  isLocked: boolean;
}

export interface PackResult {
  archivePath: string;
  archiveSizeBytes: number;
  sha256: string;
}

export interface UnpackResult {
  restoredPath: string;
  safetyBackupPath?: string;
  warnings: string[];
}

const IGNORED_BASENAMES = new Set(['pfx.lock', '.DS_Store', 'Thumbs.db']);

/**
 * Walks a Proton prefix directory safely without following symlinks (fs.lstat),
 * computing total raw size, file count, newest mtime, active-lock indicator,
 * and a fast deterministic content fingerprint.
 */
export async function inspectPrefixStats(prefixDir: string): Promise<PrefixStats> {
  let sizeBytes = 0;
  let fileCount = 0;
  let maxMtimeMs = 0;
  let isLocked = false;
  const fingerprintParts: string[] = [];

  async function walk(currentDir: string, relBase: string): Promise<void> {
    let entries;
    try {
      entries = await fsp.readdir(currentDir, { withFileTypes: true });
    } catch {
      return;
    }

    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      const relPath = relBase ? `${relBase}/${entry.name}` : entry.name;

      let stat;
      try {
        stat = await fsp.lstat(fullPath);
      } catch {
        continue;
      }

      if (entry.name === 'pfx.lock') {
        // Consider locked if modified within the last 2 minutes
        if (Date.now() - stat.mtimeMs < 2 * 60 * 1000) {
          isLocked = true;
        }
        continue;
      }

      if (IGNORED_BASENAMES.has(entry.name)) {
        continue;
      }

      if (stat.isSocket() || stat.isFIFO() || stat.isCharacterDevice() || stat.isBlockDevice()) {
        if (stat.isSocket()) isLocked = true;
        continue;
      }

      if (stat.isSymbolicLink()) {
        fileCount++;
        let linkTarget = '';
        try {
          linkTarget = await fsp.readlink(fullPath);
        } catch {
          linkTarget = '?';
        }
        fingerprintParts.push(`L|${relPath}|${linkTarget}`);
        continue;
      }

      if (stat.isDirectory()) {
        fingerprintParts.push(`D|${relPath}`);
        await walk(fullPath, relPath);
        continue;
      }

      if (stat.isFile()) {
        fileCount++;
        sizeBytes += stat.size;
        if (stat.mtimeMs > maxMtimeMs) {
          maxMtimeMs = stat.mtimeMs;
        }
        fingerprintParts.push(`F|${relPath}|${stat.size}|${Math.floor(stat.mtimeMs)}`);
      }
    }
  }

  await walk(prefixDir, '');

  const hash = crypto.createHash('sha256');
  for (const part of fingerprintParts) {
    hash.update(part);
    hash.update('\n');
  }

  if (maxMtimeMs === 0) {
    try {
      const rootStat = await fsp.lstat(prefixDir);
      maxMtimeMs = rootStat.mtimeMs;
    } catch {
      maxMtimeMs = Date.now();
    }
  }

  return {
    sizeBytes,
    fileCount,
    lastModified: new Date(maxMtimeMs).toISOString(),
    contentFingerprint: hash.digest('hex'),
    isLocked,
  };
}

export async function computeFileSha256(filePath: string): Promise<string> {
  const hash = crypto.createHash('sha256');
  await pipeline(fs.createReadStream(filePath), hash);
  return hash.digest('hex');
}

/**
 * Packs a full compatdata/<appId> directory into a POSIX PAX .tar.gz archive,
 * preserving symlinks verbatim (follow: false) and excluding transient locks/sockets.
 */
export async function packPrefixToTarGz(
  prefixDir: string,
  destTarGzPath: string,
  onProgress?: (bytesWritten: number) => void
): Promise<PackResult> {
  await ensureDir(path.dirname(destTarGzPath));
  const tmpPath = `${destTarGzPath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;

  const hash = crypto.createHash('sha256');
  let archiveSizeBytes = 0;
  let lastProgressEmit = 0;

  const meter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      hash.update(chunk);
      archiveSizeBytes += chunk.length;
      const now = Date.now();
      if (onProgress && now - lastProgressEmit >= 120) {
        lastProgressEmit = now;
        onProgress(archiveSizeBytes);
      }
      callback(null, chunk);
    },
  });

  const tarStream = tar.c(
    {
      gzip: { level: 6 },
      cwd: prefixDir,
      follow: false,
      portable: false,
      noDirRecurse: false,
      filter: (entryPath, stat) => {
        const base = path.basename(entryPath);
        if (IGNORED_BASENAMES.has(base)) return false;
        if (stat && typeof stat === 'object' && 'isSocket' in stat) {
          const s = stat as fs.Stats;
          if (s.isSocket() || s.isFIFO() || s.isCharacterDevice() || s.isBlockDevice()) {
            return false;
          }
        }
        return true;
      },
    },
    ['.']
  );

  try {
    await pipeline(
      tarStream as unknown as NodeJS.ReadableStream,
      meter,
      fs.createWriteStream(tmpPath)
    );
    if (onProgress) {
      onProgress(archiveSizeBytes);
    }
    await fsp.rename(tmpPath, destTarGzPath);
    return {
      archivePath: destTarGzPath,
      archiveSizeBytes,
      sha256: hash.digest('hex'),
    };
  } catch (err) {
    await fsp.rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  }
}

/**
 * Verifies and unpacks a .tar.gz prefix archive into targetPrefixDir via
 * sibling staging + atomic swap, creating a .pre-restore safety backup if target exists.
 */
export async function unpackTarGzToPrefix(
  tarGzPath: string,
  targetPrefixDir: string,
  options?: {
    expectedSha256?: string;
    createSafetyBackup?: boolean;
  }
): Promise<UnpackResult> {
  const warnings: string[] = [];

  if (options?.expectedSha256) {
    const actual = await computeFileSha256(tarGzPath);
    if (actual !== options.expectedSha256) {
      throw new Error(
        `Archive integrity check failed: expected SHA-256 ${options.expectedSha256}, got ${actual}`
      );
    }
  }

  const parentDir = path.dirname(targetPrefixDir);
  const baseName = path.basename(targetPrefixDir);
  await ensureDir(parentDir);

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const stagingDir = path.join(
    parentDir,
    `.${baseName}.staging-${stamp}-${crypto.randomBytes(4).toString('hex')}`
  );
  await ensureDir(stagingDir);

  const isWindows = process.platform === 'win32';
  let skippedColonEntries = 0;
  const absoluteSymlinks: Array<{ relPath: string; linkpath: string }> = [];

  try {
    await tar.x({
      file: tarGzPath,
      cwd: stagingDir,
      preservePaths: false,
      unlink: true,
      filter: (entryPath) => {
        if (isWindows && entryPath.includes(':')) {
          skippedColonEntries++;
          return false;
        }
        return true;
      },
      onReadEntry: (entry) => {
        if (
          !isWindows &&
          entry.type === 'SymbolicLink' &&
          typeof entry.linkpath === 'string' &&
          entry.linkpath.startsWith('/')
        ) {
          absoluteSymlinks.push({ relPath: entry.path, linkpath: entry.linkpath });
        }
      },
    });

    // Restore exact absolute symlink targets (e.g. Proton's dosdevices/z: -> /) AFTER
    // extraction finishes so tar.x never writes through them while preserving full fidelity.
    const resolvedStaging = path.resolve(stagingDir);
    for (const sym of absoluteSymlinks) {
      const normalizedRel = sym.relPath.replace(/^\/+/, '');
      const destPath = path.resolve(resolvedStaging, normalizedRel);
      if (destPath.startsWith(resolvedStaging + path.sep)) {
        await fsp.rm(destPath, { force: true }).catch(() => {});
        await ensureDir(path.dirname(destPath));
        await fsp.symlink(sym.linkpath, destPath);
      }
    }

    if (skippedColonEntries > 0) {
      warnings.push(
        `Skipped ${skippedColonEntries} POSIX colon-named entries (e.g. dosdevices/c:) incompatible with Windows NTFS. Full symlinks are preserved on Linux/macOS.`
      );
    }

    let safetyBackupPath: string | undefined;
    const targetExists = await pathExists(targetPrefixDir);

    if (targetExists) {
      if (options?.createSafetyBackup !== false) {
        safetyBackupPath = path.join(parentDir, `${baseName}.pre-restore-${stamp}`);
        await fsp.rename(targetPrefixDir, safetyBackupPath);
      } else {
        await fsp.rm(targetPrefixDir, { recursive: true, force: true });
      }
    }

    try {
      await fsp.rename(stagingDir, targetPrefixDir);
    } catch (renameErr) {
      // Roll back safety backup if final swap fails
      if (safetyBackupPath && (await pathExists(safetyBackupPath))) {
        await fsp.rename(safetyBackupPath, targetPrefixDir).catch(() => {});
      }
      throw renameErr;
    }

    return {
      restoredPath: targetPrefixDir,
      safetyBackupPath,
      warnings,
    };
  } catch (err) {
    await fsp.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}
