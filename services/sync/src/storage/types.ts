import type { Role, SnapshotMetaDto } from '@mirro/shared';

export interface SnapshotRow extends SnapshotMetaDto {
  stateBlob: Uint8Array;
  stateVector: Uint8Array;
}

export interface UpdateRow {
  id: number;
  boardId: string;
  updateBlob: Uint8Array;
  origin: string;
  createdAt: string;
}

export interface LoadedBoardState {
  latestSnapshot: SnapshotRow | null;
  updates: UpdateRow[];
}

export interface SyncStorage {
  loadBoardState(boardId: string): Promise<LoadedBoardState>;
  appendUpdate(boardId: string, updateBlob: Uint8Array, origin: string): Promise<{ id: number }>;
  saveSnapshot(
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
  ): Promise<SnapshotRow>;
  compactBoard(boardId: string): Promise<SnapshotRow | null>;
  listSnapshots(boardId: string): Promise<SnapshotMetaDto[]>;
  getSnapshotById(boardId: string, snapshotId: string): Promise<SnapshotRow | null>;
  resolveUserBoardRole(
    boardId: string,
    userId: string,
    shareBoardId?: string,
    shareRole?: Exclude<Role, 'owner'>,
  ): Promise<Role | null>;
  ping(): Promise<boolean>;
  close(): Promise<void>;
}
