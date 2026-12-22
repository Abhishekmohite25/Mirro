export type Role = 'owner' | 'editor' | 'commenter' | 'viewer';

export type ObjectType =
  | 'sticky'
  | 'rect'
  | 'ellipse'
  | 'text'
  | 'connector'
  | 'frame';

export type AnchorSide = 'top' | 'right' | 'bottom' | 'left' | 'auto';

export type AiActionKind = 'cluster' | 'diagram' | 'summary' | 'critique' | 'voice';

export interface BoardObject {
  id: string;
  type: ObjectType;
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
  color: string;
  stroke: string;
  zIndex: number;
  fromId: string | null;
  toId: string | null;
  fromAnchor: AnchorSide | null;
  toAnchor: AnchorSide | null;
  parentFrameId: string | null;
  rotation: number;
  meta: string;
  createdBy: string;
  updatedAt: number;
}

export interface AiInversePatch {
  createdIds: string[];
  updatedBefore: BoardObject[];
  deletedBefore: BoardObject[];
}

export interface AiHistoryEntry {
  batchId: string;
  action: 'cluster' | 'diagram' | 'summary' | 'voice';
  label: string;
  actorUserId: string;
  createdAt: number;
  undone: boolean;
  inverseOps: AiInversePatch;
}

export interface AiBatchMutation {
  batchId: string;
  action: 'cluster' | 'diagram' | 'summary' | 'voice';
  label: string;
  actorUserId: string;
  creates?: Array<Partial<BoardObject> & { type: ObjectType; x: number; y: number }>;
  updates?: Array<{ id: string; patch: Partial<Omit<BoardObject, 'id' | 'createdBy'>> }>;
  deletes?: string[];
}

export interface AwarenessUser {
  id: string;
  name: string;
  color: string;
  role: Role;
}

export interface AwarenessState {
  user?: AwarenessUser;
  cursor?: { x: number; y: number } | null;
  selectedIds?: string[];
  viewport?: { x: number; y: number; zoom: number };
}

export interface UserDto {
  id: string;
  email: string;
  name: string;
  avatarColor: string;
  createdAt: string;
}

export interface WorkspaceDto {
  id: string;
  name: string;
  slug: string;
  ownerId: string;
  createdAt: string;
}

export interface BoardDto {
  id: string;
  workspaceId: string;
  title: string;
  createdBy: string;
  currentVersion: number;
  isEval: boolean;
  role?: Role;
  createdAt: string;
  updatedAt: string;
}

export interface BoardMemberDto {
  boardId: string;
  userId: string;
  role: Role;
  name: string;
  email: string;
  avatarColor: string;
  createdAt: string;
}

export interface ShareLinkDto {
  id: string;
  boardId: string;
  role: Exclude<Role, 'owner'>;
  expiresAt: string | null;
  revokedAt: string | null;
  createdBy: string;
  createdAt: string;
  token?: string;
}

export interface SnapshotMetaDto {
  id: string;
  boardId: string;
  seq: number;
  objectCount: number;
  reason: 'compaction' | 'checkpoint' | 'manual' | 'pre_restore';
  label: string | null;
  createdBy: string | null;
  createdAt: string;
}

export interface CommentDto {
  id: string;
  boardId: string;
  objectId: string;
  parentCommentId: string | null;
  authorId: string;
  authorName: string;
  authorAvatarColor: string;
  body: string;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface NotificationDto {
  id: string;
  userId: string;
  boardId: string;
  commentId: string | null;
  type: string;
  payload: Record<string, unknown>;
  readAt: string | null;
  createdAt: string;
}

export interface AiJobDto {
  id: string;
  boardId: string;
  requestedBy: string;
  kind: AiActionKind;
  status: 'queued' | 'running' | 'completed' | 'failed';
  progressPct: number;
  statusMessage: string;
  input: Record<string, unknown>;
  result: Record<string, unknown> | null;
  errorText: string | null;
  createdAt: string;
  completedAt: string | null;
}

export type TemplateId = 'retrospective' | 'user-journey';

export const DEFAULT_OBJECT_COLORS: Record<ObjectType, { color: string; stroke: string }> = {
  sticky: { color: '#fef08a', stroke: '#eab308' },
  rect: { color: '#e0f2fe', stroke: '#0284c7' },
  ellipse: { color: '#f3e8ff', stroke: '#9333ea' },
  text: { color: 'transparent', stroke: 'transparent' },
  connector: { color: 'transparent', stroke: '#475569' },
  frame: { color: 'rgba(241, 245, 249, 0.72)', stroke: '#94a3b8' },
};

export const DEFAULT_OBJECT_SIZES: Record<ObjectType, { w: number; h: number }> = {
  sticky: { w: 200, h: 150 },
  rect: { w: 180, h: 110 },
  ellipse: { w: 160, h: 110 },
  text: { w: 220, h: 48 },
  connector: { w: 120, h: 40 },
  frame: { w: 460, h: 360 },
};

export const STICKY_PALETTE = [
  '#fef08a', // yellow
  '#bbf7d0', // green
  '#bfdbfe', // blue
  '#fbcfe8', // pink
  '#fed7aa', // orange
  '#e9d5ff', // purple
];
