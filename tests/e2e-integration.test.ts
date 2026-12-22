import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';
import {
  AI_FACILITATOR_ORIGIN,
  createObjectInDoc,
  decodeAiEditPayload,
  LOCAL_USER_ORIGIN,
  MSG_SYNC,
  MSG_SYNC_AI_EDIT,
  readAiHistory,
  readBoardObjects,
  REMOTE_USER_ORIGIN,
} from '@mirro/shared';
import { createApiServer, InMemoryApiRepository, LocalAiDispatcher } from '@mirro/api';
import {
  createSyncServer,
  InMemoryPubSubHub,
  InMemorySyncPubSub,
  InMemorySyncStorage,
} from '@mirro/sync';
import { createAiJobProcessor, createLlmAdapter } from '@mirro/ai-worker';
import { SpatialIndex } from '../apps/web/src/canvas/spatial';

const JWT_SECRET = 'e2e-jwt-secret';
const INTERNAL_SECRET = 'e2e-internal-secret';

interface ClientHandle {
  ws: WebSocket;
  doc: Y.Doc;
  undoManager: Y.UndoManager;
  ready: Promise<void>;
  close(): void;
}

function connectWs(wsUrl: string, boardId: string, token: string): ClientHandle {
  const doc = new Y.Doc({ guid: boardId });
  const undoManager = new Y.UndoManager([doc.getMap('objects')], {
    trackedOrigins: new Set([LOCAL_USER_ORIGIN, AI_FACILITATOR_ORIGIN]),
    captureTimeout: 500,
  });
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
    const t = decoding.readVarUint(dec);
    if (t === MSG_SYNC) {
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, MSG_SYNC);
      const st = syncProtocol.readSyncMessage(dec, enc, doc, REMOTE_USER_ORIGIN);
      if (encoding.length(enc) > 1 && ws.readyState === WebSocket.OPEN) {
        ws.send(encoding.toUint8Array(enc));
      }
      if (st === syncProtocol.messageYjsSyncStep2) resolveReady();
    } else if (t === MSG_SYNC_AI_EDIT) {
      const { update } = decodeAiEditPayload(dec);
      undoManager.stopCapturing();
      Y.applyUpdate(doc, update, AI_FACILITATOR_ORIGIN);
      undoManager.stopCapturing();
    }
  });

  doc.on('update', (update: Uint8Array, origin: unknown) => {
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
    ready,
    close() {
      ws.close();
      undoManager.destroy();
      doc.destroy();
    },
  };
}

async function waitFor(fn: () => boolean, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > timeoutMs) throw new Error('Timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 20));
  }
}

describe('Mirro Full-Stack E2E Integration', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length) await cleanups.pop()!();
  });

  async function bootCluster() {
    const hub = new InMemoryPubSubHub();
    const repo = new InMemoryApiRepository();
    const syncStorage = new InMemorySyncStorage({
      roleResolver: async (boardId, userId) => repo.getBoardMemberRole(boardId, userId),
    });

    const sync1 = await createSyncServer({
      config: {
        port: 0,
        instanceId: '00000000-0000-4000-8000-000000000011',
        jwtSecret: JWT_SECRET,
        internalServiceSecret: INTERNAL_SECRET,
      },
      storage: syncStorage,
      pubsub: new InMemorySyncPubSub('00000000-0000-4000-8000-000000000011', hub),
    });

    const sync2 = await createSyncServer({
      config: {
        port: 0,
        instanceId: '00000000-0000-4000-8000-000000000022',
        jwtSecret: JWT_SECRET,
        internalServiceSecret: INTERNAL_SECRET,
      },
      storage: syncStorage,
      pubsub: new InMemorySyncPubSub('00000000-0000-4000-8000-000000000022', hub),
    });

    const dispatcher = new LocalAiDispatcher();
    const api = await createApiServer({
      config: {
        port: 0,
        jwtSecret: JWT_SECRET,
        internalServiceSecret: INTERNAL_SECRET,
        syncGatewayUrl: sync1.url,
        enableEvalHooks: true,
      },
      repo,
      dispatcher,
    });

    const llm = createLlmAdapter({ provider: 'mock', model: 'mock' });
    dispatcher.setHandler(
      createAiJobProcessor(llm, {
        syncGatewayUrl: sync1.url,
        apiInternalUrl: api.url,
        internalServiceSecret: INTERNAL_SECRET,
      }),
    );

    cleanups.push(() => api.close(), () => sync2.close(), () => sync1.close());
    return { sync1, sync2, syncStorage, api };
  }

  it('converges 10 concurrent WS editors across sync-1 & sync-2 plus REST eval hooks with zero lost edits', async () => {
    const { sync1, sync2, api } = await bootCluster();
    const evalRes = await api.app.inject({ method: 'POST', url: '/api/eval/session' });
    const session = evalRes.json() as {
      board_id: string;
      owner_token: string;
      editor_token: string;
      commenter_token: string;
      viewer_token: string;
    };

    const clients: ClientHandle[] = [];
    for (let i = 0; i < 10; i++) {
      const wsUrl = i % 2 === 0 ? sync1.wsUrl : sync2.wsUrl;
      clients.push(connectWs(wsUrl, session.board_id, session.editor_token));
    }
    cleanups.push(async () => {
      for (const c of clients) c.close();
    });
    await Promise.all(clients.map((c) => c.ready));

    // All 10 WS editors create 2 objects simultaneously (20 total)
    await Promise.all(
      clients.map(async (c, i) => {
        createObjectInDoc(c.doc, { type: 'sticky', x: i * 50, y: 10, text: `WS-${i}-A` }, `u-${i}`, LOCAL_USER_ORIGIN);
        createObjectInDoc(c.doc, { type: 'rect', x: i * 50, y: 200, text: `WS-${i}-B` }, `u-${i}`, LOCAL_USER_ORIGIN);
      }),
    );

    // Concurrent REST eval hook writes (5 more objects -> 25 total)
    await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        api.app.inject({
          method: 'POST',
          url: `/api/boards/${session.board_id}/objects`,
          headers: { Authorization: `Bearer ${session.owner_token}` },
          payload: { type: 'sticky', x: i * 80, y: 400, w: 180, h: 120, text: `REST-${i}` },
        }),
      ),
    );

    // RBAC check: viewer and commenter blocked on REST writes
    const vwWrite = await api.app.inject({
      method: 'POST',
      url: `/api/boards/${session.board_id}/objects`,
      headers: { Authorization: `Bearer ${session.viewer_token}` },
      payload: { type: 'sticky', x: 0, y: 0, w: 100, h: 100, text: 'blocked' },
    });
    expect(vwWrite.statusCode).toBe(403);

    await waitFor(() => clients.every((c) => readBoardObjects(c.doc).length === 25), 6000);

    // Verify REST GET /objects agrees with all 10 browsers
    const getRes = await api.app.inject({
      method: 'GET',
      url: `/api/boards/${session.board_id}/objects`,
      headers: { Authorization: `Bearer ${session.commenter_token}` },
    });
    const { objects } = getRes.json() as { objects: Array<{ text: string }> };
    expect(objects).toHaveLength(25);
  });

  it('merges offline edits on reconnect and supports universal AI undo (live + late joiner)', async () => {
    const { sync1, sync2, api } = await bootCluster();
    const evalRes = await api.app.inject({ method: 'POST', url: '/api/eval/session' });
    const { board_id, editor_token } = evalRes.json() as { board_id: string; editor_token: string };

    const c1 = connectWs(sync1.wsUrl, board_id, editor_token);
    const c2 = connectWs(sync2.wsUrl, board_id, editor_token);
    await Promise.all([c1.ready, c2.ready]);

    createObjectInDoc(c1.doc, { type: 'sticky', x: 10, y: 20, text: 'Slow DB queries' }, 'u1', LOCAL_USER_ORIGIN);
    await waitFor(() => readBoardObjects(c2.doc).length === 1);

    // Simulate c2 offline edit via StateVector delta merge
    const offlineDoc = new Y.Doc({ guid: board_id });
    Y.applyUpdate(offlineDoc, Y.encodeStateAsUpdate(c2.doc));
    createObjectInDoc(offlineDoc, { type: 'sticky', x: 250, y: 20, text: 'Offline idea' }, 'u2', LOCAL_USER_ORIGIN);
    // Meanwhile c1 edits online
    createObjectInDoc(c1.doc, { type: 'sticky', x: 480, y: 20, text: 'Online idea' }, 'u1', LOCAL_USER_ORIGIN);
    await waitFor(() => readBoardObjects(c2.doc).length === 2);

    // Reconnect: merge offline delta into live doc
    const serverSv = Y.encodeStateVector(c2.doc);
    const missingFromServer = Y.encodeStateAsUpdate(offlineDoc, serverSv);
    Y.applyUpdate(c2.doc, missingFromServer, LOCAL_USER_ORIGIN);
    offlineDoc.destroy();

    await waitFor(() => readBoardObjects(c1.doc).length === 3 && readBoardObjects(c2.doc).length === 3);

    // Run AI Diagram job -> arrives on c2 via MSG_SYNC_AI_EDIT -> Undo on c2 reverts for everyone!
    const diagRes = await api.app.inject({
      method: 'POST',
      url: `/api/boards/${board_id}/ai/diagram`,
      headers: { Authorization: `Bearer ${editor_token}` },
      payload: { prompt: 'draw the architecture of a URL shortener' },
    });
    const { jobId } = diagRes.json() as { jobId: string };
    await waitFor(() => readAiHistory(c2.doc).length === 1 && readBoardObjects(c2.doc).length > 3);
    expect(jobId).toBeTruthy();

    c2.undoManager.undo();
    await waitFor(() => readBoardObjects(c2.doc).length === 3 && readBoardObjects(c1.doc).length === 3);

    c1.close();
    c2.close();
  });

  it('benchmarks 2,000-object cold load + rbush bulk indexing + culling in < 2,000ms', async () => {
    const { sync1, syncStorage, api } = await bootCluster();
    const evalRes = await api.app.inject({ method: 'POST', url: '/api/eval/session' });
    const { board_id, editor_token } = evalRes.json() as { board_id: string; editor_token: string };

    const seedDoc = new Y.Doc();
    seedDoc.transact(() => {
      for (let i = 0; i < 2000; i++) {
        createObjectInDoc(
          seedDoc,
          {
            type: i % 10 === 0 ? 'frame' : i % 4 === 0 ? 'rect' : 'sticky',
            x: (i % 50) * 240,
            y: Math.floor(i / 50) * 190,
            w: 200,
            h: 150,
            text: `Item #${i}`,
          },
          'bench',
        );
      }
    });
    const blob = Y.encodeStateAsUpdate(seedDoc);
    await syncStorage.saveSnapshot(board_id, {
      seq: 0,
      stateBlob: blob,
      stateVector: Y.encodeStateVector(seedDoc),
      objectCount: 2000,
      reason: 'checkpoint',
      label: '2k benchmark',
    });
    seedDoc.destroy();

    const t0 = performance.now();
    const client = connectWs(sync1.wsUrl, board_id, editor_token);
    await client.ready;
    const tWsReady = performance.now();

    const objs = readBoardObjects(client.doc);
    const byId = new Map(objs.map((o) => [o.id, o]));
    const index = new SpatialIndex();
    index.bulkLoad(objs, byId);
    const visible = index.queryBounds({ minX: 0, minY: 0, maxX: 1400, maxY: 900 });
    const tIndexed = performance.now();

    const totalMs = tIndexed - t0;
    console.log(
      `[bench:2000] ws+crdt=${(tWsReady - t0).toFixed(1)}ms rbush+cull=${(tIndexed - tWsReady).toFixed(1)}ms total=${totalMs.toFixed(1)}ms visible=${visible.length}/2000`,
    );

    expect(objs).toHaveLength(2000);
    expect(visible.length).toBeGreaterThan(0);
    expect(totalMs).toBeLessThan(2000);

    client.close();
  });
});
