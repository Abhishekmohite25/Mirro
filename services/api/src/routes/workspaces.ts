import { randomBytes, createHash, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import {
  AddMemberSchema,
  canEdit,
  canManageBoard,
  canRead,
  CreateBoardSchema,
  CreateShareLinkSchema,
  CreateWorkspaceSchema,
  TemplateIdSchema,
  UpdateBoardSchema,
  UpdateMemberRoleSchema,
} from '@mirro/shared';
import { signAccessToken } from '../auth/jwt.js';
import type { SyncGatewayClient } from '../clients/sync-gateway.js';
import type { ApiConfig } from '../config.js';
import type { ApiRepository } from '../db/repository.js';
import type { EventBus } from '../events/bus.js';
import { createAuthHook, resolveBoardRole } from '../middleware/auth.js';

function hashShareToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function registerWorkspaceAndBoardRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  repo: ApiRepository,
  syncGateway: SyncGatewayClient,
  eventBus: EventBus,
) {
  const requireAuth = createAuthHook(config);

  // Workspaces
  app.get('/api/workspaces', { preHandler: requireAuth }, async (req) => {
    const workspaces = await repo.listWorkspacesForUser(req.auth!.sub);
    return { workspaces };
  });

  app.post('/api/workspaces', { preHandler: requireAuth }, async (req, reply) => {
    const parsed = CreateWorkspaceSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid workspace name' });
    }
    const base = parsed.data.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'ws';
    const ws = await repo.createWorkspace({
      name: parsed.data.name,
      slug: `${base}-${randomUUID().slice(0, 6)}`,
      ownerId: req.auth!.sub,
    });
    return reply.code(201).send({ workspace: ws });
  });

  app.get('/api/workspaces/:workspaceId/boards', { preHandler: requireAuth }, async (req, reply) => {
    const { workspaceId } = req.params as { workspaceId: string };
    const isMember = await repo.isWorkspaceMember(workspaceId, req.auth!.sub);
    if (!isMember) return reply.code(403).send({ error: 'Forbidden' });
    const boards = await repo.listBoardsInWorkspace(workspaceId, req.auth!.sub);
    return { boards };
  });

  app.post('/api/workspaces/:workspaceId/boards', { preHandler: requireAuth }, async (req, reply) => {
    const { workspaceId } = req.params as { workspaceId: string };
    const isMember = await repo.isWorkspaceMember(workspaceId, req.auth!.sub);
    if (!isMember) return reply.code(403).send({ error: 'Forbidden' });

    const parsed = CreateBoardSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid board payload', details: parsed.error.flatten() });
    }
    const board = await repo.createBoard({
      workspaceId,
      title: parsed.data.title,
      createdBy: req.auth!.sub,
    });

    if (parsed.data.template) {
      await syncGateway.applyTemplate(board.id, parsed.data.template, req.auth!.sub);
    }

    return reply.code(201).send({ board });
  });

  // Boards
  app.get('/api/boards/:boardId', { preHandler: requireAuth }, async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const role = await resolveBoardRole(repo, boardId, req.auth!);
    if (!canRead(role)) return reply.code(403).send({ error: 'Forbidden' });
    const board = await repo.getBoardById(boardId);
    if (!board) return reply.code(404).send({ error: 'Board not found' });
    return { board: { ...board, role } };
  });

  app.patch('/api/boards/:boardId', { preHandler: requireAuth }, async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const role = await resolveBoardRole(repo, boardId, req.auth!);
    if (!canEdit(role)) return reply.code(403).send({ error: 'Forbidden' });
    const parsed = UpdateBoardSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid title' });
    const updated = await repo.updateBoardTitle(boardId, parsed.data.title);
    if (!updated) return reply.code(404).send({ error: 'Board not found' });
    return { board: updated };
  });

  app.delete('/api/boards/:boardId', { preHandler: requireAuth }, async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const role = await resolveBoardRole(repo, boardId, req.auth!);
    if (!canManageBoard(role)) return reply.code(403).send({ error: 'Only board owner can delete' });
    await repo.deleteBoard(boardId);
    return { deleted: true };
  });

  // Apply template to existing board
  app.post('/api/boards/:boardId/template', { preHandler: requireAuth }, async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const role = await resolveBoardRole(repo, boardId, req.auth!);
    if (!canEdit(role)) return reply.code(403).send({ error: 'Forbidden' });
    const body = req.body as { templateId?: string };
    const parsed = TemplateIdSchema.safeParse(body?.templateId);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid templateId' });
    const { data, status } = await syncGateway.applyTemplate(boardId, parsed.data, req.auth!.sub);
    return reply.code(status).send(data);
  });

  // Members
  app.get('/api/boards/:boardId/members', { preHandler: requireAuth }, async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const role = await resolveBoardRole(repo, boardId, req.auth!);
    if (!canRead(role)) return reply.code(403).send({ error: 'Forbidden' });
    const members = await repo.listBoardMembers(boardId);
    return { members };
  });

  app.post('/api/boards/:boardId/members', { preHandler: requireAuth }, async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const role = await resolveBoardRole(repo, boardId, req.auth!);
    if (!canManageBoard(role)) return reply.code(403).send({ error: 'Only owner can manage members' });
    const parsed = AddMemberSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid member input' });
    const user = await repo.findUserByEmail(parsed.data.email);
    if (!user) return reply.code(404).send({ error: 'No user found with that email' });
    await repo.setBoardMember(boardId, user.id, parsed.data.role);
    const members = await repo.listBoardMembers(boardId);
    return reply.code(201).send({ members });
  });

  app.patch('/api/boards/:boardId/members/:userId', { preHandler: requireAuth }, async (req, reply) => {
    const { boardId, userId } = req.params as { boardId: string; userId: string };
    const role = await resolveBoardRole(repo, boardId, req.auth!);
    if (!canManageBoard(role)) return reply.code(403).send({ error: 'Only owner can update roles' });
    const parsed = UpdateMemberRoleSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid role' });
    await repo.setBoardMember(boardId, userId, parsed.data.role);
    return { members: await repo.listBoardMembers(boardId) };
  });

  app.delete('/api/boards/:boardId/members/:userId', { preHandler: requireAuth }, async (req, reply) => {
    const { boardId, userId } = req.params as { boardId: string; userId: string };
    const role = await resolveBoardRole(repo, boardId, req.auth!);
    if (!canManageBoard(role)) return reply.code(403).send({ error: 'Only owner can remove members' });
    await repo.removeBoardMember(boardId, userId);
    return { deleted: true };
  });

  // Share Links
  app.get('/api/boards/:boardId/share-links', { preHandler: requireAuth }, async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const role = await resolveBoardRole(repo, boardId, req.auth!);
    if (!canManageBoard(role)) return reply.code(403).send({ error: 'Only owner can view share links' });
    const links = await repo.listShareLinks(boardId);
    return { links: links.map(({ tokenHash: _th, ...rest }) => rest) };
  });

  app.post('/api/boards/:boardId/share-links', { preHandler: requireAuth }, async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const role = await resolveBoardRole(repo, boardId, req.auth!);
    if (!canManageBoard(role)) return reply.code(403).send({ error: 'Only owner can create share links' });
    const parsed = CreateShareLinkSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid share link options' });

    const rawToken = randomBytes(24).toString('base64url');
    const expiresAt = parsed.data.expiresInHours
      ? new Date(Date.now() + parsed.data.expiresInHours * 3600_000).toISOString()
      : null;

    const link = await repo.createShareLink({
      boardId,
      tokenHash: hashShareToken(rawToken),
      role: parsed.data.role,
      expiresAt,
      createdBy: req.auth!.sub,
    });
    const { tokenHash: _th, ...safeLink } = link;
    return reply.code(201).send({ link: { ...safeLink, token: rawToken } });
  });

  app.delete('/api/boards/:boardId/share-links/:linkId', { preHandler: requireAuth }, async (req, reply) => {
    const { boardId, linkId } = req.params as { boardId: string; linkId: string };
    const role = await resolveBoardRole(repo, boardId, req.auth!);
    if (!canManageBoard(role)) return reply.code(403).send({ error: 'Only owner can revoke share links' });
    const ok = await repo.revokeShareLink(boardId, linkId);
    if (!ok) return reply.code(404).send({ error: 'Share link not found' });
    return { revoked: true };
  });

  // Redeem share link -> mints scoped guest JWT enforced on both REST and WS
  app.post('/api/share/:token/redeem', async (req, reply) => {
    const { token } = req.params as { token: string };
    const link = await repo.findShareLinkByHash(hashShareToken(token));
    if (!link) return reply.code(404).send({ error: 'Share link not found' });
    if (link.revokedAt) return reply.code(410).send({ error: 'Share link has been revoked' });
    if (link.expiresAt && new Date(link.expiresAt).getTime() < Date.now()) {
      return reply.code(410).send({ error: 'Share link has expired' });
    }
    const board = await repo.getBoardById(link.boardId);
    if (!board) return reply.code(404).send({ error: 'Board not found' });

    const guestName = ((req.body as { name?: string } | undefined)?.name?.trim()) || `Guest (${link.role})`;
    const guestId = randomUUID();
    const accessToken = await signAccessToken(
      {
        sub: guestId,
        email: `guest-${guestId.slice(0, 8)}@share.local`,
        name: guestName,
        shareBoardId: link.boardId,
        shareRole: link.role,
      },
      config.jwtSecret,
      '24h',
    );
    return {
      board_id: link.boardId,
      boardId: link.boardId,
      title: board.title,
      role: link.role,
      token: accessToken,
      user: { id: guestId, name: guestName, email: `guest-${guestId.slice(0, 8)}@share.local`, avatarColor: '#64748b' },
    };
  });

  // Board-level SSE events (comment updates, etc.)
  app.get('/api/boards/:boardId/events', { preHandler: requireAuth }, async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const role = await resolveBoardRole(repo, boardId, req.auth!);
    if (!canRead(role)) return reply.code(403).send({ error: 'Forbidden' });

    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    reply.raw.write(`event: connected\ndata: ${JSON.stringify({ boardId })}\n\n`);

    const unsub = eventBus.subscribe(`board:${boardId}:events`, (payload) => {
      reply.raw.write(`event: ${String(payload.type ?? 'update')}\ndata: ${JSON.stringify(payload)}\n\n`);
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
