import type {
  AiJobDto,
  BoardDto,
  BoardMemberDto,
  CommentDto,
  NotificationDto,
  Role,
  ShareLinkDto,
  SnapshotMetaDto,
  TemplateId,
  UserDto,
  WorkspaceDto,
} from '@mirro/shared';

const TOKEN_KEY = 'mirro_token';
const USER_KEY = 'mirro_user';

export function getApiBase(): string {
  if (typeof process !== 'undefined' && process.env.NEXT_PUBLIC_API_URL) {
    return process.env.NEXT_PUBLIC_API_URL.replace(/\/$/, '');
  }
  if (typeof window !== 'undefined') {
    // When running behind Nginx proxy (:80), use same origin. In local dev (:3000), hit :4000.
    if (window.location.port === '3000') {
      return `${window.location.protocol}//${window.location.hostname}:4000`;
    }
    return window.location.origin;
  }
  return 'http://localhost:4000';
}

export function getWsBase(): string {
  if (typeof process !== 'undefined' && process.env.NEXT_PUBLIC_WS_URL) {
    return process.env.NEXT_PUBLIC_WS_URL.replace(/\/$/, '');
  }
  if (typeof window !== 'undefined') {
    const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    if (window.location.port === '3000') {
      return `${wsProto}//${window.location.hostname}:4001`;
    }
    return `${wsProto}//${window.location.host}`;
  }
  return 'ws://localhost:4001';
}

export function getStoredToken(): string | null {
  if (typeof window === 'undefined') return null;
  return window.localStorage.getItem(TOKEN_KEY);
}

export function getStoredUser(): UserDto | null {
  if (typeof window === 'undefined') return null;
  const raw = window.localStorage.getItem(USER_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as UserDto;
  } catch {
    return null;
  }
}

export function setSession(token: string, user: UserDto): void {
  if (typeof window === 'undefined') return;
  window.localStorage.setItem(TOKEN_KEY, token);
  window.localStorage.setItem(USER_KEY, JSON.stringify(user));
}

export function clearSession(): void {
  if (typeof window === 'undefined') return;
  window.localStorage.removeItem(TOKEN_KEY);
  window.localStorage.removeItem(USER_KEY);
}

async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = getStoredToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((init.headers as Record<string, string>) ?? {}),
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const res = await fetch(`${getApiBase()}${path}`, { ...init, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error ?? `Request failed (${res.status})`);
  }
  return data as T;
}

export const api = {
  register(email: string, name: string, password: string) {
    return apiFetch<{ user: UserDto; token: string }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ email, name, password }),
    });
  },
  login(email: string, password: string) {
    return apiFetch<{ user: UserDto; token: string }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
  },
  me() {
    return apiFetch<{ user: UserDto }>('/api/auth/me');
  },

  listWorkspaces() {
    return apiFetch<{ workspaces: WorkspaceDto[] }>('/api/workspaces');
  },
  createWorkspace(name: string) {
    return apiFetch<{ workspace: WorkspaceDto }>('/api/workspaces', {
      method: 'POST',
      body: JSON.stringify({ name }),
    });
  },
  listBoards(workspaceId: string) {
    return apiFetch<{ boards: BoardDto[] }>(`/api/workspaces/${workspaceId}/boards`);
  },
  createBoard(workspaceId: string, title: string, template?: TemplateId) {
    return apiFetch<{ board: BoardDto }>(`/api/workspaces/${workspaceId}/boards`, {
      method: 'POST',
      body: JSON.stringify({ title, template }),
    });
  },
  getBoard(boardId: string) {
    return apiFetch<{ board: BoardDto }>(`/api/boards/${boardId}`);
  },
  updateBoardTitle(boardId: string, title: string) {
    return apiFetch<{ board: BoardDto }>(`/api/boards/${boardId}`, {
      method: 'PATCH',
      body: JSON.stringify({ title }),
    });
  },
  deleteBoard(boardId: string) {
    return apiFetch<{ deleted: boolean }>(`/api/boards/${boardId}`, { method: 'DELETE' });
  },
  applyTemplate(boardId: string, templateId: TemplateId) {
    return apiFetch<{ createdCount: number }>(`/api/boards/${boardId}/template`, {
      method: 'POST',
      body: JSON.stringify({ templateId }),
    });
  },

  listMembers(boardId: string) {
    return apiFetch<{ members: BoardMemberDto[] }>(`/api/boards/${boardId}/members`);
  },
  addMember(boardId: string, email: string, role: Role) {
    return apiFetch<{ members: BoardMemberDto[] }>(`/api/boards/${boardId}/members`, {
      method: 'POST',
      body: JSON.stringify({ email, role }),
    });
  },
  updateMemberRole(boardId: string, userId: string, role: Role) {
    return apiFetch<{ members: BoardMemberDto[] }>(`/api/boards/${boardId}/members/${userId}`, {
      method: 'PATCH',
      body: JSON.stringify({ role }),
    });
  },
  removeMember(boardId: string, userId: string) {
    return apiFetch<{ deleted: boolean }>(`/api/boards/${boardId}/members/${userId}`, {
      method: 'DELETE',
    });
  },

  listShareLinks(boardId: string) {
    return apiFetch<{ links: ShareLinkDto[] }>(`/api/boards/${boardId}/share-links`);
  },
  createShareLink(boardId: string, role: Exclude<Role, 'owner'>, expiresInHours?: number) {
    return apiFetch<{ link: ShareLinkDto & { token: string } }>(`/api/boards/${boardId}/share-links`, {
      method: 'POST',
      body: JSON.stringify({ role, expiresInHours }),
    });
  },
  revokeShareLink(boardId: string, linkId: string) {
    return apiFetch<{ revoked: boolean }>(`/api/boards/${boardId}/share-links/${linkId}`, {
      method: 'DELETE',
    });
  },
  redeemShareLink(token: string, name?: string) {
    return apiFetch<{ boardId: string; title: string; role: Role; token: string; user: UserDto }>(
      `/api/share/${token}/redeem`,
      {
        method: 'POST',
        body: JSON.stringify({ name }),
      },
    );
  },

  listVersions(boardId: string) {
    return apiFetch<{ versions: SnapshotMetaDto[] }>(`/api/boards/${boardId}/versions`);
  },
  createCheckpoint(boardId: string, label: string) {
    return apiFetch<{ snapshot: SnapshotMetaDto }>(`/api/boards/${boardId}/versions`, {
      method: 'POST',
      body: JSON.stringify({ label }),
    });
  },
  restoreVersion(boardId: string, versionId: string) {
    return apiFetch<{ restoredVersionId: string; preRestoreSnapshotId: string }>(
      `/api/boards/${boardId}/versions/${versionId}/restore`,
      { method: 'POST', body: '{}' },
    );
  },

  listComments(boardId: string) {
    return apiFetch<{ comments: CommentDto[] }>(`/api/boards/${boardId}/comments`);
  },
  createComment(boardId: string, objectId: string, body: string, parentCommentId?: string | null) {
    return apiFetch<{ comment: CommentDto }>(`/api/boards/${boardId}/comments`, {
      method: 'POST',
      body: JSON.stringify({ objectId, body, parentCommentId: parentCommentId ?? null }),
    });
  },
  resolveComment(boardId: string, commentId: string, resolved: boolean) {
    return apiFetch<{ comment: CommentDto }>(`/api/boards/${boardId}/comments/${commentId}`, {
      method: 'PATCH',
      body: JSON.stringify({ resolved }),
    });
  },

  listNotifications() {
    return apiFetch<{ notifications: NotificationDto[] }>('/api/notifications');
  },
  markNotificationRead(id: string) {
    return apiFetch<{ read: boolean }>(`/api/notifications/${id}/read`, { method: 'POST', body: '{}' });
  },
  markAllNotificationsRead() {
    return apiFetch<{ readAll: boolean }>('/api/notifications/read-all', { method: 'POST', body: '{}' });
  },

  triggerAiCluster(boardId: string, objectIds?: string[]) {
    return apiFetch<{ jobId: string; job: AiJobDto }>(`/api/boards/${boardId}/ai/cluster`, {
      method: 'POST',
      body: JSON.stringify({ objectIds }),
    });
  },
  triggerAiDiagram(boardId: string, prompt: string, direction: 'LR' | 'TB' = 'LR') {
    return apiFetch<{ jobId: string; job: AiJobDto }>(`/api/boards/${boardId}/ai/diagram`, {
      method: 'POST',
      body: JSON.stringify({ prompt, direction }),
    });
  },
  triggerAiSummary(boardId: string) {
    return apiFetch<{ jobId: string; job: AiJobDto }>(`/api/boards/${boardId}/ai/summary`, {
      method: 'POST',
      body: '{}',
    });
  },
  triggerAiCritique(boardId: string) {
    return apiFetch<{ jobId: string; job: AiJobDto }>(`/api/boards/${boardId}/ai/critique`, {
      method: 'POST',
      body: '{}',
    });
  },
  listAiJobs(boardId: string) {
    return apiFetch<{ jobs: AiJobDto[] }>(`/api/boards/${boardId}/ai/jobs`);
  },
  undoAiBatch(boardId: string, batchId: string) {
    return apiFetch<{ undone: boolean; batchId: string }>(
      `/api/boards/${boardId}/ai/undo/${encodeURIComponent(batchId)}`,
      { method: 'POST', body: '{}' },
    );
  },
  voiceToStickies(boardId: string, payload: { transcript?: string; audioBase64?: string; mimeType?: string }) {
    return apiFetch<{ batchId: string; ideas: string[]; createdIds: string[] }>(
      `/api/boards/${boardId}/voice`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    );
  },
};
