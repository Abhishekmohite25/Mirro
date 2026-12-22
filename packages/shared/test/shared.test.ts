import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  applyAiBatchInDoc,
  applyTemplateToDoc,
  applyTextDiff,
  bytesEqual,
  canComment,
  canEdit,
  canManageBoard,
  canManageVersions,
  canRead,
  canTriggerAiCritique,
  canTriggerAiEdit,
  createObjectInDoc,
  decodeErrorPayload,
  decodeRedisEnvelope,
  encodeAiEditFrame,
  encodeErrorFrame,
  encodeRedisEnvelope,
  decodeAiEditPayload,
  diffRestoreDoc,
  getObjectsMap,
  MSG_ERROR,
  MSG_SYNC_AI_EDIT,
  patchObjectInDoc,
  readAiHistory,
  readBoardObjects,
  undoAiBatchInDoc,
  uuidToBytes,
} from '../src/index.js';
import * as decoding from 'lib0/decoding';

function syncTwoDocs(a: Y.Doc, b: Y.Doc) {
  const svA = Y.encodeStateVector(a);
  const svB = Y.encodeStateVector(b);
  const diffForB = Y.encodeStateAsUpdate(a, svB);
  const diffForA = Y.encodeStateAsUpdate(b, svA);
  Y.applyUpdate(b, diffForB);
  Y.applyUpdate(a, diffForA);
}

describe('RBAC Matrix', () => {
  it('enforces exact server-side capabilities across all 4 roles', () => {
    expect(canRead('owner')).toBe(true);
    expect(canRead('editor')).toBe(true);
    expect(canRead('commenter')).toBe(true);
    expect(canRead('viewer')).toBe(true);

    expect(canEdit('owner')).toBe(true);
    expect(canEdit('editor')).toBe(true);
    expect(canEdit('commenter')).toBe(false);
    expect(canEdit('viewer')).toBe(false);

    expect(canComment('owner')).toBe(true);
    expect(canComment('editor')).toBe(true);
    expect(canComment('commenter')).toBe(true);
    expect(canComment('viewer')).toBe(false);

    expect(canTriggerAiEdit('owner')).toBe(true);
    expect(canTriggerAiEdit('editor')).toBe(true);
    expect(canTriggerAiEdit('commenter')).toBe(false);
    expect(canTriggerAiEdit('viewer')).toBe(false);

    expect(canTriggerAiCritique('owner')).toBe(true);
    expect(canTriggerAiCritique('editor')).toBe(true);
    expect(canTriggerAiCritique('commenter')).toBe(true);
    expect(canTriggerAiCritique('viewer')).toBe(false);

    expect(canManageVersions('owner')).toBe(true);
    expect(canManageVersions('editor')).toBe(true);
    expect(canManageVersions('commenter')).toBe(false);
    expect(canManageVersions('viewer')).toBe(false);

    expect(canManageBoard('owner')).toBe(true);
    expect(canManageBoard('editor')).toBe(false);
    expect(canManageBoard('commenter')).toBe(false);
    expect(canManageBoard('viewer')).toBe(false);
  });
});

describe('Binary Protocol & Redis Envelope', () => {
  it('round-trips AI edit frame and error frame', () => {
    const payload = new Uint8Array([1, 2, 3, 4, 255]);
    const aiFrame = encodeAiEditFrame('batch-123', payload);
    const dec = decoding.createDecoder(aiFrame);
    expect(decoding.readVarUint(dec)).toBe(MSG_SYNC_AI_EDIT);
    const decoded = decodeAiEditPayload(dec);
    expect(decoded.batchId).toBe('batch-123');
    expect(decoded.update).toEqual(payload);

    const errFrame = encodeErrorFrame('FORBIDDEN_READ_ONLY', 'Read only');
    const decErr = decoding.createDecoder(errFrame);
    expect(decoding.readVarUint(decErr)).toBe(MSG_ERROR);
    expect(decodeErrorPayload(decErr)).toEqual({
      code: 'FORBIDDEN_READ_ONLY',
      message: 'Read only',
    });
  });

  it('round-trips 16-byte instanceId Redis envelope', () => {
    const idA = uuidToBytes('00000000-0000-4000-8000-000000000001');
    const idB = uuidToBytes('00000000-0000-4000-8000-000000000002');
    const env = encodeRedisEnvelope(idA, 1, new Uint8Array([9, 8, 7]));
    const parsed = decodeRedisEnvelope(env)!;
    expect(bytesEqual(parsed.instanceIdBytes, idA)).toBe(true);
    expect(bytesEqual(parsed.instanceIdBytes, idB)).toBe(false);
    expect(parsed.kind).toBe(1);
    expect(Array.from(parsed.payload)).toEqual([9, 8, 7]);
  });
});

describe('CRDT Conflict Resolution & Diff Helpers', () => {
  it('merges distinct field edits and character-level Y.Text edits cleanly', () => {
    const docA = new Y.Doc();
    const docB = new Y.Doc();
    const obj = createObjectInDoc(
      docA,
      { type: 'sticky', x: 100, y: 100, text: 'hello world' },
      'u1',
    );
    syncTwoDocs(docA, docB);

    // Offline concurrent edits
    patchObjectInDoc(docA, obj.id, { x: 250, text: 'URGENT: hello world' });
    patchObjectInDoc(docB, obj.id, { color: '#bbf7d0', text: 'hello world — done' });

    syncTwoDocs(docA, docB);

    const aObj = readBoardObjects(docA)[0];
    const bObj = readBoardObjects(docB)[0];
    expect(aObj).toEqual(bObj);
    expect(aObj.x).toBe(250);
    expect(aObj.color).toBe('#bbf7d0');
    expect(aObj.text).toBe('URGENT: hello world — done');
  });

  it('converges under randomized concurrent ops (fuzz)', () => {
    const docs = Array.from({ length: 4 }, () => new Y.Doc());
    const ids: string[] = [];

    // Seed initial objects
    for (let i = 0; i < 5; i++) {
      const o = createObjectInDoc(docs[0], { type: 'sticky', x: i * 10, y: i * 10, text: `note ${i}` }, 'u0');
      ids.push(o.id);
    }
    for (let d = 1; d < docs.length; d++) syncTwoDocs(docs[0], docs[d]);

    // Deterministic pseudo-random concurrent mutations
    let seed = 42;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0x100000000;
    };

    for (let step = 0; step < 60; step++) {
      const docIdx = Math.floor(rand() * docs.length);
      const doc = docs[docIdx];
      const op = rand();
      if (op < 0.3) {
        const o = createObjectInDoc(doc, { type: 'rect', x: Math.floor(rand() * 500), y: Math.floor(rand() * 500), text: `s${step}` }, `u${docIdx}`);
        ids.push(o.id);
      } else if (op < 0.85 && ids.length > 0) {
        const id = ids[Math.floor(rand() * ids.length)];
        patchObjectInDoc(doc, id, { x: Math.floor(rand() * 1000), text: `t${step}-d${docIdx}` });
      } else if (ids.length > 2) {
        const id = ids[Math.floor(rand() * ids.length)];
        getObjectsMap(doc).delete(id);
      }
    }

    // Full mesh convergence
    for (let i = 0; i < docs.length; i++) {
      for (let j = i + 1; j < docs.length; j++) {
        syncTwoDocs(docs[i], docs[j]);
      }
    }
    for (let i = 0; i < docs.length; i++) {
      syncTwoDocs(docs[0], docs[i]);
    }

    const base = readBoardObjects(docs[0]).map(({ updatedAt: _u, ...rest }) => rest);
    for (let i = 1; i < docs.length; i++) {
      const cur = readBoardObjects(docs[i]).map(({ updatedAt: _u, ...rest }) => rest);
      expect(cur).toEqual(base);
    }
  });

  it('supports atomic AI batch + persistent collaborative undo', () => {
    const doc = new Y.Doc();
    const s1 = createObjectInDoc(doc, { type: 'sticky', x: 10, y: 20, color: '#fef08a', text: 'Slow queries' }, 'u1');

    const { createdIds } = applyAiBatchInDoc(doc, {
      batchId: 'batch-1',
      action: 'cluster',
      label: 'Cluster 1 sticky',
      actorUserId: 'u1',
      creates: [{ type: 'frame', x: 0, y: 0, w: 320, h: 280, text: 'Performance' }],
      updates: [{ id: s1.id, patch: { x: 40, y: 80, color: '#bfdbfe' } }],
    });

    expect(createdIds).toHaveLength(1);
    expect(readBoardObjects(doc)).toHaveLength(2);
    expect(readAiHistory(doc)).toHaveLength(1);
    expect(readAiHistory(doc)[0].undone).toBe(false);

    // Undo AI batch (works even for late joiners reading aiHistory)
    expect(undoAiBatchInDoc(doc, 'batch-1')).toBe(true);
    expect(readBoardObjects(doc)).toHaveLength(1);
    const restored = readBoardObjects(doc)[0];
    expect(restored.x).toBe(10);
    expect(restored.y).toBe(20);
    expect(restored.color).toBe('#fef08a');
    expect(readAiHistory(doc)[0].undone).toBe(true);
    // Double undo is a no-op
    expect(undoAiBatchInDoc(doc, 'batch-1')).toBe(false);
  });

  it('performs CRDT-safe forward-diff version restore', () => {
    const live = new Y.Doc();
    const a = createObjectInDoc(live, { type: 'sticky', x: 10, y: 10, text: 'v1' }, 'u1');
    const snapshotV1 = new Y.Doc();
    Y.applyUpdate(snapshotV1, Y.encodeStateAsUpdate(live));

    // Advance live doc
    patchObjectInDoc(live, a.id, { x: 500, text: 'v2' });
    createObjectInDoc(live, { type: 'rect', x: 200, y: 200, text: 'added later' }, 'u1');
    expect(readBoardObjects(live)).toHaveLength(2);

    const diff = diffRestoreDoc(live, snapshotV1);
    expect(diff).toEqual({ inserted: 0, updated: 1, deleted: 1 });
    expect(readBoardObjects(live)).toHaveLength(1);
    expect(readBoardObjects(live)[0].x).toBe(10);
    expect(readBoardObjects(live)[0].text).toBe('v1');
  });

  it('applies minimal Y.Text diff correctly', () => {
    const doc = new Y.Doc();
    const t = doc.getText('t');
    t.insert(0, 'Hello Mirro World');
    applyTextDiff(t, 'Hello Yjs World!');
    expect(t.toString()).toBe('Hello Yjs World!');
  });

  it('applies starter templates with linked parentFrameId', () => {
    const doc = new Y.Doc();
    const created = applyTemplateToDoc(doc, 'retrospective', 'u1');
    const frames = created.filter((o) => o.type === 'frame');
    const stickies = created.filter((o) => o.type === 'sticky');
    expect(frames.length).toBe(4);
    expect(stickies.length).toBe(8);
    expect(stickies.every((s) => s.parentFrameId && frames.some((f) => f.id === s.parentFrameId))).toBe(true);
  });
});
