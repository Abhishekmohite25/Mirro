import { Pool, type PoolConfig } from 'pg';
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
import { INIT_SCHEMA_SQL } from './init-sql.js';
import type { ApiRepository, StoredShareLink, StoredUser } from './repository.js';
import { SYSTEM_AI_EMAIL } from './memory-repository.js';

export function createPgPoolConfig(databaseUrl: string): PoolConfig {
  const needsSsl =
    process.env.PG_SSL === 'true' ||
    databaseUrl.includes('sslmode=require') ||
    databaseUrl.includes('supabase.co') ||
    databaseUrl.includes('pooler.supabase.com') ||
    databaseUrl.includes('neon.tech');

  return {
    connectionString: databaseUrl,
    max: Number(process.env.PG_POOL_MAX ?? 10),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    ...(needsSsl ? { ssl: { rejectUnauthorized: false } } : {}),
  };
}

function mapUser(r: Record<string, unknown>): StoredUser {
  return {
    id: r.id as string,
    email: r.email as string,
    name: r.name as string,
    passwordHash: r.password_hash as string,
    avatarColor: r.avatar_color as string,
    createdAt: new Date(r.created_at as string).toISOString(),
  };
}

function mapAiJob(r: Record<string, unknown>): AiJobDto {
  return {
    id: r.id as string,
    boardId: r.board_id as string,
    requestedBy: r.requested_by as string,
    kind: r.kind as AiActionKind,
    status: r.status as AiJobDto['status'],
    progressPct: Number(r.progress_pct),
    statusMessage: r.status_message as string,
    input: (r.input_json ?? {}) as Record<string, unknown>,
    result: (r.result_json ?? null) as Record<string, unknown> | null,
    errorText: (r.error_text ?? null) as string | null,
    createdAt: new Date(r.created_at as string).toISOString(),
    completedAt: r.completed_at ? new Date(r.completed_at as string).toISOString() : null,
  };
}

export class PostgresApiRepository implements ApiRepository {
  private pool: Pool;

  constructor(databaseUrl: string) {
    this.pool = new Pool(createPgPoolConfig(databaseUrl));
  }

  async createUser(input: {
    email: string;
    name: string;
    passwordHash: string;
    avatarColor: string;
  }): Promise<StoredUser> {
    const res = await this.pool.query(
      `INSERT INTO users (email, name, password_hash, avatar_color)
       VALUES ($1, $2, $3, $4)
       RETURNING *`,
      [input.email.toLowerCase(), input.name, input.passwordHash, input.avatarColor],
    );
    return mapUser(res.rows[0]);
  }

  async findUserByEmail(email: string): Promise<StoredUser | null> {
    const res = await this.pool.query(`SELECT * FROM users WHERE email = $1 LIMIT 1`, [
      email.toLowerCase(),
    ]);
    return res.rows.length > 0 ? mapUser(res.rows[0]) : null;
  }

  async findUserById(id: string): Promise<StoredUser | null> {
    const res = await this.pool.query(`SELECT * FROM users WHERE id = $1 LIMIT 1`, [id]);
    return res.rows.length > 0 ? mapUser(res.rows[0]) : null;
  }

  async ensureSystemAiUser(): Promise<StoredUser> {
    const existing = await this.findUserByEmail(SYSTEM_AI_EMAIL);
    if (existing) return existing;
    const res = await this.pool.query(
      `INSERT INTO users (email, name, password_hash, avatar_color)
       VALUES ($1, 'Mirro AI', 'system-disabled', '#7c3aed')
       ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name
       RETURNING *`,
      [SYSTEM_AI_EMAIL],
    );
    return mapUser(res.rows[0]);
  }

  async createWorkspace(input: { name: string; slug: string; ownerId: string }): Promise<WorkspaceDto> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const res = await client.query(
        `INSERT INTO workspaces (name, slug, owner_id)
         VALUES ($1, $2, $3)
         RETURNING *`,
        [input.name, input.slug, input.ownerId],
      );
      const r = res.rows[0];
      await client.query(
        `INSERT INTO workspace_members (workspace_id, user_id, role)
         VALUES ($1, $2, 'owner')
         ON CONFLICT DO NOTHING`,
        [r.id, input.ownerId],
      );
      await client.query('COMMIT');
      return {
        id: r.id,
        name: r.name,
        slug: r.slug,
        ownerId: r.owner_id,
        createdAt: new Date(r.created_at).toISOString(),
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async listWorkspacesForUser(userId: string): Promise<WorkspaceDto[]> {
    const res = await this.pool.query(
      `SELECT DISTINCT w.* FROM workspaces w
       LEFT JOIN workspace_members wm ON wm.workspace_id = w.id
       WHERE w.owner_id = $1 OR wm.user_id = $1
       ORDER BY w.created_at DESC`,
      [userId],
    );
    return res.rows.map((r) => ({
      id: r.id,
      name: r.name,
      slug: r.slug,
      ownerId: r.owner_id,
      createdAt: new Date(r.created_at).toISOString(),
    }));
  }

  async getWorkspaceById(id: string): Promise<WorkspaceDto | null> {
    const res = await this.pool.query(`SELECT * FROM workspaces WHERE id = $1 LIMIT 1`, [id]);
    if (res.rows.length === 0) return null;
    const r = res.rows[0];
    return {
      id: r.id,
      name: r.name,
      slug: r.slug,
      ownerId: r.owner_id,
      createdAt: new Date(r.created_at).toISOString(),
    };
  }

  async isWorkspaceMember(workspaceId: string, userId: string): Promise<boolean> {
    const res = await this.pool.query(
      `SELECT 1 FROM workspaces w
       LEFT JOIN workspace_members wm ON wm.workspace_id = w.id AND wm.user_id = $2
       WHERE w.id = $1 AND (w.owner_id = $2 OR wm.user_id IS NOT NULL)
       LIMIT 1`,
      [workspaceId, userId],
    );
    return res.rows.length > 0;
  }

  async createBoard(input: {
    workspaceId: string;
    title: string;
    createdBy: string;
    isEval?: boolean;
  }): Promise<BoardDto> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const res = await client.query(
        `INSERT INTO boards (workspace_id, title, created_by, is_eval)
         VALUES ($1, $2, $3, $4)
         RETURNING *`,
        [input.workspaceId, input.title, input.createdBy, Boolean(input.isEval)],
      );
      const r = res.rows[0];
      await client.query(
        `INSERT INTO board_members (board_id, user_id, role)
         VALUES ($1, $2, 'owner')`,
        [r.id, input.createdBy],
      );
      await client.query('COMMIT');
      return {
        id: r.id,
        workspaceId: r.workspace_id,
        title: r.title,
        createdBy: r.created_by,
        currentVersion: Number(r.current_version),
        isEval: Boolean(r.is_eval),
        role: 'owner',
        createdAt: new Date(r.created_at).toISOString(),
        updatedAt: new Date(r.updated_at).toISOString(),
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async getBoardById(id: string): Promise<BoardDto | null> {
    const res = await this.pool.query(`SELECT * FROM boards WHERE id = $1 LIMIT 1`, [id]);
    if (res.rows.length === 0) return null;
    const r = res.rows[0];
    return {
      id: r.id,
      workspaceId: r.workspace_id,
      title: r.title,
      createdBy: r.created_by,
      currentVersion: Number(r.current_version),
      isEval: Boolean(r.is_eval),
      createdAt: new Date(r.created_at).toISOString(),
      updatedAt: new Date(r.updated_at).toISOString(),
    };
  }

  async listBoardsInWorkspace(workspaceId: string, userId: string): Promise<BoardDto[]> {
    const res = await this.pool.query(
      `SELECT b.*, bm.role
       FROM boards b
       LEFT JOIN board_members bm ON bm.board_id = b.id AND bm.user_id = $2
       WHERE b.workspace_id = $1 AND (bm.user_id IS NOT NULL OR EXISTS (
         SELECT 1 FROM workspace_members wm WHERE wm.workspace_id = b.workspace_id AND wm.user_id = $2
       ))
       ORDER BY b.updated_at DESC`,
      [workspaceId, userId],
    );
    return res.rows.map((r) => ({
      id: r.id,
      workspaceId: r.workspace_id,
      title: r.title,
      createdBy: r.created_by,
      currentVersion: Number(r.current_version),
      isEval: Boolean(r.is_eval),
      role: (r.role as Role) ?? 'viewer',
      createdAt: new Date(r.created_at).toISOString(),
      updatedAt: new Date(r.updated_at).toISOString(),
    }));
  }

  async updateBoardTitle(id: string, title: string): Promise<BoardDto | null> {
    const res = await this.pool.query(
      `UPDATE boards SET title = $2, updated_at = now() WHERE id = $1 RETURNING *`,
      [id, title],
    );
    if (res.rows.length === 0) return null;
    const r = res.rows[0];
    return {
      id: r.id,
      workspaceId: r.workspace_id,
      title: r.title,
      createdBy: r.created_by,
      currentVersion: Number(r.current_version),
      isEval: Boolean(r.is_eval),
      createdAt: new Date(r.created_at).toISOString(),
      updatedAt: new Date(r.updated_at).toISOString(),
    };
  }

  async deleteBoard(id: string): Promise<boolean> {
    const res = await this.pool.query(`DELETE FROM boards WHERE id = $1`, [id]);
    return (res.rowCount ?? 0) > 0;
  }

  async setBoardMember(boardId: string, userId: string, role: Role): Promise<void> {
    await this.pool.query(
      `INSERT INTO board_members (board_id, user_id, role)
       VALUES ($1, $2, $3)
       ON CONFLICT (board_id, user_id) DO UPDATE SET role = EXCLUDED.role`,
      [boardId, userId, role],
    );
    await this.pool.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role)
       SELECT workspace_id, $2, $3 FROM boards WHERE id = $1
       ON CONFLICT (workspace_id, user_id) DO NOTHING`,
      [boardId, userId, role],
    );
  }

  async removeBoardMember(boardId: string, userId: string): Promise<boolean> {
    const res = await this.pool.query(
      `DELETE FROM board_members WHERE board_id = $1 AND user_id = $2`,
      [boardId, userId],
    );
    return (res.rowCount ?? 0) > 0;
  }

  async getBoardMemberRole(boardId: string, userId: string): Promise<Role | null> {
    const res = await this.pool.query(
      `SELECT role FROM board_members WHERE board_id = $1 AND user_id = $2 LIMIT 1`,
      [boardId, userId],
    );
    return res.rows.length > 0 ? (res.rows[0].role as Role) : null;
  }

  async listBoardMembers(boardId: string): Promise<BoardMemberDto[]> {
    const res = await this.pool.query(
      `SELECT bm.board_id, bm.user_id, bm.role, bm.created_at, u.name, u.email, u.avatar_color
       FROM board_members bm
       JOIN users u ON u.id = bm.user_id
       WHERE bm.board_id = $1
       ORDER BY bm.created_at ASC`,
      [boardId],
    );
    return res.rows.map((r) => ({
      boardId: r.board_id,
      userId: r.user_id,
      role: r.role as Role,
      name: r.name,
      email: r.email,
      avatarColor: r.avatar_color,
      createdAt: new Date(r.created_at).toISOString(),
    }));
  }

  async createShareLink(input: {
    boardId: string;
    tokenHash: string;
    role: Exclude<Role, 'owner'>;
    expiresAt: string | null;
    createdBy: string;
  }): Promise<StoredShareLink> {
    const res = await this.pool.query(
      `INSERT INTO share_links (board_id, token_hash, role, expires_at, created_by)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [input.boardId, input.tokenHash, input.role, input.expiresAt, input.createdBy],
    );
    const r = res.rows[0];
    return {
      id: r.id,
      boardId: r.board_id,
      tokenHash: r.token_hash,
      role: r.role,
      expiresAt: r.expires_at ? new Date(r.expires_at).toISOString() : null,
      revokedAt: r.revoked_at ? new Date(r.revoked_at).toISOString() : null,
      createdBy: r.created_by,
      createdAt: new Date(r.created_at).toISOString(),
    };
  }

  async listShareLinks(boardId: string): Promise<StoredShareLink[]> {
    const res = await this.pool.query(
      `SELECT * FROM share_links WHERE board_id = $1 ORDER BY created_at DESC`,
      [boardId],
    );
    return res.rows.map((r) => ({
      id: r.id,
      boardId: r.board_id,
      tokenHash: r.token_hash,
      role: r.role,
      expiresAt: r.expires_at ? new Date(r.expires_at).toISOString() : null,
      revokedAt: r.revoked_at ? new Date(r.revoked_at).toISOString() : null,
      createdBy: r.created_by,
      createdAt: new Date(r.created_at).toISOString(),
    }));
  }

  async findShareLinkByHash(tokenHash: string): Promise<StoredShareLink | null> {
    const res = await this.pool.query(
      `SELECT * FROM share_links WHERE token_hash = $1 LIMIT 1`,
      [tokenHash],
    );
    if (res.rows.length === 0) return null;
    const r = res.rows[0];
    return {
      id: r.id,
      boardId: r.board_id,
      tokenHash: r.token_hash,
      role: r.role,
      expiresAt: r.expires_at ? new Date(r.expires_at).toISOString() : null,
      revokedAt: r.revoked_at ? new Date(r.revoked_at).toISOString() : null,
      createdBy: r.created_by,
      createdAt: new Date(r.created_at).toISOString(),
    };
  }

  async revokeShareLink(boardId: string, linkId: string): Promise<boolean> {
    const res = await this.pool.query(
      `UPDATE share_links SET revoked_at = now() WHERE board_id = $1 AND id = $2`,
      [boardId, linkId],
    );
    return (res.rowCount ?? 0) > 0;
  }

  async listComments(boardId: string): Promise<CommentDto[]> {
    const res = await this.pool.query(
      `SELECT c.*, u.name AS author_name, u.avatar_color AS author_avatar_color
       FROM comments c
       JOIN users u ON u.id = c.author_id
       WHERE c.board_id = $1
       ORDER BY c.created_at ASC`,
      [boardId],
    );
    return res.rows.map((r) => ({
      id: r.id,
      boardId: r.board_id,
      objectId: r.object_id,
      parentCommentId: r.parent_comment_id,
      authorId: r.author_id,
      authorName: r.author_name,
      authorAvatarColor: r.author_avatar_color,
      body: r.body,
      resolvedAt: r.resolved_at ? new Date(r.resolved_at).toISOString() : null,
      createdAt: new Date(r.created_at).toISOString(),
      updatedAt: new Date(r.updated_at).toISOString(),
    }));
  }

  async createComment(input: {
    boardId: string;
    objectId: string;
    parentCommentId: string | null;
    authorId: string;
    body: string;
  }): Promise<CommentDto> {
    const res = await this.pool.query(
      `WITH ins AS (
         INSERT INTO comments (board_id, object_id, parent_comment_id, author_id, body)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING *
       )
       SELECT ins.*, u.name AS author_name, u.avatar_color AS author_avatar_color
       FROM ins JOIN users u ON u.id = ins.author_id`,
      [input.boardId, input.objectId, input.parentCommentId, input.authorId, input.body],
    );
    const r = res.rows[0];
    return {
      id: r.id,
      boardId: r.board_id,
      objectId: r.object_id,
      parentCommentId: r.parent_comment_id,
      authorId: r.author_id,
      authorName: r.author_name,
      authorAvatarColor: r.author_avatar_color,
      body: r.body,
      resolvedAt: r.resolved_at ? new Date(r.resolved_at).toISOString() : null,
      createdAt: new Date(r.created_at).toISOString(),
      updatedAt: new Date(r.updated_at).toISOString(),
    };
  }

  async updateComment(
    boardId: string,
    commentId: string,
    patch: { body?: string; resolved?: boolean },
  ): Promise<CommentDto | null> {
    const sets: string[] = ['updated_at = now()'];
    const params: unknown[] = [boardId, commentId];
    if (patch.body !== undefined) {
      params.push(patch.body);
      sets.push(`body = $${params.length}`);
    }
    if (patch.resolved !== undefined) {
      sets.push(patch.resolved ? 'resolved_at = now()' : 'resolved_at = NULL');
    }
    const res = await this.pool.query(
      `WITH upd AS (
         UPDATE comments SET ${sets.join(', ')}
         WHERE board_id = $1 AND id = $2
         RETURNING *
       )
       SELECT upd.*, u.name AS author_name, u.avatar_color AS author_avatar_color
       FROM upd JOIN users u ON u.id = upd.author_id`,
      params,
    );
    if (res.rows.length === 0) return null;
    const r = res.rows[0];
    return {
      id: r.id,
      boardId: r.board_id,
      objectId: r.object_id,
      parentCommentId: r.parent_comment_id,
      authorId: r.author_id,
      authorName: r.author_name,
      authorAvatarColor: r.author_avatar_color,
      body: r.body,
      resolvedAt: r.resolved_at ? new Date(r.resolved_at).toISOString() : null,
      createdAt: new Date(r.created_at).toISOString(),
      updatedAt: new Date(r.updated_at).toISOString(),
    };
  }

  async createNotification(input: {
    userId: string;
    boardId: string;
    commentId: string | null;
    type: string;
    payload: Record<string, unknown>;
  }): Promise<NotificationDto> {
    const res = await this.pool.query(
      `INSERT INTO notifications (user_id, board_id, comment_id, type, payload_json)
       VALUES ($1, $2, $3, $4, $5::jsonb)
       RETURNING *`,
      [input.userId, input.boardId, input.commentId, input.type, JSON.stringify(input.payload)],
    );
    const r = res.rows[0];
    return {
      id: r.id,
      userId: r.user_id,
      boardId: r.board_id,
      commentId: r.comment_id,
      type: r.type,
      payload: r.payload_json ?? {},
      readAt: r.read_at ? new Date(r.read_at).toISOString() : null,
      createdAt: new Date(r.created_at).toISOString(),
    };
  }

  async listNotificationsForUser(userId: string): Promise<NotificationDto[]> {
    const res = await this.pool.query(
      `SELECT * FROM notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50`,
      [userId],
    );
    return res.rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      boardId: r.board_id,
      commentId: r.comment_id,
      type: r.type,
      payload: r.payload_json ?? {},
      readAt: r.read_at ? new Date(r.read_at).toISOString() : null,
      createdAt: new Date(r.created_at).toISOString(),
    }));
  }

  async markNotificationRead(userId: string, notificationId: string): Promise<boolean> {
    const res = await this.pool.query(
      `UPDATE notifications SET read_at = now() WHERE id = $1 AND user_id = $2`,
      [notificationId, userId],
    );
    return (res.rowCount ?? 0) > 0;
  }

  async markAllNotificationsRead(userId: string): Promise<void> {
    await this.pool.query(
      `UPDATE notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL`,
      [userId],
    );
  }

  async createAiJob(input: {
    boardId: string;
    requestedBy: string;
    kind: AiActionKind;
    input: Record<string, unknown>;
  }): Promise<AiJobDto> {
    const res = await this.pool.query(
      `INSERT INTO ai_jobs (board_id, requested_by, kind, input_json)
       VALUES ($1, $2, $3, $4::jsonb)
       RETURNING *`,
      [input.boardId, input.requestedBy, input.kind, JSON.stringify(input.input)],
    );
    return mapAiJob(res.rows[0]);
  }

  async getAiJob(jobId: string): Promise<AiJobDto | null> {
    const res = await this.pool.query(`SELECT * FROM ai_jobs WHERE id = $1 LIMIT 1`, [jobId]);
    return res.rows.length > 0 ? mapAiJob(res.rows[0]) : null;
  }

  async listAiJobsForBoard(boardId: string): Promise<AiJobDto[]> {
    const res = await this.pool.query(
      `SELECT * FROM ai_jobs WHERE board_id = $1 ORDER BY created_at DESC LIMIT 30`,
      [boardId],
    );
    return res.rows.map(mapAiJob);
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
    const sets: string[] = [];
    const params: unknown[] = [jobId];
    if (patch.status !== undefined) {
      params.push(patch.status);
      sets.push(`status = $${params.length}`);
    }
    if (patch.progressPct !== undefined) {
      params.push(patch.progressPct);
      sets.push(`progress_pct = $${params.length}`);
    }
    if (patch.statusMessage !== undefined) {
      params.push(patch.statusMessage);
      sets.push(`status_message = $${params.length}`);
    }
    if (patch.result !== undefined) {
      params.push(patch.result ? JSON.stringify(patch.result) : null);
      sets.push(`result_json = $${params.length}::jsonb`);
    }
    if (patch.errorText !== undefined) {
      params.push(patch.errorText);
      sets.push(`error_text = $${params.length}`);
    }
    if (patch.completedAt !== undefined) {
      params.push(patch.completedAt);
      sets.push(`completed_at = $${params.length}`);
    }
    if (sets.length === 0) return this.getAiJob(jobId);

    const res = await this.pool.query(
      `UPDATE ai_jobs SET ${sets.join(', ')} WHERE id = $1 RETURNING *`,
      params,
    );
    return res.rows.length > 0 ? mapAiJob(res.rows[0]) : null;
  }

  async runMigrations(): Promise<void> {
    await this.pool.query(INIT_SCHEMA_SQL);
  }

  async ping(): Promise<boolean> {
    try {
      await this.pool.query('SELECT 1');
      return true;
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
