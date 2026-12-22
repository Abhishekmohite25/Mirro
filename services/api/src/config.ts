export interface ApiConfig {
  port: number;
  storageMode: 'postgres' | 'memory';
  databaseUrl: string;
  redisUrl: string;
  jwtSecret: string;
  internalServiceSecret: string;
  syncGatewayUrl: string;
  syncPublicWakeUrl: string;
  enableEvalHooks: boolean;
  googleApiKey: string;
  aiModel: string;
  corsOrigins: string[];
  autoMigrate: boolean;
}

export function loadApiConfig(overrides: Partial<ApiConfig> = {}): ApiConfig {
  const rawCors = (process.env.CORS_ORIGIN ?? '').trim();
  const corsOrigins = rawCors
    ? rawCors.split(',').map((s) => s.trim()).filter(Boolean)
    : [];

  return {
    port: Number(process.env.PORT ?? 4000),
    storageMode: (process.env.STORAGE_MODE as 'postgres' | 'memory') ?? (process.env.DATABASE_URL ? 'postgres' : 'memory'),
    databaseUrl: process.env.DATABASE_URL ?? '',
    redisUrl: process.env.REDIS_URL ?? '',
    jwtSecret: process.env.JWT_SECRET ?? 'mirro-dev-jwt-secret-change-in-production',
    internalServiceSecret: process.env.INTERNAL_SERVICE_SECRET ?? 'mirro-dev-internal-secret',
    syncGatewayUrl: process.env.SYNC_GATEWAY_URL ?? 'http://localhost:4001',
    syncPublicWakeUrl: process.env.SYNC_PUBLIC_WAKE_URL ?? '',
    enableEvalHooks: process.env.ENABLE_EVAL_HOOKS === 'true',
    googleApiKey: process.env.GOOGLE_GENERATIVE_AI_API_KEY ?? '',
    aiModel: process.env.AI_MODEL ?? 'gemini-2.5-flash',
    corsOrigins,
    autoMigrate: process.env.AUTO_MIGRATE !== 'false',
    ...overrides,
  };
}
