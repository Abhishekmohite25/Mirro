import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import {
  AiClusterRequestSchema,
  AiDiagramRequestSchema,
  canRead,
  canTriggerAiCritique,
  canTriggerAiEdit,
  STICKY_PALETTE,
  VoiceToStickiesSchema,
} from '@mirro/shared';
import type { SyncGatewayClient } from '../clients/sync-gateway.js';
import type { ApiConfig } from '../config.js';
import type { ApiRepository } from '../db/repository.js';
import type { EventBus } from '../events/bus.js';
import { createAuthHook, requireInternalSecret, resolveBoardRole } from '../middleware/auth.js';
import { createRateLimiter } from '../middleware/rate-limit.js';
import type { AiJobDispatcher } from '../queue/ai-queue.js';

function segmentTranscriptIntoIdeas(transcript: string): string[] {
  const cleaned = transcript
    .replace(/\r?\n/g, '. ')
    .split(/(?:[.;•]|\band then\b|\bnext idea\b|\banother idea\b)/i)
    .map((s) => s.trim().replace(/^[-*\d.)]+\s*/, ''))
    .filter((s) => s.length >= 3);
  if (cleaned.length === 0 && transcript.trim().length > 0) {
    return [transcript.trim()];
  }
  return cleaned.slice(0, 12);
}

export function registerAiRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  repo: ApiRepository,
  syncGateway: SyncGatewayClient,
  eventBus: EventBus,
  dispatcher: AiJobDispatcher,
) {
  const requireAuth = createAuthHook(config);
  const checkInternal = requireInternalSecret(config);
  const aiLimit = createRateLimiter({ windowMs: 60_000, max: 20 });

  async function submitJob(
    boardId: string,
    requestedBy: string,
    kind: 'cluster' | 'diagram' | 'summary' | 'critique',
    input: Record<string, unknown>,
  ) {
    const job = await repo.createAiJob({ boardId, requestedBy, kind, input });
    await dispatcher.enqueue({ jobId: job.id, boardId, requestedBy, kind, input });
    return job;
  }

  app.post('/api/boards/:boardId/ai/cluster', { preHandler: [requireAuth, aiLimit] }, async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const role = await resolveBoardRole(repo, boardId, req.auth!);
    if (!canTriggerAiEdit(role)) return reply.code(403).send({ error: 'Forbidden' });
    const parsed = AiClusterRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid cluster request' });
    const job = await submitJob(boardId, req.auth!.sub, 'cluster', parsed.data);
    return reply.code(202).send({ jobId: job.id, job });
  });

  app.post('/api/boards/:boardId/ai/diagram', { preHandler: [requireAuth, aiLimit] }, async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const role = await resolveBoardRole(repo, boardId, req.auth!);
    if (!canTriggerAiEdit(role)) return reply.code(403).send({ error: 'Forbidden' });
    const parsed = AiDiagramRequestSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Please provide a diagram prompt (3+ chars)' });
    const job = await submitJob(boardId, req.auth!.sub, 'diagram', parsed.data);
    return reply.code(202).send({ jobId: job.id, job });
  });

  app.post('/api/boards/:boardId/ai/summary', { preHandler: [requireAuth, aiLimit] }, async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const role = await resolveBoardRole(repo, boardId, req.auth!);
    if (!canTriggerAiEdit(role)) return reply.code(403).send({ error: 'Forbidden' });
    const job = await submitJob(boardId, req.auth!.sub, 'summary', {});
    return reply.code(202).send({ jobId: job.id, job });
  });

  app.post('/api/boards/:boardId/ai/critique', { preHandler: [requireAuth, aiLimit] }, async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const role = await resolveBoardRole(repo, boardId, req.auth!);
    if (!canTriggerAiCritique(role)) return reply.code(403).send({ error: 'Viewers cannot run critique' });
    const job = await submitJob(boardId, req.auth!.sub, 'critique', {});
    return reply.code(202).send({ jobId: job.id, job });
  });

  app.get('/api/boards/:boardId/ai/jobs', { preHandler: requireAuth }, async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const role = await resolveBoardRole(repo, boardId, req.auth!);
    if (!canRead(role)) return reply.code(403).send({ error: 'Forbidden' });
    return { jobs: await repo.listAiJobsForBoard(boardId) };
  });

  app.get('/api/boards/:boardId/ai/jobs/:jobId', { preHandler: requireAuth }, async (req, reply) => {
    const { boardId, jobId } = req.params as { boardId: string; jobId: string };
    const role = await resolveBoardRole(repo, boardId, req.auth!);
    if (!canRead(role)) return reply.code(403).send({ error: 'Forbidden' });
    const job = await repo.getAiJob(jobId);
    if (!job || job.boardId !== boardId) return reply.code(404).send({ error: 'AI job not found' });
    return { job };
  });

  // SSE Progress stream for async AI jobs
  app.get('/api/boards/:boardId/ai/jobs/:jobId/stream', { preHandler: requireAuth }, async (req, reply) => {
    const { boardId, jobId } = req.params as { boardId: string; jobId: string };
    const role = await resolveBoardRole(repo, boardId, req.auth!);
    if (!canRead(role)) return reply.code(403).send({ error: 'Forbidden' });
    const job = await repo.getAiJob(jobId);
    if (!job || job.boardId !== boardId) return reply.code(404).send({ error: 'AI job not found' });

    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });

    reply.raw.write(`event: progress\ndata: ${JSON.stringify(job)}\n\n`);
    if (job.status === 'completed' || job.status === 'failed') {
      reply.raw.end();
      return;
    }

    const unsub = eventBus.subscribe(`ai:job:${jobId}:progress`, (payload) => {
      reply.raw.write(`event: progress\ndata: ${JSON.stringify(payload)}\n\n`);
      if (payload.status === 'completed' || payload.status === 'failed') {
        unsub();
        reply.raw.end();
      }
    });

    req.raw.on('close', () => {
      unsub();
    });
  });

  // Persistent universal AI undo endpoint (works for late joiners too!)
  app.post('/api/boards/:boardId/ai/undo/:batchId', { preHandler: requireAuth }, async (req, reply) => {
    const { boardId, batchId } = req.params as { boardId: string; batchId: string };
    const role = await resolveBoardRole(repo, boardId, req.auth!);
    if (!canTriggerAiEdit(role)) return reply.code(403).send({ error: 'Forbidden' });
    const { status, data } = await syncGateway.undoAiBatch(boardId, batchId);
    return reply.code(status).send(data);
  });

  // Bonus B3: Voice to sticky notes (live transcript or audio upload fallback)
  app.post('/api/boards/:boardId/voice', { preHandler: requireAuth }, async (req, reply) => {
    const { boardId } = req.params as { boardId: string };
    const role = await resolveBoardRole(repo, boardId, req.auth!);
    if (!canTriggerAiEdit(role)) return reply.code(403).send({ error: 'Forbidden' });
    const parsed = VoiceToStickiesSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid voice payload' });

    let transcript = parsed.data.transcript?.trim() ?? '';

    if (!transcript && parsed.data.audioBase64 && config.googleApiKey) {
      // Gemini REST audio transcription fallback
      try {
        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${config.aiModel}:generateContent?key=${config.googleApiKey}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [
                {
                  parts: [
                    { text: 'Transcribe this audio and separate distinct ideas with periods.' },
                    {
                      inline_data: {
                        mime_type: parsed.data.mimeType ?? 'audio/webm',
                        data: parsed.data.audioBase64,
                      },
                    },
                  ],
                },
              ],
            }),
          },
        );
        const json = (await res.json()) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        };
        transcript = json.candidates?.[0]?.content?.parts?.[0]?.text?.trim() ?? '';
      } catch {
        // handled below
      }
    }

    if (!transcript) {
      return reply.code(400).send({
        error: 'Provide a live speech transcript (or configure GOOGLE_GENERATIVE_AI_API_KEY for audio transcription).',
      });
    }

    const ideas = segmentTranscriptIntoIdeas(transcript);
    const { objects } = await syncGateway.listObjects(boardId);
    const maxY = objects.length > 0 ? Math.max(...objects.map((o) => o.y + o.h)) + 60 : 80;
    const minX = 80;

    const batchId = randomUUID();
    const creates = ideas.map((idea, idx) => ({
      type: 'sticky' as const,
      x: minX + (idx % 4) * 230,
      y: maxY + Math.floor(idx / 4) * 180,
      w: 200,
      h: 150,
      text: idea,
      color: STICKY_PALETTE[idx % STICKY_PALETTE.length],
    }));

    const { data } = await syncGateway.applyAiBatch(boardId, {
      batchId,
      action: 'voice',
      label: `Voice: ${ideas.length} sticky note${ideas.length === 1 ? '' : 's'}`,
      actorUserId: req.auth!.sub,
      creates,
    });

    return reply.code(201).send({
      batchId,
      ideas,
      createdIds: data.createdIds,
    });
  });

  // Internal progress hook called by services/ai-worker
  app.post(
    '/api/internal/ai/jobs/:jobId/progress',
    { preHandler: checkInternal },
    async (req, reply) => {
      const { jobId } = req.params as { jobId: string };
      const body = req.body as {
        status?: 'queued' | 'running' | 'completed' | 'failed';
        progressPct?: number;
        statusMessage?: string;
        result?: Record<string, unknown> | null;
        errorText?: string | null;
      };
      const updated = await repo.updateAiJob(jobId, {
        status: body.status,
        progressPct: body.progressPct,
        statusMessage: body.statusMessage,
        result: body.result,
        errorText: body.errorText,
        completedAt:
          body.status === 'completed' || body.status === 'failed'
            ? new Date().toISOString()
            : undefined,
      });
      if (!updated) return reply.code(404).send({ error: 'Job not found' });
      await eventBus.publish(`ai:job:${jobId}:progress`, updated as unknown as Record<string, unknown>);
      return { job: updated };
    },
  );
}
