import { randomUUID } from 'node:crypto';
import * as Y from 'yjs';
import { readBoardObjects, type Role, type SnapshotMetaDto } from '@mirro/shared';
import type { LoadedBoardState, SnapshotRow, SyncStorage, UpdateRow } from './types.js';

/**
 * Thread-safe in-memory storage backing `services/sync` for unit tests,
 * multi-instance Pub/Sub integration tests, and standalone local runs.
 */
export class InMemorySyncStorage implements SyncStorage {
  private nextUpdateId = 1;
  private snapshots = new Map<string, SnapshotRow[]>();
  private updates = new Map<string, UpdateRow[]>();
  private roleResolver?: (
    boardId: string,
    userId: string,
    shareBoardId?: string,
    shareRole?: Exclude<Role, 'owner'>,
  ) => Promise<Role | null> | Role | null;

  constructor(
    options: {
      roleResolver?: (
        boardId: string,
        userId: string,
        shareBoardId?: string,
        shareRole?: Exclude<Role, 'owner'>,
      ) => Promise<Role | null> | Role | null;
    } = {},
  ) {
    this.roleResolver = options.roleResolver;
  }

  setRoleResolver(
    resolver: (
      boardId: string,
      userId: string,
      shareBoardId?: string,
      shareRole?: Exclude<Role, 'owner'>,
    ) => Promise<Role | null> | Role | null,
  ): void {
    this.roleResolver = resolver;
  }

  async loadBoardState(boardId: string): Promise<LoadedBoardState> {
    const snaps = this.snapshots.get(boardId) ?? [];
    const latestSnapshot = snaps.length > 0
      ? [...snaps].sort((a, b) => b.seq - a.seq)[0]
      : null;
    const minSeq = latestSnapshot ? latestSnapshot.seq : 0;
    const allUpdates = this.updates.get(boardId) ?? [];
    const tailUpdates = allUpdates.filter((u) => u.id > minSeq).sort((a, b) => a.id - b.id);
    return { latestSnapshot, updates: tailUpdates };
  }

  async appendUpdate(boardId: string, updateBlob: Uint8Array, origin: string): Promise<{ id: number }> {
    const id = this.nextUpdateId++;
    const arr = this.updates.get(boardId) ?? [];
    arr.push({
      id,
      boardId,
      updateBlob: new Uint8Array(updateBlob),
      origin,
      createdAt: new Date().toISOString(),
    });
    this.updates.set(boardId, arr);
    return { id };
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
    const row: SnapshotRow = {
      id: randomUUID(),
      boardId,
      seq: input.seq,
      stateBlob: new Uint8Array(input.stateBlob),
      stateVector: new Uint8Array(input.stateVector),
      objectCount: input.objectCount,
      reason: input.reason,
      label: input.label ?? null,
      createdBy: input.createdBy ?? null,
      createdAt: new Date().toISOString(),
    };
    const arr = this.snapshots.get(boardId) ?? [];
    arr.push(row);
    this.snapshots.set(boardId, arr);
    return row;
  }

  async compactBoard(boardId: string): Promise<SnapshotRow | null> {
    const { latestSnapshot, updates } = await this.loadBoardState(boardId);
    if (updates.length === 0) return null;

    const maxId = updates[updates.length - 1].id;
    const blobs: Uint8Array[] = [];
    if (latestSnapshot) blobs.push(latestSnapshot.stateBlob);
    for (const u of updates) blobs.push(u.updateBlob);

    const merged = Y.mergeUpdates(blobs);
    const stateVector = Y.encodeStateVectorFromUpdate(merged);
    const tmpDoc = new Y.Doc();
    Y.applyUpdate(tmpDoc, merged);
    const objectCount = readBoardObjects(tmpDoc).length;
    tmpDoc.destroy();

    const snap = await this.saveSnapshot(boardId, {
      seq: maxId,
      stateBlob: merged,
      stateVector,
      objectCount,
      reason: 'compaction',
    });

    // Trim compacted rows from updates log while preserving manual/checkpoint/pre_restore snapshots
    const remaining = (this.updates.get(boardId) ?? []).filter((u) => u.id > maxId);
    this.updates.set(boardId, remaining);

    return snap;
  }

  async listSnapshots(boardId: string): Promise<SnapshotMetaDto[]> {
    const snaps = this.snapshots.get(boardId) ?? [];
    return [...snaps]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.seq - a.seq)
      .map(({ stateBlob: _sb, stateVector: _sv, ...meta }) => meta);
  }

  async getSnapshotById(boardId: string, snapshotId: string): Promise<SnapshotRow | null> {
    const snaps = this.snapshots.get(boardId) ?? [];
    return snaps.find((s) => s.id === snapshotId) ?? null;
  }

  async resolveUserBoardRole(
    boardId: string,
    userId: string,
    shareBoardId?: string,
    shareRole?: Exclude<Role, 'owner'>,
  ): Promise<Role | null> {
    if (this.roleResolver) {
      return this.roleResolver(boardId, userId, shareBoardId, shareRole);
    }
    if (shareBoardId === boardId && shareRole) {
      return shareRole;
    }
    return null;
  }

  getUpdateCount(boardId: string): number {
    return (this.updates.get(boardId) ?? []).length;
  }

  getSnapshotCount(boardId: string): number {
    return (this.snapshots.get(boardId) ?? []).length;
  }

  async ping(): Promise<boolean> {
    return true;
  }

  async close(): Promise<void> {
    // nothing to close
  }
}
