import * as Y from 'yjs';
import {
  DEFAULT_OBJECT_COLORS,
  DEFAULT_OBJECT_SIZES,
  type AiBatchMutation,
  type AiHistoryEntry,
  type AiInversePatch,
  type AnchorSide,
  type BoardObject,
  type ObjectType,
} from './types.js';

export const OBJECTS_MAP_KEY = 'objects';
export const AI_HISTORY_KEY = 'aiHistory';

export function getObjectsMap(doc: Y.Doc): Y.Map<Y.Map<unknown>> {
  return doc.getMap<Y.Map<unknown>>(OBJECTS_MAP_KEY);
}

export function getAiHistoryArray(doc: Y.Doc): Y.Array<Y.Map<unknown>> {
  return doc.getArray<Y.Map<unknown>>(AI_HISTORY_KEY);
}

function generateId(): string {
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

/**
 * Computes a minimal common-prefix/common-suffix diff and applies it to a Y.Text
 * so character-level CRDT identities are preserved during concurrent edits.
 */
export function applyTextDiff(yText: Y.Text, nextValue: string): void {
  const prevValue = yText.toString();
  if (prevValue === nextValue) return;

  let start = 0;
  const minLen = Math.min(prevValue.length, nextValue.length);
  while (start < minLen && prevValue.charCodeAt(start) === nextValue.charCodeAt(start)) {
    start++;
  }

  let prevEnd = prevValue.length;
  let nextEnd = nextValue.length;
  while (
    prevEnd > start &&
    nextEnd > start &&
    prevValue.charCodeAt(prevEnd - 1) === nextValue.charCodeAt(nextEnd - 1)
  ) {
    prevEnd--;
    nextEnd--;
  }

  const deleteCount = prevEnd - start;
  const insertStr = nextValue.slice(start, nextEnd);

  if (deleteCount > 0) {
    yText.delete(start, deleteCount);
  }
  if (insertStr.length > 0) {
    yText.insert(start, insertStr);
  }
}

export function readObjectFromYMap(yMap: Y.Map<unknown> | undefined): BoardObject | null {
  if (!yMap || !(yMap instanceof Y.Map)) return null;
  const id = yMap.get('id');
  const type = yMap.get('type') as ObjectType | undefined;
  if (typeof id !== 'string' || !type) return null;

  const defaults = DEFAULT_OBJECT_COLORS[type] ?? DEFAULT_OBJECT_COLORS.rect;
  const sizeDefaults = DEFAULT_OBJECT_SIZES[type] ?? DEFAULT_OBJECT_SIZES.rect;

  const textVal = yMap.get('text');
  const text = textVal instanceof Y.Text ? textVal.toString() : typeof textVal === 'string' ? textVal : '';

  return {
    id,
    type,
    x: typeof yMap.get('x') === 'number' ? (yMap.get('x') as number) : 0,
    y: typeof yMap.get('y') === 'number' ? (yMap.get('y') as number) : 0,
    w: typeof yMap.get('w') === 'number' ? (yMap.get('w') as number) : sizeDefaults.w,
    h: typeof yMap.get('h') === 'number' ? (yMap.get('h') as number) : sizeDefaults.h,
    text,
    color: typeof yMap.get('color') === 'string' ? (yMap.get('color') as string) : defaults.color,
    stroke: typeof yMap.get('stroke') === 'string' ? (yMap.get('stroke') as string) : defaults.stroke,
    zIndex: typeof yMap.get('zIndex') === 'number' ? (yMap.get('zIndex') as number) : 0,
    fromId: (yMap.get('fromId') as string | null) ?? null,
    toId: (yMap.get('toId') as string | null) ?? null,
    fromAnchor: (yMap.get('fromAnchor') as AnchorSide | null) ?? null,
    toAnchor: (yMap.get('toAnchor') as AnchorSide | null) ?? null,
    parentFrameId: (yMap.get('parentFrameId') as string | null) ?? null,
    rotation: typeof yMap.get('rotation') === 'number' ? (yMap.get('rotation') as number) : 0,
    meta: typeof yMap.get('meta') === 'string' ? (yMap.get('meta') as string) : '{}',
    createdBy: typeof yMap.get('createdBy') === 'string' ? (yMap.get('createdBy') as string) : 'system',
    updatedAt: typeof yMap.get('updatedAt') === 'number' ? (yMap.get('updatedAt') as number) : 0,
  };
}

export function readBoardObjects(doc: Y.Doc): BoardObject[] {
  const objectsMap = getObjectsMap(doc);
  const out: BoardObject[] = [];
  objectsMap.forEach((yMap) => {
    const obj = readObjectFromYMap(yMap);
    if (obj) out.push(obj);
  });
  out.sort((a, b) => a.zIndex - b.zIndex || a.id.localeCompare(b.id));
  return out;
}

export function readAiHistory(doc: Y.Doc): AiHistoryEntry[] {
  const arr = getAiHistoryArray(doc);
  const out: AiHistoryEntry[] = [];
  arr.forEach((entry) => {
    if (!(entry instanceof Y.Map)) return;
    const batchId = entry.get('batchId');
    if (typeof batchId !== 'string') return;
    let inverseOps: AiInversePatch = { createdIds: [], updatedBefore: [], deletedBefore: [] };
    const rawInverse = entry.get('inverseOps');
    if (typeof rawInverse === 'string') {
      try {
        inverseOps = JSON.parse(rawInverse) as AiInversePatch;
      } catch {
        // leave empty
      }
    }
    out.push({
      batchId,
      action: (entry.get('action') as AiHistoryEntry['action']) ?? 'diagram',
      label: typeof entry.get('label') === 'string' ? (entry.get('label') as string) : 'AI Action',
      actorUserId: typeof entry.get('actorUserId') === 'string' ? (entry.get('actorUserId') as string) : 'ai',
      createdAt: typeof entry.get('createdAt') === 'number' ? (entry.get('createdAt') as number) : 0,
      undone: Boolean(entry.get('undone')),
      inverseOps,
    });
  });
  return out;
}

export function writeObjectYMap(
  objectsMap: Y.Map<Y.Map<unknown>>,
  obj: BoardObject,
): Y.Map<unknown> {
  const yMap = new Y.Map<unknown>();
  yMap.set('id', obj.id);
  yMap.set('type', obj.type);
  yMap.set('x', obj.x);
  yMap.set('y', obj.y);
  yMap.set('w', obj.w);
  yMap.set('h', obj.h);
  const yText = new Y.Text();
  if (obj.text.length > 0) {
    yText.insert(0, obj.text);
  }
  yMap.set('text', yText);
  yMap.set('color', obj.color);
  yMap.set('stroke', obj.stroke);
  yMap.set('zIndex', obj.zIndex);
  yMap.set('fromId', obj.fromId);
  yMap.set('toId', obj.toId);
  yMap.set('fromAnchor', obj.fromAnchor);
  yMap.set('toAnchor', obj.toAnchor);
  yMap.set('parentFrameId', obj.parentFrameId);
  yMap.set('rotation', obj.rotation);
  yMap.set('meta', obj.meta);
  yMap.set('createdBy', obj.createdBy);
  yMap.set('updatedAt', obj.updatedAt);
  objectsMap.set(obj.id, yMap);
  return yMap;
}

export function normalizeObjectInput(
  input: Partial<BoardObject> & { type: ObjectType; x: number; y: number },
  createdBy: string,
  fallbackZIndex = Date.now(),
): BoardObject {
  const colors = DEFAULT_OBJECT_COLORS[input.type] ?? DEFAULT_OBJECT_COLORS.rect;
  const sizes = DEFAULT_OBJECT_SIZES[input.type] ?? DEFAULT_OBJECT_SIZES.rect;
  return {
    id: input.id ?? generateId(),
    type: input.type,
    x: input.x,
    y: input.y,
    w: input.w ?? sizes.w,
    h: input.h ?? sizes.h,
    text: input.text ?? '',
    color: input.color ?? colors.color,
    stroke: input.stroke ?? colors.stroke,
    zIndex: input.zIndex ?? (input.type === 'frame' ? Math.min(fallbackZIndex, -1000) : fallbackZIndex),
    fromId: input.fromId ?? null,
    toId: input.toId ?? null,
    fromAnchor: input.fromAnchor ?? (input.type === 'connector' ? 'auto' : null),
    toAnchor: input.toAnchor ?? (input.type === 'connector' ? 'auto' : null),
    parentFrameId: input.parentFrameId ?? null,
    rotation: input.rotation ?? 0,
    meta: input.meta ?? '{}',
    createdBy: input.createdBy ?? createdBy,
    updatedAt: input.updatedAt ?? Date.now(),
  };
}

export function applyPatchToYMap(
  yMap: Y.Map<unknown>,
  patch: Partial<Omit<BoardObject, 'id' | 'createdBy'>>,
): void {
  const scalarKeys: Array<keyof Omit<BoardObject, 'id' | 'createdBy' | 'text'>> = [
    'type',
    'x',
    'y',
    'w',
    'h',
    'color',
    'stroke',
    'zIndex',
    'fromId',
    'toId',
    'fromAnchor',
    'toAnchor',
    'parentFrameId',
    'rotation',
    'meta',
  ];

  for (const key of scalarKeys) {
    if (patch[key] !== undefined && yMap.get(key) !== patch[key]) {
      yMap.set(key, patch[key]);
    }
  }

  if (patch.text !== undefined) {
    const existingText = yMap.get('text');
    if (existingText instanceof Y.Text) {
      applyTextDiff(existingText, patch.text);
    } else {
      const yText = new Y.Text();
      if (patch.text.length > 0) yText.insert(0, patch.text);
      yMap.set('text', yText);
    }
  }

  yMap.set('updatedAt', Date.now());
}

export function createObjectInDoc(
  doc: Y.Doc,
  input: Partial<BoardObject> & { type: ObjectType; x: number; y: number },
  createdBy: string,
  origin?: unknown,
): BoardObject {
  const objectsMap = getObjectsMap(doc);
  const obj = normalizeObjectInput(input, createdBy);
  doc.transact(() => {
    writeObjectYMap(objectsMap, obj);
  }, origin);
  return obj;
}

export function patchObjectInDoc(
  doc: Y.Doc,
  id: string,
  patch: Partial<Omit<BoardObject, 'id' | 'createdBy'>>,
  origin?: unknown,
): BoardObject | null {
  const objectsMap = getObjectsMap(doc);
  const yMap = objectsMap.get(id);
  if (!yMap) return null;
  doc.transact(() => {
    applyPatchToYMap(yMap, patch);
  }, origin);
  return readObjectFromYMap(yMap);
}

export function deleteObjectInDoc(doc: Y.Doc, id: string, origin?: unknown): boolean {
  const objectsMap = getObjectsMap(doc);
  if (!objectsMap.has(id)) return false;
  doc.transact(() => {
    objectsMap.delete(id);
  }, origin);
  return true;
}

/**
 * Applies an AI facilitator batch atomically in a single Y.Doc transaction and
 * appends a collaborative inverse receipt to `aiHistory` so ANY editor (including
 * late joiners after refresh) can undo the AI action.
 */
export function applyAiBatchInDoc(
  doc: Y.Doc,
  batch: AiBatchMutation,
  origin?: unknown,
): { createdIds: string[]; updatedIds: string[]; deletedIds: string[]; inverseOps: AiInversePatch } {
  const objectsMap = getObjectsMap(doc);
  const aiHistory = getAiHistoryArray(doc);

  const createdIds: string[] = [];
  const updatedIds: string[] = [];
  const deletedIds: string[] = [];
  const updatedBefore: BoardObject[] = [];
  const deletedBefore: BoardObject[] = [];

  doc.transact(() => {
    let zSeq = Date.now();
    // 1. Creates
    for (const item of batch.creates ?? []) {
      let mergedMeta = item.meta ?? '{}';
      try {
        const parsed = JSON.parse(mergedMeta) as Record<string, unknown>;
        parsed.aiBatchId = batch.batchId;
        mergedMeta = JSON.stringify(parsed);
      } catch {
        mergedMeta = JSON.stringify({ aiBatchId: batch.batchId });
      }
      const obj = normalizeObjectInput(
        {
          ...item,
          meta: mergedMeta,
          zIndex: item.zIndex ?? (item.type === 'frame' ? -Math.abs(zSeq++) : zSeq++),
        },
        batch.actorUserId,
      );
      writeObjectYMap(objectsMap, obj);
      createdIds.push(obj.id);
    }

    // 2. Updates
    for (const u of batch.updates ?? []) {
      const yMap = objectsMap.get(u.id);
      if (!yMap) continue;
      const before = readObjectFromYMap(yMap);
      if (before) {
        updatedBefore.push(before);
        applyPatchToYMap(yMap, u.patch);
        updatedIds.push(u.id);
      }
    }

    // 3. Deletes
    for (const id of batch.deletes ?? []) {
      const yMap = objectsMap.get(id);
      if (!yMap) continue;
      const before = readObjectFromYMap(yMap);
      if (before) {
        deletedBefore.push(before);
        objectsMap.delete(id);
        deletedIds.push(id);
      }
    }

    // 4. Record persistent collaborative inverse receipt
    const inverseOps: AiInversePatch = {
      createdIds,
      updatedBefore,
      deletedBefore,
    };
    const receipt = new Y.Map<unknown>();
    receipt.set('batchId', batch.batchId);
    receipt.set('action', batch.action);
    receipt.set('label', batch.label);
    receipt.set('actorUserId', batch.actorUserId);
    receipt.set('createdAt', Date.now());
    receipt.set('undone', false);
    receipt.set('inverseOps', JSON.stringify(inverseOps));
    aiHistory.push([receipt]);
  }, origin);

  return {
    createdIds,
    updatedIds,
    deletedIds,
    inverseOps: { createdIds, updatedBefore, deletedBefore },
  };
}

/**
 * Reverts a recorded AI batch using a forward CRDT transaction so late joiners
 * and offline replicas converge cleanly.
 */
export function undoAiBatchInDoc(doc: Y.Doc, batchId: string, origin?: unknown): boolean {
  const objectsMap = getObjectsMap(doc);
  const aiHistory = getAiHistoryArray(doc);

  let targetReceipt: Y.Map<unknown> | null = null;
  for (let i = 0; i < aiHistory.length; i++) {
    const item = aiHistory.get(i);
    if (item instanceof Y.Map && item.get('batchId') === batchId) {
      targetReceipt = item;
      break;
    }
  }
  if (!targetReceipt || Boolean(targetReceipt.get('undone'))) {
    return false;
  }

  let inverseOps: AiInversePatch = { createdIds: [], updatedBefore: [], deletedBefore: [] };
  const rawInverse = targetReceipt.get('inverseOps');
  if (typeof rawInverse === 'string') {
    try {
      inverseOps = JSON.parse(rawInverse) as AiInversePatch;
    } catch {
      return false;
    }
  }

  doc.transact(() => {
    // Delete objects created by AI
    for (const id of inverseOps.createdIds) {
      if (objectsMap.has(id)) {
        objectsMap.delete(id);
      }
    }
    // Restore objects mutated by AI
    for (const prev of inverseOps.updatedBefore) {
      const existing = objectsMap.get(prev.id);
      if (existing) {
        const { id: _id, createdBy: _cb, ...rest } = prev;
        applyPatchToYMap(existing, rest);
      } else {
        writeObjectYMap(objectsMap, prev);
      }
    }
    // Re-insert objects deleted by AI
    for (const prev of inverseOps.deletedBefore) {
      writeObjectYMap(objectsMap, prev);
    }
    targetReceipt!.set('undone', true);
  }, origin);

  return true;
}

/**
 * CRDT-safe forward-diff version history restore:
 * Rather than overwriting history with an old snapshot (which would break
 * replicas with higher Lamport clocks), applies the exact diff between
 * `liveDoc` and `targetDoc` inside a single forward transaction.
 */
export function diffRestoreDoc(liveDoc: Y.Doc, targetDoc: Y.Doc, origin?: unknown): {
  inserted: number;
  updated: number;
  deleted: number;
} {
  const liveObjects = getObjectsMap(liveDoc);
  const targetObjects = getObjectsMap(targetDoc);

  let inserted = 0;
  let updated = 0;
  let deleted = 0;

  liveDoc.transact(() => {
    // 1. Delete keys not present in target snapshot
    const toDelete: string[] = [];
    liveObjects.forEach((_val, id) => {
      if (!targetObjects.has(id)) {
        toDelete.push(id);
      }
    });
    for (const id of toDelete) {
      liveObjects.delete(id);
      deleted++;
    }

    // 2. Insert missing keys and diff shared keys
    targetObjects.forEach((targetMap, id) => {
      const targetObj = readObjectFromYMap(targetMap);
      if (!targetObj) return;

      const liveMap = liveObjects.get(id);
      if (!liveMap) {
        writeObjectYMap(liveObjects, targetObj);
        inserted++;
      } else {
        const liveObj = readObjectFromYMap(liveMap);
        if (!liveObj) {
          writeObjectYMap(liveObjects, targetObj);
          updated++;
          return;
        }
        const changed =
          liveObj.type !== targetObj.type ||
          liveObj.x !== targetObj.x ||
          liveObj.y !== targetObj.y ||
          liveObj.w !== targetObj.w ||
          liveObj.h !== targetObj.h ||
          liveObj.text !== targetObj.text ||
          liveObj.color !== targetObj.color ||
          liveObj.stroke !== targetObj.stroke ||
          liveObj.zIndex !== targetObj.zIndex ||
          liveObj.fromId !== targetObj.fromId ||
          liveObj.toId !== targetObj.toId ||
          liveObj.fromAnchor !== targetObj.fromAnchor ||
          liveObj.toAnchor !== targetObj.toAnchor ||
          liveObj.parentFrameId !== targetObj.parentFrameId ||
          liveObj.rotation !== targetObj.rotation ||
          liveObj.meta !== targetObj.meta;

        if (changed) {
          const { id: _id, createdBy: _cb, ...rest } = targetObj;
          applyPatchToYMap(liveMap, rest);
          updated++;
        }
      }
    });
  }, origin);

  return { inserted, updated, deleted };
}
