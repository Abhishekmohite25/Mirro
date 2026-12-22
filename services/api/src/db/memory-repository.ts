import { randomUUID } from 'node:crypto';
import type {
  AiActionKind,
  AiJobDto,
  BoardDto,
  BoardMemberDto,
  CommentDto,
  NotificationDto,
  Role,
  WorkspaceDto,
} from '@mirro/shared';
import type { ApiRepository, StoredShareLink, StoredUser } from './repository.js';

export const SYSTEM_AI_EMAIL = 'mirro-ai@system.local';

export class InMemoryApiRepository implements ApiRepository {
  private users = new Map<string, StoredUser>();
  private workspaces = new Map<string, WorkspaceDto>();
  private workspaceMembers = new Map<string, Set<string>>(); // workspaceId -> userIds
  private boards = new Map<string, BoardDto>();
  private boardMembers = new Map<string, Map<string, Role>>(); // boardId -> (userId -> role)
  private shareLinks = new Map<string, StoredShareLink>();
  private comments = new Map<string, {
    id: string;
    boardId: string;
    objectId: string;
    parentCommentId: string | null;
    authorId: string;
    body: string;
    resolvedAt: string | null;
    createdAt: string;
    updatedAt: string;
  }>();
  private notifications = new Map<string, NotificationDto>();
  private aiJobs = new Map<string, AiJobDto>();

  async createUser(input: {
    email: string;
    name: string;
    passwordHash: string;
    avatarColor: string;
  }): Promise<StoredUser> {
    const email = input.email.toLowerCase();
    for (const u of this.users.values()) {
      if (u.email === email) {
        const err = new Error('Email already registered') as Error & { code?: string };
        err.code = '23505';
        throw err;
      }
    }
    const user: StoredUser = {
      id: randomUUID(),
      email,
      name: input.name,
      passwordHash: input.passwordHash,
      avatarColor: input.avatarColor,
      createdAt: new Date().toISOString(),
    };
    this.users.set(user.id, user);
    return user;
  }

  async findUserByEmail(email: string): Promise<StoredUser | null> {
    const target = email.toLowerCase();
    for (const u of this.users.values()) {
      if (u.email === target) return u;
    }
    return null;
  }

  async findUserById(id: string): Promise<StoredUser | null> {
    return this.users.get(id) ?? null;
  }

  async ensureSystemAiUser(): Promise<StoredUser> {
    const existing = await this.findUserByEmail(SYSTEM_AI_EMAIL);
    if (existing) return existing;
    return this.createUser({
      email: SYSTEM_AI_EMAIL,
      name: 'Mirro AI',
      passwordHash: 'system-disabled',
      avatarColor: '#7c3aed',
    });
  }

  async createWorkspace(input: { name: string; slug: string; ownerId: string }): Promise<WorkspaceDto> {
    const ws: WorkspaceDto = {
      id: randomUUID(),
      name: input.name,
      slug: input.slug,
      ownerId: input.ownerId,
      createdAt: new Date().toISOString(),
    };
    this.workspaces.set(ws.id, ws);
    this.workspaceMembers.set(ws.id, new Set([input.ownerId]));
    return ws;
  }

  async listWorkspacesForUser(userId: string): Promise<WorkspaceDto[]> {
    const out: WorkspaceDto[] = [];
    for (const ws of this.workspaces.values()) {
      const members = this.workspaceMembers.get(ws.id);
      if (ws.ownerId === userId || members?.has(userId)) {
        out.push(ws);
      }
    }
    return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async getWorkspaceById(id: string): Promise<WorkspaceDto | null> {
    return this.workspaces.get(id) ?? null;
  }

  async isWorkspaceMember(workspaceId: string, userId: string): Promise<boolean> {
    const ws = this.workspaces.get(workspaceId);
    if (!ws) return false;
    return ws.ownerId === userId || Boolean(this.workspaceMembers.get(workspaceId)?.has(userId));
  }

  async createBoard(input: {
    workspaceId: string;
    title: string;
    createdBy: string;
    isEval?: boolean;
  }): Promise<BoardDto> {
    const now = new Date().toISOString();
    const board: BoardDto = {
      id: randomUUID(),
      workspaceId: input.workspaceId,
      title: input.title,
      createdBy: input.createdBy,
      currentVersion: 1,
      isEval: Boolean(input.isEval),
      createdAt: now,
      updatedAt: now,
    };
    this.boards.set(board.id, board);
    this.boardMembers.set(board.id, new Map([[input.createdBy, 'owner']]));
    const wsMembers = this.workspaceMembers.get(input.workspaceId) ?? new Set();
    wsMembers.add(input.createdBy);
    this.workspaceMembers.set(input.workspaceId, wsMembers);
    return { ...board, role: 'owner' };
  }

  async getBoardById(id: string): Promise<BoardDto | null> {
    return this.boards.get(id) ?? null;
  }

  async listBoardsInWorkspace(workspaceId: string, userId: string): Promise<BoardDto[]> {
    const out: BoardDto[] = [];
    for (const b of this.boards.values()) {
      if (b.workspaceId !== workspaceId) continue;
      const role = this.boardMembers.get(b.id)?.get(userId);
      if (role || (await this.isWorkspaceMember(workspaceId, userId))) {
        out.push({ ...b, role: role ?? 'viewer' });
      }
    }
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async updateBoardTitle(id: string, title: string): Promise<BoardDto | null> {
    const b = this.boards.get(id);
    if (!b) return null;
    b.title = title;
    b.updatedAt = new Date().toISOString();
    return b;
  }

  async deleteBoard(id: string): Promise<boolean> {
    this.boardMembers.delete(id);
    return this.boards.delete(id);
  }

  async setBoardMember(boardId: string, userId: string, role: Role): Promise<void> {
    const map = this.boardMembers.get(boardId) ?? new Map<string, Role>();
    map.set(userId, role);
    this.boardMembers.set(boardId, map);
    const board = this.boards.get(boardId);
    if (board) {
      const wsMembers = this.workspaceMembers.get(board.workspaceId) ?? new Set();
      wsMembers.add(userId);
      this.workspaceMembers.set(board.workspaceId, wsMembers);
    }
  }

  async removeBoardMember(boardId: string, userId: string): Promise<boolean> {
    return this.boardMembers.get(boardId)?.delete(userId) ?? false;
  }

  async getBoardMemberRole(boardId: string, userId: string): Promise<Role | null> {
    return this.boardMembers.get(boardId)?.get(userId) ?? null;
  }

  async listBoardMembers(boardId: string): Promise<BoardMemberDto[]> {
    const map = this.boardMembers.get(boardId);
    if (!map) return [];
    const out: BoardMemberDto[] = [];
    for (const [userId, role] of map.entries()) {
      const u = this.users.get(userId);
      if (!u) continue;
      out.push({
        boardId,
        userId,
        role,
        name: u.name,
        email: u.email,
        avatarColor: u.avatarColor,
        createdAt: u.createdAt,
      });
    }
    return out;
  }

  async createShareLink(input: {
    boardId: string;
    tokenHash: string;
    role: Exclude<Role, 'owner'>;
    expiresAt: string | null;
    createdBy: string;
  }): Promise<StoredShareLink> {
    const link: StoredShareLink = {
      id: randomUUID(),
      boardId: input.boardId,
      tokenHash: input.tokenHash,
      role: input.role,
      expiresAt: input.expiresAt,
      revokedAt: null,
      createdBy: input.createdBy,
      createdAt: new Date().toISOString(),
    };
    this.shareLinks.set(link.id, link);
    return link;
  }

  async listShareLinks(boardId: string): Promise<StoredShareLink[]> {
    return Array.from(this.shareLinks.values())
      .filter((l) => l.boardId === boardId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async findShareLinkByHash(tokenHash: string): Promise<StoredShareLink | null> {
    for (const l of this.shareLinks.values()) {
      if (l.tokenHash === tokenHash) return l;
    }
    return null;
  }

  async revokeShareLink(boardId: string, linkId: string): Promise<boolean> {
    const l = this.shareLinks.get(linkId);
    if (!l || l.boardId !== boardId) return false;
    l.revokedAt = new Date().toISOString();
    return true;
  }

  async listComments(boardId: string): Promise<CommentDto[]> {
    const out: CommentDto[] = [];
    for (const c of this.comments.values()) {
      if (c.boardId !== boardId) continue;
      const author = this.users.get(c.authorId);
      out.push({
        ...c,
        authorName: author?.name ?? 'User',
        authorAvatarColor: author?.avatarColor ?? '#64748b',
      });
    }
    return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async createComment(input: {
    boardId: string;
    objectId: string;
    parentCommentId: string | null;
    authorId: string;
    body: string;
  }): Promise<CommentDto> {
    const now = new Date().toISOString();
    const row = {
      id: randomUUID(),
      boardId: input.boardId,
      objectId: input.objectId,
      parentCommentId: input.parentCommentId,
      authorId: input.authorId,
      body: input.body,
      resolvedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.comments.set(row.id, row);
    const author = this.users.get(input.authorId);
    return {
      ...row,
      authorName: author?.name ?? 'User',
      authorAvatarColor: author?.avatarColor ?? '#64748b',
    };
  }

  async updateComment(
    boardId: string,
    commentId: string,
    patch: { body?: string; resolved?: boolean },
  ): Promise<CommentDto | null> {
    const c = this.comments.get(commentId);
    if (!c || c.boardId !== boardId) return null;
    if (patch.body !== undefined) c.body = patch.body;
    if (patch.resolved !== undefined) c.resolvedAt = patch.resolved ? new Date().toISOString() : null;
    c.updatedAt = new Date().toISOString();
    const author = this.users.get(c.authorId);
    return {
      ...c,
      authorName: author?.name ?? 'User',
      authorAvatarColor: author?.avatarColor ?? '#64748b',
    };
  }

  async createNotification(input: {
    userId: string;
    boardId: string;
    commentId: string | null;
    type: string;
    payload: Record<string, unknown>;
  }): Promise<NotificationDto> {
    const n: NotificationDto = {
      id: randomUUID(),
      userId: input.userId,
      boardId: input.boardId,
      commentId: input.commentId,
      type: input.type,
      payload: input.payload,
      readAt: null,
      createdAt: new Date().toISOString(),
    };
    this.notifications.set(n.id, n);
    return n;
  }

  async listNotificationsForUser(userId: string): Promise<NotificationDto[]> {
    return Array.from(this.notifications.values())
      .filter((n) => n.userId === userId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async markNotificationRead(userId: string, notificationId: string): Promise<boolean> {
    const n = this.notifications.get(notificationId);
    if (!n || n.userId !== userId) return false;
    n.readAt = new Date().toISOString();
    return true;
  }

  async markAllNotificationsRead(userId: string): Promise<void> {
    const now = new Date().toISOString();
    for (const n of this.notifications.values()) {
      if (n.userId === userId && !n.readAt) n.readAt = now;
    }
  }

  async createAiJob(input: {
    boardId: string;
    requestedBy: string;
    kind: AiActionKind;
    input: Record<string, unknown>;
  }): Promise<AiJobDto> {
    const job: AiJobDto = {
      id: randomUUID(),
      boardId: input.boardId,
      requestedBy: input.requestedBy,
      kind: input.kind,
      status: 'queued',
      progressPct: 0,
      statusMessage: 'Queued',
      input: input.input,
      result: null,
      errorText: null,
      createdAt: new Date().toISOString(),
      completedAt: null,
    };
    this.aiJobs.set(job.id, job);
    return job;
  }

  async getAiJob(jobId: string): Promise<AiJobDto | null> {
    return this.aiJobs.get(jobId) ?? null;
  }

  async listAiJobsForBoard(boardId: string): Promise<AiJobDto[]> {
    return Array.from(this.aiJobs.values())
      .filter((j) => j.boardId === boardId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async updateAiJob(
    jobId: string,
    patch: {
      status?: AiJobDto['status'];
      progressPct?: number;
      statusMessage?: string;
      result?: Record<string, unknown> | null;
      errorText?: string | null;
      completedAt?: string | null;
    },
  ): Promise<AiJobDto | null> {
    const job = this.aiJobs.get(jobId);
    if (!job) return null;
    if (patch.status !== undefined) job.status = patch.status;
    if (patch.progressPct !== undefined) job.progressPct = patch.progressPct;
    if (patch.statusMessage !== undefined) job.statusMessage = patch.statusMessage;
    if (patch.result !== undefined) job.result = patch.result;
    if (patch.errorText !== undefined) job.errorText = patch.errorText;
    if (patch.completedAt !== undefined) job.completedAt = patch.completedAt;
    return job;
  }

  async runMigrations(): Promise<void> {
    // no-op for in-memory storage
  }

  async ping(): Promise<boolean> {
    return true;
  }

  async close(): Promise<void> {
    // nothing to close
  }
}
