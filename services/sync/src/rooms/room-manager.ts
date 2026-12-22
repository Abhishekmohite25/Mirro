import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as Y from 'yjs';
import type { WebSocket } from 'ws';
import {
  encodeAiEditFrame,
  isAiOrigin,
  MSG_AWARENESS,
  MSG_SYNC,
  readBoardObjects,
  REDIS_KIND_AI_EDIT,
  REDIS_KIND_AWARENESS,
  REDIS_KIND_UPDATE,
  REDIS_RELAY_ORIGIN,
  type Role,
  type SnapshotMetaDto,
} from '@mirro/shared';
import type { SyncConfig } from '../config.js';
import type { SyncPubSub } from '../pubsub/types.js';
import type { SnapshotRow, SyncStorage } from '../storage/types.js';

export interface ClientInfo {
  ws: WebSocket;
  userId: string;
  userName: string;
  role: Role;
  awarenessClientIds: Set<number>;
}

const REDIS_AI_RELAY_ORIGIN = Symbol('redis-ai-relay');

export class BoardRoom {
  readonly doc: Y.Doc;
  readonly awareness: awarenessProtocol.Awareness;
  readonly clients = new Map<WebSocket, ClientInfo>();

  private pendingUpdates: Uint8Array[] = [];
  private flushTimer: NodeJS.Timeout | null = null;
  private drainTimer: NodeJS.Timeout | null = null;
  private flushing: Promise<void> = Promise.resolve();
  private tailUpdateCount = 0;
  private tailBytes = 0;
  private lastPersistedSeq = 0;
  private closed = false;

  constructor(
    readonly boardId: string,
    private config: SyncConfig,
    private storage: SyncStorage,
    private pubsub: SyncPubSub,
    private onEvict: (boardId: string) => void,
  ) {
    this.doc = new Y.Doc({ guid: boardId });
    this.awareness = new awarenessProtocol.Awareness(this.doc);

    this.doc.on('update', (update: Uint8Array, origin: unknown) => {
      this.handleDocUpdate(update, origin);
    });

    this.awareness.on(
      'update',
      (
        { added, updated, removed }: { added: number[]; updated: number[]; removed: number[] },
        origin: unknown,
      ) => {
        if (origin === REDIS_RELAY_ORIGIN) return;
        const changed = added.concat(updated, removed);
        if (changed.length === 0) return;
        const payload = awarenessProtocol.encodeAwarenessUpdate(this.awareness, changed);
        this.broadcastAwarenessFrame(payload, origin);
        void this.pubsub.publish(this.boardId, REDIS_KIND_AWARENESS, payload);
      },
    );
  }

  async hydrate(): Promise<void> {
    const { latestSnapshot, updates } = await this.storage.loadBoardState(this.boardId);
    if (latestSnapshot) {
      this.lastPersistedSeq = latestSnapshot.seq;
      Y.applyUpdate(this.doc, latestSnapshot.stateBlob, REDIS_RELAY_ORIGIN);
    }
    this.tailUpdateCount = updates.length;
    this.tailBytes = 0;
    for (const u of updates) {
      this.tailBytes += u.updateBlob.byteLength;
      if (u.id > this.lastPersistedSeq) this.lastPersistedSeq = u.id;
      Y.applyUpdate(this.doc, u.updateBlob, REDIS_RELAY_ORIGIN);
    }

    await this.pubsub.subscribe(this.boardId, (kind, payload) => {
      if (this.closed) return;
      if (kind === REDIS_KIND_AWARENESS) {
        awarenessProtocol.applyAwarenessUpdate(this.awareness, payload, REDIS_RELAY_ORIGIN);
        this.broadcastAwarenessFrame(payload, REDIS_RELAY_ORIGIN);
        return;
      }
      if (kind === REDIS_KIND_AI_EDIT) {
        const dec = decoding.createDecoder(payload);
        const batchId = decoding.readVarString(dec);
        const update = decoding.readVarUint8Array(dec);
        // Apply locally with REDIS_AI_RELAY_ORIGIN so we do NOT send a duplicate
        // plain MSG_SYNC update before MSG_SYNC_AI_EDIT (which would break undo!)
        Y.applyUpdate(this.doc, update, REDIS_AI_RELAY_ORIGIN);
        const frame = encodeAiEditFrame(batchId, update);
        this.broadcastRaw(frame);
        return;
      }
      // Normal update relay — applied with REDIS_RELAY_ORIGIN so it is NOT
      // re-published or double-persisted to Postgres.
      Y.applyUpdate(this.doc, payload, REDIS_RELAY_ORIGIN);
    });
  }

  addClient(client: ClientInfo): void {
    if (this.drainTimer) {
      clearTimeout(this.drainTimer);
      this.drainTimer = null;
    }
    this.clients.set(client.ws, client);
  }

  removeClient(ws: WebSocket): void {
    const client = this.clients.get(ws);
    if (!client) return;
    this.clients.delete(ws);

    if (client.awarenessClientIds.size > 0) {
      awarenessProtocol.removeAwarenessStates(
        this.awareness,
        Array.from(client.awarenessClientIds),
        'disconnect',
      );
    }

    if (this.clients.size === 0 && !this.closed) {
      this.drainTimer = setTimeout(() => {
        void this.evict();
      }, this.config.roomIdleDrainMs);
    }
  }

  private handleDocUpdate(update: Uint8Array, origin: unknown): void {
    if (this.closed) return;

    // AI edits relayed from Redis are broadcast explicitly as MSG_SYNC_AI_EDIT
    if (origin === REDIS_AI_RELAY_ORIGIN) {
      return;
    }

    // Relayed updates from Redis are broadcast locally only (no echo, no double DB write)
    if (origin === REDIS_RELAY_ORIGIN) {
      this.broadcastSyncUpdate(update, null);
      return;
    }

    // Buffer for debounced DB flush
    this.pendingUpdates.push(update);
    if (this.pendingUpdates.length >= this.config.flushMaxUpdates) {
      void this.flushNow();
    } else if (!this.flushTimer) {
      this.flushTimer = setTimeout(() => {
        this.flushTimer = null;
        void this.flushNow();
      }, this.config.flushIntervalMs);
    }

    // AI batch edits use the special MSG_SYNC_AI_EDIT frame so every active editor's
    // Y.UndoManager captures the entire batch as ONE undoable step.
    if (isAiOrigin(origin)) {
      const frame = encodeAiEditFrame(origin.batchId, update);
      this.broadcastRaw(frame);

      const enc = encoding.createEncoder();
      encoding.writeVarString(enc, origin.batchId);
      encoding.writeVarUint8Array(enc, update);
      void this.pubsub.publish(this.boardId, REDIS_KIND_AI_EDIT, encoding.toUint8Array(enc));
      return;
    }

    const excludeWs = origin && typeof origin === 'object' && 'ws' in origin
      ? (origin as ClientInfo).ws
      : null;

    this.broadcastSyncUpdate(update, excludeWs);
    void this.pubsub.publish(this.boardId, REDIS_KIND_UPDATE, update);
  }

  private broadcastSyncUpdate(update: Uint8Array, excludeWs: WebSocket | null): void {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MSG_SYNC);
    syncProtocol.writeUpdate(encoder, update);
    const frame = encoding.toUint8Array(encoder);

    for (const [ws] of this.clients) {
      if (ws === excludeWs) continue;
      if (ws.readyState === ws.OPEN) {
        ws.send(frame);
      }
    }
  }

  private broadcastAwarenessFrame(payload: Uint8Array, origin: unknown): void {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MSG_AWARENESS);
    encoding.writeVarUint8Array(encoder, payload);
    const frame = encoding.toUint8Array(encoder);

    const excludeWs = origin && typeof origin === 'object' && 'ws' in origin
      ? (origin as ClientInfo).ws
      : null;

    for (const [ws] of this.clients) {
      if (ws === excludeWs) continue;
      if (ws.readyState === ws.OPEN) {
        ws.send(frame);
      }
    }
  }

  private broadcastRaw(frame: Uint8Array): void {
    for (const [ws] of this.clients) {
      if (ws.readyState === ws.OPEN) {
        ws.send(frame);
      }
    }
  }

  async flushNow(): Promise<void> {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    this.flushing = this.flushing.then(async () => {
      if (this.pendingUpdates.length === 0) return;
      const batch = this.pendingUpdates;
      this.pendingUpdates = [];

      const merged = batch.length === 1 ? batch[0] : Y.mergeUpdates(batch);
      const { id } = await this.storage.appendUpdate(this.boardId, merged, 'sync');
      this.lastPersistedSeq = Math.max(this.lastPersistedSeq, id);
      this.tailUpdateCount += 1;
      this.tailBytes += merged.byteLength;

      if (
        this.tailUpdateCount >= this.config.compactMaxUpdates ||
        this.tailBytes >= this.config.compactMaxBytes
      ) {
        await this.tryCompact();
      }
    });
    await this.flushing;
  }

  async tryCompact(): Promise<SnapshotRow | null> {
    const lockKey = `lock:compact:${this.boardId}`;
    const acquired = await this.pubsub.acquireLock(lockKey, 15_000);
    if (!acquired) return null;
    try {
      const snap = await this.storage.compactBoard(this.boardId);
      if (snap) {
        this.tailUpdateCount = 0;
        this.tailBytes = 0;
        this.lastPersistedSeq = Math.max(this.lastPersistedSeq, snap.seq);
      }
      return snap;
    } finally {
      await this.pubsub.releaseLock(lockKey);
    }
  }

  async createSnapshot(
    reason: 'checkpoint' | 'manual' | 'pre_restore',
    label?: string | null,
    createdBy?: string | null,
  ): Promise<SnapshotMetaDto> {
    await this.flushNow();
    const stateBlob = Y.encodeStateAsUpdate(this.doc);
    const stateVector = Y.encodeStateVector(this.doc);
    const objectCount = readBoardObjects(this.doc).length;
    const snap = await this.storage.saveSnapshot(this.boardId, {
      seq: this.lastPersistedSeq,
      stateBlob,
      stateVector,
      objectCount,
      reason,
      label: label ?? null,
      createdBy: createdBy ?? null,
    });
    const { stateBlob: _sb, stateVector: _sv, ...meta } = snap;
    return meta;
  }

  async evict(): Promise<void> {
    if (this.closed) return;
    if (this.clients.size > 0) return;
    this.closed = true;
    if (this.drainTimer) {
      clearTimeout(this.drainTimer);
      this.drainTimer = null;
    }
    await this.flushNow();
    await this.pubsub.unsubscribe(this.boardId);
    this.awareness.destroy();
    this.doc.destroy();
    this.onEvict(this.boardId);
  }

  async forceClose(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.drainTimer) {
      clearTimeout(this.drainTimer);
      this.drainTimer = null;
    }
    await this.flushNow();
    await this.pubsub.unsubscribe(this.boardId);
    this.awareness.destroy();
    this.doc.destroy();
    this.onEvict(this.boardId);
  }
}

export class RoomManager {
  private rooms = new Map<string, BoardRoom>();
  private loading = new Map<string, Promise<BoardRoom>>();

  constructor(
    private config: SyncConfig,
    private storage: SyncStorage,
    private pubsub: SyncPubSub,
  ) {}

  async getOrCreateRoom(boardId: string): Promise<BoardRoom> {
    const existing = this.rooms.get(boardId);
    if (existing) return existing;

    const pending = this.loading.get(boardId);
    if (pending) return pending;

    const promise = (async () => {
      const room = new BoardRoom(boardId, this.config, this.storage, this.pubsub, (id) => {
        this.rooms.delete(id);
      });
      await room.hydrate();
      this.rooms.set(boardId, room);
      this.loading.delete(boardId);
      return room;
    })();

    this.loading.set(boardId, promise);
    try {
      return await promise;
    } catch (err) {
      this.loading.delete(boardId);
      throw err;
    }
  }

  getRoomCount(): number {
    return this.rooms.size;
  }

  async closeAll(): Promise<void> {
    for (const room of Array.from(this.rooms.values())) {
      await room.forceClose();
    }
    this.rooms.clear();
  }
}
