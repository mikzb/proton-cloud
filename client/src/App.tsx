import { useState, useEffect, useCallback } from 'react';
import {
  Cloud,
  HardDrive,
  Database,
  Package,
  Settings,
  Activity,
  Radio,
  CheckCircle2,
  AlertCircle,
  Info,
  X,
} from 'lucide-react';
import type {
  ActivityLogEntry,
  AppConfig,
  DetectedPrefix,
  PrefixScanResponse,
  SnapshotRecord,
  SyncJobEvent,
  SystemStatus,
  VaultOverview,
} from '../../shared/types';
import { api } from './api';
import { PrefixesView } from './components/PrefixesView';
import { VaultView } from './components/VaultView';
import { PackagesView } from './components/PackagesView';
import { SettingsView } from './components/SettingsView';
import { ActivityView } from './components/ActivityView';

type TabId = 'prefixes' | 'vault' | 'packages' | 'settings' | 'activity';

interface Toast {
  id: string;
  message: string;
  tone: 'success' | 'error' | 'info';
}

export default function App() {
  const [activeTab, setActiveTab] = useState<TabId>('prefixes');
  const [status, setStatus] = useState<SystemStatus | null>(null);
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [scan, setScan] = useState<PrefixScanResponse | null>(null);
  const [vault, setVault] = useState<VaultOverview | null>(null);
  const [activity, setActivity] = useState<ActivityLogEntry[]>([]);
  const [loadingPrefixes, setLoadingPrefixes] = useState(false);
  const [loadingVault, setLoadingVault] = useState(false);
  const [busyAppIds, setBusyAppIds] = useState<Set<string>>(new Set());
  const [activeJob, setActiveJob] = useState<SyncJobEvent | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);

  const pushToast = useCallback(
    (message: string, tone: 'success' | 'error' | 'info' = 'info') => {
      const id = `${Date.now()}-${Math.random()}`;
      setToasts((prev) => [...prev.slice(-3), { id, message, tone }]);
      setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 5000);
    },
    []
  );

  const loadCore = useCallback(async () => {
    try {
      const [st, cfg, act] = await Promise.all([
        api.getStatus(),
        api.getConfig(),
        api.getActivity(),
      ]);
      setStatus(st);
      setConfig(cfg);
      setActivity(act.entries);
    } catch (err) {
      pushToast(`Failed loading status: ${(err as Error).message}`, 'error');
    }
  }, [pushToast]);

  const loadPrefixes = useCallback(async () => {
    setLoadingPrefixes(true);
    try {
      const res = await api.getPrefixes();
      setScan(res);
    } catch (err) {
      pushToast(`Prefix scan error: ${(err as Error).message}`, 'error');
    } finally {
      setLoadingPrefixes(false);
    }
  }, [pushToast]);

  const loadVault = useCallback(async () => {
    setLoadingVault(true);
    try {
      const ov = await api.getVaultOverview();
      setVault(ov);
    } catch {
      setVault(null);
    } finally {
      setLoadingVault(false);
    }
  }, []);

  const refreshAll = useCallback(async () => {
    await Promise.all([loadCore(), loadPrefixes(), loadVault()]);
  }, [loadCore, loadPrefixes, loadVault]);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  // Subscribe to Server-Sent Events for real-time transfer progress & activity
  useEffect(() => {
    const es = new EventSource('/api/events');

    es.addEventListener('job', (ev) => {
      try {
        const job = JSON.parse((ev as MessageEvent).data) as SyncJobEvent;
        setActiveJob(job);
        if (job.status !== 'running') {
          setTimeout(() => {
            setActiveJob((curr) => (curr?.jobId === job.jobId ? null : curr));
          }, 4000);
          void loadVault();
          void loadPrefixes();
          void loadCore();
        }
      } catch {
        // ignore parse errors
      }
    });

    es.addEventListener('activity', (ev) => {
      try {
        const entry = JSON.parse((ev as MessageEvent).data) as ActivityLogEntry;
        setActivity((prev) => [entry, ...prev.filter((e) => e.id !== entry.id)].slice(0, 100));
      } catch {
        // ignore
      }
    });

    return () => {
      es.close();
    };
  }, [loadCore, loadPrefixes, loadVault]);

  const handleRescan = async (refreshCloud = false) => {
    setLoadingPrefixes(true);
    try {
      const res = await api.rescanPrefixes(refreshCloud);
      setScan(res);
      pushToast(`Found ${res.prefixes.length} prefix(es) across ${res.libraries.length} location(s)`, 'info');
    } catch (err) {
      pushToast((err as Error).message, 'error');
    } finally {
      setLoadingPrefixes(false);
    }
  };

  const handleToggleSelect = async (appId: string) => {
    if (!config) return;
    const set = new Set(config.selectedAppIds);
    if (set.has(appId)) set.delete(appId);
    else set.add(appId);
    const nextIds = Array.from(set);
    await api.updateSelection(nextIds);
    setConfig({ ...config, selectedAppIds: nextIds });
    setScan((prev) =>
      prev
        ? {
            ...prev,
            prefixes: prev.prefixes.map((p) =>
              p.appId === appId ? { ...p, selected: set.has(appId) } : p
            ),
          }
        : prev
    );
    void loadCore();
  };

  const handleBulkSelect = async (appIds: string[]) => {
    if (!config) return;
    const unique = Array.from(new Set(appIds));
    const set = new Set(unique);
    await api.updateSelection(unique);
    setConfig({ ...config, selectedAppIds: unique });
    setScan((prev) =>
      prev
        ? {
            ...prev,
            prefixes: prev.prefixes.map((p) => ({ ...p, selected: set.has(p.appId) })),
          }
        : prev
    );
    void loadCore();
  };

  const handleBackup = async (appIds?: string[], force = false) => {
    const ids = appIds ?? config?.selectedAppIds ?? [];
    if (ids.length === 0) return;

    setBusyAppIds((prev) => new Set([...prev, ...ids]));
    try {
      const { results } = await api.syncPrefixes(ids, force);
      const ok = results.filter((r) => r.status === 'backed-up').length;
      const skipped = results.filter((r) => r.status === 'skipped').length;
      const errors = results.filter((r) => r.status === 'error');

      if (errors.length > 0) {
        pushToast(`Backup error: ${errors[0].message}`, 'error');
      } else if (ok > 0) {
        pushToast(
          `Backed up ${ok} prefix(es)${skipped > 0 ? ` (${skipped} unchanged skipped)` : ''}`,
          'success'
        );
      } else {
        pushToast(`All ${skipped} prefix(es) are already up to date`, 'info');
      }
      await Promise.all([loadPrefixes(), loadVault(), loadCore()]);
    } catch (err) {
      pushToast((err as Error).message, 'error');
    } finally {
      setBusyAppIds((prev) => {
        const next = new Set(prev);
        ids.forEach((id) => next.delete(id));
        return next;
      });
    }
  };

  const handleRestorePrefix = async (prefix: DetectedPrefix) => {
    setBusyAppIds((prev) => new Set([...prev, prefix.appId]));
    try {
      const res = await api.restorePrefix({
        appId: prefix.appId,
        targetPrefixPath: prefix.prefixPath,
        createSafetyBackup: true,
      });
      pushToast(
        `Restored ${prefix.name} (${res.snapshotId}). Previous prefix safely preserved.`,
        'success'
      );
      await Promise.all([loadPrefixes(), loadCore()]);
    } catch (err) {
      pushToast(`Restore failed: ${(err as Error).message}`, 'error');
    } finally {
      setBusyAppIds((prev) => {
        const next = new Set(prev);
        next.delete(prefix.appId);
        return next;
      });
    }
  };

  const handleRestoreSnapshot = async (snap: SnapshotRecord) => {
    try {
      const res = await api.restorePrefix({
        appId: snap.appId,
        snapshotId: snap.snapshotId,
        createSafetyBackup: true,
      });
      pushToast(`Restored ${snap.gameName} to ${res.restoredPath}`, 'success');
      await Promise.all([loadPrefixes(), loadCore()]);
    } catch (err) {
      pushToast(`Restore failed: ${(err as Error).message}`, 'error');
    }
  };

  const handleAddCustomFolder = async (folderPath: string) => {
    if (!config) return;
    const nextFolders = Array.from(new Set([...config.customFolders, folderPath]));
    const updated = await api.updateConfig({ customFolders: nextFolders });
    setConfig(updated);
    await handleRescan(false);
  };

  const handleRemoveCustomFolder = async (folderPath: string) => {
    if (!config) return;
    const nextFolders = config.customFolders.filter((f) => f !== folderPath);
    const updated = await api.updateConfig({ customFolders: nextFolders });
    setConfig(updated);
    await handleRescan(false);
  };

  const handleSaveConfig = async (patch: Partial<AppConfig>) => {
    const updated = await api.updateConfig(patch);
    setConfig(updated);
    await refreshAll();
  };

  const handleRegenerateToken = async () => {
    const { hubAccessToken } = await api.regenerateHubToken();
    setConfig((prev) => (prev ? { ...prev, hubAccessToken } : prev));
    pushToast('Generated new Hub Pairing Token', 'info');
  };

  const handleDeleteSnapshot = async (appId: string, snapshotId: string) => {
    try {
      await api.deleteSnapshot(appId, snapshotId);
      pushToast('Snapshot deleted', 'info');
      await Promise.all([loadVault(), loadPrefixes()]);
    } catch (err) {
      pushToast((err as Error).message, 'error');
    }
  };

  const handleDeleteGame = async (appId: string, gameName: string) => {
    try {
      await api.deleteGameVault(appId);
      pushToast(`Removed all backups for ${gameName}`, 'info');
      await Promise.all([loadVault(), loadPrefixes()]);
    } catch (err) {
      pushToast((err as Error).message, 'error');
    }
  };

  const navItems: Array<{ id: TabId; label: string; icon: typeof Cloud; badge?: number }> = [
    {
      id: 'prefixes',
      label: 'My Prefixes',
      icon: HardDrive,
      badge: scan?.prefixes.filter((p) => p.source !== 'runtime').length,
    },
    {
      id: 'vault',
      label: 'Cloud Vault',
      icon: Database,
      badge: vault?.totalGames,
    },
    { id: 'packages', label: 'Export / Import', icon: Package },
    { id: 'settings', label: 'Network & Settings', icon: Settings },
    { id: 'activity', label: 'Activity Log', icon: Activity },
  ];

  return (
    <div className="flex min-h-screen bg-slate-950 text-slate-100">
      {/* Sidebar */}
      <aside className="hidden w-64 shrink-0 flex-col border-r border-slate-800/80 bg-slate-900/50 md:flex">
        <div className="flex items-center gap-2.5 border-b border-slate-800/80 px-5 py-4">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-600 shadow-lg shadow-indigo-950/60">
            <Cloud className="h-5 w-5 text-white" />
          </div>
          <div>
            <div className="text-sm font-bold tracking-tight text-white">ProtonCloud</div>
            <div className="text-[11px] text-slate-400">Prefix Network Cloud</div>
          </div>
        </div>

        <nav className="flex-1 space-y-1 p-3">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`flex w-full items-center justify-between rounded-xl px-3.5 py-2.5 text-sm font-medium transition ${
                  active
                    ? 'bg-indigo-600/20 text-indigo-300 ring-1 ring-inset ring-indigo-500/30'
                    : 'text-slate-400 hover:bg-slate-800/60 hover:text-slate-100'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Icon className="h-4 w-4" />
                  {item.label}
                </span>
                {item.badge !== undefined && item.badge > 0 && (
                  <span className="rounded-md bg-slate-800 px-2 py-0.5 text-[11px] font-semibold text-slate-300">
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* System Status Card */}
        {status && (
          <div className="m-3 rounded-xl border border-slate-800 bg-slate-950/70 p-3 text-xs space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-semibold uppercase tracking-wider text-slate-500">Mode</span>
              <span className="rounded bg-indigo-500/15 px-2 py-0.5 font-semibold uppercase text-indigo-300">
                {status.mode}
              </span>
            </div>
            <div className="truncate text-slate-300" title={status.hubTargetLabel}>
              Target: <strong className="text-white">{status.hubTargetLabel}</strong>
            </div>
            <div className="flex items-center gap-1.5 text-slate-400">
              <Radio
                className={`h-3.5 w-3.5 ${
                  status.autoWatchActive || status.schedulerActive
                    ? 'text-emerald-400 animate-pulse'
                    : 'text-slate-600'
                }`}
              />
              {status.autoWatchActive
                ? `Watching ${status.watchedPrefixCount} prefix(es)`
                : status.schedulerActive
                  ? `Scheduled every ${status.scheduleIntervalMin}m`
                  : 'Manual sync mode'}
            </div>
          </div>
        )}
      </aside>

      {/* Main Content */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Mobile Top Navigation */}
        <header className="flex items-center justify-between border-b border-slate-800 bg-slate-900/70 px-4 py-3 md:hidden">
          <div className="flex items-center gap-2">
            <Cloud className="h-5 w-5 text-indigo-400" />
            <span className="text-sm font-bold">ProtonCloud</span>
          </div>
          <div className="flex gap-1 overflow-x-auto">
            {navItems.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`rounded-lg p-2 ${
                    activeTab === item.id
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-400 hover:bg-slate-800'
                  }`}
                  title={item.label}
                >
                  <Icon className="h-4 w-4" />
                </button>
              );
            })}
          </div>
        </header>

        {/* Live Transfer Progress Banner */}
        {activeJob && (
          <div className="border-b border-indigo-500/30 bg-indigo-950/40 px-6 py-2.5">
            <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 text-xs">
              <div className="flex items-center gap-2 truncate">
                <span className="inline-block h-2 w-2 rounded-full bg-indigo-400 animate-pulse" />
                <span className="font-semibold text-white">
                  {activeJob.gameName || activeJob.type.toUpperCase()}
                </span>
                <span className="truncate text-indigo-200">{activeJob.message}</span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <div className="h-1.5 w-28 overflow-hidden rounded-full bg-slate-800">
                  <div
                    className="h-full bg-indigo-400 transition-all duration-200"
                    style={{ width: `${activeJob.percent}%` }}
                  />
                </div>
                <span className="font-mono text-indigo-200">{activeJob.percent}%</span>
              </div>
            </div>
          </div>
        )}

        <main className="mx-auto w-full max-w-6xl flex-1 p-5 sm:p-8">
          {activeTab === 'prefixes' && (
            <PrefixesView
              scan={scan}
              config={config}
              loading={loadingPrefixes}
              busyAppIds={busyAppIds}
              onRescan={handleRescan}
              onToggleSelect={handleToggleSelect}
              onBulkSelect={handleBulkSelect}
              onBackup={handleBackup}
              onRestore={handleRestorePrefix}
              onAddCustomFolder={handleAddCustomFolder}
              onRemoveCustomFolder={handleRemoveCustomFolder}
            />
          )}

          {activeTab === 'vault' && (
            <VaultView
              vault={vault}
              loading={loadingVault}
              onRefresh={loadVault}
              onRestoreSnapshot={handleRestoreSnapshot}
              onDeleteSnapshot={handleDeleteSnapshot}
              onDeleteGame={handleDeleteGame}
            />
          )}

          {activeTab === 'packages' && (
            <PackagesView
              vault={vault}
              onImportComplete={async () => {
                await Promise.all([loadVault(), loadPrefixes(), loadCore()]);
              }}
              onToast={pushToast}
            />
          )}

          {activeTab === 'settings' && (
            <SettingsView
              config={config}
              status={status}
              onSaveConfig={handleSaveConfig}
              onRegenerateToken={handleRegenerateToken}
              onToast={pushToast}
            />
          )}

          {activeTab === 'activity' && (
            <ActivityView
              entries={activity}
              onRefresh={async () => {
                const { entries } = await api.getActivity();
                setActivity(entries);
              }}
            />
          )}
        </main>
      </div>

      {/* Toast Notifications */}
      <div className="fixed bottom-4 right-4 z-50 flex flex-col gap-2">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`flex items-center gap-2.5 rounded-xl border px-4 py-2.5 text-xs font-medium shadow-xl backdrop-blur ${
              t.tone === 'success'
                ? 'border-emerald-500/40 bg-emerald-950/90 text-emerald-100'
                : t.tone === 'error'
                  ? 'border-rose-500/40 bg-rose-950/90 text-rose-100'
                  : 'border-slate-700 bg-slate-900/95 text-slate-100'
            }`}
          >
            {t.tone === 'success' && <CheckCircle2 className="h-4 w-4 text-emerald-400" />}
            {t.tone === 'error' && <AlertCircle className="h-4 w-4 text-rose-400" />}
            {t.tone === 'info' && <Info className="h-4 w-4 text-sky-400" />}
            <span className="max-w-sm">{t.message}</span>
            <button
              type="button"
              onClick={() => setToasts((prev) => prev.filter((x) => x.id !== t.id))}
              className="ml-1 text-slate-400 hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
