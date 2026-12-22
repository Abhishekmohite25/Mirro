import { afterEach, describe, expect, it } from 'vitest';
import { SignJWT } from 'jose';
import WebSocket from 'ws';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';
import {
  AI_FACILITATOR_ORIGIN,
  createObjectInDoc,
  decodeAiEditPayload,
  decodeErrorPayload,
  LOCAL_USER_ORIGIN,
  MSG_ERROR,
  MSG_SYNC,
  MSG_SYNC_AI_EDIT,
  readAiHistory,
  readBoardObjects,
  REMOTE_USER_ORIGIN,
  type Role,
} from '@mirro/shared';
import {
  createSyncServer,
  InMemoryPubSubHub,
  InMemorySyncPubSub,
  InMemorySyncStorage,
  type RunningSyncServer,
} from '../src/index.js';

const JWT_SECRET = 'test-sync-secret';
const INTERNAL_SECRET = 'test-internal-secret';

async function signToken(userId: string, name: string, boardId: string, role: Role): Promise<string> {
  return new SignJWT({ name, email: `${userId}@test.local`, shareBoardId: boardId, shareRole: role })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(userId)
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(new TextEncoder().encode(JWT_SECRET));
}

interface TestClient {
  ws: WebSocket;
  doc: Y.Doc;
  undoManager: Y.UndoManager;
  errors: Array<{ code: string; message: string }>;
  aiBatches: string[];
  ready: Promise<void>;
  close(): void;
}

function connectClient(wsUrl: string, boardId: string, token: string): TestClient {
  const doc = new Y.Doc({ guid: boardId });
  const undoManager = new Y.UndoManager([doc.getMap('objects')], {
    trackedOrigins: new Set([LOCAL_USER_ORIGIN, AI_FACILITATOR_ORIGIN]),
    captureTimeout: 500,
  });
  const errors: Array<{ code: string; message: string }> = [];
  const aiBatches: string[] = [];
  const ws = new WebSocket(`${wsUrl}/ws/${boardId}?token=${encodeURIComponent(token)}`);

  let resolveReady!: () => void;
  const ready = new Promise<void>((resolve) => {
    resolveReady = resolve;
  });

  ws.on('open', () => {
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, MSG_SYNC);
    syncProtocol.writeSyncStep1(enc, doc);
    ws.send(encoding.toUint8Array(enc));
  });

  ws.on('message', (raw: Buffer) => {
    const dec = decoding.createDecoder(new Uint8Array(raw));
    const type = decoding.readVarUint(dec);
    if (type === MSG_SYNC) {
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, MSG_SYNC);
      const syncType = syncProtocol.readSyncMessage(dec, enc, doc, REMOTE_USER_ORIGIN);
      if (encoding.length(enc) > 1 && ws.readyState === WebSocket.OPEN) {
        ws.send(encoding.toUint8Array(enc));
      }
      if (syncType === syncProtocol.messageYjsSyncStep2) {
        resolveReady();
      }
    } else if (type === MSG_SYNC_AI_EDIT) {
      const { batchId, update } = decodeAiEditPayload(dec);
      undoManager.stopCapturing();
      Y.applyUpdate(doc, update, AI_FACILITATOR_ORIGIN);
      undoManager.stopCapturing();
      aiBatches.push(batchId);
    } else if (type === MSG_ERROR) {
      errors.push(decodeErrorPayload(dec));
    }
  });

  doc.on('update', (update: Uint8Array, origin: unknown) => {
    // Only skip plain remote updates and incoming AI edits (NOT undo/redo transactions!)
    if (origin === REMOTE_USER_ORIGIN || origin === AI_FACILITATOR_ORIGIN) return;
    if (ws.readyState === WebSocket.OPEN) {
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, MSG_SYNC);
      syncProtocol.writeUpdate(enc, update);
      ws.send(encoding.toUint8Array(enc));
    }
  });

  return {
    ws,
    doc,
    undoManager,
    errors,
    aiBatches,
    ready,
    close() {
      ws.close();
      undoManager.destroy();
      doc.destroy();
    },
  };
}

async function waitFor(fn: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('waitFor timed out');
    }
    await new Promise((r) => setTimeout(r, 15));
  }
}

describe('services/sync', () => {
  const servers: RunningSyncServer[] = [];
  const clients: TestClient[] = [];

  afterEach(async () => {
    while (clients.length) clients.pop()!.close();
    while (servers.length) await servers.pop()!.close();
  });

  it('syncs edits live across 2 server instances via Pub/Sub and delivers MSG_SYNC_AI_EDIT', async () => {
    const hub = new InMemoryPubSubHub();
    const sharedStorage = new InMemorySyncStorage();
    const s1 = await createSyncServer({
      config: {
        port: 0,
        instanceId: '00000000-0000-4000-8000-000000000001',
        jwtSecret: JWT_SECRET,
        internalServiceSecret: INTERNAL_SECRET,
      },
      storage: sharedStorage,
      pubsub: new InMemorySyncPubSub('00000000-0000-4000-8000-000000000001', hub),
    });
    const s2 = await createSyncServer({
      config: {
        port: 0,
        instanceId: '00000000-0000-4000-8000-000000000002',
        jwtSecret: JWT_SECRET,
        internalServiceSecret: INTERNAL_SECRET,
      },
      storage: sharedStorage,
      pubsub: new InMemorySyncPubSub('00000000-0000-4000-8000-000000000002', hub),
    });
    servers.push(s1, s2);

    const boardId = 'board-scale-1';
    const editorToken = await signToken('u1', 'Alice', boardId, 'editor');
    const c1 = connectClient(s1.wsUrl, boardId, editorToken);
    const c2 = connectClient(s2.wsUrl, boardId, editorToken);
    clients.push(c1, c2);
    await Promise.all([c1.ready, c2.ready]);

    // Client on sync-1 creates a sticky note; client on sync-2 must receive it live
    createObjectInDoc(c1.doc, { type: 'sticky', x: 50, y: 60, text: 'Cross-instance hello' }, 'u1', LOCAL_USER_ORIGIN);
    await waitFor(() => readBoardObjects(c2.doc).length === 1);
    expect(readBoardObjects(c2.doc)[0].text).toBe('Cross-instance hello');

    // Trigger AI batch via sync-1 internal gateway; client on sync-2 receives MSG_SYNC_AI_EDIT
    const aiRes = await fetch(`${s1.url}/internal/boards/${boardId}/ai-batch`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Internal-Secret': INTERNAL_SECRET,
      },
      body: JSON.stringify({
        batchId: 'ai-batch-42',
        action: 'diagram',
        label: 'URL Shortener Diagram',
        actorUserId: 'u1',
        creates: [
          { type: 'rect', x: 200, y: 100, text: 'API Gateway' },
          { type: 'rect', x: 450, y: 100, text: 'Redis Cache' },
        ],
      }),
    });
    expect(aiRes.status).toBe(200);

    await waitFor(() => readBoardObjects(c2.doc).length === 3 && c2.aiBatches.includes('ai-batch-42'));
    expect(readAiHistory(c2.doc)).toHaveLength(1);

    // Pressing Undo on c2 reverts the entire AI batch in one step and syncs back to c1!
    expect(c2.undoManager.undoStack.length).toBeGreaterThan(0);
    c2.undoManager.undo();
    await waitFor(
      () => readBoardObjects(c2.doc).length === 1 && readBoardObjects(c1.doc).length === 1,
    );
  });

  it('strictly blocks viewer and commenter writes with FORBIDDEN_READ_ONLY', async () => {
    const storage = new InMemorySyncStorage();
    const srv = await createSyncServer({
      config: { port: 0, jwtSecret: JWT_SECRET, internalServiceSecret: INTERNAL_SECRET },
      storage,
    });
    servers.push(srv);

    const boardId = 'board-rbac';
    const editorTok = await signToken('u-ed', 'Ed', boardId, 'editor');
    const viewerTok = await signToken('u-vw', 'Vw', boardId, 'viewer');
    const commenterTok = await signToken('u-cm', 'Cm', boardId, 'commenter');

    const ed = connectClient(srv.wsUrl, boardId, editorTok);
    const vw = connectClient(srv.wsUrl, boardId, viewerTok);
    const cm = connectClient(srv.wsUrl, boardId, commenterTok);
    clients.push(ed, vw, cm);
    await Promise.all([ed.ready, vw.ready, cm.ready]);

    // Viewer & commenter attempt illegal local writes
    createObjectInDoc(vw.doc, { type: 'sticky', x: 1, y: 1, text: 'hack-viewer' }, 'u-vw', LOCAL_USER_ORIGIN);
    createObjectInDoc(cm.doc, { type: 'sticky', x: 2, y: 2, text: 'hack-commenter' }, 'u-cm', LOCAL_USER_ORIGIN);

    await waitFor(() => vw.errors.length >= 1 && cm.errors.length >= 1);
    expect(vw.errors[0].code).toBe('FORBIDDEN_READ_ONLY');
    expect(cm.errors[0].code).toBe('FORBIDDEN_READ_ONLY');
    expect(readBoardObjects(ed.doc)).toHaveLength(0);

    // Legitimate editor write still broadcasts to viewer & commenter
    createObjectInDoc(ed.doc, { type: 'sticky', x: 10, y: 20, text: 'legit' }, 'u-ed', LOCAL_USER_ORIGIN);
    await waitFor(() => readBoardObjects(vw.doc).some((o) => o.text === 'legit'));
    expect(readBoardObjects(cm.doc).some((o) => o.text === 'legit')).toBe(true);
  });

  it('compacts tail updates into snapshots and restores versions via forward CRDT diff', async () => {
    const storage = new InMemorySyncStorage();
    const srv = await createSyncServer({
      config: {
        port: 0,
        jwtSecret: JWT_SECRET,
        internalServiceSecret: INTERNAL_SECRET,
        compactMaxUpdates: 5,
      },
      storage,
    });
    servers.push(srv);

    const boardId = 'board-compact';
    // Create 1 object and checkpoint it as manual v1
    const c1Res = await fetch(`${srv.url}/internal/boards/${boardId}/objects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Internal-Secret': INTERNAL_SECRET },
      body: JSON.stringify({ type: 'sticky', x: 10, y: 10, text: 'Original v1', createdBy: 'u1' }),
    });
    const { id: objId } = (await c1Res.json()) as { id: string };

    const cpRes = await fetch(`${srv.url}/internal/boards/${boardId}/checkpoints`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Internal-Secret': INTERNAL_SECRET },
      body: JSON.stringify({ label: 'Initial v1', createdBy: 'u1' }),
    });
    const { snapshot } = (await cpRes.json()) as { snapshot: { id: string } };

    // Push 6 more updates to trigger compaction
    for (let i = 0; i < 6; i++) {
      await fetch(`${srv.url}/internal/boards/${boardId}/objects/${objId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'X-Internal-Secret': INTERNAL_SECRET },
        body: JSON.stringify({ text: `Edit ${i}`, x: 20 + i * 10 }),
      });
    }

    expect(storage.getSnapshotCount(boardId)).toBeGreaterThanOrEqual(2);
    expect(storage.getUpdateCount(boardId)).toBeLessThan(6);

    // Restore back to manual v1
    const restoreRes = await fetch(
      `${srv.url}/internal/boards/${boardId}/versions/${snapshot.id}/restore`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Internal-Secret': INTERNAL_SECRET },
        body: JSON.stringify({ createdBy: 'u1' }),
      },
    );
    expect(restoreRes.status).toBe(200);

    const listRes = await fetch(`${srv.url}/internal/boards/${boardId}/objects`, {
      headers: { 'X-Internal-Secret': INTERNAL_SECRET },
    });
    const { objects } = (await listRes.json()) as { objects: Array<{ text: string; x: number }> };
    expect(objects).toHaveLength(1);
    expect(objects[0].text).toBe('Original v1');
    expect(objects[0].x).toBe(10);
  });

  it('loads a 2,000-object board over WebSocket well under 2,000ms', async () => {
    const storage = new InMemorySyncStorage();
    const boardId = 'board-2000';

    // Seed 2,000 objects into snapshot storage
    const seedDoc = new Y.Doc();
    seedDoc.transact(() => {
      for (let i = 0; i < 2000; i++) {
        createObjectInDoc(
          seedDoc,
          {
            type: i % 5 === 0 ? 'rect' : 'sticky',
            x: (i % 50) * 240,
            y: Math.floor(i / 50) * 190,
            w: 200,
            h: 150,
            text: `Object #${i}`,
          },
          'seed',
        );
      }
    });
    const blob = Y.encodeStateAsUpdate(seedDoc);
    await storage.saveSnapshot(boardId, {
      seq: 0,
      stateBlob: blob,
      stateVector: Y.encodeStateVector(seedDoc),
      objectCount: 2000,
      reason: 'checkpoint',
      label: '2k seed',
    });
    seedDoc.destroy();

    const srv = await createSyncServer({
      config: { port: 0, jwtSecret: JWT_SECRET, internalServiceSecret: INTERNAL_SECRET },
      storage,
    });
    servers.push(srv);

    const tok = await signToken('u-perf', 'Perf', boardId, 'editor');
    const t0 = performance.now();
    const client = connectClient(srv.wsUrl, boardId, tok);
    clients.push(client);
    await client.ready;
    const elapsedMs = performance.now() - t0;

    expect(readBoardObjects(client.doc)).toHaveLength(2000);
    expect(elapsedMs).toBeLessThan(2000);
  });

  it('exposes /ready and blocks /internal/* requests arriving via Fly public proxy', async () => {
    const storage = new InMemorySyncStorage();
    const srv = await createSyncServer({
      config: { port: 0, jwtSecret: JWT_SECRET, internalServiceSecret: INTERNAL_SECRET },
      storage,
    });
    servers.push(srv);

    const readyRes = await fetch(`${srv.url}/ready`);
    expect(readyRes.status).toBe(200);
    expect((await readyRes.json()) as { ok: boolean; database: boolean; pubsub: boolean }).toMatchObject({
      ok: true,
      database: true,
      pubsub: true,
    });

    const publicBlocked = await fetch(`${srv.url}/internal/boards/board-1/objects`, {
      headers: {
        'X-Internal-Secret': INTERNAL_SECRET,
        'fly-client-ip': '203.0.113.10',
      },
    });
    expect(publicBlocked.status).toBe(403);
  });
});
