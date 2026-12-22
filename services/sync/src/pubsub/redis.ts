import Redis from 'ioredis';
import {
  bytesEqual,
  decodeRedisEnvelope,
  encodeRedisEnvelope,
  uuidToBytes,
} from '@mirro/shared';
import type { PubSubHandler, SyncPubSub } from './types.js';

/**
 * Production Redis 7 Pub/Sub relay using `messageBuffer` so binary Yjs frames
 * are never corrupted by UTF-8 string decoding.
 */
export class RedisSyncPubSub implements SyncPubSub {
  private pub: Redis;
  private sub: Redis;
  private instanceIdBytes: Uint8Array;
  private handlers = new Map<string, PubSubHandler>();

  constructor(
    redisUrl: string,
    private instanceId: string,
  ) {
    this.instanceIdBytes = uuidToBytes(instanceId);
    const redisOpts = {
      maxRetriesPerRequest: null,
      enableReadyCheck: false,
      ...(redisUrl.startsWith('rediss://') ? { tls: {} } : {}),
    };
    this.pub = new Redis(redisUrl, redisOpts);
    this.sub = new Redis(redisUrl, redisOpts);

    // CRITICAL: listen on messageBuffer (raw bytes), never 'message'
    this.sub.on('messageBuffer', (channelBuf: Buffer, messageBuf: Buffer) => {
      const channel = channelBuf.toString('utf8');
      const match = /^board:([^:]+):(updates|awareness)$/.exec(channel);
      if (!match) return;
      const boardId = match[1];
      const handler = this.handlers.get(boardId);
      if (!handler) return;

      const env = decodeRedisEnvelope(new Uint8Array(messageBuf));
      if (!env) return;
      // Echo suppression
      if (bytesEqual(env.instanceIdBytes, this.instanceIdBytes)) return;
      handler(env.kind, env.payload);
    });
  }

  async subscribe(boardId: string, handler: PubSubHandler): Promise<void> {
    if (this.handlers.has(boardId)) return;
    this.handlers.set(boardId, handler);
    await this.sub.subscribe(`board:${boardId}:updates`, `board:${boardId}:awareness`);
  }

  async unsubscribe(boardId: string): Promise<void> {
    if (!this.handlers.has(boardId)) return;
    this.handlers.delete(boardId);
    await this.sub.unsubscribe(`board:${boardId}:updates`, `board:${boardId}:awareness`);
  }

  async publish(boardId: string, kind: number, payload: Uint8Array): Promise<void> {
    const channel = kind === 2 ? `board:${boardId}:awareness` : `board:${boardId}:updates`;
    const env = encodeRedisEnvelope(this.instanceIdBytes, kind, payload);
    await this.pub.publish(channel, Buffer.from(env));
  }

  async acquireLock(key: string, ttlMs: number): Promise<boolean> {
    const res = await this.pub.set(key, this.instanceId, 'PX', ttlMs, 'NX');
    return res === 'OK';
  }

  async releaseLock(key: string): Promise<void> {
    const script = `
      if redis.call("get", KEYS[1]) == ARGV[1] then
        return redis.call("del", KEYS[1])
      else
        return 0
      end
    `;
    await this.pub.eval(script, 1, key, this.instanceId);
  }

  async ping(): Promise<boolean> {
    try {
      return (await this.pub.ping()) === 'PONG';
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    await Promise.allSettled([this.pub.quit(), this.sub.quit()]);
  }
}
