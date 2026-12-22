'use client';

import { useEffect, useRef } from 'react';
import type { BoardObject } from '@mirro/shared';
import type { Bounds } from '@/canvas/types';

interface MinimapProps {
  objects: BoardObject[];
  viewport: Bounds;
  onPanTo: (worldX: number, worldY: number) => void;
}

const MAP_W = 168;
const MAP_H = 112;
const PAD = 16;

export function Minimap({ objects, viewport, onPanTo }: MinimapProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const transformRef = useRef<{ minX: number; minY: number; scale: number; ox: number; oy: number }>({
    minX: 0,
    minY: 0,
    scale: 0.1,
    ox: 0,
    oy: 0,
  });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, MAP_W, MAP_H);
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(0, 0, MAP_W, MAP_H);

    // Combine objects and current viewport into minimap world bounds
    let minX = viewport.minX;
    let minY = viewport.minY;
    let maxX = viewport.maxX;
    let maxY = viewport.maxY;
    for (const o of objects) {
      if (o.type === 'connector') continue;
      minX = Math.min(minX, o.x);
      minY = Math.min(minY, o.y);
      maxX = Math.max(maxX, o.x + o.w);
      maxY = Math.max(maxY, o.y + o.h);
    }
    const worldW = Math.max(400, maxX - minX);
    const worldH = Math.max(300, maxY - minY);
    const scale = Math.min((MAP_W - PAD) / worldW, (MAP_H - PAD) / worldH);
    const ox = (MAP_W - worldW * scale) / 2;
    const oy = (MAP_H - worldH * scale) / 2;
    transformRef.current = { minX, minY, scale, ox, oy };

    // Draw objects
    for (const o of objects) {
      if (o.type === 'connector') continue;
      const x = ox + (o.x - minX) * scale;
      const y = oy + (o.y - minY) * scale;
      const w = Math.max(2, o.w * scale);
      const h = Math.max(2, o.h * scale);
      ctx.fillStyle = o.type === 'frame' ? 'rgba(148,163,184,0.28)' : o.color || '#cbd5e1';
      ctx.fillRect(x, y, w, h);
    }

    // Draw viewport indicator rectangle
    const vx = ox + (viewport.minX - minX) * scale;
    const vy = oy + (viewport.minY - minY) * scale;
    const vw = Math.max(8, (viewport.maxX - viewport.minX) * scale);
    const vh = Math.max(6, (viewport.maxY - viewport.minY) * scale);
    ctx.strokeStyle = '#2563eb';
    ctx.lineWidth = 1.5;
    ctx.fillStyle = 'rgba(37,99,235,0.08)';
    ctx.fillRect(vx, vy, vw, vh);
    ctx.strokeRect(vx, vy, vw, vh);
  }, [objects, viewport]);

  function handlePointer(evt: React.PointerEvent<HTMLCanvasElement>) {
    if (evt.buttons !== 1 && evt.type === 'pointermove') return;
    const rect = evt.currentTarget.getBoundingClientRect();
    const mx = evt.clientX - rect.left;
    const my = evt.clientY - rect.top;
    const { minX, minY, scale, ox, oy } = transformRef.current;
    onPanTo(minX + (mx - ox) / scale, minY + (my - oy) / scale);
  }

  return (
    <div className="fixed bottom-4 left-4 z-20 hidden sm:block overflow-hidden rounded-xl border border-slate-200 bg-white/95 p-1 shadow-hud backdrop-blur">
      <canvas
        ref={canvasRef}
        width={MAP_W}
        height={MAP_H}
        onPointerDown={handlePointer}
        onPointerMove={handlePointer}
        className="block cursor-pointer rounded-lg"
        title="Click or drag to pan"
      />
    </div>
  );
}
