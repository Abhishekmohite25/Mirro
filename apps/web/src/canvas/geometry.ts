import type { AnchorSide, BoardObject } from '@mirro/shared';
import type { Bounds, Camera, Point } from './types';

export function screenToWorld(sx: number, sy: number, camera: Camera): Point {
  return {
    x: sx / camera.zoom + camera.x,
    y: sy / camera.zoom + camera.y,
  };
}

export function worldToScreen(wx: number, wy: number, camera: Camera): Point {
  return {
    x: (wx - camera.x) * camera.zoom,
    y: (wy - camera.y) * camera.zoom,
  };
}

export function computeObjectCenter(obj: BoardObject): Point {
  return { x: obj.x + obj.w / 2, y: obj.y + obj.h / 2 };
}

export function computeAnchorPoint(
  obj: BoardObject,
  side: AnchorSide | null,
  targetPoint?: Point,
): Point {
  const cx = obj.x + obj.w / 2;
  const cy = obj.y + obj.h / 2;

  let chosen = side ?? 'auto';
  if (chosen === 'auto' && targetPoint) {
    const dx = targetPoint.x - cx;
    const dy = targetPoint.y - cy;
    if (Math.abs(dx) > Math.abs(dy)) {
      chosen = dx >= 0 ? 'right' : 'left';
    } else {
      chosen = dy >= 0 ? 'bottom' : 'top';
    }
  }

  switch (chosen) {
    case 'top':
      return { x: cx, y: obj.y };
    case 'bottom':
      return { x: cx, y: obj.y + obj.h };
    case 'left':
      return { x: obj.x, y: cy };
    case 'right':
    default:
      return { x: obj.x + obj.w, y: cy };
  }
}

export function computeConnectorEndpoints(
  connector: BoardObject,
  objectsById: Map<string, BoardObject>,
): { start: Point; end: Point } {
  const fromObj = connector.fromId ? objectsById.get(connector.fromId) : undefined;
  const toObj = connector.toId ? objectsById.get(connector.toId) : undefined;

  const fallbackStart = { x: connector.x, y: connector.y };
  const fallbackEnd = { x: connector.x + connector.w, y: connector.y + connector.h };

  const targetHint = toObj ? computeObjectCenter(toObj) : fallbackEnd;
  const sourceHint = fromObj ? computeObjectCenter(fromObj) : fallbackStart;

  const start = fromObj ? computeAnchorPoint(fromObj, connector.fromAnchor, targetHint) : fallbackStart;
  const end = toObj ? computeAnchorPoint(toObj, connector.toAnchor, sourceHint) : fallbackEnd;

  return { start, end };
}

export function getObjectBounds(
  obj: BoardObject,
  objectsById: Map<string, BoardObject>,
): Bounds {
  if (obj.type === 'connector') {
    const { start, end } = computeConnectorEndpoints(obj, objectsById);
    return {
      minX: Math.min(start.x, end.x) - 14,
      minY: Math.min(start.y, end.y) - 14,
      maxX: Math.max(start.x, end.x) + 14,
      maxY: Math.max(start.y, end.y) + 14,
    };
  }
  return {
    minX: obj.x,
    minY: obj.y,
    maxX: obj.x + obj.w,
    maxY: obj.y + obj.h,
  };
}

export function distanceToSegment(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

export function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string[] {
  if (!text) return [];
  const paragraphs = text.split('\n');
  const lines: string[] = [];
  const safeMax = Math.max(20, maxWidth);

  for (const para of paragraphs) {
    if (para.trim() === '') {
      lines.push('');
      continue;
    }
    const words = para.split(/\s+/);
    let current = '';
    for (const word of words) {
      const test = current ? `${current} ${word}` : word;
      if (ctx.measureText(test).width <= safeMax || !current) {
        current = test;
      } else {
        lines.push(current);
        current = word;
      }
    }
    if (current) lines.push(current);
  }
  return lines;
}

export function computeObjectsBoundingBox(
  objects: BoardObject[],
  objectsById: Map<string, BoardObject>,
): Bounds | null {
  if (objects.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const obj of objects) {
    const b = getObjectBounds(obj, objectsById);
    minX = Math.min(minX, b.minX);
    minY = Math.min(minY, b.minY);
    maxX = Math.max(maxX, b.maxX);
    maxY = Math.max(maxY, b.maxY);
  }
  return { minX, minY, maxX, maxY };
}
