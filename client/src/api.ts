import type {
  ActivityLogEntry,
  AppConfig,
  DiscoveredHub,
  ImportConflictPolicy,
  PackageImportResult,
  PackageInspectResult,
  PrefixScanResponse,
  SystemStatus,
  VaultOverview,
} from '../../shared/types';

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `Request failed (${res.status})`);
  }
  return data as T;
}

export const api = {
  getStatus: () => requestJson<SystemStatus>('/api/status'),
  getConfig: () => requestJson<AppConfig>('/api/config'),
  updateConfig: (patch: Partial<AppConfig>) =>
    requestJson<AppConfig>('/api/config', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),
  regenerateHubToken: () =>
    requestJson<{ hubAccessToken: string }>('/api/config/regenerate-token', {
      method: 'POST',
    }),
  discoverHubs: () => requestJson<{ hubs: DiscoveredHub[] }>('/api/lan/discover'),
  testHubConnection: (url: string, token: string) =>
    requestJson<{
      ok: boolean;
      hubName?: string;
      platform?: string;
      totalGames?: number;
      error?: string;
    }>('/api/hub/test-connection', {
      method: 'POST',
      body: JSON.stringify({ url, token }),
    }),

  getPrefixes: () => requestJson<PrefixScanResponse>('/api/local/prefixes'),
  rescanPrefixes: (refreshCloud = false) =>
    requestJson<PrefixScanResponse>('/api/local/rescan', {
      method: 'POST',
      body: JSON.stringify({ refreshCloud }),
    }),
  updateSelection: (selectedAppIds: string[]) =>
    requestJson<{ selectedAppIds: string[] }>('/api/local/selection', {
      method: 'PUT',
      body: JSON.stringify({ selectedAppIds }),
    }),
  syncPrefixes: (appIds?: string[], force = false) =>
    requestJson<{
      results: Array<{
        appId: string;
        gameName: string;
        status: 'backed-up' | 'skipped' | 'error';
        message: string;
      }>;
    }>('/api/local/sync', {
      method: 'POST',
      body: JSON.stringify({ appIds, force }),
    }),
  restorePrefix: (payload: {
    appId: string;
    snapshotId?: string;
    targetPrefixPath?: string;
    createSafetyBackup?: boolean;
  }) =>
    requestJson<{
      appId: string;
      snapshotId: string;
      restoredPath: string;
      safetyBackupPath?: string;
      warnings: string[];
    }>('/api/local/restore', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getVaultOverview: () => requestJson<VaultOverview>('/api/vault/overview'),
  deleteSnapshot: (appId: string, snapshotId: string) =>
    requestJson<{ deleted: boolean }>(
      `/api/vault/snapshots/${encodeURIComponent(appId)}/${encodeURIComponent(snapshotId)}`,
      { method: 'DELETE' }
    ),
  deleteGameVault: (appId: string) =>
    requestJson<{ deletedCount: number }>(`/api/vault/games/${encodeURIComponent(appId)}`, {
      method: 'DELETE',
    }),

  getActivity: () => requestJson<{ entries: ActivityLogEntry[] }>('/api/activity'),

  async exportPackage(appIds: string[], scope: 'latest' | 'all'): Promise<{ filename: string }> {
    const res = await fetch('/api/packages/export', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appIds, scope }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error((err as { error?: string }).error || `Export failed (${res.status})`);
    }
    const cd = res.headers.get('Content-Disposition') || '';
    const match = cd.match(/filename="([^"]+)"/);
    const filename = match ? match[1] : 'protoncloud-export.pcloud.tar';

    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    return { filename };
  },

  async inspectPackage(file: File): Promise<PackageInspectResult> {
    const res = await fetch('/api/packages/inspect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-tar' },
      body: file,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error((data as { error?: string }).error || `Inspect failed (${res.status})`);
    }
    return data as PackageInspectResult;
  },

  async importPackage(file: File, policy: ImportConflictPolicy): Promise<PackageImportResult> {
    const res = await fetch(`/api/packages/import?policy=${encodeURIComponent(policy)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-tar' },
      body: file,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error((data as { error?: string }).error || `Import failed (${res.status})`);
    }
    return data as PackageImportResult;
  },
};

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

export function formatDateTime(iso?: string): string {
  if (!iso) return 'Never';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}
