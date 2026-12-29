import {
  Activity,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Info,
  RefreshCw,
} from 'lucide-react';
import type { ActivityLogEntry } from '../../../shared/types';
import { formatDateTime } from '../api';

interface ActivityViewProps {
  entries: ActivityLogEntry[];
  onRefresh: () => Promise<void>;
}

export function ActivityView({ entries, onRefresh }: ActivityViewProps) {
  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-white">Activity Log</h1>
          <p className="mt-1 text-sm text-slate-400">
            History of scans, backups, deduplicated skips, restores, watcher triggers, and package transfers.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void onRefresh()}
          className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 text-sm font-medium text-slate-200 hover:bg-slate-800"
        >
          <RefreshCw className="h-4 w-4" />
          Refresh
        </button>
      </div>

      {entries.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-800 bg-slate-900/30 px-6 py-14 text-center">
          <Activity className="mx-auto h-10 w-10 text-slate-600" />
          <p className="mt-3 text-sm text-slate-400">No activity recorded yet.</p>
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900/50 divide-y divide-slate-800/80">
          {entries.map((entry) => (
            <div key={entry.id} className="flex items-start gap-3 p-3.5 text-sm">
              <div className="mt-0.5 shrink-0">
                {entry.status === 'success' && (
                  <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                )}
                {entry.status === 'warning' && (
                  <AlertTriangle className="h-4 w-4 text-amber-400" />
                )}
                {entry.status === 'error' && <XCircle className="h-4 w-4 text-rose-400" />}
                {entry.status === 'info' && <Info className="h-4 w-4 text-sky-400" />}
              </div>

              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-slate-100">{entry.message}</span>
                  <span className="font-mono text-[11px] text-slate-500">
                    {formatDateTime(entry.timestamp)}
                  </span>
                </div>
                {entry.details && (
                  <p className="mt-0.5 break-all font-mono text-xs text-slate-400">
                    {entry.details}
                  </p>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
