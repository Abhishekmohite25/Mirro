import type { FastifyInstance } from 'fastify';
import {
  canComment,
  canRead,
  CreateCommentSchema,
  UpdateCommentSchema,
} from '@mirro/shared';
import type { ApiConfig } from '../config.js';
import type { ApiRepository } from '../db/repository.js';
import type { EventBus } from '../events/bus.js';
import { createAuthHook, requireInternalSecret, resolveBoardRole } from '../middleware/auth.js';

function parseMentions(body: string): string[] {
  const matches = body.match(/@([a-zA-Z0-9._-]+)/g);
  if (!matches) return [];
  return Array.from(new Set(matches.map((m) => m.slice(1).toLowerCase())));
}

export function registerCommentAndNotificationRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  repo: ApiRepository,
  eventBus: EventBus,
) {
  const requireAuth = createAuthHook(config);
  const checkInternal = requireInternalSecret(config);

  app.get('/api/boards/:boardId/comments', { preHandler: requireAuth }, async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const role = await resolveBoardRole(repo, boardId, req.auth!);
    if (!canRead(role)) return reply.code(403).send({ error: 'Forbidden' });
    const comments = await repo.listComments(boardId);
    return { comments };
  });

  app.post('/api/boards/:boardId/comments', { preHandler: requireAuth }, async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const role = await resolveBoardRole(repo, boardId, req.auth!);
    if (!canComment(role)) {
      return reply.code(403).send({ error: 'Viewers cannot post comments' });
    }
    const parsed = CreateCommentSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid comment payload', details: parsed.error.flatten() });
    }

    const comment = await repo.createComment({
      boardId,
      objectId: parsed.data.objectId,
      parentCommentId: parsed.data.parentCommentId ?? null,
      authorId: req.auth!.sub,
      body: parsed.data.body,
    });

    // Detect @mentions against board members
    const tokens = parseMentions(parsed.data.body);
    if (tokens.length > 0) {
      const members = await repo.listBoardMembers(boardId);
      const mentionedIds = new Set<string>();
      for (const m of members) {
        if (m.userId === req.auth!.sub) continue;
        const emailLocal = m.email.split('@')[0].toLowerCase();
        const firstName = m.name.split(/\s+/)[0].toLowerCase();
        const compactName = m.name.replace(/\s+/g, '').toLowerCase();
        if (
          tokens.includes(emailLocal) ||
          tokens.includes(firstName) ||
          tokens.includes(compactName) ||
          tokens.includes(m.email.toLowerCase())
        ) {
          mentionedIds.add(m.userId);
        }
      }

      for (const targetUserId of mentionedIds) {
        const notification = await repo.createNotification({
          userId: targetUserId,
          boardId,
          commentId: comment.id,
          type: 'mention',
          payload: {
            authorName: comment.authorName,
            objectId: comment.objectId,
            snippet: comment.body.slice(0, 140),
          },
        });
        await eventBus.publish(`user:${targetUserId}:notifications`, {
          type: 'notification',
          notification,
        });
      }
    }

    await eventBus.publish(`board:${boardId}:events`, {
      type: 'comment.updated',
      boardId,
      objectId: comment.objectId,
      comment,
    });

    return reply.code(201).send({ comment });
  });

  app.patch(
    '/api/boards/:boardId/comments/:commentId',
    { preHandler: requireAuth },
    async (req, reply) => {
      const { boardId, commentId } = req.params as { boardId: string; commentId: string };
      const role = await resolveBoardRole(repo, boardId, req.auth!);
      if (!canComment(role)) return reply.code(403).send({ error: 'Forbidden' });
      const parsed = UpdateCommentSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'Invalid comment update' });
      const updated = await repo.updateComment(boardId, commentId, parsed.data);
      if (!updated) return reply.code(404).send({ error: 'Comment not found' });
      await eventBus.publish(`board:${boardId}:events`, {
        type: 'comment.updated',
        boardId,
        objectId: updated.objectId,
        comment: updated,
      });
      return { comment: updated };
    },
  );

  // Internal endpoint used by AI Worker (Bonus B2: Critique my system design)
  app.post(
    '/api/internal/boards/:boardId/comments',
    { preHandler: checkInternal },
    async (req, reply) => {
      const { boardId } = req.params as { boardId: string };
      const parsed = CreateCommentSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'Invalid critique comment payload' });

      const aiUser = await repo.ensureSystemAiUser();
      const comment = await repo.createComment({
        boardId,
        objectId: parsed.data.objectId,
        parentCommentId: parsed.data.parentCommentId ?? null,
        authorId: aiUser.id,
        body: parsed.data.body,
      });

      await eventBus.publish(`board:${boardId}:events`, {
        type: 'comment.updated',
        boardId,
        objectId: comment.objectId,
        comment,
      });
      return reply.code(201).send({ comment });
    },
  );

  // Notifications
  app.get('/api/notifications', { preHandler: requireAuth }, async (req) => {
    const notifications = await repo.listNotificationsForUser(req.auth!.sub);
    return { notifications };
  });

  app.post('/api/notifications/:id/read', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const ok = await repo.markNotificationRead(req.auth!.sub, id);
    if (!ok) return reply.code(404).send({ error: 'Notification not found' });
    return { read: true };
  });

  app.post('/api/notifications/read-all', { preHandler: requireAuth }, async (req) => {
    await repo.markAllNotificationsRead(req.auth!.sub);
    return { readAll: true };
  });

  app.get('/api/notifications/stream', { preHandler: requireAuth }, async (req, reply) => {
    const userId = req.auth!.sub;
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    reply.raw.write(`event: connected\ndata: ${JSON.stringify({ userId })}\n\n`);

    const unsub = eventBus.subscribe(`user:${userId}:notifications`, (payload) => {
      reply.raw.write(`event: notification\ndata: ${JSON.stringify(payload)}\n\n`);
    });
    const keepAlive = setInterval(() => {
      reply.raw.write(': keepalive\n\n');
    }, 20_000);

    req.raw.on('close', () => {
      clearInterval(keepAlive);
      unsub();
    });
  });
}
