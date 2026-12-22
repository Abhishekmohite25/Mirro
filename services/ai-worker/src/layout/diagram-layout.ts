import { randomUUID } from 'node:crypto';
import dagre from '@dagrejs/dagre';
import type { BoardObject, ObjectType } from '@mirro/shared';
import type { DiagramOutput } from '../providers/llm.js';

/**
 * Uses Dagre DAG layout to produce guaranteed non-overlapping shapes and
 * anchored connectors inside a titled frame placed clear of existing objects.
 */
export function computeDiagramLayout(
  existingObjects: BoardObject[],
  output: DiagramOutput,
  direction: 'LR' | 'TB' = 'LR',
): Array<Partial<BoardObject> & { type: ObjectType; x: number; y: number }> {
  const NODE_W = 190;
  const NODE_H = 88;
  const PAD = 56;
  const HEADER_H = 64;

  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: direction, nodesep: 60, ranksep: 90, marginx: 20, marginy: 20 });
  g.setDefaultEdgeLabel(() => ({}));

  const nodeIdMap = new Map<string, string>();
  for (const n of output.nodes) {
    const uuid = randomUUID();
    nodeIdMap.set(n.id, uuid);
    g.setNode(n.id, { width: NODE_W, height: NODE_H });
  }
  for (const e of output.edges) {
    if (nodeIdMap.has(e.from) && nodeIdMap.has(e.to)) {
      g.setEdge(e.from, e.to);
    }
  }

  dagre.layout(g);

  // Compute diagram bounds
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const n of output.nodes) {
    const pos = g.node(n.id);
    if (!pos) continue;
    minX = Math.min(minX, pos.x - NODE_W / 2);
    minY = Math.min(minY, pos.y - NODE_H / 2);
    maxX = Math.max(maxX, pos.x + NODE_W / 2);
    maxY = Math.max(maxY, pos.y + NODE_H / 2);
  }
  if (!Number.isFinite(minX)) {
    minX = 0;
    minY = 0;
    maxX = 400;
    maxY = 300;
  }

  // Shift clear of existing objects
  const existingMaxX = existingObjects.length > 0
    ? Math.max(...existingObjects.map((o) => o.x + o.w))
    : -80;
  const originX = existingMaxX + 140;
  const originY = existingObjects.length > 0
    ? Math.min(...existingObjects.map((o) => o.y))
    : 80;

  const frameId = randomUUID();
  const frameW = (maxX - minX) + PAD * 2;
  const frameH = (maxY - minY) + HEADER_H + PAD;

  const creates: Array<Partial<BoardObject> & { type: ObjectType; x: number; y: number }> = [
    {
      id: frameId,
      type: 'frame',
      x: originX,
      y: originY,
      w: frameW,
      h: frameH,
      text: output.title,
      color: 'rgba(241, 245, 249, 0.78)',
      stroke: '#64748b',
    },
  ];

  // Shapes
  for (const n of output.nodes) {
    const pos = g.node(n.id);
    if (!pos) continue;
    const x = originX + PAD + (pos.x - NODE_W / 2 - minX);
    const y = originY + HEADER_H + (pos.y - NODE_H / 2 - minY);
    creates.push({
      id: nodeIdMap.get(n.id)!,
      type: n.type,
      x,
      y,
      w: NODE_W,
      h: NODE_H,
      text: n.label,
      color: n.color ?? (n.type === 'ellipse' ? '#f3e8ff' : '#e0f2fe'),
      stroke: n.type === 'ellipse' ? '#9333ea' : '#0284c7',
      parentFrameId: frameId,
    });
  }

  // Anchored connectors
  for (const e of output.edges) {
    const fromId = nodeIdMap.get(e.from);
    const toId = nodeIdMap.get(e.to);
    if (!fromId || !toId) continue;
    const p1 = g.node(e.from);
    const p2 = g.node(e.to);
    creates.push({
      id: randomUUID(),
      type: 'connector',
      x: originX + PAD + (p1.x - minX),
      y: originY + HEADER_H + (p1.y - minY),
      w: Math.max(40, Math.abs(p2.x - p1.x)),
      h: Math.max(40, Math.abs(p2.y - p1.y)),
      text: e.label ?? '',
      fromId,
      toId,
      fromAnchor: direction === 'LR' ? 'right' : 'bottom',
      toAnchor: direction === 'LR' ? 'left' : 'top',
      stroke: '#334155',
      parentFrameId: frameId,
    });
  }

  return creates;
}
