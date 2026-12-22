import { randomUUID } from 'node:crypto';
import type { BoardObject, ObjectType } from '@mirro/shared';
import type { SummaryOutput } from '../providers/llm.js';

export function computeSummaryLayout(
  existingObjects: BoardObject[],
  summary: SummaryOutput,
): Array<Partial<BoardObject> & { type: ObjectType; x: number; y: number }> {
  const existingMaxX = existingObjects.length > 0
    ? Math.max(...existingObjects.map((o) => o.x + o.w))
    : -80;
  const originX = existingMaxX + 120;
  const originY = existingObjects.length > 0
    ? Math.min(...existingObjects.map((o) => o.y))
    : 80;

  const frameId = randomUUID();
  const actionCount = Math.min(summary.actionItems.length, 6);
  const frameW = 540;
  const frameH = 260 + Math.ceil(actionCount / 2) * 145 + 32;

  const creates: Array<Partial<BoardObject> & { type: ObjectType; x: number; y: number }> = [
    {
      id: frameId,
      type: 'frame',
      x: originX,
      y: originY,
      w: frameW,
      h: frameH,
      text: 'AI Board Summary & Action Items',
      color: 'rgba(237, 233, 254, 0.55)',
      stroke: '#7c3aed',
    },
    {
      id: randomUUID(),
      type: 'rect',
      x: originX + 24,
      y: originY + 62,
      w: frameW - 48,
      h: 165,
      text: `${summary.executiveSummary}\n\nThemes: ${summary.keyThemes.join(' · ')}`,
      color: '#ffffff',
      stroke: '#7c3aed',
      parentFrameId: frameId,
    },
  ];

  const priorityColors: Record<string, string> = {
    high: '#fecaca',
    medium: '#fef08a',
    low: '#bbf7d0',
  };

  summary.actionItems.slice(0, 6).forEach((item, idx) => {
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    creates.push({
      id: randomUUID(),
      type: 'sticky',
      x: originX + 24 + col * 252,
      y: originY + 250 + row * 142,
      w: 236,
      h: 124,
      text: `[${item.priority.toUpperCase()}] ${item.task}${item.owner ? ` (@${item.owner})` : ''}`,
      color: priorityColors[item.priority] ?? '#fef08a',
      stroke: '#7c3aed',
      parentFrameId: frameId,
    });
  });

  return creates;
}
