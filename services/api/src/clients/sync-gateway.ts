import type { AiBatchMutation, BoardObject, SnapshotMetaDto, TemplateId } from '@mirro/shared';

export class SyncGatewayClient {
  constructor(
    private baseUrl: string,
    private internalSecret: string,
    private publicWakeUrl = '',
  ) {}

  private async request<T>(path: string, init: RequestInit = {}): Promise<{ status: number; data: T }> {
    const delays = [0, 600, 1200, 2000, 3000, 4000];
    let lastError: unknown;
    let woke = false;

    const wakeSync = async () => {
      if (!this.publicWakeUrl || woke) return;
      try {
        const wakeRes = await fetch(`${this.publicWakeUrl.replace(/\/$/, '')}/health`, {
          signal: AbortSignal.timeout(12_000),
        });
        if (wakeRes.ok) woke = true;
      } catch {
        // Retry loop will handle transient failures
      }
    };

    for (let attempt = 0; attempt < delays.length; attempt++) {
      if (delays[attempt] > 0) {
        await new Promise((r) => setTimeout(r, delays[attempt]));
      }
      try {
        const res = await fetch(`${this.baseUrl}${path}`, {
          ...init,
          headers: {
            'Content-Type': 'application/json',
            'X-Internal-Secret': this.internalSecret,
            ...(init.headers ?? {}),
          },
        });
        if ((res.status === 502 || res.status === 503 || res.status === 504) && attempt < delays.length - 1) {
          await wakeSync();
          continue;
        }
        const data = (await res.json()) as T;
        return { status: res.status, data };
      } catch (err) {
        lastError = err;
        // On transient failure, wake sleeping Fly trial sync machine via public /health
        if (attempt < delays.length - 1) {
          await wakeSync();
        }
      }
    }

    throw lastError instanceof Error ? lastError : new Error('Sync gateway unreachable');
  }

  async listObjects(boardId: string): Promise<{ objects: BoardObject[] }> {
    const { data } = await this.request<{ objects: BoardObject[] }>(
      `/internal/boards/${encodeURIComponent(boardId)}/objects`,
    );
    return data;
  }

  async createObject(boardId: string, body: Record<string, unknown>, createdBy: string) {
    return this.request<{ id: string; object: BoardObject; error?: string }>(
      `/internal/boards/${encodeURIComponent(boardId)}/objects`,
      {
        method: 'POST',
        body: JSON.stringify({ ...body, createdBy }),
      },
    );
  }

  async patchObject(boardId: string, objectId: string, body: Record<string, unknown>) {
    return this.request<{ object?: BoardObject; error?: string }>(
      `/internal/boards/${encodeURIComponent(boardId)}/objects/${encodeURIComponent(objectId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(body),
      },
    );
  }

  async deleteObject(boardId: string, objectId: string) {
    return this.request<{ deleted?: boolean; error?: string }>(
      `/internal/boards/${encodeURIComponent(boardId)}/objects/${encodeURIComponent(objectId)}`,
      { method: 'DELETE' },
    );
  }

  async applyAiBatch(boardId: string, batch: AiBatchMutation) {
    return this.request<{ batchId: string; createdIds: string[]; updatedIds: string[]; objects: BoardObject[] }>(
      `/internal/boards/${encodeURIComponent(boardId)}/ai-batch`,
      {
        method: 'POST',
        body: JSON.stringify(batch),
      },
    );
  }

  async undoAiBatch(boardId: string, batchId: string) {
    return this.request<{ undone: boolean; batchId: string }>(
      `/internal/boards/${encodeURIComponent(boardId)}/ai-undo/${encodeURIComponent(batchId)}`,
      { method: 'POST', body: '{}' },
    );
  }

  async applyTemplate(boardId: string, templateId: TemplateId, createdBy: string) {
    return this.request<{ createdCount: number; objects: BoardObject[] }>(
      `/internal/boards/${encodeURIComponent(boardId)}/template`,
      {
        method: 'POST',
        body: JSON.stringify({ templateId, createdBy }),
      },
    );
  }

  async listVersions(boardId: string): Promise<{ versions: SnapshotMetaDto[] }> {
    const { data } = await this.request<{ versions: SnapshotMetaDto[] }>(
      `/internal/boards/${encodeURIComponent(boardId)}/versions`,
    );
    return data;
  }

  async createCheckpoint(boardId: string, label: string, createdBy: string) {
    return this.request<{ snapshot: SnapshotMetaDto }>(
      `/internal/boards/${encodeURIComponent(boardId)}/checkpoints`,
      {
        method: 'POST',
        body: JSON.stringify({ label, createdBy }),
      },
    );
  }

  async restoreVersion(boardId: string, versionId: string, createdBy: string) {
    return this.request<{
      restoredVersionId?: string;
      preRestoreSnapshotId?: string;
      diff?: { inserted: number; updated: number; deleted: number };
      error?: string;
    }>(
      `/internal/boards/${encodeURIComponent(boardId)}/versions/${encodeURIComponent(versionId)}/restore`,
      {
        method: 'POST',
        body: JSON.stringify({ createdBy }),
      },
    );
  }
}
