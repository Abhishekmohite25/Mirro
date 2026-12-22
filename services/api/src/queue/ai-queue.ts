import { Queue } from 'bullmq';
import type { AiActionKind } from '@mirro/shared';

export interface AiJobPayload {
  jobId: string;
  boardId: string;
  requestedBy: string;
  kind: Exclude<AiActionKind, 'voice'>;
  input: Record<string, unknown>;
}

export interface AiJobDispatcher {
  enqueue(payload: AiJobPayload): Promise<void>;
  close(): Promise<void>;
}

export class BullMqAiDispatcher implements AiJobDispatcher {
  private queue: Queue<AiJobPayload>;

  constructor(redisUrl: string) {
    const parsed = new URL(redisUrl);
    this.queue = new Queue<AiJobPayload>('ai-facilitator', {
      connection: {
        host: parsed.hostname,
        port: Number(parsed.port || 6379),
        username: parsed.username ? decodeURIComponent(parsed.username) : undefined,
        password: parsed.password ? decodeURIComponent(parsed.password) : undefined,
        tls: parsed.protocol === 'rediss:' ? {} : undefined,
        maxRetriesPerRequest: null,
        enableReadyCheck: false,
      },
      defaultJobOptions: {
        attempts: 2,
        backoff: { type: 'exponential', delay: 1000 },
        removeOnComplete: 100,
        removeOnFail: 100,
      },
    });
  }

  async enqueue(payload: AiJobPayload): Promise<void> {
    await this.queue.add(payload.kind, payload, { jobId: payload.jobId });
  }

  async close(): Promise<void> {
    await this.queue.close();
  }
}

export class LocalAiDispatcher implements AiJobDispatcher {
  constructor(private handler?: (payload: AiJobPayload) => Promise<void>) {}

  setHandler(handler: (payload: AiJobPayload) => Promise<void>): void {
    this.handler = handler;
  }

  async enqueue(payload: AiJobPayload): Promise<void> {
    if (!this.handler) return;
    // Execute asynchronously on the next microtask/timer so API returns 202 immediately
    setImmediate(() => {
      void this.handler?.(payload);
    });
  }

  async close(): Promise<void> {
    // nothing to close
  }
}
