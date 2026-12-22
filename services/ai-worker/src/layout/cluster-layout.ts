import { randomUUID } from 'node:crypto';
import type { BoardObject, ObjectType } from '@mirro/shared';
import type { ClusterOutput } from '../providers/llm.js';

export interface ClusterLayoutResult {
  creates: Array<Partial<BoardObject> & { type: ObjectType; x: number; y: number }>;
  updates: Array<{ id: string; patch: Partial<Omit<BoardObject, 'id' | 'createdBy'>> }>;
}

/**
 * Computes clean horizontal non-overlapping theme frames and places each
 * cluster's sticky notes in a padded 2-column grid inside its frame.
 */
export function computeClusterLayout(
  existingObjects: BoardObject[],
  stickies: BoardObject[],
  output: ClusterOutput,
): ClusterLayoutResult {
  const stickyById = new Map(stickies.map((s) => [s.id, s]));
  const assigned = new Set<string>();

  const startX = existingObjects.length > 0
    ? Math.min(...existingObjects.map((o) => o.x))
    : 60;
  const startY = existingObjects.length > 0
    ? Math.min(...existingObjects.map((o) => o.y))
    : 60;

  const NOTE_W = 200;
  const NOTE_H = 140;
  const GAP_X = 24;
  const GAP_Y = 24;
  const PAD_X = 28;
  const HEADER_H = 64;
  const PAD_BOTTOM = 28;
  const FRAME_GAP = 48;

  const creates: ClusterLayoutResult['creates'] = [];
  const updates: ClusterLayoutResult['updates'] = [];

  let cursorX = startX;

  for (const cluster of output.clusters) {
    const members = cluster.noteIds
      .map((id) => stickyById.get(id))
      .filter((s): s is BoardObject => Boolean(s) && !assigned.has(s!.id));

    if (members.length === 0) continue;
    members.forEach((m) => assigned.add(m.id));

    const cols = members.length === 1 ? 1 : 2;
    const rows = Math.ceil(members.length / cols);
    const frameW = PAD_X * 2 + cols * NOTE_W + (cols - 1) * GAP_X;
    const frameH = HEADER_H + rows * NOTE_H + (rows - 1) * GAP_Y + PAD_BOTTOM;
    const frameId = randomUUID();

    creates.push({
      id: frameId,
      type: 'frame',
      x: cursorX,
      y: startY,
      w: frameW,
      h: frameH,
      text: cluster.themeLabel,
      color: 'rgba(248, 250, 252, 0.85)',
      stroke: '#64748b',
    });

    members.forEach((note, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      updates.push({
        id: note.id,
        patch: {
          x: cursorX + PAD_X + col * (NOTE_W + GAP_X),
          y: startY + HEADER_H + row * (NOTE_H + GAP_Y),
          w: NOTE_W,
          h: NOTE_H,
          color: cluster.color || '#fef08a',
          parentFrameId: frameId,
        },
      });
    });

    cursorX += frameW + FRAME_GAP;
  }

  return { creates, updates };
}
