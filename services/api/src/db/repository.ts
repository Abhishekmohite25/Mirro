import type {
  AiActionKind,
  AiJobDto,
  BoardDto,
  BoardMemberDto,
  CommentDto,
  NotificationDto,
  Role,
  ShareLinkDto,
  UserDto,
  WorkspaceDto,
} from '@mirro/shared';

export interface StoredUser extends UserDto {
  passwordHash: string;
}

export interface StoredShareLink extends ShareLinkDto {
  tokenHash: string;
}

export interface ApiRepository {
  // Users
  createUser(input: { email: string; name: string; passwordHash: string; avatarColor: string }): Promise<StoredUser>;
  findUserByEmail(email: string): Promise<StoredUser | null>;
  findUserById(id: string): Promise<StoredUser | null>;
  ensureSystemAiUser(): Promise<StoredUser>;

  // Workspaces
  createWorkspace(input: { name: string; slug: string; ownerId: string }): Promise<WorkspaceDto>;
  listWorkspacesForUser(userId: string): Promise<WorkspaceDto[]>;
  getWorkspaceById(id: string): Promise<WorkspaceDto | null>;
  isWorkspaceMember(workspaceId: string, userId: string): Promise<boolean>;

  // Boards
  createBoard(input: {
    workspaceId: string;
    title: string;
    createdBy: string;
    isEval?: boolean;
  }): Promise<BoardDto>;
  getBoardById(id: string): Promise<BoardDto | null>;
  listBoardsInWorkspace(workspaceId: string, userId: string): Promise<BoardDto[]>;
  updateBoardTitle(id: string, title: string): Promise<BoardDto | null>;
  deleteBoard(id: string): Promise<boolean>;

  // Board members
  setBoardMember(boardId: string, userId: string, role: Role): Promise<void>;
  removeBoardMember(boardId: string, userId: string): Promise<boolean>;
  getBoardMemberRole(boardId: string, userId: string): Promise<Role | null>;
  listBoardMembers(boardId: string): Promise<BoardMemberDto[]>;

  // Share links
  createShareLink(input: {
    boardId: string;
    tokenHash: string;
    role: Exclude<Role, 'owner'>;
    expiresAt: string | null;
    createdBy: string;
  }): Promise<StoredShareLink>;
  listShareLinks(boardId: string): Promise<StoredShareLink[]>;
  findShareLinkByHash(tokenHash: string): Promise<StoredShareLink | null>;
  revokeShareLink(boardId: string, linkId: string): Promise<boolean>;

  // Comments
  listComments(boardId: string): Promise<CommentDto[]>;
  createComment(input: {
    boardId: string;
    objectId: string;
    parentCommentId: string | null;
    authorId: string;
    body: string;
  }): Promise<CommentDto>;
  updateComment(
    boardId: string,
    commentId: string,
    patch: { body?: string; resolved?: boolean },
  ): Promise<CommentDto | null>;

  // Notifications
  createNotification(input: {
    userId: string;
    boardId: string;
    commentId: string | null;
    type: string;
    payload: Record<string, unknown>;
  }): Promise<NotificationDto>;
  listNotificationsForUser(userId: string): Promise<NotificationDto[]>;
  markNotificationRead(userId: string, notificationId: string): Promise<boolean>;
  markAllNotificationsRead(userId: string): Promise<void>;

  // AI Jobs
  createAiJob(input: {
    boardId: string;
    requestedBy: string;
    kind: AiActionKind;
    input: Record<string, unknown>;
  }): Promise<AiJobDto>;
  getAiJob(jobId: string): Promise<AiJobDto | null>;
  listAiJobsForBoard(boardId: string): Promise<AiJobDto[]>;
  updateAiJob(
    jobId: string,
    patch: {
      status?: AiJobDto['status'];
      progressPct?: number;
      statusMessage?: string;
      result?: Record<string, unknown> | null;
      errorText?: string | null;
      completedAt?: string | null;
    },
  ): Promise<AiJobDto | null>;

  runMigrations(): Promise<void>;
  ping(): Promise<boolean>;
  close(): Promise<void>;
}
