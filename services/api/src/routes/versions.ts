import type { FastifyInstance } from 'fastify';
import { canManageVersions, canRead, CreateCheckpointSchema } from '@mirro/shared';
import type { SyncGatewayClient } from '../clients/sync-gateway.js';
import type { ApiConfig } from '../config.js';
import type { ApiRepository } from '../db/repository.js';
import { createAuthHook, resolveBoardRole } from '../middleware/auth.js';

export function registerVersionRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  repo: ApiRepository,
  syncGateway: SyncGatewayClient,
) {
  const requireAuth = createAuthHook(config);

  app.get('/api/boards/:boardId/versions', { preHandler: requireAuth }, async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const role = await resolveBoardRole(repo, boardId, req.auth!);
    if (!canRead(role)) return reply.code(403).send({ error: 'Forbidden' });
    const data = await syncGateway.listVersions(boardId);
    return reply.send(data);
  });

  app.post('/api/boards/:boardId/versions', { preHandler: requireAuth }, async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const role = await resolveBoardRole(repo, boardId, req.auth!);
    if (!canManageVersions(role)) return reply.code(403).send({ error: 'Forbidden' });
    const parsed = CreateCheckpointSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid label' });
    const { status, data } = await syncGateway.createCheckpoint(
      boardId,
      parsed.data.label ?? 'Manual checkpoint',
      req.auth!.sub,
    );
    return reply.code(status).send(data);
  });

  app.post(
    '/api/boards/:boardId/versions/:versionId/restore',
    { preHandler: requireAuth },
    async (req, reply) => {
      const { boardId, versionId } = req.params as { boardId: string; versionId: string };
      const role = await resolveBoardRole(repo, boardId, req.auth!);
      if (!canManageVersions(role)) return reply.code(403).send({ error: 'Forbidden' });
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(versionId)) {
        return reply.code(400).send({ error: 'Invalid version ID' });
      }
      const { status, data } = await syncGateway.restoreVersion(boardId, versionId, req.auth!.sub);
      return reply.code(status).send(data);
    },
  );
}
