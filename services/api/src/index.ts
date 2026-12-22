import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import { SyncGatewayClient } from './clients/sync-gateway.js';
import { loadApiConfig, type ApiConfig } from './config.js';
import { InMemoryApiRepository } from './db/memory-repository.js';
import { PostgresApiRepository } from './db/postgres-repository.js';
import type { ApiRepository } from './db/repository.js';
import { InMemoryEventBus, RedisEventBus, type EventBus } from './events/bus.js';
import { BullMqAiDispatcher, LocalAiDispatcher, type AiJobDispatcher } from './queue/ai-queue.js';
import { registerAiRoutes } from './routes/ai.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerCommentAndNotificationRoutes } from './routes/comments.js';
import { registerEvalRoutes } from './routes/eval.js';
import { registerObjectRoutes } from './routes/objects.js';
import { registerVersionRoutes } from './routes/versions.js';
import { registerWorkspaceAndBoardRoutes } from './routes/workspaces.js';

export interface RunningApiServer {
  app: FastifyInstance;
  repo: ApiRepository;
  syncGateway: SyncGatewayClient;
  eventBus: EventBus;
  dispatcher: AiJobDispatcher;
  config: ApiConfig;
  url: string;
  close(): Promise<void>;
}

export async function createApiServer(options: {
  config?: Partial<ApiConfig>;
  repo?: ApiRepository;
  eventBus?: EventBus;
  dispatcher?: AiJobDispatcher;
  listen?: boolean;
} = {}): Promise<RunningApiServer> {
  const config = loadApiConfig(options.config);

  const repo: ApiRepository =
    options.repo ??
    (config.storageMode === 'postgres' && config.databaseUrl
      ? new PostgresApiRepository(config.databaseUrl)
      : new InMemoryApiRepository());

  if (config.autoMigrate) {
    await repo.runMigrations();
  }

  const eventBus: EventBus =
    options.eventBus ??
    (config.redisUrl ? new RedisEventBus(config.redisUrl) : new InMemoryEventBus());

  const dispatcher: AiJobDispatcher =
    options.dispatcher ??
    (config.redisUrl ? new BullMqAiDispatcher(config.redisUrl) : new LocalAiDispatcher());

  const syncGateway = new SyncGatewayClient(
    config.syncGatewayUrl,
    config.internalServiceSecret,
    config.syncPublicWakeUrl,
  );

  const app = Fastify({ logger: false, bodyLimit: 15 * 1024 * 1024 });
  await app.register(cors, {
    origin: (origin, cb) => {
      // Allow server-to-server requests (curl, eval hooks, health checks) with no Origin header
      if (!origin) return cb(null, true);
      if (config.corsOrigins.length === 0 || config.corsOrigins.includes('*')) {
        return cb(null, true);
      }
      const allowed = config.corsOrigins.some((pattern) => {
        if (pattern === origin) return true;
        if (pattern.startsWith('*.')) {
          try {
            const host = new URL(origin).hostname;
            const suffix = pattern.slice(1); // e.g. ".vercel.app"
            return host.endsWith(suffix);
          } catch {
            return false;
          }
        }
        return false;
      });
      if (allowed) return cb(null, true);
      return cb(new Error('Origin not allowed by CORS'), false);
    },
    credentials: true,
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Internal-Secret'],
  });

  app.get('/api/health', async () => ({
    ok: true,
    service: 'mirro-api',
    evalHooksEnabled: config.enableEvalHooks,
  }));

  app.get('/api/ready', async (_req, reply) => {
    const dbOk = await repo.ping();
    if (!dbOk) {
      return reply.code(503).send({ ok: false, service: 'mirro-api', database: false });
    }
    return { ok: true, service: 'mirro-api', database: true };
  });

  registerAuthRoutes(app, config, repo);
  registerWorkspaceAndBoardRoutes(app, config, repo, syncGateway, eventBus);
  registerObjectRoutes(app, config, repo, syncGateway);
  registerEvalRoutes(app, config, repo);
  registerVersionRoutes(app, config, repo, syncGateway);
  registerCommentAndNotificationRoutes(app, config, repo, eventBus);
  registerAiRoutes(app, config, repo, syncGateway, eventBus, dispatcher);

  let url = '';
  if (options.listen !== false) {
    url = await app.listen({ port: config.port, host: process.env.HOST ?? '0.0.0.0' });
  }

  return {
    app,
    repo,
    syncGateway,
    eventBus,
    dispatcher,
    config,
    url,
    async close() {
      await app.close();
      await dispatcher.close();
      await eventBus.close();
      await repo.close();
    },
  };
}

export * from './config.js';
export * from './db/repository.js';
export * from './db/memory-repository.js';
export * from './db/postgres-repository.js';
export * from './clients/sync-gateway.js';
export * from './events/bus.js';
export * from './queue/ai-queue.js';
export * from './auth/jwt.js';

if (
  import.meta.url === `file://${process.argv[1]?.replace(/\\/g, '/')}` ||
  process.argv[1]?.endsWith('services/api/dist/index.js') ||
  process.argv[1]?.endsWith('services\\api\\dist\\index.js')
) {
  createApiServer().then(async (srv) => {
    console.log(`[mirro-api] listening on ${srv.url} (evalHooks=${srv.config.enableEvalHooks})`);
    let embeddedWorker: { close(): Promise<void> } | null = null;
    if (process.env.ENABLE_EMBEDDED_AI_WORKER === 'true' && srv.config.redisUrl) {
      process.env.API_INTERNAL_URL ??= `http://127.0.0.1:${srv.config.port}`;
      process.env.SYNC_GATEWAY_URL ??= srv.config.syncGatewayUrl;
      process.env.INTERNAL_SERVICE_SECRET ??= srv.config.internalServiceSecret;
      const { startAiWorker } = await import('@mirro/ai-worker');
      embeddedWorker = startAiWorker().worker;
      console.log('[mirro-api] embedded BullMQ AI worker started');
    }
    const shutdown = async (signal: string) => {
      console.log(`[mirro-api] received ${signal}, shutting down gracefully...`);
      if (embeddedWorker) await embeddedWorker.close();
      await srv.close();
      process.exit(0);
    };
    process.once('SIGTERM', () => void shutdown('SIGTERM'));
    process.once('SIGINT', () => void shutdown('SIGINT'));
  }).catch((err) => {
    console.error('[mirro-api] failed to start:', err);
    process.exit(1);
  });
}
