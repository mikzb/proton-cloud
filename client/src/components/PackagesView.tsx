import { useState, useRef } from 'react';
import {
  Package,
  Download,
  Upload,
  CheckCircle2,
  AlertTriangle,
  FileArchive,
  CheckSquare,
  Square,
} from 'lucide-react';
import type {
  ImportConflictPolicy,
  PackageImportResult,
  PackageInspectResult,
  VaultOverview,
} from '../../../shared/types';
import { api, formatBytes, formatDateTime } from '../api';

interface PackagesViewProps {
  vault: VaultOverview | null;
  onImportComplete: () => Promise<void>;
  onToast: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}

export function PackagesView({ vault, onImportComplete, onToast }: PackagesViewProps) {
  // Export state
  const [selectedExportIds, setSelectedExportIds] = useState<Set<string>>(new Set());
  const [exportScope, setExportScope] = useState<'latest' | 'all'>('latest');
  const [exporting, setExporting] = useState(false);

  // Import state
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [importFile, setImportFile] = useState<File | null>(null);
  const [inspecting, setInspecting] = useState(false);
  const [inspectResult, setInspectResult] = useState<PackageInspectResult | null>(null);
  const [policy, setPolicy] = useState<ImportConflictPolicy>('skip-existing');
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<PackageImportResult | null>(null);

  const games = vault?.games ?? [];

  const toggleExportApp = (appId: string) => {
    setSelectedExportIds((prev) => {
      const next = new Set(prev);
      if (next.has(appId)) next.delete(appId);
      else next.add(appId);
      return next;
    });
  };

  const selectAllExport = () => {
    if (selectedExportIds.size === games.length) {
      setSelectedExportIds(new Set());
    } else {
      setSelectedExportIds(new Set(games.map((g) => g.appId)));
    }
  };

  const estimatedBytes = games
    .filter((g) => selectedExportIds.size === 0 || selectedExportIds.has(g.appId))
    .reduce(
      (sum, g) =>
        sum + (exportScope === 'latest' ? g.latestSnapshot.archiveSizeBytes : g.totalArchiveBytes),
      0
    );

  const handleExport = async () => {
    setExporting(true);
    try {
      const appIds = Array.from(selectedExportIds);
      const { filename } = await api.exportPackage(appIds, exportScope);
      onToast(`Exported package: ${filename}`, 'success');
    } catch (err) {
      onToast((err as Error).message, 'error');
    } finally {
      setExporting(false);
    }
  };

  const handlePickFile = async (file: File | null) => {
    setImportFile(file);
    setInspectResult(null);
    setImportResult(null);
    if (!file) return;

    setInspecting(true);
    try {
      const preview = await api.inspectPackage(file);
      setInspectResult(preview);
    } catch (err) {
      onToast(`Package inspection failed: ${(err as Error).message}`, 'error');
      setImportFile(null);
    } finally {
      setInspecting(false);
    }
  };

  const handleImport = async () => {
    if (!importFile) return;
    setImporting(true);
    try {
      const res = await api.importPackage(importFile, policy);
      setImportResult(res);
      await onImportComplete();
      onToast(
        `Imported ${res.importedCount} new, ${res.overwrittenCount} overwritten, ${res.skippedCount} skipped`,
        res.failedCount > 0 ? 'error' : 'success'
      );
    } catch (err) {
      onToast(`Import failed: ${(err as Error).message}`, 'error');
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-white">Export &amp; Import Packages</h1>
        <p className="mt-1 text-sm text-slate-400">
          Bundle vaulted Proton prefixes into a single verified <code className="text-slate-300">.pcloud.tar</code> package to migrate or copy backups to another ProtonCloud instance on Linux, macOS, or Windows.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        {/* EXPORT PANEL */}
        <section className="flex flex-col justify-between rounded-2xl border border-slate-800 bg-slate-900/50 p-5">
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-indigo-500/15 text-indigo-400">
                  <Download className="h-5 w-5" />
                </div>
                <div>
                  <h2 className="text-base font-semibold text-white">Export Package</h2>
                  <p className="text-xs text-slate-400">
                    Generates a portable <code className="text-slate-300">.pcloud.tar</code> with manifest &amp; checksums
                  </p>
                </div>
              </div>
              {games.length > 0 && (
                <button
                  type="button"
                  onClick={selectAllExport}
                  className="text-xs font-medium text-indigo-400 hover:text-indigo-300"
                >
                  {selectedExportIds.size === games.length ? 'Clear All' : 'Select All'}
                </button>
              )}
            </div>

            {games.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-800 p-8 text-center text-sm text-slate-500">
                No vaulted games available to export yet.
              </div>
            ) : (
              <>
                <div className="max-h-64 divide-y divide-slate-800/70 overflow-y-auto rounded-xl border border-slate-800 bg-slate-950/60">
                  {games.map((g) => {
                    const checked = selectedExportIds.has(g.appId);
                    return (
                      <button
                        key={g.appId}
                        type="button"
                        onClick={() => toggleExportApp(g.appId)}
                        className="flex w-full items-center justify-between px-3.5 py-2.5 text-left transition hover:bg-slate-900/80"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          {checked ? (
                            <CheckSquare className="h-4 w-4 shrink-0 text-indigo-400" />
                          ) : (
                            <Square className="h-4 w-4 shrink-0 text-slate-500" />
                          )}
                          <div className="min-w-0">
                            <div className="truncate text-sm font-medium text-slate-200">
                              {g.gameName}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              #{g.appId} &middot; {g.snapshotCount} snapshot(s)
                            </div>
                          </div>
                        </div>
                        <span className="shrink-0 text-xs text-slate-400">
                          {formatBytes(
                            exportScope === 'latest'
                              ? g.latestSnapshot.archiveSizeBytes
                              : g.totalArchiveBytes
                          )}
                        </span>
                      </button>
                    );
                  })}
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => setExportScope('latest')}
                    className={`rounded-xl border p-3 text-left transition ${
                      exportScope === 'latest'
                        ? 'border-indigo-500 bg-indigo-500/10 text-white'
                        : 'border-slate-800 bg-slate-950/50 text-slate-400 hover:border-slate-700'
                    }`}
                  >
                    <div className="text-xs font-semibold">Latest Snapshot Only</div>
                    <div className="mt-0.5 text-[11px] text-slate-400">
                      Smaller file, newest state per game
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => setExportScope('all')}
                    className={`rounded-xl border p-3 text-left transition ${
                      exportScope === 'all'
                        ? 'border-indigo-500 bg-indigo-500/10 text-white'
                        : 'border-slate-800 bg-slate-950/50 text-slate-400 hover:border-slate-700'
                    }`}
                  >
                    <div className="text-xs font-semibold">Full Snapshot History</div>
                    <div className="mt-0.5 text-[11px] text-slate-400">
                      Includes every saved version
                    </div>
                  </button>
                </div>
              </>
            )}
          </div>

          <div className="mt-5 flex items-center justify-between border-t border-slate-800 pt-4">
            <div className="text-xs text-slate-400">
              {selectedExportIds.size === 0
                ? `All ${games.length} game(s)`
                : `${selectedExportIds.size} selected`}{' '}
              &middot; ~<strong className="text-slate-200">{formatBytes(estimatedBytes)}</strong>
            </div>
            <button
              type="button"
              onClick={() => void handleExport()}
              disabled={games.length === 0 || exporting}
              className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              <Package className="h-4 w-4" />
              {exporting ? 'Building Package...' : 'Export .pcloud.tar'}
            </button>
          </div>
        </section>

        {/* IMPORT PANEL */}
        <section className="flex flex-col justify-between rounded-2xl border border-slate-800 bg-slate-900/50 p-5">
          <div className="space-y-4">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-400">
                <Upload className="h-5 w-5" />
              </div>
              <div>
                <h2 className="text-base font-semibold text-white">Import Package</h2>
                <p className="text-xs text-slate-400">
                  Inspect manifest, verify SHA-256 hashes, and merge into this Vault
                </p>
              </div>
            </div>

            <input
              ref={fileInputRef}
              type="file"
              accept=".tar,.pcloud.tar"
              className="hidden"
              onChange={(e) => void handlePickFile(e.target.files?.[0] ?? null)}
            />

            <div
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const file = e.dataTransfer.files?.[0];
                if (file) void handlePickFile(file);
              }}
              onClick={() => fileInputRef.current?.click()}
              className="cursor-pointer rounded-xl border-2 border-dashed border-slate-700 bg-slate-950/60 px-5 py-7 text-center transition hover:border-indigo-500/60 hover:bg-slate-900/60"
            >
              <FileArchive className="mx-auto h-8 w-8 text-slate-400" />
              <p className="mt-2 text-sm font-medium text-slate-200">
                {importFile
                  ? importFile.name
                  : 'Click or drag a .pcloud.tar package here'}
              </p>
              <p className="mt-0.5 text-xs text-slate-500">
                {inspecting
                  ? 'Reading package manifest...'
                  : importFile
                    ? formatBytes(importFile.size)
                    : 'Only verified ProtonCloud packages are accepted'}
              </p>
            </div>

            {inspectResult && (
              <div className="space-y-3 rounded-xl border border-slate-800 bg-slate-950/70 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-medium text-slate-200">
                    From: <strong>{inspectResult.manifest.sourceHubName}</strong> (
                    {inspectResult.manifest.sourcePlatform})
                  </span>
                  <span className="text-slate-400">
                    Exported {formatDateTime(inspectResult.manifest.exportedAt)}
                  </span>
                </div>

                <div className="flex gap-3 text-xs">
                  <span className="rounded-md bg-emerald-500/15 px-2 py-0.5 font-medium text-emerald-300">
                    {inspectResult.totalNewSnapshots} new snapshot(s)
                  </span>
                  <span className="rounded-md bg-slate-800 px-2 py-0.5 text-slate-300">
                    {inspectResult.totalExistingSnapshots} already in vault
                  </span>
                </div>

                <div className="max-h-36 divide-y divide-slate-800/70 overflow-y-auto text-xs">
                  {inspectResult.games.map((g) => (
                    <div key={g.appId} className="flex items-center justify-between py-1.5">
                      <span className="truncate font-medium text-slate-200">
                        {g.gameName} <span className="text-slate-500">#{g.appId}</span>
                      </span>
                      <span className="shrink-0 text-slate-400">
                        {g.newCount} new / {g.existingCount} existing ({formatBytes(g.totalArchiveBytes)})
                      </span>
                    </div>
                  ))}
                </div>

                <div className="pt-1">
                  <label className="block text-xs font-medium text-slate-400">
                    Conflict Policy
                  </label>
                  <select
                    value={policy}
                    onChange={(e) => setPolicy(e.target.value as ImportConflictPolicy)}
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-white focus:border-indigo-500 focus:outline-none"
                  >
                    <option value="skip-existing">Skip identical snapshots (Recommended)</option>
                    <option value="merge-new">Merge all as new snapshots</option>
                    <option value="overwrite">Overwrite matching snapshot IDs</option>
                  </select>
                </div>
              </div>
            )}

            {importResult && (
              <div
                className={`rounded-xl border p-3 text-xs ${
                  importResult.failedCount > 0
                    ? 'border-amber-500/40 bg-amber-500/10 text-amber-200'
                    : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                }`}
              >
                <div className="flex items-center gap-2 font-semibold">
                  {importResult.failedCount > 0 ? (
                    <AlertTriangle className="h-4 w-4" />
                  ) : (
                    <CheckCircle2 className="h-4 w-4" />
                  )}
                  Import Complete: {importResult.importedCount} imported,{' '}
                  {importResult.overwrittenCount} overwritten, {importResult.skippedCount} skipped
                  {importResult.failedCount > 0 ? `, ${importResult.failedCount} failed` : ''}
                </div>
                {importResult.errors.length > 0 && (
                  <ul className="mt-1 list-disc pl-5 text-[11px]">
                    {importResult.errors.map((e, idx) => (
                      <li key={idx}>{e}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>

          <div className="mt-5 flex justify-end border-t border-slate-800 pt-4">
            <button
              type="button"
              onClick={() => void handleImport()}
              disabled={!importFile || !inspectResult || importing}
              className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              <Upload className="h-4 w-4" />
              {importing ? 'Verifying & Importing...' : 'Import Verified Package'}
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
