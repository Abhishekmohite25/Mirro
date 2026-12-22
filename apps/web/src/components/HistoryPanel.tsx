'use client';

import { useState } from 'react';
import { History, RotateCcw, Save, X } from 'lucide-react';
import type { Role, SnapshotMetaDto } from '@mirro/shared';
import { api } from '@/lib/api';

interface HistoryPanelProps {
  boardId: string;
  role: Role;
  versions: SnapshotMetaDto[];
  onRefresh: () => void;
  onNotify: (msg: string) => void;
  onClose: () => void;
}

export function HistoryPanel({
  boardId,
  role,
  versions,
  onRefresh,
  onNotify,
  onClose,
}: HistoryPanelProps) {
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const canManage = role === 'owner' || role === 'editor';

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await api.createCheckpoint(boardId, label.trim() || 'Checkpoint');
      setLabel('');
      onRefresh();
      onNotify('Saved snapshot checkpoint');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to save checkpoint');
    } finally {
      setBusy(false);
    }
  }

  async function handleRestore(v: SnapshotMetaDto) {
    setBusy(true);
    try {
      await api.restoreVersion(boardId, v.id);
      onRefresh();
      onNotify(`Restored "${v.label ?? v.reason}" (CRDT forward diff)`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Restore failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <aside className="fixed top-20 right-4 bottom-16 w-[320px] z-30 flex flex-col rounded-2xl bg-white/98 backdrop-blur border border-slate-200 shadow-hud overflow-hidden">
      <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
        <div className="flex items-center gap-2">
          <History className="h-4 w-4 text-slate-700" />
          <h2 className="text-sm font-semibold text-slate-900">Version History</h2>
        </div>
        <button onClick={onClose} className="rounded-lg p-1 text-slate-400 hover:bg-slate-100">
          <X className="h-4 w-4" />
        </button>
      </div>

      {canManage && (
        <form onSubmit={handleSave} className="border-b border-slate-200 p-3 flex gap-1.5">
          <input
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="Checkpoint name..."
            className="flex-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs focus:border-blue-500 focus:outline-none"
          />
          <button
            type="submit"
            disabled={busy}
            className="flex items-center gap-1 rounded-lg bg-slate-900 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:bg-slate-300"
          >
            <Save className="h-3.5 w-3.5" />
            Save
          </button>
        </form>
      )}

      <div className="flex-1 overflow-y-auto p-3 space-y-2">
        {versions.length === 0 ? (
          <p className="py-8 text-center text-xs text-slate-400">
            No snapshots yet. Save a checkpoint or keep editing to trigger auto-compaction.
          </p>
        ) : (
          versions.map((v) => (
            <div key={v.id} className="rounded-xl border border-slate-200 p-3 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-xs font-semibold text-slate-800">
                  {v.label || v.reason}
                </span>
                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-500">
                  {v.objectCount} objs
                </span>
              </div>
              <div className="flex items-center justify-between text-[10px] text-slate-400">
                <span className="capitalize">{v.reason.replace('_', ' ')}</span>
                <span>{new Date(v.createdAt).toLocaleTimeString()}</span>
              </div>
              {canManage && (
                <button
                  onClick={() => handleRestore(v)}
                  disabled={busy}
                  className="mt-1 flex items-center gap-1 rounded-md border border-slate-300 px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  <RotateCcw className="h-3 w-3" />
                  Restore Version
                </button>
              )}
            </div>
          ))
        )}
      </div>
    </aside>
  );
}
