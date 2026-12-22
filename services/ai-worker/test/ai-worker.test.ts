import { afterEach, describe, expect, it } from 'vitest';
import type { BoardObject } from '@mirro/shared';
import { createApiServer, InMemoryApiRepository, LocalAiDispatcher } from '../../api/dist/index.js';
import { createSyncServer, InMemorySyncStorage } from '@mirro/sync';
import {
  computeClusterLayout,
  computeDiagramLayout,
  createAiJobProcessor,
  createLlmAdapter,
} from '../src/index.js';

const JWT_SECRET = 'test-ai-jwt';
const INTERNAL_SECRET = 'test-ai-internal';

function boxesOverlap(
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number },
): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

describe('services/ai-worker', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length) await cleanups.pop()!();
  });

  it('produces zero-overlap cluster and diagram layouts with valid connector anchors', async () => {
    const llm = createLlmAdapter({ provider: 'mock', model: 'mock' });

    const stickies: BoardObject[] = [
      { id: 's1', type: 'sticky', x: 0, y: 0, w: 200, h: 150, text: 'API latency is slow', color: '#fef08a', stroke: '#eab308', zIndex: 1, fromId: null, toId: null, fromAnchor: null, toAnchor: null, parentFrameId: null, rotation: 0, meta: '{}', createdBy: 'u1', updatedAt: 0 },
      { id: 's2', type: 'sticky', x: 20, y: 20, w: 200, h: 150, text: 'Add Redis cache for DB queries', color: '#fef08a', stroke: '#eab308', zIndex: 2, fromId: null, toId: null, fromAnchor: null, toAnchor: null, parentFrameId: null, rotation: 0, meta: '{}', createdBy: 'u1', updatedAt: 0 },
      { id: 's3', type: 'sticky', x: 40, y: 40, w: 200, h: 150, text: 'Fix dark mode button UI', color: '#fef08a', stroke: '#eab308', zIndex: 3, fromId: null, toId: null, fromAnchor: null, toAnchor: null, parentFrameId: null, rotation: 0, meta: '{}', createdBy: 'u1', updatedAt: 0 },
      { id: 's4', type: 'sticky', x: 60, y: 60, w: 200, h: 150, text: 'Standup meeting takes too long', color: '#fef08a', stroke: '#eab308', zIndex: 4, fromId: null, toId: null, fromAnchor: null, toAnchor: null, parentFrameId: null, rotation: 0, meta: '{}', createdBy: 'u1', updatedAt: 0 },
    ];

    const clusterOut = await llm.clusterStickies(stickies);
    const clusterLayout = computeClusterLayout(stickies, stickies, clusterOut);
    // Frames must not overlap each other
    const frames = clusterLayout.creates as Array<{ x: number; y: number; w: number; h: number }>;
    for (let i = 0; i < frames.length; i++) {
      for (let j = i + 1; j < frames.length; j++) {
        expect(boxesOverlap(frames[i], frames[j])).toBe(false);
      }
    }
    // Moved stickies must not overlap each other
    const movedBoxes = clusterLayout.updates.map((u) => ({
      x: u.patch.x!,
      y: u.patch.y!,
      w: u.patch.w!,
      h: u.patch.h!,
    }));
    for (let i = 0; i < movedBoxes.length; i++) {
      for (let j = i + 1; j < movedBoxes.length; j++) {
        expect(boxesOverlap(movedBoxes[i], movedBoxes[j])).toBe(false);
      }
    }

    // Diagram layout: shapes must not overlap and every connector must point to real IDs
    const diagOut = await llm.generateDiagram('draw the architecture of a URL shortener');
    const diagItems = computeDiagramLayout(stickies, diagOut, 'LR');
    const shapes = diagItems.filter((i) => i.type === 'rect' || i.type === 'ellipse') as Array<{
      id: string;
      x: number;
      y: number;
      w: number;
      h: number;
    }>;
    const shapeIds = new Set(shapes.map((s) => s.id));
    for (let i = 0; i < shapes.length; i++) {
      for (let j = i + 1; j < shapes.length; j++) {
        expect(boxesOverlap(shapes[i], shapes[j])).toBe(false);
      }
    }
    const connectors = diagItems.filter((i) => i.type === 'connector');
    expect(connectors.length).toBeGreaterThan(0);
    for (const c of connectors) {
      expect(shapeIds.has(c.fromId!)).toBe(true);
      expect(shapeIds.has(c.toId!)).toBe(true);
    }
  });

  it('runs cluster, diagram, summary, and critique jobs end-to-end with undoable CRDT batches', async () => {
    const repo = new InMemoryApiRepository();
    const syncStorage = new InMemorySyncStorage({
      roleResolver: async (boardId, userId) => repo.getBoardMemberRole(boardId, userId),
    });
    const sync = await createSyncServer({
      config: { port: 0, jwtSecret: JWT_SECRET, internalServiceSecret: INTERNAL_SECRET },
      storage: syncStorage,
    });
    const dispatcher = new LocalAiDispatcher();
    const api = await createApiServer({
      config: {
        port: 0,
        jwtSecret: JWT_SECRET,
        internalServiceSecret: INTERNAL_SECRET,
        syncGatewayUrl: sync.url,
        enableEvalHooks: true,
      },
      repo,
      dispatcher,
    });
    const llm = createLlmAdapter({ provider: 'mock', model: 'mock' });
    dispatcher.setHandler(
      createAiJobProcessor(llm, {
        syncGatewayUrl: sync.url,
        apiInternalUrl: api.url,
        internalServiceSecret: INTERNAL_SECRET,
      }),
    );
    cleanups.push(() => api.close(), () => sync.close());

    const evalRes = await api.app.inject({ method: 'POST', url: '/api/eval/session' });
    const { board_id, editor_token } = evalRes.json() as { board_id: string; editor_token: string };

    // Seed sticky notes
    for (const text of ['DB queries are slow', 'Add Redis cache', 'Canvas UX needs polish']) {
      await api.app.inject({
        method: 'POST',
        url: `/api/boards/${board_id}/objects`,
        headers: { Authorization: `Bearer ${editor_token}` },
        payload: { type: 'sticky', x: 50, y: 50, w: 200, h: 140, text },
      });
    }

    async function waitForJob(jobId: string) {
      const start = Date.now();
      while (Date.now() - start < 5000) {
        const res = await api.app.inject({
          method: 'GET',
          url: `/api/boards/${board_id}/ai/jobs/${jobId}`,
          headers: { Authorization: `Bearer ${editor_token}` },
        });
        const { job } = res.json() as { job: { status: string; result?: { batchId?: string; commentCount?: number } } };
        if (job.status === 'completed' || job.status === 'failed') return job;
        await new Promise((r) => setTimeout(r, 25));
      }
      throw new Error('job timeout');
    }

    // 1. Cluster
    const clRes = await api.app.inject({
      method: 'POST',
      url: `/api/boards/${board_id}/ai/cluster`,
      headers: { Authorization: `Bearer ${editor_token}` },
      payload: {},
    });
    expect(clRes.statusCode).toBe(202);
    const clJob = await waitForJob((clRes.json() as { jobId: string }).jobId);
    expect(clJob.status).toBe('completed');
    expect(clJob.result?.batchId).toBeTruthy();

    // 2. Diagram
    const dgRes = await api.app.inject({
      method: 'POST',
      url: `/api/boards/${board_id}/ai/diagram`,
      headers: { Authorization: `Bearer ${editor_token}` },
      payload: { prompt: 'draw the architecture of a URL shortener' },
    });
    expect(dgRes.statusCode).toBe(202);
    const dgJob = await waitForJob((dgRes.json() as { jobId: string }).jobId);
    expect(dgJob.status).toBe('completed');
    const beforeUndo = (await sync.roomManager.getOrCreateRoom(board_id)).doc;
    const countWithDiagram = (await api.syncGateway.listObjects(board_id)).objects.length;
    expect(beforeUndo).toBeTruthy();

    // Late-joiner persistent undo of diagram batch
    const undoRes = await api.app.inject({
      method: 'POST',
      url: `/api/boards/${board_id}/ai/undo/${dgJob.result!.batchId}`,
      headers: { Authorization: `Bearer ${editor_token}` },
    });
    expect(undoRes.statusCode).toBe(200);
    const countAfterUndo = (await api.syncGateway.listObjects(board_id)).objects.length;
    expect(countAfterUndo).toBeLessThan(countWithDiagram);

    // 3. Summary
    const smRes = await api.app.inject({
      method: 'POST',
      url: `/api/boards/${board_id}/ai/summary`,
      headers: { Authorization: `Bearer ${editor_token}` },
    });
    const smJob = await waitForJob((smRes.json() as { jobId: string }).jobId);
    expect(smJob.status).toBe('completed');

    // 4. Critique (Bonus B2) -> anchored comments created by Mirro AI
    const crRes = await api.app.inject({
      method: 'POST',
      url: `/api/boards/${board_id}/ai/critique`,
      headers: { Authorization: `Bearer ${editor_token}` },
    });
    const crJob = await waitForJob((crRes.json() as { jobId: string }).jobId);
    expect(crJob.status).toBe('completed');
    expect((crJob.result?.commentCount ?? 0)).toBeGreaterThan(0);

    const commentsRes = await api.app.inject({
      method: 'GET',
      url: `/api/boards/${board_id}/comments`,
      headers: { Authorization: `Bearer ${editor_token}` },
    });
    const { comments } = commentsRes.json() as { comments: Array<{ authorName: string }> };
    expect(comments.length).toBeGreaterThan(0);
    expect(comments[0].authorName).toBe('Mirro AI');
  });
});
