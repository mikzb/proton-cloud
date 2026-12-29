import { useState } from 'react';
import {
  Database,
  ChevronDown,
  ChevronRight,
  RotateCcw,
  Download,
  Trash2,
  HardDrive,
  History,
  Server,
  RefreshCw,
} from 'lucide-react';
import type { SnapshotRecord, VaultOverview } from '../../../shared/types';
import { formatBytes, formatDateTime } from '../api';
import { CloudSyncBadge, SourceBadge } from './Badges';

interface VaultViewProps {
  vault: VaultOverview | null;
  loading: boolean;
  onRefresh: () => Promise<void>;
  onRestoreSnapshot: (snap: SnapshotRecord) => Promise<void>;
  onDeleteSnapshot: (appId: string, snapshotId: string) => Promise<void>;
  onDeleteGame: (appId: string, gameName: string) => Promise<void>;
}

export function VaultView({
  vault,
  loading,
  onRefresh,
  onRestoreSnapshot,
  onDeleteSnapshot,
  onDeleteGame,
}: VaultViewProps) {
  const [expandedApps, setExpandedApps] = useState<Set<string>>(new Set());

  const toggleExpand = (appId: string) => {
    setExpandedApps((prev) => {
      const next = new Set(prev);
      if (next.has(appId)) next.delete(appId);
      else next.add(appId);
      return next;
    });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-white">Cloud Vault</h1>
          <p className="mt-1 text-sm text-slate-400">
            Versioned POSIX <code className="text-slate-300">.tar.gz</code> Proton prefix snapshots stored safely across platforms with SHA-256 verification.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void onRefresh()}
          disabled={loading}
          className="inline-flex items-center gap-2 self-start rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 text-sm font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50"
        >
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          Refresh Vault
        </button>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
          <div className="flex items-center gap-2 text-xs font-medium text-slate-400">
            <Server className="h-4 w-4 text-indigo-400" />
            Active Hub
          </div>
          <div className="mt-2 truncate text-lg font-semibold text-white">
            {vault?.hubName ?? 'Unavailable'}
          </div>
          <div className="mt-0.5 text-xs text-slate-500">
            Platform: {vault?.platform ?? '—'}
          </div>
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
          <div className="flex items-center gap-2 text-xs font-medium text-slate-400">
            <Database className="h-4 w-4 text-sky-400" />
            Backed-Up Games
          </div>
          <div className="mt-2 text-2xl font-bold text-white">{vault?.totalGames ?? 0}</div>
          <div className="mt-0.5 text-xs text-slate-500">Unique Proton prefixes</div>
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
          <div className="flex items-center gap-2 text-xs font-medium text-slate-400">
            <History className="h-4 w-4 text-emerald-400" />
            Stored Snapshots
          </div>
          <div className="mt-2 text-2xl font-bold text-white">{vault?.totalSnapshots ?? 0}</div>
          <div className="mt-0.5 text-xs text-slate-500">Versioned restore points</div>
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
          <div className="flex items-center gap-2 text-xs font-medium text-slate-400">
            <HardDrive className="h-4 w-4 text-amber-400" />
            Compressed Storage
          </div>
          <div className="mt-2 text-2xl font-bold text-white">
            {formatBytes(vault?.totalArchiveBytes ?? 0)}
          </div>
          <div className="mt-0.5 text-xs text-slate-500">Gzipped POSIX archives</div>
        </div>
      </div>

      {/* Vault Game List */}
      {!vault || vault.games.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-800 bg-slate-900/30 px-6 py-14 text-center">
          <Database className="mx-auto h-10 w-10 text-slate-600" />
          <h3 className="mt-3 text-base font-semibold text-slate-200">Vault is Empty</h3>
          <p className="mx-auto mt-1 max-w-md text-sm text-slate-400">
            Back up prefixes from the <strong>My Prefixes</strong> tab, connect a sender machine on your LAN, or import a <code className="text-slate-300">.pcloud.tar</code> package.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {vault.games.map((game) => {
            const expanded = expandedApps.has(game.appId);
            return (
              <div
                key={game.appId}
                className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900/50"
              >
                <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
                  <button
                    type="button"
                    onClick={() => toggleExpand(game.appId)}
                    className="flex flex-1 items-center gap-3 text-left"
                  >
                    {expanded ? (
                      <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" />
                    ) : (
                      <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" />
                    )}
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-sm font-semibold text-white">
                          {game.gameName}
                        </span>
                        <span className="font-mono text-xs text-slate-500">#{game.appId}</span>
                        <SourceBadge source={game.source} />
                        <CloudSyncBadge status={game.cloudSync} />
                      </div>
                      <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-400">
                        <span>{game.snapshotCount} snapshot(s)</span>
                        <span>{formatBytes(game.totalArchiveBytes)} total</span>
                        <span>
                          Latest: {formatDateTime(game.latestSnapshot.createdAt)} from{' '}
                          <strong className="text-slate-300">
                            {game.latestSnapshot.deviceName}
                          </strong>
                        </span>
                      </div>
                    </div>
                  </button>

                  <div className="flex items-center gap-2 self-end sm:self-center">
                    <button
                      type="button"
                      onClick={() => void onRestoreSnapshot(game.latestSnapshot)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      Restore Latest
                    </button>
                    <button
                      type="button"
                      onClick={() => void onDeleteGame(game.appId, game.gameName)}
                      title="Delete all snapshots for this game"
                      className="rounded-lg border border-slate-700 p-1.5 text-slate-400 hover:border-rose-500/40 hover:text-rose-400"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>

                {expanded && (
                  <div className="border-t border-slate-800 bg-slate-950/50 px-4 py-3">
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead>
                          <tr className="border-b border-slate-800 text-slate-500">
                            <th className="pb-2 pr-3 font-medium">Snapshot ID</th>
                            <th className="pb-2 pr-3 font-medium">Created</th>
                            <th className="pb-2 pr-3 font-medium">Source Device</th>
                            <th className="pb-2 pr-3 font-medium">Raw / Compressed</th>
                            <th className="pb-2 pr-3 font-medium">SHA-256</th>
                            <th className="pb-2 text-right font-medium">Actions</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/60">
                          {game.snapshots.map((snap) => (
                            <tr key={snap.snapshotId} className="text-slate-300">
                              <td className="py-2.5 pr-3 font-mono text-[11px] text-slate-200">
                                {snap.snapshotId}
                              </td>
                              <td className="py-2.5 pr-3">{formatDateTime(snap.createdAt)}</td>
                              <td className="py-2.5 pr-3">
                                {snap.deviceName}{' '}
                                <span className="text-slate-500">({snap.platform})</span>
                              </td>
                              <td className="py-2.5 pr-3">
                                {formatBytes(snap.rawSizeBytes)} &rarr;{' '}
                                <span className="font-medium text-emerald-300">
                                  {formatBytes(snap.archiveSizeBytes)}
                                </span>
                              </td>
                              <td
                                className="py-2.5 pr-3 font-mono text-[11px] text-slate-500"
                                title={snap.sha256}
                              >
                                {snap.sha256.slice(0, 12)}
                              </td>
                              <td className="py-2.5 text-right">
                                <div className="inline-flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => void onRestoreSnapshot(snap)}
                                    className="rounded bg-slate-800 px-2 py-1 text-[11px] font-medium text-slate-200 hover:bg-indigo-600 hover:text-white"
                                  >
                                    Restore
                                  </button>
                                  <a
                                    href={`/api/vault/snapshots/${encodeURIComponent(snap.appId)}/${encodeURIComponent(snap.snapshotId)}/download`}
                                    className="rounded bg-slate-800 p-1 text-slate-300 hover:bg-slate-700"
                                    title="Download raw .tar.gz"
                                  >
                                    <Download className="h-3.5 w-3.5" />
                                  </a>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void onDeleteSnapshot(snap.appId, snap.snapshotId)
                                    }
                                    className="rounded bg-slate-800 p-1 text-slate-400 hover:text-rose-400"
                                    title="Delete snapshot"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
