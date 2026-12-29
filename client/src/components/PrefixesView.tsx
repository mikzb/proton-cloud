import { useState, useMemo } from 'react';
import {
  RefreshCw,
  UploadCloud,
  RotateCcw,
  FolderPlus,
  Search,
  CheckSquare,
  Square,
  HardDrive,
  Sparkles,
  X,
  FolderOpen,
  Gamepad2,
} from 'lucide-react';
import type { AppConfig, DetectedPrefix, PrefixScanResponse } from '../../../shared/types';
import { formatBytes, formatDateTime } from '../api';
import { CloudSyncBadge, SourceBadge, SyncStateBadge } from './Badges';

interface PrefixesViewProps {
  scan: PrefixScanResponse | null;
  config: AppConfig | null;
  loading: boolean;
  busyAppIds: Set<string>;
  onRescan: (refreshCloud?: boolean) => Promise<void>;
  onToggleSelect: (appId: string) => Promise<void>;
  onBulkSelect: (appIds: string[]) => Promise<void>;
  onBackup: (appIds?: string[], force?: boolean) => Promise<void>;
  onRestore: (prefix: DetectedPrefix) => Promise<void>;
  onAddCustomFolder: (folderPath: string) => Promise<void>;
  onRemoveCustomFolder: (folderPath: string) => Promise<void>;
}

type FilterMode = 'all' | 'no-cloud' | 'non-steam' | 'selected';

export function PrefixesView({
  scan,
  config,
  loading,
  busyAppIds,
  onRescan,
  onToggleSelect,
  onBulkSelect,
  onBackup,
  onRestore,
  onAddCustomFolder,
  onRemoveCustomFolder,
}: PrefixesViewProps) {
  const [filter, setFilter] = useState<FilterMode>('all');
  const [search, setSearch] = useState('');
  const [showRuntimes, setShowRuntimes] = useState(false);
  const [showFolderInput, setShowFolderInput] = useState(false);
  const [folderDraft, setFolderDraft] = useState('');
  const [addingFolder, setAddingFolder] = useState(false);

  const prefixes = scan?.prefixes ?? [];
  const libraries = scan?.libraries ?? [];

  const nonRuntimePrefixes = useMemo(
    () => prefixes.filter((p) => p.source !== 'runtime'),
    [prefixes]
  );

  const noCloudAppIds = useMemo(
    () =>
      nonRuntimePrefixes
        .filter((p) => p.cloudSync === 'unsupported' || p.source === 'non-steam')
        .map((p) => p.appId),
    [nonRuntimePrefixes]
  );

  const selectedCount = useMemo(
    () => prefixes.filter((p) => p.selected).length,
    [prefixes]
  );

  const filteredPrefixes = useMemo(() => {
    const q = search.trim().toLowerCase();
    return prefixes.filter((p) => {
      if (!showRuntimes && p.source === 'runtime') return false;
      if (filter === 'no-cloud' && p.cloudSync !== 'unsupported' && p.source !== 'non-steam') {
        return false;
      }
      if (filter === 'non-steam' && p.source !== 'non-steam' && p.source !== 'manual') {
        return false;
      }
      if (filter === 'selected' && !p.selected) return false;
      if (q) {
        return (
          p.name.toLowerCase().includes(q) ||
          p.appId.toLowerCase().includes(q) ||
          p.prefixPath.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [prefixes, filter, search, showRuntimes]);

  const handleAddFolderSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!folderDraft.trim()) return;
    setAddingFolder(true);
    try {
      await onAddCustomFolder(folderDraft.trim());
      setFolderDraft('');
      setShowFolderInput(false);
    } finally {
      setAddingFolder(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header & Primary Actions */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-white">Local Proton Prefixes</h1>
          <p className="mt-1 text-sm text-slate-400">
            Auto-detected from Steam <code className="text-slate-300">compatdata</code> libraries &amp; custom folders. Choose which full prefixes to back up to your Hub.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowFolderInput((v) => !v)}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 text-sm font-medium text-slate-200 transition hover:border-slate-600 hover:bg-slate-800"
          >
            <FolderPlus className="h-4 w-4 text-indigo-400" />
            Add Folder
          </button>

          <button
            type="button"
            onClick={() => void onRescan(false)}
            disabled={loading}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 text-sm font-medium text-slate-200 transition hover:border-slate-600 hover:bg-slate-800 disabled:opacity-50"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            Rescan
          </button>

          <button
            type="button"
            onClick={() => void onBackup()}
            disabled={selectedCount === 0 || busyAppIds.size > 0}
            className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white shadow-sm shadow-indigo-950/40 transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <UploadCloud className="h-4 w-4" />
            Back Up Selected ({selectedCount})
          </button>
        </div>
      </div>

      {/* Add Custom Folder Drawer */}
      {showFolderInput && (
        <form
          onSubmit={handleAddFolderSubmit}
          className="rounded-xl border border-indigo-500/30 bg-indigo-950/20 p-4"
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-white">
                Specify a Steam Library or Prefix Container Folder
              </h3>
              <p className="mt-0.5 text-xs text-slate-400">
                Enter a Steam root (containing <code className="text-slate-300">steamapps/compatdata</code>), a <code className="text-slate-300">compatdata</code> directory, or any folder holding Proton prefixes.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowFolderInput(false)}
              className="text-slate-400 hover:text-slate-200"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="mt-3 flex flex-col gap-2 sm:flex-row">
            <input
              type="text"
              value={folderDraft}
              onChange={(e) => setFolderDraft(e.target.value)}
              placeholder="/path/to/Steam or /path/to/compatdata"
              className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={addingFolder || !folderDraft.trim()}
              className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              {addingFolder ? 'Scanning...' : 'Add & Scan'}
            </button>
          </div>
        </form>
      )}

      {/* Detected Libraries Strip */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
            <HardDrive className="h-3.5 w-3.5 text-indigo-400" />
            Detected Sources ({libraries.length})
          </div>
          {scan?.scannedAt && (
            <span className="text-xs text-slate-500">
              Last scanned {formatDateTime(scan.scannedAt)}
            </span>
          )}
        </div>

        {libraries.length === 0 ? (
          <p className="mt-2 text-xs text-slate-400">
            No Steam <code className="text-slate-300">compatdata</code> folders detected automatically on this machine. Click <strong>Add Folder</strong> above to point ProtonCloud at a prefix folder or test library.
          </p>
        ) : (
          <div className="mt-2.5 flex flex-wrap gap-2">
            {libraries.map((lib) => {
              const isManual = lib.source === 'manual';
              const removablePath = config?.customFolders.find(
                (cf) => lib.path.endsWith(cf) || lib.compatdataPath.endsWith(cf) || cf === lib.path
              );
              return (
                <div
                  key={lib.compatdataPath}
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-800 bg-slate-950/70 px-2.5 py-1.5 text-xs"
                >
                  <FolderOpen
                    className={`h-3.5 w-3.5 ${isManual ? 'text-purple-400' : 'text-sky-400'}`}
                  />
                  <span className="max-w-xs truncate font-mono text-slate-300" title={lib.compatdataPath}>
                    {lib.compatdataPath}
                  </span>
                  <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[11px] text-slate-400">
                    {lib.prefixCount}
                  </span>
                  {isManual && removablePath && (
                    <button
                      type="button"
                      onClick={() => void onRemoveCustomFolder(removablePath)}
                      title="Remove custom folder"
                      className="text-slate-500 hover:text-rose-400"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Filter & Bulk Selection Toolbar */}
      <div className="flex flex-col gap-3 rounded-xl border border-slate-800 bg-slate-900/50 p-3.5 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              ['all', `All (${nonRuntimePrefixes.length})`],
              ['no-cloud', `No Steam Cloud (${noCloudAppIds.length})`],
              [
                'non-steam',
                `Non-Steam (${nonRuntimePrefixes.filter((p) => p.source === 'non-steam' || p.source === 'manual').length})`,
              ],
              ['selected', `Selected (${selectedCount})`],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilter(key)}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                filter === key
                  ? 'bg-indigo-600 text-white'
                  : 'bg-slate-800/80 text-slate-300 hover:bg-slate-800'
              }`}
            >
              {label}
            </button>
          ))}

          <label className="ml-2 inline-flex cursor-pointer items-center gap-1.5 text-xs text-slate-400">
            <input
              type="checkbox"
              checked={showRuntimes}
              onChange={(e) => setShowRuntimes(e.target.checked)}
              className="rounded border-slate-700 bg-slate-900 text-indigo-500"
            />
            Show Runtimes
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 sm:w-56 sm:flex-initial">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-500" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search title or AppID..."
              className="w-full rounded-lg border border-slate-700 bg-slate-950 py-1.5 pl-8 pr-3 text-xs text-white placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
            />
          </div>

          <button
            type="button"
            onClick={() => void onBulkSelect(noCloudAppIds)}
            disabled={noCloudAppIds.length === 0}
            className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-xs font-medium text-rose-200 transition hover:bg-rose-500/20 disabled:opacity-40"
          >
            <Sparkles className="h-3.5 w-3.5" />
            Select All Without Cloud
          </button>

          {selectedCount > 0 && (
            <button
              type="button"
              onClick={() => void onBulkSelect([])}
              className="rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800"
            >
              Clear
            </button>
          )}
        </div>
      </div>

      {/* Prefix Cards / Rows */}
      {filteredPrefixes.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-800 bg-slate-900/30 px-6 py-14 text-center">
          <Gamepad2 className="mx-auto h-10 w-10 text-slate-600" />
          <h3 className="mt-3 text-base font-semibold text-slate-200">No Prefixes Found</h3>
          <p className="mx-auto mt-1 max-w-md text-sm text-slate-400">
            {prefixes.length === 0
              ? 'No Steam Proton compatdata prefixes were found on this device. Add a custom container folder (or run `npm run seed-demo` to try with sample prefixes).'
              : 'No prefixes match your current filter or search query.'}
          </p>
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900/40">
          <div className="divide-y divide-slate-800/80">
            {filteredPrefixes.map((prefix) => {
              const isBusy = busyAppIds.has(prefix.appId);
              return (
                <div
                  key={prefix.appId}
                  className={`flex flex-col gap-4 p-4 transition sm:flex-row sm:items-center sm:justify-between ${
                    prefix.selected ? 'bg-indigo-950/15' : 'hover:bg-slate-900/70'
                  }`}
                >
                  <div className="flex min-w-0 flex-1 items-start gap-3.5">
                    <button
                      type="button"
                      onClick={() => void onToggleSelect(prefix.appId)}
                      className="mt-0.5 shrink-0 text-slate-400 transition hover:text-indigo-400"
                      aria-label={`Select ${prefix.name}`}
                    >
                      {prefix.selected ? (
                        <CheckSquare className="h-5 w-5 text-indigo-400" />
                      ) : (
                        <Square className="h-5 w-5" />
                      )}
                    </button>

                    {prefix.headerImageUrl ? (
                      <img
                        src={prefix.headerImageUrl}
                        alt={prefix.name}
                        className="hidden h-12 w-24 shrink-0 rounded-md border border-slate-800 object-cover sm:block"
                      />
                    ) : (
                      <div className="hidden h-12 w-12 shrink-0 items-center justify-center rounded-lg border border-slate-800 bg-slate-900 text-slate-500 sm:flex">
                        <Gamepad2 className="h-5 w-5" />
                      </div>
                    )}

                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="truncate text-sm font-semibold text-white">
                          {prefix.name}
                        </h3>
                        <span className="font-mono text-xs text-slate-500">#{prefix.appId}</span>
                      </div>

                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        <SourceBadge source={prefix.source} />
                        <CloudSyncBadge status={prefix.cloudSync} reason={prefix.cloudSyncReason} />
                        <SyncStateBadge state={prefix.syncState} isLocked={prefix.isLocked} />
                      </div>

                      <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-400">
                        <span>{formatBytes(prefix.sizeBytes)}</span>
                        <span>{prefix.fileCount.toLocaleString()} files</span>
                        <span>Modified {formatDateTime(prefix.lastModified)}</span>
                        {prefix.lastSyncedAt && (
                          <span className="text-emerald-400/90">
                            Last backup {formatDateTime(prefix.lastSyncedAt)}
                          </span>
                        )}
                      </div>
                      <p
                        className="mt-0.5 truncate font-mono text-[11px] text-slate-500"
                        title={prefix.prefixPath}
                      >
                        {prefix.prefixPath}
                      </p>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-2 self-end sm:self-center">
                    <button
                      type="button"
                      onClick={() => void onBackup([prefix.appId], prefix.syncState === 'synced')}
                      disabled={isBusy}
                      title={
                        prefix.syncState === 'synced'
                          ? 'Already synced — click to force a fresh snapshot'
                          : 'Back up full prefix to Hub'
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-100 transition hover:bg-indigo-600 disabled:opacity-50"
                    >
                      <UploadCloud className={`h-3.5 w-3.5 ${isBusy ? 'animate-pulse' : ''}`} />
                      {isBusy ? 'Working...' : prefix.syncState === 'synced' ? 'Force Backup' : 'Back Up'}
                    </button>

                    {prefix.latestRemoteSnapshotId && (
                      <button
                        type="button"
                        onClick={() => void onRestore(prefix)}
                        disabled={isBusy}
                        title="Restore latest snapshot from Hub (saves a .pre-restore safety backup first)"
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-amber-500/50 hover:text-amber-200 disabled:opacity-50"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        Restore
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
