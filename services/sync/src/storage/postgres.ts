import { Pool, type PoolConfig } from 'pg';
import * as Y from 'yjs';
import { readBoardObjects, type Role, type SnapshotMetaDto } from '@mirro/shared';
import type { LoadedBoardState, SnapshotRow, SyncStorage, UpdateRow } from './types.js';

export function createSyncPgPoolConfig(databaseUrl: string): PoolConfig {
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

export class PostgresSyncStorage implements SyncStorage {
  private pool: Pool;
  private roleCache = new Map<string, { role: Role | null; expiresAt: number }>();

  constructor(databaseUrl: string) {
    this.pool = new Pool(createSyncPgPoolConfig(databaseUrl));
  }

  async loadBoardState(boardId: string): Promise<LoadedBoardState> {
    const snapRes = await this.pool.query(
      `SELECT id, board_id, seq, state_blob, state_vector, object_count, reason, label, created_by, created_at
       FROM board_snapshots
       WHERE board_id = $1
       ORDER BY seq DESC, created_at DESC
       LIMIT 1`,
      [boardId],
    );

    let latestSnapshot: SnapshotRow | null = null;
    let minSeq = 0;

    if (snapRes.rows.length > 0) {
      const r = snapRes.rows[0];
      minSeq = Number(r.seq);
      latestSnapshot = {
        id: r.id,
        boardId: r.board_id,
        seq: minSeq,
        stateBlob: new Uint8Array(r.state_blob),
        stateVector: new Uint8Array(r.state_vector),
        objectCount: Number(r.object_count),
        reason: r.reason,
        label: r.label,
        createdBy: r.created_by,
        createdAt: new Date(r.created_at).toISOString(),
      };
    }

    const updRes = await this.pool.query(
      `SELECT id, board_id, update_blob, origin, created_at
       FROM board_updates
       WHERE board_id = $1 AND id > $2
       ORDER BY id ASC`,
      [boardId, minSeq],
    );

    const updates: UpdateRow[] = updRes.rows.map((r) => ({
      id: Number(r.id),
      boardId: r.board_id,
      updateBlob: new Uint8Array(r.update_blob),
      origin: r.origin,
      createdAt: new Date(r.created_at).toISOString(),
    }));

    return { latestSnapshot, updates };
  }

  async appendUpdate(boardId: string, updateBlob: Uint8Array, origin: string): Promise<{ id: number }> {
    const res = await this.pool.query(
      `INSERT INTO board_updates (board_id, update_blob, origin)
       VALUES ($1, $2, $3)
       RETURNING id`,
      [boardId, Buffer.from(updateBlob), origin],
    );
    return { id: Number(res.rows[0].id) };
  }

  async saveSnapshot(
    boardId: string,
    input: {
      seq: number;
      stateBlob: Uint8Array;
      stateVector: Uint8Array;
      objectCount: number;
      reason: 'compaction' | 'checkpoint' | 'manual' | 'pre_restore';
      label?: string | null;
      createdBy?: string | null;
    },
  ): Promise<SnapshotRow> {
    const res = await this.pool.query(
      `INSERT INTO board_snapshots (board_id, seq, state_blob, state_vector, object_count, reason, label, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id, board_id, seq, state_blob, state_vector, object_count, reason, label, created_by, created_at`,
      [
        boardId,
        input.seq,
        Buffer.from(input.stateBlob),
        Buffer.from(input.stateVector),
        input.objectCount,
        input.reason,
        input.label ?? null,
        input.createdBy ?? null,
      ],
    );
    const r = res.rows[0];
    return {
      id: r.id,
      boardId: r.board_id,
      seq: Number(r.seq),
      stateBlob: new Uint8Array(r.state_blob),
      stateVector: new Uint8Array(r.state_vector),
      objectCount: Number(r.object_count),
      reason: r.reason,
      label: r.label,
      createdBy: r.created_by,
      createdAt: new Date(r.created_at).toISOString(),
    };
  }

  async compactBoard(boardId: string): Promise<SnapshotRow | null> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const snapRes = await client.query(
        `SELECT seq, state_blob
         FROM board_snapshots
         WHERE board_id = $1
         ORDER BY seq DESC, created_at DESC
         LIMIT 1`,
        [boardId],
      );
      const minSeq = snapRes.rows.length > 0 ? Number(snapRes.rows[0].seq) : 0;
      const blobs: Uint8Array[] = [];
      if (snapRes.rows.length > 0) {
        blobs.push(new Uint8Array(snapRes.rows[0].state_blob));
      }

      const updRes = await client.query(
        `SELECT id, update_blob
         FROM board_updates
         WHERE board_id = $1 AND id > $2
         ORDER BY id ASC`,
        [boardId, minSeq],
      );

      if (updRes.rows.length === 0) {
        await client.query('COMMIT');
        return null;
      }

      let maxId = minSeq;
      for (const row of updRes.rows) {
        maxId = Number(row.id);
        blobs.push(new Uint8Array(row.update_blob));
      }

      const merged = Y.mergeUpdates(blobs);
      const stateVector = Y.encodeStateVectorFromUpdate(merged);
      const tmpDoc = new Y.Doc();
      Y.applyUpdate(tmpDoc, merged);
      const objectCount = readBoardObjects(tmpDoc).length;
      tmpDoc.destroy();

      const insRes = await client.query(
        `INSERT INTO board_snapshots (board_id, seq, state_blob, state_vector, object_count, reason)
         VALUES ($1, $2, $3, $4, $5, 'compaction')
         RETURNING id, board_id, seq, state_blob, state_vector, object_count, reason, label, created_by, created_at`,
        [boardId, maxId, Buffer.from(merged), Buffer.from(stateVector), objectCount],
      );

      await client.query(
        `DELETE FROM board_updates WHERE board_id = $1 AND id <= $2`,
        [boardId, maxId],
      );

      await client.query('COMMIT');

      const r = insRes.rows[0];
      return {
        id: r.id,
        boardId: r.board_id,
        seq: Number(r.seq),
        stateBlob: new Uint8Array(r.state_blob),
        stateVector: new Uint8Array(r.state_vector),
        objectCount: Number(r.object_count),
        reason: r.reason,
        label: r.label,
        createdBy: r.created_by,
        createdAt: new Date(r.created_at).toISOString(),
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async listSnapshots(boardId: string): Promise<SnapshotMetaDto[]> {
    const res = await this.pool.query(
      `SELECT id, board_id, seq, object_count, reason, label, created_by, created_at
       FROM board_snapshots
       WHERE board_id = $1
       ORDER BY created_at DESC, seq DESC`,
      [boardId],
    );
    return res.rows.map((r) => ({
      id: r.id,
      boardId: r.board_id,
      seq: Number(r.seq),
      objectCount: Number(r.object_count),
      reason: r.reason,
      label: r.label,
      createdBy: r.created_by,
      createdAt: new Date(r.created_at).toISOString(),
    }));
  }

  async getSnapshotById(boardId: string, snapshotId: string): Promise<SnapshotRow | null> {
    const res = await this.pool.query(
      `SELECT id, board_id, seq, state_blob, state_vector, object_count, reason, label, created_by, created_at
       FROM board_snapshots
       WHERE board_id = $1 AND id = $2
       LIMIT 1`,
      [boardId, snapshotId],
    );
    if (res.rows.length === 0) return null;
    const r = res.rows[0];
    return {
      id: r.id,
      boardId: r.board_id,
      seq: Number(r.seq),
      stateBlob: new Uint8Array(r.state_blob),
      stateVector: new Uint8Array(r.state_vector),
      objectCount: Number(r.object_count),
      reason: r.reason,
      label: r.label,
      createdBy: r.created_by,
      createdAt: new Date(r.created_at).toISOString(),
    };
  }

  async resolveUserBoardRole(
    boardId: string,
    userId: string,
    shareBoardId?: string,
    shareRole?: Exclude<Role, 'owner'>,
  ): Promise<Role | null> {
    if (shareBoardId === boardId && shareRole) {
      return shareRole;
    }
    const cacheKey = `${boardId}:${userId}`;
    const cached = this.roleCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.role;
    }

    const res = await this.pool.query(
      `SELECT role FROM board_members WHERE board_id = $1 AND user_id = $2 LIMIT 1`,
      [boardId, userId],
    );
    const role = res.rows.length > 0 ? (res.rows[0].role as Role) : null;
    this.roleCache.set(cacheKey, { role, expiresAt: Date.now() + 10_000 });
    return role;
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
