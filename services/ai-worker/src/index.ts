import { Worker } from 'bullmq';
import { createLlmAdapter, type LlmConfig } from './providers/llm.js';
import {
  createAiJobProcessor,
  processAiJob,
  type WorkerEndpoints,
  type WorkerJobPayload,
} from './workflows/processor.js';

export * from './providers/llm.js';
export * from './layout/cluster-layout.js';
export * from './layout/diagram-layout.js';
export * from './layout/summary-layout.js';
export * from './workflows/processor.js';

export function startAiWorker() {
  const redisUrl = process.env.REDIS_URL ?? 'redis://localhost:6379';
  const parsed = new URL(redisUrl);

  const llmConfig: LlmConfig = {
    provider: process.env.AI_PROVIDER ?? 'gemini',
    model: process.env.AI_MODEL ?? 'gemini-2.5-flash',
    googleApiKey: process.env.GOOGLE_GENERATIVE_AI_API_KEY,
    openaiApiKey: process.env.OPENAI_API_KEY,
    anthropicApiKey: process.env.ANTHROPIC_API_KEY,
    groqApiKey: process.env.GROQ_API_KEY,
  };

  const endpoints: WorkerEndpoints = {
    syncGatewayUrl: process.env.SYNC_GATEWAY_URL ?? 'http://localhost:4001',
    apiInternalUrl: process.env.API_INTERNAL_URL ?? 'http://localhost:4000',
    internalServiceSecret: process.env.INTERNAL_SERVICE_SECRET ?? 'mirro-dev-internal-secret',
  };

  const llm = createLlmAdapter(llmConfig);
  const runJob = createAiJobProcessor(llm, endpoints);

  const worker = new Worker<WorkerJobPayload>(
    'ai-facilitator',
    async (job) => runJob(job.data),
    {
      connection: {
        host: parsed.hostname,
        port: Number(parsed.port || 6379),
        username: parsed.username ? decodeURIComponent(parsed.username) : undefined,
        password: parsed.password ? decodeURIComponent(parsed.password) : undefined,
        tls: parsed.protocol === 'rediss:' ? {} : undefined,
        maxRetriesPerRequest: null,
        enableReadyCheck: false,
      },
      concurrency: 4,
    },
  );

  worker.on('completed', (job) => {
    console.log(`[mirro-ai-worker] completed job ${job.id} (${job.name})`);
  });
  worker.on('failed', (job, err) => {
    console.error(`[mirro-ai-worker] failed job ${job?.id} (${job?.name}):`, err.message);
  });

  const shutdown = async (signal: string) => {
    console.log(`[mirro-ai-worker] received ${signal}, closing worker gracefully...`);
    await worker.close();
    process.exit(0);
  };
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
  process.once('SIGINT', () => void shutdown('SIGINT'));

  console.log(`[mirro-ai-worker] listening on queue "ai-facilitator" (provider=${llmConfig.provider})`);
  return { worker, processAiJob };
}

if (
  import.meta.url === `file://${process.argv[1]?.replace(/\\/g, '/')}` ||
  process.argv[1]?.endsWith('services/ai-worker/dist/index.js') ||
  process.argv[1]?.endsWith('services\\ai-worker\\dist\\index.js')
) {
  startAiWorker();
}
