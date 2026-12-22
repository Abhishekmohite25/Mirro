import type { BoardObject } from '@mirro/shared';
import { computeConnectorEndpoints, wrapTextLines } from './geometry';
import type { SpatialIndex } from './spatial';
import type {
  Camera,
  ConnectorDraft,
  MarqueeBox,
  RemotePresence,
  RenderObject,
  ResizeHandle,
} from './types';

export interface RenderState {
  camera: Camera;
  width: number;
  height: number;
  objectsById: Map<string, RenderObject>;
  spatial: SpatialIndex;
  selectedIds: Set<string>;
  commentCounts: Map<string, number>;
  marquee: MarqueeBox | null;
  connectorDraft: ConnectorDraft | null;
  remotePresence: RemotePresence[];
  editingObjectId: string | null;
}

export function getResizeHandles(obj: BoardObject): Array<{ handle: ResizeHandle; x: number; y: number }> {
  const { x, y, w, h } = obj;
  return [
    { handle: 'nw', x, y },
    { handle: 'n', x: x + w / 2, y },
    { handle: 'ne', x: x + w, y },
    { handle: 'e', x: x + w, y: y + h / 2 },
    { handle: 'se', x: x + w, y: y + h },
    { handle: 's', x: x + w / 2, y: y + h },
    { handle: 'sw', x, y: y + h },
    { handle: 'w', x, y: y + h / 2 },
  ];
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function drawGrid(ctx: CanvasRenderingContext2D, camera: Camera, width: number, height: number): void {
  const baseStep = 32;
  let step = baseStep * camera.zoom;
  while (step < 18) step *= 2;
  while (step > 80) step /= 2;

  const offsetX = ((-camera.x * camera.zoom) % step + step) % step;
  const offsetY = ((-camera.y * camera.zoom) % step + step) % step;

  ctx.fillStyle = '#cbd5e1';
  const dotSize = camera.zoom < 0.4 ? 1.2 : 1.75;
  for (let x = offsetX; x < width; x += step) {
    for (let y = offsetY; y < height; y += step) {
      ctx.fillRect(x, y, dotSize, dotSize);
    }
  }
}

function getCachedLines(
  ctx: CanvasRenderingContext2D,
  obj: RenderObject,
  maxWidth: number,
): string[] {
  if (
    obj._wrappedLines &&
    obj._wrappedText === obj.text &&
    obj._wrappedWidth === Math.round(maxWidth)
  ) {
    return obj._wrappedLines;
  }
  const lines = wrapTextLines(ctx, obj.text, maxWidth);
  obj._wrappedLines = lines;
  obj._wrappedText = obj.text;
  obj._wrappedWidth = Math.round(maxWidth);
  return lines;
}

function drawObject(
  ctx: CanvasRenderingContext2D,
  obj: RenderObject,
  objectsById: Map<string, RenderObject>,
  zoom: number,
  isEditing: boolean,
  commentCount: number,
): void {
  // 3-tier Level-of-Detail (LOD) for silky 60 FPS at 2,000+ objects
  const isBirdseye = zoom < 0.15;
  const isMidLod = zoom >= 0.15 && zoom < 0.45;

  if (obj.type === 'connector') {
    const { start, end } = computeConnectorEndpoints(obj, objectsById);
    ctx.save();
    ctx.strokeStyle = obj.stroke || '#475569';
    ctx.lineWidth = Math.max(1.5, 2 / Math.max(0.5, zoom));
    ctx.beginPath();
    ctx.moveTo(start.x, start.y);
    ctx.lineTo(end.x, end.y);
    ctx.stroke();

    // Arrowhead
    const angle = Math.atan2(end.y - start.y, end.x - start.x);
    const headLen = 11;
    ctx.fillStyle = obj.stroke || '#475569';
    ctx.beginPath();
    ctx.moveTo(end.x, end.y);
    ctx.lineTo(end.x - headLen * Math.cos(angle - Math.PI / 6), end.y - headLen * Math.sin(angle - Math.PI / 6));
    ctx.lineTo(end.x - headLen * Math.cos(angle + Math.PI / 6), end.y - headLen * Math.sin(angle + Math.PI / 6));
    ctx.closePath();
    ctx.fill();

    // Label at midpoint (full LOD only)
    if (!isBirdseye && !isMidLod && obj.text && !isEditing) {
      const mx = (start.x + end.x) / 2;
      const my = (start.y + end.y) / 2;
      ctx.font = '500 12px Inter, system-ui, sans-serif';
      const tw = ctx.measureText(obj.text).width;
      ctx.fillStyle = 'rgba(255,255,255,0.92)';
      drawRoundedRect(ctx, mx - tw / 2 - 6, my - 10, tw + 12, 20, 4);
      ctx.fill();
      ctx.fillStyle = '#334155';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(obj.text, mx, my);
    }
    ctx.restore();
    return;
  }

  ctx.save();

  if (obj.type === 'frame') {
    ctx.fillStyle = obj.color || 'rgba(241, 245, 249, 0.72)';
    ctx.strokeStyle = obj.stroke || '#94a3b8';
    ctx.lineWidth = 1.5;
    drawRoundedRect(ctx, obj.x, obj.y, obj.w, obj.h, 12);
    ctx.fill();
    ctx.setLineDash([6, 4]);
    ctx.stroke();
    ctx.setLineDash([]);

    if (!isBirdseye && obj.text && !isEditing) {
      ctx.font = '600 14px Inter, system-ui, sans-serif';
      ctx.fillStyle = '#1e293b';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(obj.text, obj.x + 16, obj.y + 16, obj.w - 32);
    }
  } else if (obj.type === 'sticky') {
    if (!isBirdseye && !isMidLod) {
      ctx.shadowColor = 'rgba(15, 23, 42, 0.12)';
      ctx.shadowBlur = 10;
      ctx.shadowOffsetY = 4;
    }
    ctx.fillStyle = obj.color || '#fef08a';
    ctx.strokeStyle = obj.stroke || '#eab308';
    ctx.lineWidth = 1.25;
    drawRoundedRect(ctx, obj.x, obj.y, obj.w, obj.h, 6);
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.stroke();
  } else if (obj.type === 'rect') {
    ctx.fillStyle = obj.color || '#e0f2fe';
    ctx.strokeStyle = obj.stroke || '#0284c7';
    ctx.lineWidth = 1.75;
    drawRoundedRect(ctx, obj.x, obj.y, obj.w, obj.h, 8);
    ctx.fill();
    ctx.stroke();
  } else if (obj.type === 'ellipse') {
    ctx.fillStyle = obj.color || '#f3e8ff';
    ctx.strokeStyle = obj.stroke || '#9333ea';
    ctx.lineWidth = 1.75;
    ctx.beginPath();
    ctx.ellipse(obj.x + obj.w / 2, obj.y + obj.h / 2, obj.w / 2, obj.h / 2, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }

  // Text content for sticky / rect / ellipse / text
  if (obj.type !== 'frame' && obj.text && !isEditing && !isBirdseye) {
    const padX = obj.type === 'text' ? 4 : 14;
    const padY = obj.type === 'text' ? 4 : 14;
    const maxW = Math.max(20, obj.w - padX * 2);

    if (isMidLod) {
      // Text greeking bars for fast mid-zoom panning
      const lineCount = Math.min(4, Math.max(1, Math.ceil(obj.text.length / 22)));
      ctx.fillStyle = 'rgba(30, 41, 59, 0.35)';
      for (let i = 0; i < lineCount; i++) {
        const barW = i === lineCount - 1 ? maxW * 0.55 : maxW * 0.85;
        ctx.fillRect(obj.x + padX, obj.y + padY + i * 16, barW, 6);
      }
    } else {
      ctx.font = obj.type === 'text'
        ? '600 18px Inter, system-ui, sans-serif'
        : obj.type === 'sticky'
          ? '500 14px Inter, system-ui, sans-serif'
          : '600 13px Inter, system-ui, sans-serif';
      ctx.fillStyle = '#0f172a';
      const lineH = obj.type === 'text' ? 24 : 20;
      const lines = getCachedLines(ctx, obj, maxW);
      const totalH = lines.length * lineH;

      let startY = obj.y + padY;
      if (obj.type === 'rect' || obj.type === 'ellipse') {
        startY = obj.y + Math.max(padY, (obj.h - totalH) / 2);
        ctx.textAlign = 'center';
      } else {
        ctx.textAlign = 'left';
      }
      ctx.textBaseline = 'top';

      for (let i = 0; i < lines.length; i++) {
        const ly = startY + i * lineH;
        if (ly + lineH > obj.y + obj.h + 4 && obj.type !== 'text') break;
        const lx = obj.type === 'rect' || obj.type === 'ellipse' ? obj.x + obj.w / 2 : obj.x + padX;
        ctx.fillText(lines[i], lx, ly, maxW);
      }
    }
  }

  // Unresolved comment pin badge
  if (commentCount > 0 && !isBirdseye) {
    const bx = obj.x + obj.w - 4;
    const by = obj.y - 4;
    ctx.fillStyle = '#7c3aed';
    ctx.beginPath();
    ctx.arc(bx, by, 11, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.font = '700 10px Inter, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(commentCount), bx, by + 0.5);
  }

  ctx.restore();
}

export function renderBoard(ctx: CanvasRenderingContext2D, state: RenderState): number {
  const { camera, width, height, objectsById, spatial, selectedIds, commentCounts } = state;

  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 0, width, height);

  drawGrid(ctx, camera, width, height);

  // Frustum culling via R-tree
  const viewBounds = {
    minX: camera.x - 40,
    minY: camera.y - 40,
    maxX: camera.x + width / camera.zoom + 40,
    maxY: camera.y + height / camera.zoom + 40,
  };
  const visibleIds = spatial.queryBounds(viewBounds);
  const visibleObjs = visibleIds
    .map((id) => objectsById.get(id))
    .filter((o): o is RenderObject => Boolean(o));

  // Layer order: frames -> connectors -> shapes/stickies/text
  visibleObjs.sort((a, b) => {
    const layer = (o: BoardObject) => (o.type === 'frame' ? 0 : o.type === 'connector' ? 1 : 2);
    const la = layer(a);
    const lb = layer(b);
    if (la !== lb) return la - lb;
    return a.zIndex - b.zIndex;
  });

  ctx.save();
  ctx.scale(camera.zoom, camera.zoom);
  ctx.translate(-camera.x, -camera.y);

  for (const obj of visibleObjs) {
    drawObject(
      ctx,
      obj,
      objectsById,
      camera.zoom,
      obj.id === state.editingObjectId,
      commentCounts.get(obj.id) ?? 0,
    );
  }

  // Remote selection outlines
  for (const peer of state.remotePresence) {
    for (const sid of peer.selectedIds) {
      const obj = objectsById.get(sid);
      if (!obj || obj.type === 'connector') continue;
      ctx.save();
      ctx.strokeStyle = peer.color;
      ctx.lineWidth = 2 / camera.zoom;
      ctx.strokeRect(obj.x - 3, obj.y - 3, obj.w + 6, obj.h + 6);
      ctx.restore();
    }
  }

  // Connector creation draft
  if (state.connectorDraft) {
    const d = state.connectorDraft;
    ctx.save();
    ctx.strokeStyle = '#2563eb';
    ctx.lineWidth = 2 / camera.zoom;
    ctx.setLineDash([6 / camera.zoom, 4 / camera.zoom]);
    ctx.beginPath();
    ctx.moveTo(d.startX, d.startY);
    ctx.lineTo(d.endX, d.endY);
    ctx.stroke();
    ctx.restore();
  }

  // Local selection outlines & 8 resize handles
  if (selectedIds.size > 0) {
    for (const id of selectedIds) {
      const obj = objectsById.get(id);
      if (!obj) continue;
      ctx.save();
      ctx.strokeStyle = '#2563eb';
      ctx.lineWidth = 2 / camera.zoom;
      if (obj.type !== 'connector') {
        ctx.strokeRect(obj.x - 2, obj.y - 2, obj.w + 4, obj.h + 4);
      }
      ctx.restore();
    }

    if (selectedIds.size === 1) {
      const onlyId = Array.from(selectedIds)[0];
      const obj = objectsById.get(onlyId);
      if (obj && obj.type !== 'connector') {
        const hs = 8 / camera.zoom;
        ctx.save();
        for (const h of getResizeHandles(obj)) {
          ctx.fillStyle = '#ffffff';
          ctx.strokeStyle = '#2563eb';
          ctx.lineWidth = 1.5 / camera.zoom;
          ctx.fillRect(h.x - hs / 2, h.y - hs / 2, hs, hs);
          ctx.strokeRect(h.x - hs / 2, h.y - hs / 2, hs, hs);
        }
        ctx.restore();
      }
    }
  }

  // Marquee selection rectangle
  if (state.marquee) {
    const m = state.marquee;
    const x = Math.min(m.startX, m.endX);
    const y = Math.min(m.startY, m.endY);
    const w = Math.abs(m.endX - m.startX);
    const h = Math.abs(m.endY - m.startY);
    ctx.save();
    ctx.fillStyle = 'rgba(37, 99, 235, 0.08)';
    ctx.strokeStyle = '#2563eb';
    ctx.lineWidth = 1.25 / camera.zoom;
    ctx.fillRect(x, y, w, h);
    ctx.strokeRect(x, y, w, h);
    ctx.restore();
  }

  ctx.restore();

  // Remote cursors drawn in crisp screen space
  for (const peer of state.remotePresence) {
    if (!peer.cursor) continue;
    const sx = (peer.cursor.x - camera.x) * camera.zoom;
    const sy = (peer.cursor.y - camera.y) * camera.zoom;
    if (sx < -60 || sy < -60 || sx > width + 60 || sy > height + 60) continue;

    ctx.save();
    ctx.translate(sx, sy);
    ctx.fillStyle = peer.color;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, 16);
    ctx.lineTo(4.5, 12.5);
    ctx.lineTo(10.5, 12);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.font = '600 11px Inter, system-ui, sans-serif';
    const labelW = ctx.measureText(peer.name).width;
    drawRoundedRect(ctx, 10, 14, labelW + 12, 20, 6);
    ctx.fillStyle = peer.color;
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(peer.name, 16, 24);
    ctx.restore();
  }

  return visibleObjs.length;
}
