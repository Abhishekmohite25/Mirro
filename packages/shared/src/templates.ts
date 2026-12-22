import type * as Y from 'yjs';
import { getObjectsMap, normalizeObjectInput, writeObjectYMap } from './crdt.js';
import type { BoardObject, ObjectType, TemplateId } from './types.js';

export interface TemplateItemDef {
  key: string;
  type: ObjectType;
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
  color: string;
  stroke: string;
  parentKey?: string;
}

export interface BoardTemplate {
  id: TemplateId;
  name: string;
  description: string;
  items: TemplateItemDef[];
}

export const BOARD_TEMPLATES: Record<TemplateId, BoardTemplate> = {
  retrospective: {
    id: 'retrospective',
    name: 'Sprint Retrospective',
    description: 'Start / Stop / Continue / Action Items columns with example sticky notes.',
    items: [
      { key: 'f-start', type: 'frame', x: 0, y: 0, w: 300, h: 460, text: 'Start Doing', color: 'rgba(220, 252, 231, 0.55)', stroke: '#16a34a' },
      { key: 's-1', type: 'sticky', x: 30, y: 70, w: 240, h: 110, text: 'Pair programming on complex PRs', color: '#bbf7d0', stroke: '#16a34a', parentKey: 'f-start' },
      { key: 's-2', type: 'sticky', x: 30, y: 200, w: 240, h: 110, text: 'Automated smoke tests after deploy', color: '#bbf7d0', stroke: '#16a34a', parentKey: 'f-start' },

      { key: 'f-stop', type: 'frame', x: 340, y: 0, w: 300, h: 460, text: 'Stop Doing', color: 'rgba(254, 226, 226, 0.55)', stroke: '#dc2626' },
      { key: 'st-1', type: 'sticky', x: 370, y: 70, w: 240, h: 110, text: 'Skipping design review for rush tickets', color: '#fecaca', stroke: '#dc2626', parentKey: 'f-stop' },
      { key: 'st-2', type: 'sticky', x: 370, y: 200, w: 240, h: 110, text: 'Long status updates in standup', color: '#fecaca', stroke: '#dc2626', parentKey: 'f-stop' },

      { key: 'f-cont', type: 'frame', x: 680, y: 0, w: 300, h: 460, text: 'Continue Doing', color: 'rgba(219, 234, 254, 0.55)', stroke: '#2563eb' },
      { key: 'c-1', type: 'sticky', x: 710, y: 70, w: 240, h: 110, text: 'Weekly Friday demos with stakeholders', color: '#bfdbfe', stroke: '#2563eb', parentKey: 'f-cont' },
      { key: 'c-2', type: 'sticky', x: 710, y: 200, w: 240, h: 110, text: 'Fast PR turnaround under 4 hours', color: '#bfdbfe', stroke: '#2563eb', parentKey: 'f-cont' },

      { key: 'f-act', type: 'frame', x: 1020, y: 0, w: 300, h: 460, text: 'Action Items', color: 'rgba(254, 249, 195, 0.65)', stroke: '#ca8a04' },
      { key: 'a-1', type: 'sticky', x: 1050, y: 70, w: 240, h: 110, text: '@team Draft PR checklist by Wednesday', color: '#fef08a', stroke: '#ca8a04', parentKey: 'f-act' },
      { key: 'a-2', type: 'sticky', x: 1050, y: 200, w: 240, h: 110, text: 'Add alert thresholds for API latency', color: '#fef08a', stroke: '#ca8a04', parentKey: 'f-act' },
    ],
  },
  'user-journey': {
    id: 'user-journey',
    name: 'User Journey Map',
    description: 'End-to-end journey across Awareness, Consideration, Onboarding, Active Use, and Advocacy.',
    items: [
      { key: 'j-1', type: 'frame', x: 0, y: 0, w: 260, h: 520, text: '1. Awareness', color: 'rgba(224, 242, 254, 0.5)', stroke: '#0284c7' },
      { key: 'j-1a', type: 'sticky', x: 20, y: 65, w: 220, h: 100, text: 'Action: Discovers product via blog / peer', color: '#bfdbfe', stroke: '#0284c7', parentKey: 'j-1' },
      { key: 'j-1b', type: 'sticky', x: 20, y: 185, w: 220, h: 100, text: 'Thought: "Does this solve our pain?"', color: '#fef08a', stroke: '#ca8a04', parentKey: 'j-1' },
      { key: 'j-1c', type: 'sticky', x: 20, y: 305, w: 220, h: 100, text: 'Pain: Too many vague marketing claims', color: '#fecaca', stroke: '#dc2626', parentKey: 'j-1' },

      { key: 'j-2', type: 'frame', x: 290, y: 0, w: 260, h: 520, text: '2. Consideration', color: 'rgba(243, 232, 255, 0.5)', stroke: '#9333ea' },
      { key: 'j-2a', type: 'sticky', x: 310, y: 65, w: 220, h: 100, text: 'Action: Reads docs & pricing page', color: '#e9d5ff', stroke: '#9333ea', parentKey: 'j-2' },
      { key: 'j-2b', type: 'sticky', x: 310, y: 185, w: 220, h: 100, text: 'Thought: "Is setup fast for our team?"', color: '#fef08a', stroke: '#ca8a04', parentKey: 'j-2' },
      { key: 'j-2c', type: 'sticky', x: 310, y: 305, w: 220, h: 100, text: 'Opportunity: Interactive sandbox demo', color: '#bbf7d0', stroke: '#16a34a', parentKey: 'j-2' },

      { key: 'j-3', type: 'frame', x: 580, y: 0, w: 260, h: 520, text: '3. Onboarding', color: 'rgba(254, 243, 199, 0.5)', stroke: '#d97706' },
      { key: 'j-3a', type: 'sticky', x: 600, y: 65, w: 220, h: 100, text: 'Action: Signs up & invites 3 teammates', color: '#fed7aa', stroke: '#d97706', parentKey: 'j-3' },
      { key: 'j-3b', type: 'sticky', x: 600, y: 185, w: 220, h: 100, text: 'Pain: Blank canvas hesitation', color: '#fecaca', stroke: '#dc2626', parentKey: 'j-3' },
      { key: 'j-3c', type: 'sticky', x: 600, y: 305, w: 220, h: 100, text: 'Opportunity: 1-click starter templates', color: '#bbf7d0', stroke: '#16a34a', parentKey: 'j-3' },

      { key: 'j-4', type: 'frame', x: 870, y: 0, w: 260, h: 520, text: '4. Active Use', color: 'rgba(220, 252, 231, 0.5)', stroke: '#16a34a' },
      { key: 'j-4a', type: 'sticky', x: 890, y: 65, w: 220, h: 100, text: 'Action: Runs weekly retro on board', color: '#bbf7d0', stroke: '#16a34a', parentKey: 'j-4' },
      { key: 'j-4b', type: 'sticky', x: 890, y: 185, w: 220, h: 100, text: 'Thought: "AI clustering saved 20 mins!"', color: '#fef08a', stroke: '#ca8a04', parentKey: 'j-4' },
      { key: 'j-4c', type: 'sticky', x: 890, y: 305, w: 220, h: 100, text: 'Opportunity: Auto-export PDF summaries', color: '#bfdbfe', stroke: '#0284c7', parentKey: 'j-4' },

      { key: 'j-5', type: 'frame', x: 1160, y: 0, w: 260, h: 520, text: '5. Advocacy', color: 'rgba(252, 231, 243, 0.5)', stroke: '#db2777' },
      { key: 'j-5a', type: 'sticky', x: 1180, y: 65, w: 220, h: 100, text: 'Action: Shares read-only link externally', color: '#fbcfe8', stroke: '#db2777', parentKey: 'j-5' },
      { key: 'j-5b', type: 'sticky', x: 1180, y: 185, w: 220, h: 100, text: 'Thought: "We should standardize on this"', color: '#fef08a', stroke: '#ca8a04', parentKey: 'j-5' },
      { key: 'j-5c', type: 'sticky', x: 1180, y: 305, w: 220, h: 100, text: 'Opportunity: Team referral incentive', color: '#bbf7d0', stroke: '#16a34a', parentKey: 'j-5' },
    ],
  },
};

export function applyTemplateToDoc(
  doc: Y.Doc,
  templateId: TemplateId,
  createdBy: string,
  origin?: unknown,
  offset: { x: number; y: number } = { x: 0, y: 0 },
): BoardObject[] {
  const tpl = BOARD_TEMPLATES[templateId];
  if (!tpl) return [];

  const objectsMap = getObjectsMap(doc);
  const keyToId = new Map<string, string>();
  const created: BoardObject[] = [];

  doc.transact(() => {
    let zFrame = -10000;
    let zItem = Date.now();

    // First pass: create frames so IDs exist for parentFrameId links
    for (const item of tpl.items) {
      if (item.type !== 'frame') continue;
      const obj = normalizeObjectInput(
        {
          type: item.type,
          x: item.x + offset.x,
          y: item.y + offset.y,
          w: item.w,
          h: item.h,
          text: item.text,
          color: item.color,
          stroke: item.stroke,
          zIndex: zFrame++,
          meta: JSON.stringify({ templateId }),
        },
        createdBy,
      );
      keyToId.set(item.key, obj.id);
      writeObjectYMap(objectsMap, obj);
      created.push(obj);
    }

    // Second pass: create stickies / shapes linked to parent frames
    for (const item of tpl.items) {
      if (item.type === 'frame') continue;
      const obj = normalizeObjectInput(
        {
          type: item.type,
          x: item.x + offset.x,
          y: item.y + offset.y,
          w: item.w,
          h: item.h,
          text: item.text,
          color: item.color,
          stroke: item.stroke,
          zIndex: zItem++,
          parentFrameId: item.parentKey ? (keyToId.get(item.parentKey) ?? null) : null,
          meta: JSON.stringify({ templateId }),
        },
        createdBy,
      );
      keyToId.set(item.key, obj.id);
      writeObjectYMap(objectsMap, obj);
      created.push(obj);
    }
  }, origin);

  return created;
}
