'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import {
  getAiHistoryArray,
  readAiHistory,
  type AiHistoryEntry,
  type BoardDto,
  type BoardMemberDto,
  type CommentDto,
  type NotificationDto,
  type Role,
  type ShareLinkDto,
  type SnapshotMetaDto,
  type TemplateId,
} from '@mirro/shared';
import { CanvasController, type EditingOverlayState } from '@/canvas/controller';
import { downloadBoardPdf, downloadBoardPng, downloadBoardSvg } from '@/canvas/exporters';
import type { Camera, ToolMode } from '@/canvas/types';
import { AiPanel } from '@/components/AiPanel';
import { CommentsPanel } from '@/components/CommentsPanel';
import { HistoryPanel } from '@/components/HistoryPanel';
import { Minimap } from '@/components/Minimap';
import { NotificationsPopover } from '@/components/NotificationsPopover';
import { ShareModal } from '@/components/ShareModal';
import { ShortcutsModal } from '@/components/ShortcutsModal';
import { Toolbar } from '@/components/Toolbar';
import { TopBar } from '@/components/TopBar';
import { ZoomBar } from '@/components/ZoomBar';
import { MirroCollabProvider, type ConnectionStatus } from '@/collab/provider';
import { api, getApiBase, getStoredToken, getStoredUser } from '@/lib/api';

export default function BoardPage() {
  const params = useParams<{ boardId: string }>();
  const router = useRouter();
  const boardId = params?.boardId ?? '';

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const providerRef = useRef<MirroCollabProvider | null>(null);
  const controllerRef = useRef<CanvasController | null>(null);

  const [board, setBoard] = useState<BoardDto | null>(null);
  const [role, setRole] = useState<Role>('viewer');
  const [status, setStatus] = useState<ConnectionStatus>('connecting');
  const [tool, setTool] = useState<ToolMode>('select');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [camera, setCamera] = useState<Camera>({ x: 0, y: 0, zoom: 1 });
  const [objectCount, setObjectCount] = useState(0);
  const [fps, setFps] = useState(60);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [editing, setEditing] = useState<EditingOverlayState | null>(null);
  const [aiHistory, setAiHistory] = useState<AiHistoryEntry[]>([]);
  const [peers, setPeers] = useState<Array<{ name: string; color: string; cursor?: { x: number; y: number } | null }>>([]);
  const [snapToGrid, setSnapToGrid] = useState(false);
  const [showShortcuts, setShowShortcuts] = useState(false);

  const [activePanel, setActivePanel] = useState<'ai' | 'comments' | 'history' | null>(null);
  const [showShare, setShowShare] = useState(false);
  const [showNotifs, setShowNotifs] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const [members, setMembers] = useState<BoardMemberDto[]>([]);
  const [shareLinks, setShareLinks] = useState<ShareLinkDto[]>([]);
  const [comments, setComments] = useState<CommentDto[]>([]);
  const [versions, setVersions] = useState<SnapshotMetaDto[]>([]);
  const [notifications, setNotifications] = useState<NotificationDto[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3200);
  }, []);

  const refreshComments = useCallback(async () => {
    if (!boardId) return;
    try {
      const { comments: list } = await api.listComments(boardId);
      setComments(list);
    } catch {
      // ignore
    }
  }, [boardId]);

  const refreshMembers = useCallback(async () => {
    if (!boardId) return;
    try {
      const { members: list } = await api.listMembers(boardId);
      setMembers(list);
    } catch {
      // ignore
    }
  }, [boardId]);

  const refreshShareLinks = useCallback(async () => {
    if (!boardId) return;
    try {
      const { links } = await api.listShareLinks(boardId);
      setShareLinks(links);
    } catch {
      // non-owners cannot view share links
    }
  }, [boardId]);

  const refreshVersions = useCallback(async () => {
    if (!boardId) return;
    try {
      const { versions: list } = await api.listVersions(boardId);
      setVersions(list);
    } catch {
      // ignore
    }
  }, [boardId]);

  const refreshNotifications = useCallback(async () => {
    try {
      const { notifications: list } = await api.listNotifications();
      setNotifications(list);
    } catch {
      // ignore
    }
  }, []);

  // Load board metadata & initialize Yjs + CanvasController
  useEffect(() => {
    if (!boardId) return;
    const token = getStoredToken();
    const user = getStoredUser();
    if (!token || !user) {
      router.replace('/login');
      return;
    }

    let cancelled = false;
    api
      .getBoard(boardId)
      .then(({ board: b }) => {
        if (cancelled) return;
        const resolvedRole = b.role ?? 'viewer';
        setBoard(b);
        setRole(resolvedRole);

        const provider = new MirroCollabProvider(
          boardId,
          token,
          {
            id: user.id,
            name: user.name,
            color: user.avatarColor || '#2563eb',
            role: resolvedRole,
          },
          {
            onStatusChange: setStatus,
            onError: (_code, msg) => notify(msg),
            onUndoChange: (u, r) => {
              setCanUndo(u);
              setCanRedo(r);
            },
            onAiEditApplied: () => notify('AI edit synced — press Ctrl+Z to undo'),
          },
        );
        providerRef.current = provider;

        const syncHistory = () => setAiHistory(readAiHistory(provider.doc));
        syncHistory();
        getAiHistoryArray(provider.doc).observeDeep(syncHistory);

        const syncPeers = () => {
          const list: Array<{ name: string; color: string; cursor?: { x: number; y: number } | null }> = [];
          provider.awareness.getStates().forEach((st, cid) => {
            if (cid === provider.doc.clientID) return;
            const u = st.user as { name?: string; color?: string } | undefined;
            const cursor = (st.cursor as { x: number; y: number } | null) ?? null;
            if (u) list.push({ name: u.name ?? 'Guest', color: u.color ?? '#2563eb', cursor });
          });
          setPeers(list);
        };
        provider.awareness.on('change', syncPeers);

        if (canvasRef.current) {
          const ctrl = new CanvasController(canvasRef.current, provider, resolvedRole, {
            onSelectionChange: setSelectedIds,
            onCameraChange: setCamera,
            onObjectCountChange: setObjectCount,
            onFpsChange: setFps,
            onEditingChange: setEditing,
            onToolReset: setTool,
            onReadOnlyAttempt: () => notify(`Read-only mode (${resolvedRole})`),
            onSnapToggle: (enabled) => {
              setSnapToGrid(enabled);
              notify(enabled ? 'Snap to grid enabled (16px)' : 'Snap to grid disabled');
            },
            onToggleShortcuts: () => setShowShortcuts((v) => !v),
          });
          controllerRef.current = ctrl;
        }

        void refreshComments();
        void refreshMembers();
        void refreshVersions();
        void refreshNotifications();
        if (resolvedRole === 'owner') void refreshShareLinks();
      })
      .catch((err) => {
        if (!cancelled) setLoadError(err instanceof Error ? err.message : 'Unable to open board');
      });

    return () => {
      cancelled = true;
      controllerRef.current?.destroy();
      controllerRef.current = null;
      providerRef.current?.destroy();
      providerRef.current = null;
    };
  }, [boardId, router, notify, refreshComments, refreshMembers, refreshVersions, refreshNotifications, refreshShareLinks]);

  // Realtime SSE for comments & @mention notifications
  useEffect(() => {
    if (!boardId) return;
    const token = getStoredToken();
    if (!token) return;
    const base = getApiBase();

    const boardEs = new EventSource(`${base}/api/boards/${boardId}/events?token=${encodeURIComponent(token)}`);
    boardEs.addEventListener('comment.updated', () => {
      void refreshComments();
    });

    const notifEs = new EventSource(`${base}/api/notifications/stream?token=${encodeURIComponent(token)}`);
    notifEs.addEventListener('notification', (evt: MessageEvent) => {
      try {
        const payload = JSON.parse(evt.data) as { notification: NotificationDto };
        setNotifications((prev) => [payload.notification, ...prev]);
        notify(`${String(payload.notification.payload.authorName ?? 'Someone')} mentioned you`);
      } catch {
        // ignore
      }
    });

    return () => {
      boardEs.close();
      notifEs.close();
    };
  }, [boardId, refreshComments, notify]);

  // Sync unresolved comment counts to canvas pin badges
  useEffect(() => {
    const counts = new Map<string, number>();
    for (const c of comments) {
      if (c.resolvedAt || c.parentCommentId || c.objectId === 'board') continue;
      counts.set(c.objectId, (counts.get(c.objectId) ?? 0) + 1);
    }
    controllerRef.current?.setCommentCounts(counts);
  }, [comments]);

  const unreadCount = useMemo(
    () => notifications.filter((n) => !n.readAt).length,
    [notifications],
  );

  async function handleExport(fmt: 'png' | 'svg' | 'pdf') {
    const objs = controllerRef.current?.getAllObjects() ?? [];
    if (objs.length === 0) {
      notify('Add some objects before exporting');
      return;
    }
    const slug = (board?.title ?? 'mirro-board').toLowerCase().replace(/[^a-z0-9]+/g, '-');
    if (fmt === 'svg') {
      downloadBoardSvg(objs, `${slug}.svg`);
      notify('Exported SVG');
    } else if (fmt === 'png') {
      await downloadBoardPng(objs, `${slug}.png`);
      notify('Exported 2x PNG');
    } else {
      await downloadBoardPdf(objs, board?.title ?? 'Mirro Board', `${slug}.pdf`);
      notify('Exported PDF');
    }
  }

  async function handleApplyTemplate(tpl: TemplateId) {
    try {
      await api.applyTemplate(boardId, tpl);
      notify(`Inserted ${tpl === 'retrospective' ? 'Retrospective' : 'User Journey'} template`);
      setTimeout(() => controllerRef.current?.fitToContent(), 120);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to apply template');
    }
  }

  if (loadError) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 p-6">
        <div className="max-w-sm rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-sm">
          <h1 className="text-base font-bold text-slate-900">Cannot open board</h1>
          <p className="mt-2 text-xs text-slate-500">{loadError}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="relative h-screen w-screen overflow-hidden bg-slate-50 select-none">
      {/* Main Infinite Canvas */}
      <canvas ref={canvasRef} className="block h-full w-full touch-none" />

      {/* Single floating textarea for inline Y.Text editing */}
      {editing && (
        <textarea
          autoFocus
          value={editing.text}
          onChange={(e) => controllerRef.current?.updateEditingText(e.target.value)}
          onBlur={() => controllerRef.current?.stopEditing()}
          onKeyDown={(e) => {
            if (e.key === 'Escape') controllerRef.current?.stopEditing();
          }}
          style={{
            left: editing.screenX,
            top: editing.screenY,
            width: editing.screenW,
            height: editing.screenH,
            backgroundColor: editing.type === 'text' ? 'rgba(255,255,255,0.92)' : editing.color,
          }}
          className="fixed z-40 resize-none rounded-md border-2 border-blue-600 p-2.5 text-sm font-medium text-slate-900 shadow-lg focus:outline-none"
        />
      )}

      <TopBar
        boardTitle={board?.title ?? 'Loading...'}
        role={role}
        status={status}
        canUndo={canUndo}
        canRedo={canRedo}
        onUndo={() => providerRef.current?.undo()}
        onRedo={() => providerRef.current?.redo()}
        onRenameBoard={async (newTitle) => {
          try {
            const { board: updated } = await api.updateBoardTitle(boardId, newTitle);
            setBoard((cur) => (cur ? { ...cur, title: updated.title } : updated));
            notify('Board renamed');
          } catch (err) {
            notify(err instanceof Error ? err.message : 'Rename failed');
          }
        }}
        peers={peers}
        onJumpToPeer={(cursor) => controllerRef.current?.panToWorldPoint(cursor.x, cursor.y)}
        snapToGrid={snapToGrid}
        onToggleSnap={() => controllerRef.current?.setSnapToGrid(!snapToGrid)}
        onOpenShortcuts={() => setShowShortcuts(true)}
        openCommentCount={comments.filter((c) => !c.resolvedAt && !c.parentCommentId).length}
        activePanel={activePanel}
        onTogglePanel={(p) => setActivePanel((cur) => (cur === p ? null : p))}
        onOpenShare={() => {
          setShowShare(true);
          void refreshMembers();
          if (role === 'owner') void refreshShareLinks();
        }}
        onApplyTemplate={handleApplyTemplate}
        onExport={handleExport}
        unreadNotifications={unreadCount}
        onToggleNotifications={() => setShowNotifs((v) => !v)}
      />

      <Toolbar
        tool={tool}
        onToolChange={(t) => {
          setTool(t);
          controllerRef.current?.setTool(t);
        }}
        hasSelection={selectedIds.length > 0}
        readOnly={role === 'viewer' || role === 'commenter'}
        onColorPick={(color) => controllerRef.current?.applyColorToSelection(color)}
        onDuplicate={() => controllerRef.current?.duplicateSelection()}
        onBringToFront={() => controllerRef.current?.bringToFront()}
        onSendToBack={() => controllerRef.current?.sendToBack()}
        onDelete={() => controllerRef.current?.deleteSelection()}
      />

      {controllerRef.current && (
        <Minimap
          objects={controllerRef.current.getAllObjects()}
          viewport={controllerRef.current.getViewportBounds()}
          onPanTo={(wx, wy) => controllerRef.current?.panToWorldPoint(wx, wy)}
        />
      )}

      {showShortcuts && <ShortcutsModal onClose={() => setShowShortcuts(false)} />}

      <ZoomBar
        zoom={camera.zoom}
        objectCount={objectCount}
        fps={fps}
        onZoomIn={() => controllerRef.current?.zoomTo(camera.zoom * 1.2)}
        onZoomOut={() => controllerRef.current?.zoomTo(camera.zoom / 1.2)}
        onFit={() => controllerRef.current?.fitToContent()}
      />

      {activePanel === 'ai' && (
        <AiPanel
          boardId={boardId}
          role={role}
          selectedIds={selectedIds}
          aiHistory={aiHistory}
          onClose={() => setActivePanel(null)}
          onNotify={notify}
        />
      )}

      {activePanel === 'comments' && (
        <CommentsPanel
          boardId={boardId}
          role={role}
          selectedObjectId={selectedIds[0] ?? null}
          comments={comments}
          members={members}
          onRefresh={() => void refreshComments()}
          onFocusObject={(id) => controllerRef.current?.focusObject(id)}
          onClose={() => setActivePanel(null)}
        />
      )}

      {activePanel === 'history' && (
        <HistoryPanel
          boardId={boardId}
          role={role}
          versions={versions}
          onRefresh={() => void refreshVersions()}
          onNotify={notify}
          onClose={() => setActivePanel(null)}
        />
      )}

      {showNotifs && (
        <NotificationsPopover
          notifications={notifications}
          onMarkAllRead={async () => {
            await api.markAllNotificationsRead();
            void refreshNotifications();
          }}
          onSelect={async (n) => {
            await api.markNotificationRead(n.id);
            void refreshNotifications();
            setShowNotifs(false);
            const objId = typeof n.payload.objectId === 'string' ? n.payload.objectId : null;
            if (objId && objId !== 'board') controllerRef.current?.focusObject(objId);
          }}
        />
      )}

      {showShare && (
        <ShareModal
          boardId={boardId}
          role={role}
          members={members}
          shareLinks={shareLinks}
          onRefresh={() => {
            void refreshMembers();
            if (role === 'owner') void refreshShareLinks();
          }}
          onClose={() => setShowShare(false)}
        />
      )}

      {toast && (
        <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 rounded-full bg-slate-900 px-4 py-2 text-xs font-medium text-white shadow-xl">
          {toast}
        </div>
      )}
    </div>
  );
}
