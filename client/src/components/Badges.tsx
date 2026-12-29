import {
  Cloud,
  CloudOff,
  HelpCircle,
  CheckCircle2,
  AlertCircle,
  Clock,
  Gamepad2,
  FolderOpen,
  Cpu,
  ExternalLink,
  Lock,
} from 'lucide-react';
import type { CloudSyncStatus, GameSource, PrefixSyncState } from '../../../shared/types';

export function SourceBadge({ source }: { source: GameSource }) {
  switch (source) {
    case 'steam':
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-sky-500/15 px-2.5 py-0.5 text-xs font-medium text-sky-300 ring-1 ring-inset ring-sky-500/30">
          <Gamepad2 className="h-3 w-3" />
          Steam
        </span>
      );
    case 'non-steam':
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2.5 py-0.5 text-xs font-medium text-amber-300 ring-1 ring-inset ring-amber-500/30">
          <ExternalLink className="h-3 w-3" />
          Non-Steam
        </span>
      );
    case 'manual':
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-purple-500/15 px-2.5 py-0.5 text-xs font-medium text-purple-300 ring-1 ring-inset ring-purple-500/30">
          <FolderOpen className="h-3 w-3" />
          Manual
        </span>
      );
    case 'runtime':
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-slate-700/60 px-2.5 py-0.5 text-xs font-medium text-slate-300 ring-1 ring-inset ring-slate-600">
          <Cpu className="h-3 w-3" />
          Runtime
        </span>
      );
  }
}

export function CloudSyncBadge({
  status,
  reason,
}: {
  status: CloudSyncStatus;
  reason?: string;
}) {
  switch (status) {
    case 'supported':
      return (
        <span
          title={reason}
          className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-xs font-medium text-emerald-300 ring-1 ring-inset ring-emerald-500/30"
        >
          <Cloud className="h-3 w-3" />
          Steam Cloud
        </span>
      );
    case 'unsupported':
      return (
        <span
          title={reason}
          className="inline-flex items-center gap-1 rounded-full bg-rose-500/15 px-2.5 py-0.5 text-xs font-medium text-rose-300 ring-1 ring-inset ring-rose-500/30"
        >
          <CloudOff className="h-3 w-3" />
          No Steam Cloud
        </span>
      );
    case 'unknown':
      return (
        <span
          title={reason}
          className="inline-flex items-center gap-1 rounded-full bg-slate-700/60 px-2.5 py-0.5 text-xs font-medium text-slate-300 ring-1 ring-inset ring-slate-600"
        >
          <HelpCircle className="h-3 w-3" />
          Cloud Unknown
        </span>
      );
  }
}

export function SyncStateBadge({
  state,
  isLocked,
}: {
  state: PrefixSyncState;
  isLocked?: boolean;
}) {
  return (
    <div className="inline-flex items-center gap-1.5">
      {isLocked && (
        <span
          title="pfx.lock was recently active — game may be running"
          className="inline-flex items-center gap-1 rounded-full bg-amber-500/20 px-2 py-0.5 text-xs font-medium text-amber-300"
        >
          <Lock className="h-3 w-3" />
          Active
        </span>
      )}
      {state === 'synced' && (
        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-xs font-medium text-emerald-300">
          <CheckCircle2 className="h-3 w-3" />
          Synced
        </span>
      )}
      {state === 'modified' && (
        <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2.5 py-0.5 text-xs font-medium text-amber-300">
          <Clock className="h-3 w-3" />
          Modified
        </span>
      )}
      {state === 'never' && (
        <span className="inline-flex items-center gap-1 rounded-full bg-slate-800 px-2.5 py-0.5 text-xs font-medium text-slate-400">
          Not Backed Up
        </span>
      )}
      {state === 'error' && (
        <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/15 px-2.5 py-0.5 text-xs font-medium text-rose-300">
          <AlertCircle className="h-3 w-3" />
          Error
        </span>
      )}
    </div>
  );
}
