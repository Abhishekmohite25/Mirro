'use client';

import { Keyboard, X } from 'lucide-react';

interface ShortcutsModalProps {
  onClose: () => void;
}

const SHORTCUTS: Array<{ keys: string; action: string }> = [
  { keys: 'V / H', action: 'Select tool / Hand pan tool' },
  { keys: 'S / R / O', action: 'Sticky note / Rectangle / Ellipse' },
  { keys: 'T / C / F', action: 'Text / Connector / Frame' },
  { keys: 'Space + Drag', action: 'Temporary pan canvas' },
  { keys: 'Ctrl/Cmd + Scroll', action: 'Cursor-centered zoom' },
  { keys: 'Double-Click', action: 'Inline Y.Text edit on any object' },
  { keys: 'Ctrl/Cmd + Z / Y', action: 'Undo / Redo (includes AI edits)' },
  { keys: 'Ctrl/Cmd + C / V / D', action: 'Copy / Paste / Duplicate selection' },
  { keys: 'Ctrl/Cmd + A', action: 'Select all objects on board' },
  { keys: 'Arrow Keys (Shift)', action: 'Nudge 2px (or 12px with Shift)' },
  { keys: '] / [', action: 'Bring to front / Send to back' },
  { keys: 'G', action: 'Toggle 16px snap-to-grid' },
  { keys: 'Delete / Backspace', action: 'Delete selected objects' },
  { keys: '?', action: 'Toggle this shortcuts modal' },
];

export function ShortcutsModal({ onClose }: ShortcutsModalProps) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-sm p-4">
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <Keyboard className="h-4 w-4 text-blue-600" />
            Keyboard Shortcuts
          </div>
          <button onClick={onClose} className="rounded-lg p-1 text-slate-400 hover:bg-slate-100">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="max-h-[65vh] overflow-y-auto divide-y divide-slate-100 px-5 py-2">
          {SHORTCUTS.map((s) => (
            <div key={s.keys} className="flex items-center justify-between py-2.5 text-xs">
              <span className="text-slate-600">{s.action}</span>
              <kbd className="rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-[11px] font-semibold text-slate-700">
                {s.keys}
              </kbd>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
