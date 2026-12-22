import { createApiServer, InMemoryApiRepository, LocalAiDispatcher } from '@mirro/api';
import {
  createSyncServer,
  InMemoryPubSubHub,
  InMemorySyncPubSub,
  InMemorySyncStorage,
} from '@mirro/sync';
import { createAiJobProcessor, createLlmAdapter } from '@mirro/ai-worker';

const JWT_SECRET = process.env.JWT_SECRET ?? 'mirro-dev-jwt-secret-change-in-production';
const INTERNAL_SECRET = process.env.INTERNAL_SERVICE_SECRET ?? 'mirro-dev-internal-secret';

async function main() {
  const hub = new InMemoryPubSubHub();
  const repo = new InMemoryApiRepository();
  const syncStorage = new InMemorySyncStorage({
    roleResolver: async (boardId, userId, shareBoardId, shareRole) => {
      if (shareBoardId === boardId && shareRole) return shareRole;
      return repo.getBoardMemberRole(boardId, userId);
    },
  });

  const sync1 = await createSyncServer({
    config: {
      port: 4001,
      instanceId: '00000000-0000-4000-8000-000000000001',
      jwtSecret: JWT_SECRET,
      internalServiceSecret: INTERNAL_SECRET,
    },
    storage: syncStorage,
    pubsub: new InMemorySyncPubSub('00000000-0000-4000-8000-000000000001', hub),
  });

  const sync2 = await createSyncServer({
    config: {
      port: 4002,
      instanceId: '00000000-0000-4000-8000-000000000002',
      jwtSecret: JWT_SECRET,
      internalServiceSecret: INTERNAL_SECRET,
    },
    storage: syncStorage,
    pubsub: new InMemorySyncPubSub('00000000-0000-4000-8000-000000000002', hub),
  });

  const dispatcher = new LocalAiDispatcher();
  const api = await createApiServer({
    config: {
      port: 4000,
      jwtSecret: JWT_SECRET,
      internalServiceSecret: INTERNAL_SECRET,
      syncGatewayUrl: sync1.url,
      enableEvalHooks: true,
      googleApiKey: process.env.GOOGLE_GENERATIVE_AI_API_KEY ?? '',
    },
    repo,
    dispatcher,
  });

  const llm = createLlmAdapter({
    provider: process.env.AI_PROVIDER ?? 'gemini',
    model: process.env.AI_MODEL ?? 'gemini-2.5-flash',
    googleApiKey: process.env.GOOGLE_GENERATIVE_AI_API_KEY,
    openaiApiKey: process.env.OPENAI_API_KEY,
    anthropicApiKey: process.env.ANTHROPIC_API_KEY,
    groqApiKey: process.env.GROQ_API_KEY,
  });

  dispatcher.setHandler(
    createAiJobProcessor(llm, {
      syncGatewayUrl: sync1.url,
      apiInternalUrl: api.url,
      internalServiceSecret: INTERNAL_SECRET,
    }),
  );

  console.log('====================================================');
  console.log('Mirro Local Backend Ready (no Docker required!)');
  console.log(`  API (eval hooks ON): ${api.url}`);
  console.log(`  Sync-1 (gateway):    ${sync1.url}`);
  console.log(`  Sync-2 (peer):       ${sync2.url}`);
  console.log('  AI Facilitator:      wired (provider=' + (process.env.AI_PROVIDER ?? 'gemini/fallback') + ')');
  console.log('====================================================');

  const shutdown = async () => {
    await api.close();
    await sync2.close();
    await sync1.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
