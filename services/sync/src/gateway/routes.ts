import type { IncomingMessage, ServerResponse } from 'node:http';
import * as Y from 'yjs';
import {
  applyAiBatchInDoc,
  applyTemplateToDoc,
  createObjectInDoc,
  CreateObjectSchema,
  deleteObjectInDoc,
  diffRestoreDoc,
  GATEWAY_ORIGIN,
  makeAiOrigin,
  patchObjectInDoc,
  PatchObjectSchema,
  readAiHistory,
  readBoardObjects,
  TemplateIdSchema,
  undoAiBatchInDoc,
  VERSION_RESTORE_ORIGIN,
  type AiBatchMutation,
} from '@mirro/shared';
import type { SyncConfig } from '../config.js';
import type { SyncPubSub } from '../pubsub/types.js';
import type { RoomManager } from '../rooms/room-manager.js';
import type { SyncStorage } from '../storage/types.js';

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(data),
  });
  res.end(data);
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  return JSON.parse(raw) as Record<string, unknown>;
}

export async function handleGatewayRequest(
  req: IncomingMessage,
  res: ServerResponse,
  config: SyncConfig,
  roomManager: RoomManager,
  storage: SyncStorage,
  pubsub?: SyncPubSub,
): Promise<boolean> {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const pathname = url.pathname;
  const method = (req.method ?? 'GET').toUpperCase();

  if (pathname === '/health' && method === 'GET') {
    sendJson(res, 200, {
      ok: true,
      instanceId: config.instanceId,
      rooms: roomManager.getRoomCount(),
    });
    return true;
  }

  if (pathname === '/ready' && method === 'GET') {
    const dbOk = await storage.ping();
    const pubsubOk = pubsub ? await pubsub.ping() : true;
    const ok = dbOk && pubsubOk;
    sendJson(res, ok ? 200 : 503, {
      ok,
      instanceId: config.instanceId,
      database: dbOk,
      pubsub: pubsubOk,
    });
    return true;
  }

  if (!pathname.startsWith('/internal/')) {
    return false;
  }

  // Block /internal/* traffic coming from the public Fly.io proxy edge while
  // allowing private Fly `.internal` WireGuard requests.
  if (req.headers['fly-client-ip'] && process.env.ALLOW_PUBLIC_INTERNAL !== 'true') {
    sendJson(res, 403, { error: 'Internal gateway is not accessible publicly' });
    return true;
  }

  const secret = req.headers['x-internal-secret'];
  if (secret !== config.internalServiceSecret) {
    sendJson(res, 401, { error: 'Unauthorized internal request' });
    return true;
  }

  try {
    // GET /internal/boards/:boardId/objects
    let m = /^\/internal\/boards\/([^/]+)\/objects$/.exec(pathname);
    if (m) {
      const boardId = decodeURIComponent(m[1]);
      const room = await roomManager.getOrCreateRoom(boardId);

      if (method === 'GET') {
        sendJson(res, 200, {
          objects: readBoardObjects(room.doc),
          aiHistory: readAiHistory(room.doc),
        });
        return true;
      }

      if (method === 'POST') {
        const body = await readJsonBody(req);
        const parsed = CreateObjectSchema.safeParse(body);
        if (!parsed.success) {
          sendJson(res, 400, { error: 'Invalid object payload', details: parsed.error.flatten() });
          return true;
        }
        const createdBy = typeof body.createdBy === 'string' ? body.createdBy : 'api';
        const obj = createObjectInDoc(room.doc, parsed.data, createdBy, GATEWAY_ORIGIN);
        await room.flushNow();
        sendJson(res, 201, { id: obj.id, object: obj });
        return true;
      }
    }

    // PATCH / DELETE /internal/boards/:boardId/objects/:objectId
    m = /^\/internal\/boards\/([^/]+)\/objects\/([^/]+)$/.exec(pathname);
    if (m) {
      const boardId = decodeURIComponent(m[1]);
      const objectId = decodeURIComponent(m[2]);
      const room = await roomManager.getOrCreateRoom(boardId);

      if (method === 'PATCH') {
        const body = await readJsonBody(req);
        const parsed = PatchObjectSchema.safeParse(body);
        if (!parsed.success) {
          sendJson(res, 400, { error: 'Invalid patch payload', details: parsed.error.flatten() });
          return true;
        }
        const updated = patchObjectInDoc(room.doc, objectId, parsed.data, GATEWAY_ORIGIN);
        if (!updated) {
          sendJson(res, 404, { error: 'Object not found' });
          return true;
        }
        await room.flushNow();
        sendJson(res, 200, { object: updated });
        return true;
      }

      if (method === 'DELETE') {
        const deleted = deleteObjectInDoc(room.doc, objectId, GATEWAY_ORIGIN);
        if (!deleted) {
          sendJson(res, 404, { error: 'Object not found' });
          return true;
        }
        await room.flushNow();
        sendJson(res, 200, { deleted: true });
        return true;
      }
    }

    // POST /internal/boards/:boardId/ai-batch
    m = /^\/internal\/boards\/([^/]+)\/ai-batch$/.exec(pathname);
    if (m && method === 'POST') {
      const boardId = decodeURIComponent(m[1]);
      const body = (await readJsonBody(req)) as unknown as AiBatchMutation;
      if (!body.batchId || !body.action || !body.label) {
        sendJson(res, 400, { error: 'Missing batchId, action, or label' });
        return true;
      }
      const room = await roomManager.getOrCreateRoom(boardId);
      const result = applyAiBatchInDoc(room.doc, body, makeAiOrigin(body.batchId));
      await room.flushNow();
      sendJson(res, 200, {
        batchId: body.batchId,
        createdIds: result.createdIds,
        updatedIds: result.updatedIds,
        deletedIds: result.deletedIds,
        objects: readBoardObjects(room.doc),
      });
      return true;
    }

    // POST /internal/boards/:boardId/ai-undo/:batchId
    m = /^\/internal\/boards\/([^/]+)\/ai-undo\/([^/]+)$/.exec(pathname);
    if (m && method === 'POST') {
      const boardId = decodeURIComponent(m[1]);
      const batchId = decodeURIComponent(m[2]);
      const room = await roomManager.getOrCreateRoom(boardId);
      const undone = undoAiBatchInDoc(room.doc, batchId, GATEWAY_ORIGIN);
      await room.flushNow();
      sendJson(res, 200, { undone, batchId });
      return true;
    }

    // POST /internal/boards/:boardId/template
    m = /^\/internal\/boards\/([^/]+)\/template$/.exec(pathname);
    if (m && method === 'POST') {
      const boardId = decodeURIComponent(m[1]);
      const body = await readJsonBody(req);
      const parsed = TemplateIdSchema.safeParse(body.templateId);
      if (!parsed.success) {
        sendJson(res, 400, { error: 'Invalid templateId' });
        return true;
      }
      const createdBy = typeof body.createdBy === 'string' ? body.createdBy : 'template';
      const room = await roomManager.getOrCreateRoom(boardId);
      const created = applyTemplateToDoc(room.doc, parsed.data, createdBy, GATEWAY_ORIGIN);
      await room.flushNow();
      sendJson(res, 201, { createdCount: created.length, objects: created });
      return true;
    }

    // GET /internal/boards/:boardId/versions
    m = /^\/internal\/boards\/([^/]+)\/versions$/.exec(pathname);
    if (m && method === 'GET') {
      const boardId = decodeURIComponent(m[1]);
      const versions = await storage.listSnapshots(boardId);
      sendJson(res, 200, { versions });
      return true;
    }

    // POST /internal/boards/:boardId/checkpoints
    m = /^\/internal\/boards\/([^/]+)\/checkpoints$/.exec(pathname);
    if (m && method === 'POST') {
      const boardId = decodeURIComponent(m[1]);
      const body = await readJsonBody(req);
      const room = await roomManager.getOrCreateRoom(boardId);
      const snapshot = await room.createSnapshot(
        'manual',
        typeof body.label === 'string' ? body.label : 'Manual checkpoint',
        typeof body.createdBy === 'string' ? body.createdBy : null,
      );
      sendJson(res, 201, { snapshot });
      return true;
    }

    // POST /internal/boards/:boardId/versions/:versionId/restore
    m = /^\/internal\/boards\/([^/]+)\/versions\/([^/]+)\/restore$/.exec(pathname);
    if (m && method === 'POST') {
      const boardId = decodeURIComponent(m[1]);
      const versionId = decodeURIComponent(m[2]);
      const body = await readJsonBody(req);
      const target = await storage.getSnapshotById(boardId, versionId);
      if (!target) {
        sendJson(res, 404, { error: 'Snapshot not found' });
        return true;
      }

      const room = await roomManager.getOrCreateRoom(boardId);
      // Save pre_restore snapshot so any restore itself is reversible
      const preRestore = await room.createSnapshot(
        'pre_restore',
        `Before restore to ${target.label ?? target.id.slice(0, 8)}`,
        typeof body.createdBy === 'string' ? body.createdBy : null,
      );

      const targetDoc = new Y.Doc();
      Y.applyUpdate(targetDoc, target.stateBlob);
      const diff = diffRestoreDoc(room.doc, targetDoc, VERSION_RESTORE_ORIGIN);
      targetDoc.destroy();
      await room.flushNow();

      sendJson(res, 200, {
        restoredVersionId: target.id,
        preRestoreSnapshotId: preRestore.id,
        diff,
      });
      return true;
    }

    // POST /internal/boards/:boardId/compact (useful for admin & tests)
    m = /^\/internal\/boards\/([^/]+)\/compact$/.exec(pathname);
    if (m && method === 'POST') {
      const boardId = decodeURIComponent(m[1]);
      const room = await roomManager.getOrCreateRoom(boardId);
      await room.flushNow();
      const snap = await room.tryCompact();
      sendJson(res, 200, { compacted: Boolean(snap), snapshotId: snap?.id ?? null });
      return true;
    }

    sendJson(res, 404, { error: 'Internal endpoint not found' });
    return true;
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Internal server error';
    sendJson(res, 500, { error: message });
    return true;
  }
}
