import type { FastifyInstance } from 'fastify';
import { canEdit, canRead, CreateObjectSchema, PatchObjectSchema } from '@mirro/shared';
import type { SyncGatewayClient } from '../clients/sync-gateway.js';
import type { ApiConfig } from '../config.js';
import type { ApiRepository } from '../db/repository.js';
import { createAuthHook, resolveBoardRole } from '../middleware/auth.js';

/**
 * Shared live-CRDT object endpoints used by both the web client and automated
 * evaluation tests. Every mutation goes through `services/sync`'s live Y.Doc.
 */
export function registerObjectRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  repo: ApiRepository,
  syncGateway: SyncGatewayClient,
) {
  const requireAuth = createAuthHook(config);

  app.get('/api/boards/:boardId/objects', { preHandler: requireAuth }, async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const role = await resolveBoardRole(repo, boardId, req.auth!);
    if (!canRead(role)) return reply.code(403).send({ error: 'Forbidden' });
    const data = await syncGateway.listObjects(boardId);
    return reply.send({ objects: data.objects });
  });

  app.post('/api/boards/:boardId/objects', { preHandler: requireAuth }, async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const role = await resolveBoardRole(repo, boardId, req.auth!);
    if (!canEdit(role)) {
      return reply.code(403).send({ error: 'Write operations require owner or editor role' });
    }
    const parsed = CreateObjectSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid object payload', details: parsed.error.flatten() });
    }
    const { status, data } = await syncGateway.createObject(boardId, parsed.data, req.auth!.sub);
    if (status >= 400) return reply.code(status).send(data);
    return reply.code(201).send({ id: data.id, object: data.object });
  });

  app.patch('/api/boards/:boardId/objects/:objectId', { preHandler: requireAuth }, async (req, reply) => {
    const { boardId, objectId } = req.params as { boardId: string; objectId: string };
    const role = await resolveBoardRole(repo, boardId, req.auth!);
    if (!canEdit(role)) {
      return reply.code(403).send({ error: 'Write operations require owner or editor role' });
    }
    const parsed = PatchObjectSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid patch payload', details: parsed.error.flatten() });
    }
    const { status, data } = await syncGateway.patchObject(boardId, objectId, parsed.data);
    if (status >= 400) return reply.code(status).send(data);
    return reply.send(data.object ?? data);
  });

  app.delete('/api/boards/:boardId/objects/:objectId', { preHandler: requireAuth }, async (req, reply) => {
    const { boardId, objectId } = req.params as { boardId: string; objectId: string };
    const role = await resolveBoardRole(repo, boardId, req.auth!);
    if (!canEdit(role)) {
      return reply.code(403).send({ error: 'Write operations require owner or editor role' });
    }
    const { status, data } = await syncGateway.deleteObject(boardId, objectId);
    return reply.code(status).send(data);
  });
}
