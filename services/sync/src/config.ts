import { randomUUID } from 'node:crypto';

export interface SyncConfig {
  port: number;
  instanceId: string;
  storageMode: 'postgres' | 'memory';
  databaseUrl: string;
  redisUrl: string;
  jwtSecret: string;
  internalServiceSecret: string;
  compactMaxUpdates: number;
  compactMaxBytes: number;
  roomIdleDrainMs: number;
  flushIntervalMs: number;
  flushMaxUpdates: number;
}

export function loadSyncConfig(overrides: Partial<SyncConfig> = {}): SyncConfig {
  return {
    port: Number(process.env.PORT ?? 4001),
    instanceId: process.env.INSTANCE_ID ?? randomUUID(),
    storageMode: (process.env.STORAGE_MODE as 'postgres' | 'memory') ?? (process.env.DATABASE_URL ? 'postgres' : 'memory'),
    databaseUrl: process.env.DATABASE_URL ?? '',
    redisUrl: process.env.REDIS_URL ?? '',
    jwtSecret: process.env.JWT_SECRET ?? 'mirro-dev-jwt-secret-change-in-production',
    internalServiceSecret: process.env.INTERNAL_SERVICE_SECRET ?? 'mirro-dev-internal-secret',
    compactMaxUpdates: Number(process.env.COMPACT_MAX_UPDATES ?? 50),
    compactMaxBytes: Number(process.env.COMPACT_MAX_BYTES ?? 262144),
    roomIdleDrainMs: Number(process.env.ROOM_IDLE_DRAIN_MS ?? 30000),
    flushIntervalMs: Number(process.env.FLUSH_INTERVAL_MS ?? 200),
    flushMaxUpdates: Number(process.env.FLUSH_MAX_UPDATES ?? 25),
    ...overrides,
  };
}
