import { randomUUID } from 'node:crypto';
import type { AiActionKind, BoardObject } from '@mirro/shared';
import { computeClusterLayout } from '../layout/cluster-layout.js';
import { computeDiagramLayout } from '../layout/diagram-layout.js';
import { computeSummaryLayout } from '../layout/summary-layout.js';
import type { LlmAdapter } from '../providers/llm.js';

export interface WorkerJobPayload {
  jobId: string;
  boardId: string;
  requestedBy: string;
  kind: Exclude<AiActionKind, 'voice'>;
  input: Record<string, unknown>;
}

export interface WorkerEndpoints {
  syncGatewayUrl: string;
  apiInternalUrl: string;
  internalServiceSecret: string;
}

export interface ProgressUpdate {
  status: 'running' | 'completed' | 'failed';
  progressPct: number;
  statusMessage: string;
  result?: Record<string, unknown> | null;
  errorText?: string | null;
}

async function reportProgress(
  endpoints: WorkerEndpoints,
  jobId: string,
  update: ProgressUpdate,
): Promise<void> {
  await fetch(
    `${endpoints.apiInternalUrl}/api/internal/ai/jobs/${encodeURIComponent(jobId)}/progress`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Internal-Secret': endpoints.internalServiceSecret,
      },
      body: JSON.stringify(update),
    },
  );
}

async function fetchWithWakeRetry(url: string, init: RequestInit): Promise<Response> {
  const wakeUrl = (process.env.SYNC_PUBLIC_WAKE_URL ?? '').replace(/\/$/, '');
  const delays = [0, 600, 1200, 2000, 3000, 4000];
  let lastError: unknown;
  let woke = false;

  const wakeSync = async () => {
    if (!wakeUrl || woke) return;
    try {
      const wakeRes = await fetch(`${wakeUrl}/health`, {
        signal: AbortSignal.timeout(12_000),
      });
      if (wakeRes.ok) woke = true;
    } catch {
      // Retry loop will handle transient failures
    }
  };

  for (let i = 0; i < delays.length; i++) {
    if (delays[i] > 0) await new Promise((r) => setTimeout(r, delays[i]));
    try {
      const res = await fetch(url, init);
      if ((res.status === 502 || res.status === 503 || res.status === 504) && i < delays.length - 1) {
        await wakeSync();
        continue;
      }
      return res;
    } catch (err) {
      lastError = err;
      if (i < delays.length - 1) {
        await wakeSync();
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Request failed');
}

async function fetchBoardObjects(
  endpoints: WorkerEndpoints,
  boardId: string,
): Promise<BoardObject[]> {
  const res = await fetchWithWakeRetry(
    `${endpoints.syncGatewayUrl}/internal/boards/${encodeURIComponent(boardId)}/objects`,
    {
      headers: { 'X-Internal-Secret': endpoints.internalServiceSecret },
    },
  );
  if (!res.ok) {
    throw new Error(`Failed to read board objects (${res.status})`);
  }
  const data = (await res.json()) as { objects: BoardObject[] };
  return data.objects;
}

async function applyAiBatch(
  endpoints: WorkerEndpoints,
  boardId: string,
  batch: {
    batchId: string;
    action: 'cluster' | 'diagram' | 'summary';
    label: string;
    actorUserId: string;
    creates?: unknown[];
    updates?: unknown[];
  },
): Promise<{ createdIds: string[]; updatedIds: string[] }> {
  const res = await fetchWithWakeRetry(
    `${endpoints.syncGatewayUrl}/internal/boards/${encodeURIComponent(boardId)}/ai-batch`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Internal-Secret': endpoints.internalServiceSecret,
      },
      body: JSON.stringify(batch),
    },
  );
  if (!res.ok) {
    throw new Error(`Failed to apply AI CRDT batch (${res.status})`);
  }
  return (await res.json()) as { createdIds: string[]; updatedIds: string[] };
}

async function postCritiqueComment(
  endpoints: WorkerEndpoints,
  boardId: string,
  objectId: string,
  body: string,
): Promise<void> {
  const res = await fetch(
    `${endpoints.apiInternalUrl}/api/internal/boards/${encodeURIComponent(boardId)}/comments`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Internal-Secret': endpoints.internalServiceSecret,
      },
      body: JSON.stringify({ objectId, body }),
    },
  );
  if (!res.ok) {
    throw new Error(`Failed to post critique comment (${res.status})`);
  }
}

export async function processAiJob(
  payload: WorkerJobPayload,
  llm: LlmAdapter,
  endpoints: WorkerEndpoints,
): Promise<Record<string, unknown>> {
  const { jobId, boardId, requestedBy, kind, input } = payload;

  try {
    await reportProgress(endpoints, jobId, {
      status: 'running',
      progressPct: 10,
      statusMessage: 'Reading live board state...',
    });

    const objects = await fetchBoardObjects(endpoints, boardId);

    if (kind === 'cluster') {
      const selectedIds = Array.isArray(input.objectIds)
        ? new Set(input.objectIds as string[])
        : null;
      const stickies = objects.filter(
        (o) => o.type === 'sticky' && (!selectedIds || selectedIds.size === 0 || selectedIds.has(o.id)),
      );
      if (stickies.length === 0) {
        const result = { message: 'No sticky notes found to cluster', batchId: null, clusters: 0 };
        await reportProgress(endpoints, jobId, {
          status: 'completed',
          progressPct: 100,
          statusMessage: 'No sticky notes selected',
          result,
        });
        return result;
      }

      await reportProgress(endpoints, jobId, {
        status: 'running',
        progressPct: 35,
        statusMessage: `Grouping ${stickies.length} sticky notes into themes...`,
      });
      const clusterOutput = await llm.clusterStickies(stickies);

      await reportProgress(endpoints, jobId, {
        status: 'running',
        progressPct: 70,
        statusMessage: 'Computing non-overlapping theme layout...',
      });
      const layout = computeClusterLayout(objects, stickies, clusterOutput);

      await reportProgress(endpoints, jobId, {
        status: 'running',
        progressPct: 90,
        statusMessage: 'Applying synced, undoable CRDT edit...',
      });
      const batchId = randomUUID();
      const applied = await applyAiBatch(endpoints, boardId, {
        batchId,
        action: 'cluster',
        label: `Cluster ${stickies.length} stickies into ${layout.creates.length} themes`,
        actorUserId: requestedBy,
        creates: layout.creates,
        updates: layout.updates,
      });

      const result = {
        batchId,
        clusters: layout.creates.length,
        movedStickies: layout.updates.length,
        createdIds: applied.createdIds,
      };
      await reportProgress(endpoints, jobId, {
        status: 'completed',
        progressPct: 100,
        statusMessage: `Clustered ${stickies.length} notes into ${layout.creates.length} theme frames`,
        result,
      });
      return result;
    }

    if (kind === 'diagram') {
      const prompt = typeof input.prompt === 'string' ? input.prompt : 'System architecture';
      const direction = input.direction === 'TB' ? 'TB' : 'LR';

      await reportProgress(endpoints, jobId, {
        status: 'running',
        progressPct: 35,
        statusMessage: 'Designing architecture graph...',
      });
      const diagram = await llm.generateDiagram(prompt);

      await reportProgress(endpoints, jobId, {
        status: 'running',
        progressPct: 70,
        statusMessage: 'Computing Dagre diagram layout...',
      });
      const creates = computeDiagramLayout(objects, diagram, direction);

      await reportProgress(endpoints, jobId, {
        status: 'running',
        progressPct: 90,
        statusMessage: 'Inserting editable shapes & connectors...',
      });
      const batchId = randomUUID();
      const applied = await applyAiBatch(endpoints, boardId, {
        batchId,
        action: 'diagram',
        label: `Diagram: ${diagram.title}`,
        actorUserId: requestedBy,
        creates,
      });

      const result = {
        batchId,
        title: diagram.title,
        nodeCount: diagram.nodes.length,
        edgeCount: diagram.edges.length,
        createdIds: applied.createdIds,
      };
      await reportProgress(endpoints, jobId, {
        status: 'completed',
        progressPct: 100,
        statusMessage: `Created "${diagram.title}" (${diagram.nodes.length} nodes)`,
        result,
      });
      return result;
    }

    if (kind === 'summary') {
      await reportProgress(endpoints, jobId, {
        status: 'running',
        progressPct: 35,
        statusMessage: 'Synthesizing themes and action items...',
      });
      const summary = await llm.summarizeBoard(objects);

      await reportProgress(endpoints, jobId, {
        status: 'running',
        progressPct: 70,
        statusMessage: 'Laying out summary frame on canvas...',
      });
      const creates = computeSummaryLayout(objects, summary);

      await reportProgress(endpoints, jobId, {
        status: 'running',
        progressPct: 90,
        statusMessage: 'Applying synced, undoable CRDT edit...',
      });
      const batchId = randomUUID();
      const applied = await applyAiBatch(endpoints, boardId, {
        batchId,
        action: 'summary',
        label: 'Board Summary & Action Items',
        actorUserId: requestedBy,
        creates,
      });

      const result = {
        batchId,
        ...summary,
        createdIds: applied.createdIds,
      };
      await reportProgress(endpoints, jobId, {
        status: 'completed',
        progressPct: 100,
        statusMessage: `Summary complete (${summary.actionItems.length} action items)`,
        result,
      });
      return result;
    }

    // Bonus B2: System Design Critique -> posts anchored threaded comments
    await reportProgress(endpoints, jobId, {
      status: 'running',
      progressPct: 35,
      statusMessage: 'Analyzing architecture bottlenecks & SPOFs...',
    });
    const critiqueOutput = await llm.critiqueDesign(objects);

    await reportProgress(endpoints, jobId, {
      status: 'running',
      progressPct: 75,
      statusMessage: `Posting ${critiqueOutput.critiques.length} anchored comments...`,
    });

    for (const c of critiqueOutput.critiques) {
      const body = `[${c.severity.toUpperCase()} · ${c.category}] ${c.critique}\nSuggestion: ${c.suggestion}`;
      await postCritiqueComment(endpoints, boardId, c.targetObjectId, body);
    }

    const result = {
      critiques: critiqueOutput.critiques,
      commentCount: critiqueOutput.critiques.length,
    };
    await reportProgress(endpoints, jobId, {
      status: 'completed',
      progressPct: 100,
      statusMessage: `Posted ${critiqueOutput.critiques.length} design critique comment${critiqueOutput.critiques.length === 1 ? '' : 's'}`,
      result,
    });
    return result;
  } catch (err) {
    const errorText = err instanceof Error ? err.message : 'AI job failed';
    await reportProgress(endpoints, jobId, {
      status: 'failed',
      progressPct: 100,
      statusMessage: errorText,
      errorText,
    }).catch(() => {});
    throw err;
  }
}

export function createAiJobProcessor(
  llm: LlmAdapter,
  endpoints: WorkerEndpoints,
) {
  return (payload: WorkerJobPayload) => processAiJob(payload, llm, endpoints);
}
