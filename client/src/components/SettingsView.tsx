import { useState, useEffect } from 'react';
import {
  Copy,
  Check,
  RefreshCw,
  Wifi,
  Shield,
  Clock,
  FolderCog,
  Save,
  CheckCircle2,
  AlertCircle,
  Radio,
} from 'lucide-react';
import type { AppConfig, DiscoveredHub, OperatingMode, SystemStatus } from '../../../shared/types';
import { api } from '../api';

interface SettingsViewProps {
  config: AppConfig | null;
  status: SystemStatus | null;
  onSaveConfig: (patch: Partial<AppConfig>) => Promise<void>;
  onRegenerateToken: () => Promise<void>;
  onToast: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}

export function SettingsView({
  config,
  status,
  onSaveConfig,
  onRegenerateToken,
  onToast,
}: SettingsViewProps) {
  const [draft, setDraft] = useState<AppConfig | null>(config);
  const [saving, setSaving] = useState(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [scanningLan, setScanningLan] = useState(false);
  const [discoveredHubs, setDiscoveredHubs] = useState<DiscoveredHub[]>([]);
  const [testingConn, setTestingConn] = useState(false);
  const [connResult, setConnResult] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);

  useEffect(() => {
    if (config) setDraft(config);
  }, [config]);

  if (!draft) return null;

  const copyText = async (label: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(label);
      setTimeout(() => setCopiedField(null), 1500);
    } catch {
      onToast('Clipboard unavailable in this browser context', 'info');
    }
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSaveConfig(draft);
      onToast('Settings saved & services updated', 'success');
    } catch (err) {
      onToast((err as Error).message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleScanLan = async () => {
    setScanningLan(true);
    try {
      const { hubs } = await api.discoverHubs();
      setDiscoveredHubs(hubs);
      if (hubs.length === 0) {
        onToast('No other ProtonCloud Hubs responded to mDNS on LAN. You can enter a Hub URL manually.', 'info');
      }
    } catch (err) {
      onToast((err as Error).message, 'error');
    } finally {
      setScanningLan(false);
    }
  };

  const handleTestConnection = async () => {
    if (!draft.remoteHubUrl) return;
    setTestingConn(true);
    setConnResult(null);
    try {
      const res = await api.testHubConnection(draft.remoteHubUrl, draft.remoteHubToken);
      if (res.ok) {
        setConnResult({
          ok: true,
          message: `Connected to Hub "${res.hubName}" (${res.platform}) — ${res.totalGames} backed-up game(s)`,
        });
      } else {
        setConnResult({ ok: false, message: res.error || 'Connection failed' });
      }
    } catch (err) {
      setConnResult({ ok: false, message: (err as Error).message });
    } finally {
      setTestingConn(false);
    }
  };

  const modes: Array<{ id: OperatingMode; title: string; desc: string }> = [
    {
      id: 'combined',
      title: 'Combined (Sender + Hub)',
      desc: 'Scans local prefixes and hosts a LAN Vault Hub on this device.',
    },
    {
      id: 'hub',
      title: 'Hub Server Only',
      desc: 'Ideal for a MacBook Pro, NAS, or home PC receiving backups over LAN.',
    },
    {
      id: 'agent',
      title: 'Sender Agent Only',
      desc: 'Ideal for Linux / Steam Deck pushing local prefixes to a remote Hub.',
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-white">Network &amp; Settings</h1>
          <p className="mt-1 text-sm text-slate-400">
            Configure Hub/Agent LAN roles, pairing credentials, debounced Auto-Watch, scheduled sync, and storage retention.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void handleSave()}
          disabled={saving}
          className="inline-flex items-center gap-2 self-start rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
        >
          <Save className="h-4 w-4" />
          {saving ? 'Saving...' : 'Save Settings'}
        </button>
      </div>

      {/* Operating Mode */}
      <section className="rounded-2xl border border-slate-800 bg-slate-900/50 p-5">
        <h2 className="text-sm font-semibold text-white">Operating Mode</h2>
        <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-3">
          {modes.map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() =>
                setDraft({
                  ...draft,
                  mode: m.id,
                  useRemoteHub: m.id === 'agent' ? true : m.id === 'hub' ? false : draft.useRemoteHub,
                })
              }
              className={`rounded-xl border p-3.5 text-left transition ${
                draft.mode === m.id
                  ? 'border-indigo-500 bg-indigo-500/10'
                  : 'border-slate-800 bg-slate-950/60 hover:border-slate-700'
              }`}
            >
              <div className="text-sm font-semibold text-white">{m.title}</div>
              <p className="mt-1 text-xs text-slate-400">{m.desc}</p>
            </button>
          ))}
        </div>

        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="block text-xs font-medium text-slate-400">Device Name</label>
            <input
              type="text"
              value={draft.deviceName}
              onChange={(e) => setDraft({ ...draft, deviceName: e.target.value })}
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-indigo-500 focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-400">
              Vault Storage Directory
            </label>
            <input
              type="text"
              value={draft.vaultDir}
              onChange={(e) => setDraft({ ...draft, vaultDir: e.target.value })}
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white focus:border-indigo-500 focus:outline-none"
            />
          </div>
        </div>
      </section>

      {/* Hub LAN Hosting Info */}
      {draft.mode !== 'agent' && (
        <section className="rounded-2xl border border-slate-800 bg-slate-900/50 p-5">
          <div className="flex items-center gap-2">
            <Shield className="h-4 w-4 text-emerald-400" />
            <h2 className="text-sm font-semibold text-white">This Hub&apos;s LAN Connection Details</h2>
          </div>
          <p className="mt-1 text-xs text-slate-400">
            Enter this URL and Pairing Token on your Linux / Steam Deck sender machine to back up prefixes to this device over Wi-Fi or Ethernet.
          </p>

          <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-slate-400">LAN Hub URL(s)</label>
              <div className="mt-1 space-y-1.5">
                {(status?.lanUrls.length ? status.lanUrls : [`http://localhost:${draft.port}`]).map(
                  (url) => (
                    <div
                      key={url}
                      className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950 px-3 py-2"
                    >
                      <code className="text-xs text-sky-300">{url}</code>
                      <button
                        type="button"
                        onClick={() => void copyText(url, url)}
                        className="text-slate-400 hover:text-white"
                      >
                        {copiedField === url ? (
                          <Check className="h-4 w-4 text-emerald-400" />
                        ) : (
                          <Copy className="h-4 w-4" />
                        )}
                      </button>
                    </div>
                  )
                )}
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-400">Hub Pairing Token</label>
              <div className="mt-1 flex items-center gap-2">
                <div className="flex flex-1 items-center justify-between rounded-lg border border-slate-800 bg-slate-950 px-3 py-2">
                  <code className="truncate text-xs text-amber-300">{draft.hubAccessToken}</code>
                  <button
                    type="button"
                    onClick={() => void copyText('token', draft.hubAccessToken)}
                    className="ml-2 text-slate-400 hover:text-white"
                  >
                    {copiedField === 'token' ? (
                      <Check className="h-4 w-4 text-emerald-400" />
                    ) : (
                      <Copy className="h-4 w-4" />
                    )}
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => void onRegenerateToken()}
                  title="Generate a new Hub token"
                  className="rounded-lg border border-slate-700 bg-slate-900 p-2 text-slate-300 hover:bg-slate-800"
                >
                  <RefreshCw className="h-4 w-4" />
                </button>
              </div>
              <label className="mt-2.5 inline-flex cursor-pointer items-center gap-2 text-xs text-slate-300">
                <input
                  type="checkbox"
                  checked={draft.requireLanToken}
                  onChange={(e) => setDraft({ ...draft, requireLanToken: e.target.checked })}
                  className="rounded border-slate-700 bg-slate-900 text-indigo-500"
                />
                Require Pairing Token for LAN peers (Recommended)
              </label>
            </div>
          </div>
        </section>
      )}

      {/* Remote LAN Hub Target */}
      {draft.mode !== 'hub' && (
        <section className="rounded-2xl border border-slate-800 bg-slate-900/50 p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Wifi className="h-4 w-4 text-sky-400" />
              <h2 className="text-sm font-semibold text-white">Remote LAN Hub Target</h2>
            </div>

            <button
              type="button"
              onClick={() => void handleScanLan()}
              disabled={scanningLan}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50"
            >
              <Radio className={`h-3.5 w-3.5 text-sky-400 ${scanningLan ? 'animate-pulse' : ''}`} />
              {scanningLan ? 'Scanning LAN...' : 'Scan LAN for Hubs'}
            </button>
          </div>

          {draft.mode === 'combined' && (
            <label className="mt-3 inline-flex cursor-pointer items-center gap-2 text-xs text-slate-300">
              <input
                type="checkbox"
                checked={draft.useRemoteHub}
                onChange={(e) => setDraft({ ...draft, useRemoteHub: e.target.checked })}
                className="rounded border-slate-700 bg-slate-900 text-indigo-500"
              />
              Push local backups to a remote Hub instead of this device&apos;s local Vault
            </label>
          )}

          {discoveredHubs.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-2">
              {discoveredHubs.map((hub) => (
                <button
                  key={hub.url}
                  type="button"
                  onClick={() =>
                    setDraft({ ...draft, useRemoteHub: true, remoteHubUrl: hub.url })
                  }
                  className="rounded-lg border border-sky-500/40 bg-sky-500/10 px-3 py-1.5 text-xs text-sky-200 hover:bg-sky-500/20"
                >
                  {hub.name} ({hub.url})
                </button>
              ))}
            </div>
          )}

          {(draft.mode === 'agent' || draft.useRemoteHub) && (
            <div className="mt-4 space-y-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-slate-400">
                    Remote Hub URL
                  </label>
                  <input
                    type="text"
                    value={draft.remoteHubUrl}
                    onChange={(e) => setDraft({ ...draft, remoteHubUrl: e.target.value })}
                    placeholder="http://192.168.1.50:4780"
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white placeholder-slate-600 focus:border-indigo-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-400">
                    Remote Hub Pairing Token
                  </label>
                  <input
                    type="password"
                    value={draft.remoteHubToken}
                    onChange={(e) => setDraft({ ...draft, remoteHubToken: e.target.value })}
                    placeholder="Paste Hub Pairing Token"
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white placeholder-slate-600 focus:border-indigo-500 focus:outline-none"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => void handleTestConnection()}
                  disabled={!draft.remoteHubUrl || testingConn}
                  className="rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-700 disabled:opacity-50"
                >
                  {testingConn ? 'Testing...' : 'Test Connection'}
                </button>

                {connResult && (
                  <span
                    className={`inline-flex items-center gap-1.5 text-xs ${
                      connResult.ok ? 'text-emerald-300' : 'text-rose-300'
                    }`}
                  >
                    {connResult.ok ? (
                      <CheckCircle2 className="h-4 w-4" />
                    ) : (
                      <AlertCircle className="h-4 w-4" />
                    )}
                    {connResult.message}
                  </span>
                )}
              </div>
            </div>
          )}
        </section>
      )}

      {/* Automation & Storage */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section className="rounded-2xl border border-slate-800 bg-slate-900/50 p-5">
          <div className="flex items-center gap-2">
            <Clock className="h-4 w-4 text-amber-400" />
            <h2 className="text-sm font-semibold text-white">Auto-Watch &amp; Scheduled Sync</h2>
          </div>

          <div className="mt-4 space-y-4">
            <label className="flex cursor-pointer items-start gap-3">
              <input
                type="checkbox"
                checked={draft.autoWatchEnabled}
                onChange={(e) => setDraft({ ...draft, autoWatchEnabled: e.target.checked })}
                className="mt-0.5 rounded border-slate-700 bg-slate-900 text-indigo-500"
              />
              <div>
                <div className="text-sm font-medium text-slate-200">
                  Enable Auto-Watch for selected prefixes
                </div>
                <div className="text-xs text-slate-400">
                  Automatically backs up a selected prefix after file changes settle.
                </div>
              </div>
            </label>

            <div>
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-400">Auto-Watch Quiet Debounce Window</span>
                <span className="font-mono font-semibold text-indigo-300">
                  {draft.autoWatchDebounceSec}s
                </span>
              </div>
              <input
                type="range"
                min={10}
                max={300}
                step={5}
                value={draft.autoWatchDebounceSec}
                onChange={(e) =>
                  setDraft({ ...draft, autoWatchDebounceSec: Number(e.target.value) })
                }
                className="mt-2 w-full accent-indigo-500"
              />
              <p className="mt-1 text-[11px] text-slate-500">
                Waits this many seconds after the last file write so backups trigger cleanly after saving or exiting a game.
              </p>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-400">
                Scheduled Periodic Sync
              </label>
              <select
                value={draft.scheduleIntervalMin}
                onChange={(e) =>
                  setDraft({ ...draft, scheduleIntervalMin: Number(e.target.value) })
                }
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-indigo-500 focus:outline-none"
              >
                <option value={0}>Off (Manual / Auto-Watch only)</option>
                <option value={30}>Every 30 minutes</option>
                <option value={60}>Every 1 hour</option>
                <option value={360}>Every 6 hours</option>
                <option value={1440}>Every 24 hours</option>
              </select>
            </div>
          </div>
        </section>

        <section className="rounded-2xl border border-slate-800 bg-slate-900/50 p-5">
          <div className="flex items-center gap-2">
            <FolderCog className="h-4 w-4 text-purple-400" />
            <h2 className="text-sm font-semibold text-white">Detection &amp; Retention</h2>
          </div>

          <div className="mt-4 space-y-4">
            <div>
              <label className="block text-xs font-medium text-slate-400">
                Snapshots Retained Per Game
              </label>
              <input
                type="number"
                min={1}
                max={100}
                value={draft.retentionCount}
                onChange={(e) =>
                  setDraft({ ...draft, retentionCount: Math.max(1, Number(e.target.value) || 1) })
                }
                className="mt-1 w-32 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-indigo-500 focus:outline-none"
              />
              <p className="mt-1 text-[11px] text-slate-500">
                Older snapshots beyond this limit are automatically pruned per game to save disk space.
              </p>
            </div>

            <label className="flex cursor-pointer items-start gap-3">
              <input
                type="checkbox"
                checked={draft.enableOnlineCloudCheck}
                onChange={(e) =>
                  setDraft({ ...draft, enableOnlineCloudCheck: e.target.checked })
                }
                className="mt-0.5 rounded border-slate-700 bg-slate-900 text-indigo-500"
              />
              <div>
                <div className="text-sm font-medium text-slate-200">
                  Online Steam Store Cloud Sync Check
                </div>
                <div className="text-xs text-slate-400">
                  Queries <code className="text-slate-300">store.steampowered.com</code> (cached locally for 30 days) when local <code className="text-slate-300">remotecache.vdf</code> isn&apos;t found. Disable for strict offline mode.
                </div>
              </div>
            </label>
          </div>
        </section>
      </div>
    </div>
  );
}
