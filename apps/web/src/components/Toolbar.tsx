'use client';

import {
  ArrowDownToLine,
  ArrowUpToLine,
  Circle,
  Copy,
  Frame,
  Hand,
  MousePointer2,
  MoveRight,
  Square,
  StickyNote,
  Trash2,
  Type,
} from 'lucide-react';
import { STICKY_PALETTE } from '@mirro/shared';
import type { ToolMode } from '@/canvas/types';

interface ToolbarProps {
  tool: ToolMode;
  onToolChange: (tool: ToolMode) => void;
  hasSelection: boolean;
  readOnly: boolean;
  onColorPick: (color: string) => void;
  onDuplicate: () => void;
  onBringToFront: () => void;
  onSendToBack: () => void;
  onDelete: () => void;
}

const TOOLS: Array<{ id: ToolMode; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'select', label: 'Select (V)', icon: MousePointer2 },
  { id: 'hand', label: 'Pan (Space)', icon: Hand },
  { id: 'sticky', label: 'Sticky Note', icon: StickyNote },
  { id: 'rect', label: 'Rectangle', icon: Square },
  { id: 'ellipse', label: 'Ellipse', icon: Circle },
  { id: 'text', label: 'Text', icon: Type },
  { id: 'connector', label: 'Connector', icon: MoveRight },
  { id: 'frame', label: 'Frame', icon: Frame },
];

export function Toolbar({
  tool,
  onToolChange,
  hasSelection,
  readOnly,
  onColorPick,
  onDuplicate,
  onBringToFront,
  onSendToBack,
  onDelete,
}: ToolbarProps) {
  return (
    <div className="fixed left-4 top-1/2 -translate-y-1/2 z-20 flex flex-col gap-1.5 rounded-2xl bg-white/95 backdrop-blur border border-slate-200 p-2 shadow-hud">
      {TOOLS.map((t) => {
        const Icon = t.icon;
        const active = tool === t.id;
        const disabled = readOnly && t.id !== 'select' && t.id !== 'hand';
        return (
          <button
            key={t.id}
            title={disabled ? `${t.label} (Read-only)` : t.label}
            disabled={disabled}
            onClick={() => onToolChange(t.id)}
            className={`flex h-10 w-10 items-center justify-center rounded-xl transition ${
              active
                ? 'bg-blue-600 text-white shadow-sm'
                : disabled
                  ? 'text-slate-300 cursor-not-allowed'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
            }`}
          >
            <Icon className="h-4.5 w-4.5" />
          </button>
        );
      })}

      {hasSelection && !readOnly && (
        <>
          <div className="my-1 h-px bg-slate-200" />
          <div className="flex flex-col items-center gap-1.5 py-0.5">
            {STICKY_PALETTE.slice(0, 5).map((hex) => (
              <button
                key={hex}
                title={`Color ${hex}`}
                onClick={() => onColorPick(hex)}
                style={{ backgroundColor: hex }}
                className="h-5 w-5 rounded-full border border-slate-300 hover:scale-110 transition"
              />
            ))}
          </div>
          <div className="my-0.5 h-px bg-slate-200" />
          <button
            title="Duplicate (Ctrl+D)"
            onClick={onDuplicate}
            className="flex h-9 w-10 items-center justify-center rounded-xl text-slate-600 hover:bg-slate-100 transition"
          >
            <Copy className="h-4 w-4" />
          </button>
          <button
            title="Bring to Front (])"
            onClick={onBringToFront}
            className="flex h-9 w-10 items-center justify-center rounded-xl text-slate-600 hover:bg-slate-100 transition"
          >
            <ArrowUpToLine className="h-4 w-4" />
          </button>
          <button
            title="Send to Back ([)"
            onClick={onSendToBack}
            className="flex h-9 w-10 items-center justify-center rounded-xl text-slate-600 hover:bg-slate-100 transition"
          >
            <ArrowDownToLine className="h-4 w-4" />
          </button>
          <button
            title="Delete selected (Del)"
            onClick={onDelete}
            className="flex h-9 w-10 items-center justify-center rounded-xl text-rose-600 hover:bg-rose-50 transition"
          >
            <Trash2 className="h-4 w-4" />
          </button>
        </>
      )}
    </div>
  );
}
