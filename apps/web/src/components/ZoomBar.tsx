'use client';

import { Maximize2, Minus, Plus } from 'lucide-react';

interface ZoomBarProps {
  zoom: number;
  objectCount: number;
  fps: number;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onFit: () => void;
}

export function ZoomBar({ zoom, objectCount, fps, onZoomIn, onZoomOut, onFit }: ZoomBarProps) {
  return (
    <div className="fixed bottom-4 right-4 z-20 flex items-center gap-2 rounded-xl bg-white/95 backdrop-blur border border-slate-200 px-3 py-1.5 shadow-hud text-xs text-slate-600">
      <span className="hidden sm:inline font-medium text-slate-500">
        {objectCount} objs · {fps} FPS
      </span>
      <div className="hidden sm:block h-4 w-px bg-slate-200" />
      <button onClick={onZoomOut} title="Zoom out" className="p-1 rounded hover:bg-slate-100">
        <Minus className="h-3.5 w-3.5" />
      </button>
      <span className="w-11 text-center font-semibold text-slate-800">
        {Math.round(zoom * 100)}%
      </span>
      <button onClick={onZoomIn} title="Zoom in" className="p-1 rounded hover:bg-slate-100">
        <Plus className="h-3.5 w-3.5" />
      </button>
      <button onClick={onFit} title="Fit to content" className="p-1 rounded hover:bg-slate-100">
        <Maximize2 className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
