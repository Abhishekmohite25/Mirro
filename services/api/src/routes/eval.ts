import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { signAccessToken } from '../auth/jwt.js';
import type { ApiConfig } from '../config.js';
import type { ApiRepository } from '../db/repository.js';

/**
 * Env-gated automated evaluation hooks (`ENABLE_EVAL_HOOKS=true`).
 * Returns 404 when disabled.
 */
export function registerEvalRoutes(app: FastifyInstance, config: ApiConfig, repo: ApiRepository) {
  app.post('/api/eval/session', async (_req, reply) => {
    if (!config.enableEvalHooks) {
      return reply.code(404).send({ error: 'Eval hooks are disabled' });
    }

    if (config.syncPublicWakeUrl) {
      void fetch(`${config.syncPublicWakeUrl.replace(/\/$/, '')}/health`, {
        signal: AbortSignal.timeout(10_000),
      }).catch(() => {});
    }

    const suffix = randomUUID().slice(0, 8);
    const owner = await repo.createUser({
      email: `owner-${suffix}@eval.local`,
      name: 'Eval Owner',
      passwordHash: 'eval-no-password',
      avatarColor: '#2563eb',
    });
    const editor = await repo.createUser({
      email: `editor-${suffix}@eval.local`,
      name: 'Eval Editor',
      passwordHash: 'eval-no-password',
      avatarColor: '#16a34a',
    });
    const commenter = await repo.createUser({
      email: `commenter-${suffix}@eval.local`,
      name: 'Eval Commenter',
      passwordHash: 'eval-no-password',
      avatarColor: '#ea580c',
    });
    const viewer = await repo.createUser({
      email: `viewer-${suffix}@eval.local`,
      name: 'Eval Viewer',
      passwordHash: 'eval-no-password',
      avatarColor: '#64748b',
    });

    const workspace = await repo.createWorkspace({
      name: `Eval Workspace ${suffix}`,
      slug: `eval-${suffix}`,
      ownerId: owner.id,
    });

    const board = await repo.createBoard({
      workspaceId: workspace.id,
      title: `Eval Board ${suffix}`,
      createdBy: owner.id,
      isEval: true,
    });

    await repo.setBoardMember(board.id, editor.id, 'editor');
    await repo.setBoardMember(board.id, commenter.id, 'commenter');
    await repo.setBoardMember(board.id, viewer.id, 'viewer');

    const [owner_token, editor_token, commenter_token, viewer_token] = await Promise.all([
      signAccessToken({ sub: owner.id, email: owner.email, name: owner.name }, config.jwtSecret),
      signAccessToken({ sub: editor.id, email: editor.email, name: editor.name }, config.jwtSecret),
      signAccessToken({ sub: commenter.id, email: commenter.email, name: commenter.name }, config.jwtSecret),
      signAccessToken({ sub: viewer.id, email: viewer.email, name: viewer.name }, config.jwtSecret),
    ]);

    return reply.code(201).send({
      board_id: board.id,
      owner_token,
      editor_token,
      commenter_token,
      viewer_token,
    });
  });
}
