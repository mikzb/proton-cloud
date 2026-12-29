import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import * as tar from 'tar';
import type {
  ImportConflictPolicy,
  PackageImportResult,
  PackageInspectResult,
  PackageManifest,
  PackageManifestEntry,
  SnapshotRecord,
} from '../../shared/types.js';
import { HubStore, sanitizeIdSegment } from './hubStore.js';
import { computeFileSha256 } from './archiver.js';
import { ensureDir, pathExists } from '../utils/fsAtomic.js';

export interface ExportPackageOptions {
  appIds?: string[]; // empty/undefined = export all
  scope: 'latest' | 'all';
  hubId: string;
  hubName: string;
}

async function linkOrCopyFile(src: string, dest: string): Promise<void> {
  await ensureDir(path.dirname(dest));
  try {
    await fsp.link(src, dest);
  } catch {
    await fsp.copyFile(src, dest);
  }
}

/**
 * Stages selected snapshots into a temporary directory (using hardlinks where possible
 * for zero-overhead staging) and returns a readable uncompressed POSIX tar stream
 * (.pcloud.tar) plus a cleanup function.
 */
export async function createExportPackageStream(
  hubStore: HubStore,
  options: ExportPackageOptions
): Promise<{
  stream: NodeJS.ReadableStream;
  manifest: PackageManifest;
  cleanup: () => Promise<void>;
}> {
  const overview = await hubStore.getOverview(options.hubId, options.hubName);
  const filterSet =
    options.appIds && options.appIds.length > 0 ? new Set(options.appIds) : null;

  const selectedRecords: SnapshotRecord[] = [];
  for (const game of overview.games) {
    if (filterSet && !filterSet.has(game.appId)) continue;
    if (options.scope === 'latest') {
      selectedRecords.push(game.latestSnapshot);
    } else {
      selectedRecords.push(...game.snapshots);
    }
  }

  if (selectedRecords.length === 0) {
    throw new Error('No matching snapshots found to export.');
  }

  const stageDir = path.join(
    os.tmpdir(),
    `protoncloud-export-${process.pid}-${crypto.randomBytes(6).toString('hex')}`
  );
  await ensureDir(stageDir);

  const entries: PackageManifestEntry[] = [];
  const includedApps = new Set<string>();
  let totalArchiveBytes = 0;

  try {
    for (const record of selectedRecords) {
      const srcBlob = hubStore.getBlobPath(record.appId, record.snapshotId);
      if (!(await pathExists(srcBlob))) continue;

      const relBlobPath = `blobs/${sanitizeIdSegment(record.appId)}/${sanitizeIdSegment(record.snapshotId)}.tar.gz`;
      const destBlob = path.join(stageDir, relBlobPath);
      await linkOrCopyFile(srcBlob, destBlob);

      entries.push({
        appId: record.appId,
        snapshotId: record.snapshotId,
        blobPath: relBlobPath,
        record,
      });
      includedApps.add(record.appId);
      totalArchiveBytes += record.archiveSizeBytes;
    }

    if (entries.length === 0) {
      throw new Error('Selected snapshots are missing blob files on disk.');
    }

    const manifest: PackageManifest = {
      format: 'proton-cloud-package',
      version: 1,
      exportedAt: new Date().toISOString(),
      sourceHubId: options.hubId,
      sourceHubName: options.hubName,
      sourcePlatform: process.platform,
      totalGames: includedApps.size,
      totalSnapshots: entries.length,
      totalArchiveBytes,
      entries,
    };

    await fsp.writeFile(
      path.join(stageDir, 'package-manifest.json'),
      JSON.stringify(manifest, null, 2) + '\n',
      'utf8'
    );

    const tarStream = tar.c(
      {
        gzip: false, // Blobs are already .tar.gz — avoid double compression!
        cwd: stageDir,
        portable: true,
      },
      ['package-manifest.json', 'blobs']
    ) as unknown as NodeJS.ReadableStream;

    let cleaned = false;
    const cleanup = async () => {
      if (cleaned) return;
      cleaned = true;
      await fsp.rm(stageDir, { recursive: true, force: true }).catch(() => {});
    };

    tarStream.on('close', () => {
      void cleanup();
    });
    tarStream.on('end', () => {
      void cleanup();
    });
    tarStream.on('error', () => {
      void cleanup();
    });

    return { stream: tarStream, manifest, cleanup };
  } catch (err) {
    await fsp.rm(stageDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}

async function extractManifestFromPackage(packagePath: string): Promise<PackageManifest> {
  const tempDir = path.join(
    os.tmpdir(),
    `protoncloud-inspect-${process.pid}-${crypto.randomBytes(6).toString('hex')}`
  );
  await ensureDir(tempDir);

  try {
    await tar.x({
      file: packagePath,
      cwd: tempDir,
      preservePaths: false,
      filter: (p) => p === 'package-manifest.json' || p === './package-manifest.json',
    });

    const manifestPath = path.join(tempDir, 'package-manifest.json');
    if (!(await pathExists(manifestPath))) {
      throw new Error('Invalid package: missing package-manifest.json');
    }

    const raw = await fsp.readFile(manifestPath, 'utf8');
    const parsed = JSON.parse(raw) as PackageManifest;

    if (parsed.format !== 'proton-cloud-package' || parsed.version !== 1 || !Array.isArray(parsed.entries)) {
      throw new Error('Unsupported or corrupted ProtonCloud package format.');
    }

    return parsed;
  } finally {
    await fsp.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function inspectPackageFile(
  packagePath: string,
  hubStore: HubStore
): Promise<PackageInspectResult> {
  const manifest = await extractManifestFromPackage(packagePath);
  const existingSnaps = await hubStore.getAllSnapshots();
  const existingByKey = new Set(existingSnaps.map((s) => `${s.appId}:${s.snapshotId}`));
  const existingBySha = new Set(existingSnaps.map((s) => `${s.appId}:${s.sha256}`));

  const gameMap = new Map<
    string,
    {
      appId: string;
      gameName: string;
      source: SnapshotRecord['source'];
      snapshotCount: number;
      existingCount: number;
      newCount: number;
      totalArchiveBytes: number;
    }
  >();

  let totalNewSnapshots = 0;
  let totalExistingSnapshots = 0;

  for (const entry of manifest.entries) {
    const rec = entry.record;
    const alreadyExists =
      existingByKey.has(`${rec.appId}:${rec.snapshotId}`) ||
      existingBySha.has(`${rec.appId}:${rec.sha256}`);

    if (alreadyExists) totalExistingSnapshots++;
    else totalNewSnapshots++;

    const current = gameMap.get(rec.appId) ?? {
      appId: rec.appId,
      gameName: rec.gameName,
      source: rec.source,
      snapshotCount: 0,
      existingCount: 0,
      newCount: 0,
      totalArchiveBytes: 0,
    };

    current.snapshotCount++;
    if (alreadyExists) current.existingCount++;
    else current.newCount++;
    current.totalArchiveBytes += rec.archiveSizeBytes;
    gameMap.set(rec.appId, current);
  }

  return {
    manifest,
    games: Array.from(gameMap.values()).sort((a, b) => a.gameName.localeCompare(b.gameName)),
    totalNewSnapshots,
    totalExistingSnapshots,
  };
}

export async function importPackageFile(
  packagePath: string,
  hubStore: HubStore,
  policy: ImportConflictPolicy,
  retentionCount: number
): Promise<PackageImportResult> {
  const extractDir = path.join(
    os.tmpdir(),
    `protoncloud-import-${process.pid}-${crypto.randomBytes(6).toString('hex')}`
  );
  await ensureDir(extractDir);

  const result: PackageImportResult = {
    importedCount: 0,
    skippedCount: 0,
    overwrittenCount: 0,
    failedCount: 0,
    errors: [],
  };

  try {
    await tar.x({
      file: packagePath,
      cwd: extractDir,
      preservePaths: false,
    });

    const manifestPath = path.join(extractDir, 'package-manifest.json');
    if (!(await pathExists(manifestPath))) {
      throw new Error('Invalid package: missing package-manifest.json');
    }

    const manifest = JSON.parse(await fsp.readFile(manifestPath, 'utf8')) as PackageManifest;
    if (manifest.format !== 'proton-cloud-package' || manifest.version !== 1) {
      throw new Error('Unsupported ProtonCloud package format.');
    }

    const existingSnaps = await hubStore.getAllSnapshots();
    const existingById = new Map(existingSnaps.map((s) => [`${s.appId}:${s.snapshotId}`, s]));
    const existingBySha = new Set(existingSnaps.map((s) => `${s.appId}:${s.sha256}`));

    for (const entry of manifest.entries) {
      const rec = entry.record;
      const blobFile = path.resolve(extractDir, entry.blobPath);

      // Guard against path traversal inside manifest blobPath
      if (!blobFile.startsWith(path.resolve(extractDir) + path.sep)) {
        result.failedCount++;
        result.errors.push(`Rejected unsafe blob path for ${rec.gameName}: ${entry.blobPath}`);
        continue;
      }

      if (!(await pathExists(blobFile))) {
        result.failedCount++;
        result.errors.push(`Missing blob in package for ${rec.gameName} (${rec.snapshotId})`);
        continue;
      }

      try {
        const actualSha = await computeFileSha256(blobFile);
        if (actualSha !== rec.sha256) {
          result.failedCount++;
          result.errors.push(
            `SHA-256 verification failed for ${rec.gameName} (${rec.snapshotId})`
          );
          continue;
        }

        const hasSameId = existingById.has(`${rec.appId}:${rec.snapshotId}`);
        const hasSameSha = existingBySha.has(`${rec.appId}:${rec.sha256}`);

        if (policy === 'skip-existing' && (hasSameId || hasSameSha)) {
          result.skippedCount++;
          continue;
        }

        let targetSnapshotId = rec.snapshotId;
        let allowOverwrite = false;

        if (policy === 'merge-new' && hasSameId) {
          targetSnapshotId = `${rec.snapshotId}-imp-${crypto.randomBytes(2).toString('hex')}`;
        } else if (policy === 'overwrite' && hasSameId) {
          allowOverwrite = true;
        }

        await hubStore.saveSnapshotFromFile(
          {
            snapshotId: targetSnapshotId,
            appId: rec.appId,
            gameName: rec.gameName,
            source: rec.source,
            cloudSync: rec.cloudSync,
            headerImageUrl: rec.headerImageUrl,
            deviceId: rec.deviceId,
            deviceName: rec.deviceName,
            platform: rec.platform,
            createdAt: rec.createdAt,
            rawSizeBytes: rec.rawSizeBytes,
            fileCount: rec.fileCount,
            contentFingerprint: rec.contentFingerprint,
            expectedSha256: rec.sha256,
            notes: rec.notes ?? `Imported from ${manifest.sourceHubName}`,
          },
          blobFile,
          Math.max(retentionCount, 20), // Don't immediately prune imported history below 20
          { allowOverwriteId: allowOverwrite }
        );

        if (allowOverwrite) {
          result.overwrittenCount++;
        } else {
          result.importedCount++;
        }
      } catch (err) {
        result.failedCount++;
        result.errors.push(
          `Failed importing ${rec.gameName} (${rec.snapshotId}): ${(err as Error).message}`
        );
      }
    }

    return result;
  } finally {
    await fsp.rm(extractDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function writeStreamToTempFile(
  stream: NodeJS.ReadableStream,
  prefix = 'protoncloud-upload'
): Promise<string> {
  const tmpFile = path.join(
    os.tmpdir(),
    `${prefix}-${process.pid}-${crypto.randomBytes(6).toString('hex')}.pcloud.tar`
  );
  await new Promise<void>((resolve, reject) => {
    const out = fs.createWriteStream(tmpFile);
    stream.pipe(out);
    out.on('finish', resolve);
    out.on('error', reject);
    stream.on('error', reject);
  });
  return tmpFile;
}
