import { EventEmitter } from 'node:events';
import Redis from 'ioredis';

export type EventListener = (payload: Record<string, unknown>) => void;

export interface EventBus {
  publish(channel: string, payload: Record<string, unknown>): Promise<void>;
  subscribe(channel: string, listener: EventListener): () => void;
  close(): Promise<void>;
}

export class InMemoryEventBus implements EventBus {
  private emitter = new EventEmitter();

  constructor() {
    this.emitter.setMaxListeners(500);
  }

  async publish(channel: string, payload: Record<string, unknown>): Promise<void> {
    this.emitter.emit(channel, payload);
  }

  subscribe(channel: string, listener: EventListener): () => void {
    this.emitter.on(channel, listener);
    return () => {
      this.emitter.off(channel, listener);
    };
  }

  async close(): Promise<void> {
    this.emitter.removeAllListeners();
  }
}

export class RedisEventBus implements EventBus {
  private pub: Redis;
  private sub: Redis;
  private listeners = new Map<string, Set<EventListener>>();

  constructor(redisUrl: string) {
    const opts = {
      maxRetriesPerRequest: null,
      enableReadyCheck: false,
      ...(redisUrl.startsWith('rediss://') ? { tls: {} } : {}),
    };
    this.pub = new Redis(redisUrl, opts);
    this.sub = new Redis(redisUrl, opts);
    this.sub.on('message', (channel: string, message: string) => {
      const set = this.listeners.get(channel);
      if (!set) return;
      try {
        const parsed = JSON.parse(message) as Record<string, unknown>;
        for (const fn of set) fn(parsed);
      } catch {
        // ignore malformed json
      }
    });
  }

  async publish(channel: string, payload: Record<string, unknown>): Promise<void> {
    await this.pub.publish(channel, JSON.stringify(payload));
  }

  subscribe(channel: string, listener: EventListener): () => void {
    let set = this.listeners.get(channel);
    if (!set) {
      set = new Set();
      this.listeners.set(channel, set);
      void this.sub.subscribe(channel);
    }
    set.add(listener);
    return () => {
      const cur = this.listeners.get(channel);
      if (!cur) return;
      cur.delete(listener);
      if (cur.size === 0) {
        this.listeners.delete(channel);
        void this.sub.unsubscribe(channel);
      }
    };
  }

  async close(): Promise<void> {
    await Promise.allSettled([this.pub.quit(), this.sub.quit()]);
  }
}
