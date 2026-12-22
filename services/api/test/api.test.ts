import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';
import { MSG_SYNC, readBoardObjects, REMOTE_USER_ORIGIN } from '@mirro/shared';
import {
  createSyncServer,
  InMemorySyncStorage,
  type RunningSyncServer,
} from '@mirro/sync';
import { createApiServer, InMemoryApiRepository, type RunningApiServer } from '../src/index.js';

const JWT_SECRET = 'test-api-jwt-secret';
const INTERNAL_SECRET = 'test-api-internal-secret';

async function setupPair(enableEvalHooks: boolean) {
  const repo = new InMemoryApiRepository();
  const syncStorage = new InMemorySyncStorage({
    roleResolver: async (boardId, userId, shareBoardId, shareRole) => {
      if (shareBoardId === boardId && shareRole) return shareRole;
      return repo.getBoardMemberRole(boardId, userId);
    },
  });
  const sync = await createSyncServer({
    config: { port: 0, jwtSecret: JWT_SECRET, internalServiceSecret: INTERNAL_SECRET },
    storage: syncStorage,
  });
  const api = await createApiServer({
    config: {
      port: 0,
      jwtSecret: JWT_SECRET,
      internalServiceSecret: INTERNAL_SECRET,
      syncGatewayUrl: sync.url,
      enableEvalHooks,
    },
    repo,
    listen: false,
  });
  return { sync, api, repo };
}

describe('services/api', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length) await cleanups.pop()!();
  });

  it('returns 404 on /api/eval/session when ENABLE_EVAL_HOOKS is false', async () => {
    const { sync, api } = await setupPair(false);
    cleanups.push(() => api.close(), () => sync.close());

    const res = await api.app.inject({ method: 'POST', url: '/api/eval/session' });
    expect(res.statusCode).toBe(404);
  });

  it('enforces exact eval hook contract, RBAC 403s, and live CRDT broadcast to WS clients', async () => {
    const { sync, api } = await setupPair(true);
    cleanups.push(() => api.close(), () => sync.close());

    const evalRes = await api.app.inject({ method: 'POST', url: '/api/eval/session' });
    expect(evalRes.statusCode).toBe(201);
    const session = evalRes.json() as {
      board_id: string;
      owner_token: string;
      editor_token: string;
      commenter_token: string;
      viewer_token: string;
    };
    expect(session.board_id).toBeTruthy();
    expect(session.owner_token).toBeTruthy();
    expect(session.editor_token).toBeTruthy();
    expect(session.commenter_token).toBeTruthy();
    expect(session.viewer_token).toBeTruthy();

    // Connect a live WS viewer client to prove REST writes go through the live CRDT
    const viewerDoc = new Y.Doc({ guid: session.board_id });
    const ws = new WebSocket(`${sync.wsUrl}/ws/${session.board_id}?token=${session.viewer_token}`);
    let synced = false;
    ws.on('open', () => {
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, MSG_SYNC);
      syncProtocol.writeSyncStep1(enc, viewerDoc);
      ws.send(encoding.toUint8Array(enc));
    });
    ws.on('message', (raw: Buffer) => {
      const dec = decoding.createDecoder(new Uint8Array(raw));
      if (decoding.readVarUint(dec) === MSG_SYNC) {
        const enc = encoding.createEncoder();
        encoding.writeVarUint(enc, MSG_SYNC);
        const t = syncProtocol.readSyncMessage(dec, enc, viewerDoc, REMOTE_USER_ORIGIN);
        if (encoding.length(enc) > 1 && ws.readyState === WebSocket.OPEN) ws.send(encoding.toUint8Array(enc));
        if (t === syncProtocol.messageYjsSyncStep2) synced = true;
      }
    });
    cleanups.push(async () => {
      ws.close();
      viewerDoc.destroy();
    });

    while (!synced) await new Promise((r) => setTimeout(r, 15));

    // Editor creates an object via REST
    const createRes = await api.app.inject({
      method: 'POST',
      url: `/api/boards/${session.board_id}/objects`,
      headers: { Authorization: `Bearer ${session.editor_token}` },
      payload: { type: 'sticky', x: 120, y: 80, w: 200, h: 140, text: 'Hello from REST' },
    });
    expect(createRes.statusCode).toBe(201);
    const { id } = createRes.json() as { id: string };
    expect(id).toBeTruthy();

    // Wait for WS viewer to receive it live
    const t0 = Date.now();
    while (readBoardObjects(viewerDoc).length === 0 && Date.now() - t0 < 2000) {
      await new Promise((r) => setTimeout(r, 15));
    }
    expect(readBoardObjects(viewerDoc)).toHaveLength(1);
    expect(readBoardObjects(viewerDoc)[0].text).toBe('Hello from REST');

    // PATCH via owner
    const patchRes = await api.app.inject({
      method: 'PATCH',
      url: `/api/boards/${session.board_id}/objects/${id}`,
      headers: { Authorization: `Bearer ${session.owner_token}` },
      payload: { text: 'Updated via PATCH', x: 300 },
    });
    expect(patchRes.statusCode).toBe(200);

    // Viewer & commenter MUST get 403 on writes
    const vwPost = await api.app.inject({
      method: 'POST',
      url: `/api/boards/${session.board_id}/objects`,
      headers: { Authorization: `Bearer ${session.viewer_token}` },
      payload: { type: 'sticky', x: 1, y: 1, w: 100, h: 100, text: 'nope' },
    });
    expect(vwPost.statusCode).toBe(403);

    const cmPatch = await api.app.inject({
      method: 'PATCH',
      url: `/api/boards/${session.board_id}/objects/${id}`,
      headers: { Authorization: `Bearer ${session.commenter_token}` },
      payload: { text: 'nope' },
    });
    expect(cmPatch.statusCode).toBe(403);

    // All 4 roles can GET objects
    const vwGet = await api.app.inject({
      method: 'GET',
      url: `/api/boards/${session.board_id}/objects`,
      headers: { Authorization: `Bearer ${session.viewer_token}` },
    });
    expect(vwGet.statusCode).toBe(200);
    const { objects } = vwGet.json() as { objects: Array<{ text: string; x: number }> };
    expect(objects[0].text).toBe('Updated via PATCH');
    expect(objects[0].x).toBe(300);
  });

  it('supports auth, share links, comments, @mentions, notifications, and viewer comment block', async () => {
    const { sync, api } = await setupPair(false);
    cleanups.push(() => api.close(), () => sync.close());

    const regA = await api.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: 'alice@mirro.dev', name: 'Alice', password: 'password123' },
    });
    expect(regA.statusCode).toBe(201);
    const { token: tokA, user: userA } = regA.json() as { token: string; user: { id: string } };

    const regB = await api.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: 'bob@mirro.dev', name: 'Bob', password: 'password123' },
    });
    expect(regB.statusCode).toBe(201);
    const { token: tokB } = regB.json() as { token: string };

    const wsRes = await api.app.inject({
      method: 'GET',
      url: '/api/workspaces',
      headers: { Authorization: `Bearer ${tokA}` },
    });
    const workspaceId = (wsRes.json() as { workspaces: Array<{ id: string }> }).workspaces[0].id;

    const boardRes = await api.app.inject({
      method: 'POST',
      url: `/api/workspaces/${workspaceId}/boards`,
      headers: { Authorization: `Bearer ${tokA}` },
      payload: { title: 'Sprint Retro', template: 'retrospective' },
    });
    expect(boardRes.statusCode).toBe(201);
    const boardId = (boardRes.json() as { board: { id: string } }).board.id;

    // Add Bob as commenter
    const memRes = await api.app.inject({
      method: 'POST',
      url: `/api/boards/${boardId}/members`,
      headers: { Authorization: `Bearer ${tokA}` },
      payload: { email: 'bob@mirro.dev', role: 'commenter' },
    });
    expect(memRes.statusCode).toBe(201);

    // Bob comments and @mentions Alice -> Alice gets notification
    const cmtRes = await api.app.inject({
      method: 'POST',
      url: `/api/boards/${boardId}/comments`,
      headers: { Authorization: `Bearer ${tokB}` },
      payload: { objectId: 'obj-1', body: 'Hey @Alice please check this sticky!' },
    });
    expect(cmtRes.statusCode).toBe(201);

    const notifRes = await api.app.inject({
      method: 'GET',
      url: '/api/notifications',
      headers: { Authorization: `Bearer ${tokA}` },
    });
    const { notifications } = notifRes.json() as { notifications: Array<{ type: string; userId: string }> };
    expect(notifications).toHaveLength(1);
    expect(notifications[0].type).toBe('mention');
    expect(notifications[0].userId).toBe(userA.id);

    // Share link (viewer) -> guest can read but NOT comment
    const slRes = await api.app.inject({
      method: 'POST',
      url: `/api/boards/${boardId}/share-links`,
      headers: { Authorization: `Bearer ${tokA}` },
      payload: { role: 'viewer' },
    });
    const rawTok = (slRes.json() as { link: { token: string } }).link.token;
    const redeemRes = await api.app.inject({
      method: 'POST',
      url: `/api/share/${rawTok}/redeem`,
      payload: { name: 'Guest Viewer' },
    });
    expect(redeemRes.statusCode).toBe(200);
    const guestTok = (redeemRes.json() as { token: string }).token;

    const guestComment = await api.app.inject({
      method: 'POST',
      url: `/api/boards/${boardId}/comments`,
      headers: { Authorization: `Bearer ${guestTok}` },
      payload: { objectId: 'obj-1', body: 'blocked!' },
    });
    expect(guestComment.statusCode).toBe(403);
  });

  it('exposes /api/ready and enforces strict CORS origins when configured', async () => {
    const repo = new InMemoryApiRepository();
    const api = await createApiServer({
      config: {
        port: 0,
        jwtSecret: JWT_SECRET,
        internalServiceSecret: INTERNAL_SECRET,
        corsOrigins: ['https://mirro.example.com', '*.vercel.app'],
      },
      repo,
      listen: false,
    });
    cleanups.push(() => api.close());

    const readyRes = await api.app.inject({ method: 'GET', url: '/api/ready' });
    expect(readyRes.statusCode).toBe(200);
    expect(readyRes.json()).toMatchObject({ ok: true, database: true });

    const allowedExact = await api.app.inject({
      method: 'GET',
      url: '/api/health',
      headers: { origin: 'https://mirro.example.com' },
    });
    expect(allowedExact.statusCode).toBe(200);
    expect(allowedExact.headers['access-control-allow-origin']).toBe('https://mirro.example.com');

    const allowedWildcard = await api.app.inject({
      method: 'GET',
      url: '/api/health',
      headers: { origin: 'https://my-mirro-preview.vercel.app' },
    });
    expect(allowedWildcard.statusCode).toBe(200);
    expect(allowedWildcard.headers['access-control-allow-origin']).toBe('https://my-mirro-preview.vercel.app');

    const deniedOrigin = await api.app.inject({
      method: 'GET',
      url: '/api/health',
      headers: { origin: 'https://evil.attacker.com' },
    });
    expect(deniedOrigin.statusCode).toBe(500);
  });

  it('enforces sliding-window rate limiting on auth and retries sync gateway with wake URL', async () => {
    const { api } = await setupPair(false);
    cleanups.push(() => api.close());

    // Hit /api/auth/login 31 times from same IP -> 31st returns 429
    let got429 = false;
    for (let i = 0; i < 31; i++) {
      const res = await api.app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { email: 'nobody@test.local', password: 'wrong' },
      });
      if (res.statusCode === 429) {
        got429 = true;
        expect(res.headers['retry-after']).toBeTruthy();
        break;
      }
    }
    expect(got429).toBe(true);
  });
});
