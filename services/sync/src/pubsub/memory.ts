import {
  bytesEqual,
  decodeRedisEnvelope,
  encodeRedisEnvelope,
  uuidToBytes,
} from '@mirro/shared';
import type { PubSubHandler, SyncPubSub } from './types.js';

/**
 * Shared hub enabling two or more real `SyncServer` instances (`sync-1`, `sync-2`)
 * to relay binary Yjs frames and awareness identically to Redis Pub/Sub during
 * automated tests and local single-process runs.
 */
export class InMemoryPubSubHub {
  private channels = new Map<string, Set<(raw: Uint8Array) => void>>();
  private locks = new Map<string, { owner: string; expiresAt: number }>();

  register(channel: string, listener: (raw: Uint8Array) => void): void {
    const set = this.channels.get(channel) ?? new Set();
    set.add(listener);
    this.channels.set(channel, set);
  }

  unregister(channel: string, listener: (raw: Uint8Array) => void): void {
    const set = this.channels.get(channel);
    if (!set) return;
    set.delete(listener);
    if (set.size === 0) this.channels.delete(channel);
  }

  broadcast(channel: string, raw: Uint8Array): void {
    const set = this.channels.get(channel);
    if (!set) return;
    for (const listener of set) {
      listener(raw);
    }
  }

  acquireLock(key: string, owner: string, ttlMs: number): boolean {
    const now = Date.now();
    const existing = this.locks.get(key);
    if (existing && existing.expiresAt > now) {
      return false;
    }
    this.locks.set(key, { owner, expiresAt: now + ttlMs });
    return true;
  }

  releaseLock(key: string, owner: string): void {
    const existing = this.locks.get(key);
    if (existing && existing.owner === owner) {
      this.locks.delete(key);
    }
  }
}

export class InMemorySyncPubSub implements SyncPubSub {
  private instanceIdBytes: Uint8Array;
  private listeners = new Map<string, Array<{ channel: string; fn: (raw: Uint8Array) => void }>>();

  constructor(
    private instanceId: string,
    private hub: InMemoryPubSubHub = new InMemoryPubSubHub(),
  ) {
    this.instanceIdBytes = uuidToBytes(instanceId);
  }

  async subscribe(boardId: string, handler: PubSubHandler): Promise<void> {
    if (this.listeners.has(boardId)) return;
    const fn = (raw: Uint8Array) => {
      const env = decodeRedisEnvelope(raw);
      if (!env) return;
      // Echo suppression: drop frames originating from this instance
      if (bytesEqual(env.instanceIdBytes, this.instanceIdBytes)) return;
      handler(env.kind, env.payload);
    };
    const updatesCh = `board:${boardId}:updates`;
    const awarenessCh = `board:${boardId}:awareness`;
    this.hub.register(updatesCh, fn);
    this.hub.register(awarenessCh, fn);
    this.listeners.set(boardId, [
      { channel: updatesCh, fn },
      { channel: awarenessCh, fn },
    ]);
  }

  async unsubscribe(boardId: string): Promise<void> {
    const entries = this.listeners.get(boardId);
    if (!entries) return;
    for (const e of entries) {
      this.hub.unregister(e.channel, e.fn);
    }
    this.listeners.delete(boardId);
  }

  async publish(boardId: string, kind: number, payload: Uint8Array): Promise<void> {
    const channel = kind === 2 ? `board:${boardId}:awareness` : `board:${boardId}:updates`;
    const env = encodeRedisEnvelope(this.instanceIdBytes, kind, payload);
    this.hub.broadcast(channel, env);
  }

  async acquireLock(key: string, ttlMs: number): Promise<boolean> {
    return this.hub.acquireLock(key, this.instanceId, ttlMs);
  }

  async releaseLock(key: string): Promise<void> {
    this.hub.releaseLock(key, this.instanceId);
  }

  async ping(): Promise<boolean> {
    return true;
  }

  async close(): Promise<void> {
    for (const boardId of Array.from(this.listeners.keys())) {
      await this.unsubscribe(boardId);
    }
  }
}
