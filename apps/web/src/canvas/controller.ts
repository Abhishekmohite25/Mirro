import {
  applyTextDiff,
  canEdit,
  createObjectInDoc,
  DEFAULT_OBJECT_SIZES,
  deleteObjectInDoc,
  getObjectsMap,
  LOCAL_USER_ORIGIN,
  patchObjectInDoc,
  readObjectFromYMap,
  type BoardObject,
  type Role,
} from '@mirro/shared';
import type { MirroCollabProvider } from '@/collab/provider';
import {
  computeAnchorPoint,
  computeObjectsBoundingBox,
  screenToWorld,
  worldToScreen,
} from './geometry';
import { getResizeHandles, renderBoard } from './renderer';
import { SpatialIndex } from './spatial';
import type {
  Camera,
  ConnectorDraft,
  MarqueeBox,
  RemotePresence,
  RenderObject,
  ResizeHandle,
  ToolMode,
} from './types';

export interface EditingOverlayState {
  objectId: string;
  screenX: number;
  screenY: number;
  screenW: number;
  screenH: number;
  text: string;
  type: BoardObject['type'];
  color: string;
}

export interface ControllerCallbacks {
  onSelectionChange?: (ids: string[]) => void;
  onCameraChange?: (camera: Camera) => void;
  onObjectCountChange?: (count: number) => void;
  onFpsChange?: (fps: number) => void;
  onEditingChange?: (overlay: EditingOverlayState | null) => void;
  onToolReset?: (tool: ToolMode) => void;
  onReadOnlyAttempt?: () => void;
  onSnapToggle?: (enabled: boolean) => void;
  onToggleShortcuts?: () => void;
}

type DragState =
  | { kind: 'pan'; startScreenX: number; startScreenY: number; origCamX: number; origCamY: number }
  | {
      kind: 'move';
      startWorldX: number;
      startWorldY: number;
      items: Array<{ id: string; origX: number; origY: number }>;
    }
  | {
      kind: 'resize';
      id: string;
      handle: ResizeHandle;
      startWorldX: number;
      startWorldY: number;
      origX: number;
      origY: number;
      origW: number;
      origH: number;
    }
  | { kind: 'marquee'; box: MarqueeBox }
  | { kind: 'connector'; draft: ConnectorDraft };

const PEER_COLORS = ['#2563eb', '#16a34a', '#ea580c', '#9333ea', '#db2777', '#0891b2'];

export class CanvasController {
  private ctx: CanvasRenderingContext2D;
  private width = 1280;
  private height = 720;
  private dpr = 1;

  camera: Camera = { x: -120, y: -80, zoom: 1 };
  tool: ToolMode = 'select';
  selectedIds = new Set<string>();
  objectsById = new Map<string, RenderObject>();
  spatial = new SpatialIndex();
  commentCounts = new Map<string, number>();

  private marquee: MarqueeBox | null = null;
  private connectorDraft: ConnectorDraft | null = null;
  private remotePresence: RemotePresence[] = [];
  private editingObjectId: string | null = null;
  private drag: DragState | null = null;
  private spacePressed = false;
  private snapToGrid = false;
  private clipboard: BoardObject[] = [];
  private dirty = true;
  private rafId: number | null = null;
  private lastFrameTime = performance.now();
  private frameCounter = 0;
  private fpsAccum = 0;
  private destroyed = false;
  private lastCursorPush = 0;

  constructor(
    private canvas: HTMLCanvasElement,
    private provider: MirroCollabProvider,
    private role: Role,
    private callbacks: ControllerCallbacks = {},
  ) {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2D canvas context unavailable');
    this.ctx = ctx;

    this.rebuildScene();
    getObjectsMap(this.provider.doc).observeDeep(this.handleDocChange);
    this.provider.awareness.on('change', this.handleAwarenessChange);

    this.attachEvents();
    this.resize();
    this.scheduleLoop();
  }

  private isEditable(): boolean {
    return canEdit(this.role);
  }

  private handleDocChange = (events: Array<{ path: Array<string | number>; keysChanged?: Set<string> }>): void => {
    // O(log N) incremental spatial index update for single/small edits instead of
    // rebuilding all 2,000 objects on every drag frame or remote keystroke.
    const changedIds = new Set<string>();
    for (const evt of events) {
      if (evt.path.length > 0 && typeof evt.path[0] === 'string') {
        changedIds.add(evt.path[0]);
      } else if (evt.path.length === 0 && evt.keysChanged) {
        evt.keysChanged.forEach((k) => changedIds.add(k));
      }
    }

    if (changedIds.size > 0 && changedIds.size <= 50 && this.objectsById.size > 0) {
      const map = getObjectsMap(this.provider.doc);
      // Include connectors anchored to any mutated object so their AABBs stay accurate
      this.objectsById.forEach((o) => {
        if (o.type === 'connector' && ((o.fromId && changedIds.has(o.fromId)) || (o.toId && changedIds.has(o.toId)))) {
          changedIds.add(o.id);
        }
      });

      let pruned = false;
      for (const id of changedIds) {
        const yMap = map.get(id);
        if (!yMap) {
          this.objectsById.delete(id);
          this.spatial.remove(id);
          if (this.selectedIds.delete(id)) pruned = true;
          if (this.editingObjectId === id) this.stopEditing();
        } else {
          const obj = readObjectFromYMap(yMap);
          if (obj) {
            const prev = this.objectsById.get(id);
            const renderObj: RenderObject = prev && prev.text === obj.text
              ? {
                  ...obj,
                  _wrappedLines: prev._wrappedLines,
                  _wrappedWidth: prev._wrappedWidth,
                  _wrappedText: prev._wrappedText,
                }
              : obj;
            this.objectsById.set(id, renderObj);
            this.spatial.upsert(renderObj, this.objectsById);
          }
        }
      }
      this.callbacks.onObjectCountChange?.(this.objectsById.size);
      if (pruned) this.callbacks.onSelectionChange?.(Array.from(this.selectedIds));
      this.dirty = true;
      return;
    }

    this.rebuildScene();
    this.dirty = true;
  };

  private rebuildScene(): void {
    const map = getObjectsMap(this.provider.doc);
    const next = new Map<string, RenderObject>();
    const list: RenderObject[] = [];
    map.forEach((yMap) => {
      const obj = readObjectFromYMap(yMap);
      if (obj) {
        const prev = this.objectsById.get(obj.id);
        const renderObj: RenderObject = prev && prev.text === obj.text
          ? {
              ...obj,
              _wrappedLines: prev._wrappedLines,
              _wrappedWidth: prev._wrappedWidth,
              _wrappedText: prev._wrappedText,
            }
          : obj;
        next.set(obj.id, renderObj);
        list.push(renderObj);
      }
    });
    this.objectsById = next;
    this.spatial.bulkLoad(list, next);
    this.callbacks.onObjectCountChange?.(list.length);

    // Prune deleted IDs from selection
    let pruned = false;
    for (const id of Array.from(this.selectedIds)) {
      if (!next.has(id)) {
        this.selectedIds.delete(id);
        pruned = true;
      }
    }
    if (pruned) {
      this.callbacks.onSelectionChange?.(Array.from(this.selectedIds));
    }

    // Keep inline edit overlay synced if open
    if (this.editingObjectId && !next.has(this.editingObjectId)) {
      this.stopEditing();
    }
  }

  private handleAwarenessChange = (): void => {
    const peers: RemotePresence[] = [];
    this.provider.awareness.getStates().forEach((st, clientId) => {
      if (clientId === this.provider.doc.clientID) return;
      const user = st.user as { id?: string; name?: string; color?: string } | undefined;
      peers.push({
        clientId,
        userId: user?.id ?? String(clientId),
        name: user?.name ?? 'Guest',
        color: user?.color ?? PEER_COLORS[clientId % PEER_COLORS.length],
        cursor: (st.cursor as { x: number; y: number } | null) ?? null,
        selectedIds: Array.isArray(st.selectedIds) ? (st.selectedIds as string[]) : [],
      });
    });
    this.remotePresence = peers;
    this.dirty = true;
  };

  setTool(tool: ToolMode): void {
    this.tool = tool;
    this.canvas.style.cursor = tool === 'hand' ? 'grab' : tool === 'select' ? 'default' : 'crosshair';
  }

  setCommentCounts(counts: Map<string, number>): void {
    this.commentCounts = counts;
    this.dirty = true;
  }

  getAllObjects(): BoardObject[] {
    return Array.from(this.objectsById.values());
  }

  setSelection(ids: string[]): void {
    this.selectedIds = new Set(ids);
    this.provider.setSelection(ids);
    this.callbacks.onSelectionChange?.(ids);
    this.dirty = true;
  }

  applyColorToSelection(color: string, stroke?: string): void {
    if (!this.isEditable()) {
      this.callbacks.onReadOnlyAttempt?.();
      return;
    }
    this.provider.doc.transact(() => {
      for (const id of this.selectedIds) {
        patchObjectInDoc(this.provider.doc, id, stroke ? { color, stroke } : { color }, LOCAL_USER_ORIGIN);
      }
    }, LOCAL_USER_ORIGIN);
  }

  deleteSelection(): void {
    if (this.selectedIds.size === 0) return;
    if (!this.isEditable()) {
      this.callbacks.onReadOnlyAttempt?.();
      return;
    }
    const ids = Array.from(this.selectedIds);
    this.provider.doc.transact(() => {
      for (const id of ids) {
        deleteObjectInDoc(this.provider.doc, id, LOCAL_USER_ORIGIN);
      }
    }, LOCAL_USER_ORIGIN);
    this.setSelection([]);
  }

  setSnapToGrid(enabled: boolean): void {
    this.snapToGrid = enabled;
    this.callbacks.onSnapToggle?.(enabled);
  }

  getViewportBounds() {
    return {
      minX: this.camera.x,
      minY: this.camera.y,
      maxX: this.camera.x + this.width / this.camera.zoom,
      maxY: this.camera.y + this.height / this.camera.zoom,
    };
  }

  panToWorldPoint(wx: number, wy: number): void {
    this.camera = {
      ...this.camera,
      x: wx - this.width / (2 * this.camera.zoom),
      y: wy - this.height / (2 * this.camera.zoom),
    };
    this.callbacks.onCameraChange?.(this.camera);
    if (this.editingObjectId) this.emitEditingOverlay();
    this.dirty = true;
  }

  duplicateSelection(): void {
    if (this.selectedIds.size === 0) return;
    if (!this.isEditable()) {
      this.callbacks.onReadOnlyAttempt?.();
      return;
    }
    const items = Array.from(this.selectedIds)
      .map((id) => this.objectsById.get(id))
      .filter((o): o is RenderObject => Boolean(o));
    this.pasteItems(items);
  }

  private pasteItems(items: BoardObject[]): void {
    if (items.length === 0) return;
    if (!this.isEditable()) {
      this.callbacks.onReadOnlyAttempt?.();
      return;
    }
    const newIds: string[] = [];
    const oldToNew = new Map<string, string>();
    this.provider.doc.transact(() => {
      // First pass: non-connectors
      for (const src of items) {
        if (src.type === 'connector') continue;
        const created = createObjectInDoc(
          this.provider.doc,
          {
            type: src.type,
            x: src.x + 28,
            y: src.y + 28,
            w: src.w,
            h: src.h,
            text: src.text,
            color: src.color,
            stroke: src.stroke,
            parentFrameId: null,
          },
          this.provider.localUser.id,
          LOCAL_USER_ORIGIN,
        );
        oldToNew.set(src.id, created.id);
        newIds.push(created.id);
      }
      // Second pass: connectors referencing duplicated endpoints
      for (const src of items) {
        if (src.type !== 'connector') continue;
        const created = createObjectInDoc(
          this.provider.doc,
          {
            type: 'connector',
            x: src.x + 28,
            y: src.y + 28,
            w: src.w,
            h: src.h,
            text: src.text,
            stroke: src.stroke,
            fromId: src.fromId ? (oldToNew.get(src.fromId) ?? null) : null,
            toId: src.toId ? (oldToNew.get(src.toId) ?? null) : null,
            fromAnchor: src.fromAnchor,
            toAnchor: src.toAnchor,
          },
          this.provider.localUser.id,
          LOCAL_USER_ORIGIN,
        );
        newIds.push(created.id);
      }
    }, LOCAL_USER_ORIGIN);
    this.setSelection(newIds);
  }

  bringToFront(): void {
    if (this.selectedIds.size === 0 || !this.isEditable()) return;
    let maxZ = 0;
    this.objectsById.forEach((o) => {
      if (o.zIndex > maxZ) maxZ = o.zIndex;
    });
    this.provider.doc.transact(() => {
      let nextZ = maxZ + 1;
      for (const id of this.selectedIds) {
        patchObjectInDoc(this.provider.doc, id, { zIndex: nextZ++ }, LOCAL_USER_ORIGIN);
      }
    }, LOCAL_USER_ORIGIN);
  }

  sendToBack(): void {
    if (this.selectedIds.size === 0 || !this.isEditable()) return;
    let minZ = 0;
    this.objectsById.forEach((o) => {
      if (o.zIndex < minZ) minZ = o.zIndex;
    });
    this.provider.doc.transact(() => {
      let nextZ = minZ - 1;
      for (const id of this.selectedIds) {
        patchObjectInDoc(this.provider.doc, id, { zIndex: nextZ-- }, LOCAL_USER_ORIGIN);
      }
    }, LOCAL_USER_ORIGIN);
  }

  focusObject(objectId: string): void {
    const obj = this.objectsById.get(objectId);
    if (!obj) return;
    const zoom = Math.max(0.8, Math.min(1.5, this.camera.zoom));
    this.camera = {
      zoom,
      x: obj.x + obj.w / 2 - this.width / (2 * zoom),
      y: obj.y + obj.h / 2 - this.height / (2 * zoom),
    };
    this.setSelection([objectId]);
    this.callbacks.onCameraChange?.(this.camera);
    this.dirty = true;
  }

  zoomTo(newZoom: number, pivotScreenX = this.width / 2, pivotScreenY = this.height / 2): void {
    const clamped = Math.max(0.08, Math.min(4, newZoom));
    const worldBefore = screenToWorld(pivotScreenX, pivotScreenY, this.camera);
    this.camera = {
      zoom: clamped,
      x: worldBefore.x - pivotScreenX / clamped,
      y: worldBefore.y - pivotScreenY / clamped,
    };
    this.callbacks.onCameraChange?.(this.camera);
    if (this.editingObjectId) this.emitEditingOverlay();
    this.dirty = true;
  }

  fitToContent(): void {
    const objs = this.getAllObjects();
    const bounds = computeObjectsBoundingBox(objs, this.objectsById);
    if (!bounds) {
      this.camera = { x: -this.width / 2, y: -this.height / 2, zoom: 1 };
    } else {
      const pad = 80;
      const bw = Math.max(100, bounds.maxX - bounds.minX + pad * 2);
      const bh = Math.max(100, bounds.maxY - bounds.minY + pad * 2);
      const zoom = Math.max(0.08, Math.min(1.5, Math.min(this.width / bw, this.height / bh)));
      this.camera = {
        zoom,
        x: (bounds.minX + bounds.maxX) / 2 - this.width / (2 * zoom),
        y: (bounds.minY + bounds.maxY) / 2 - this.height / (2 * zoom),
      };
    }
    this.callbacks.onCameraChange?.(this.camera);
    this.dirty = true;
  }

  updateEditingText(nextText: string): void {
    if (!this.editingObjectId || !this.isEditable()) return;
    const yMap = getObjectsMap(this.provider.doc).get(this.editingObjectId);
    if (!yMap) return;
    this.provider.doc.transact(() => {
      const yText = yMap.get('text');
      if (yText && typeof (yText as { toString: () => string }).toString === 'function') {
        applyTextDiff(yText as Parameters<typeof applyTextDiff>[0], nextText);
      } else {
        patchObjectInDoc(this.provider.doc, this.editingObjectId!, { text: nextText }, LOCAL_USER_ORIGIN);
      }
      yMap.set('updatedAt', Date.now());
    }, LOCAL_USER_ORIGIN);
    this.emitEditingOverlay();
  }

  stopEditing(): void {
    if (!this.editingObjectId) return;
    this.editingObjectId = null;
    this.callbacks.onEditingChange?.(null);
    this.dirty = true;
  }

  private emitEditingOverlay(): void {
    if (!this.editingObjectId) return;
    const obj = this.objectsById.get(this.editingObjectId);
    if (!obj) {
      this.stopEditing();
      return;
    }
    const topLeft = worldToScreen(obj.x, obj.y, this.camera);
    this.callbacks.onEditingChange?.({
      objectId: obj.id,
      screenX: topLeft.x,
      screenY: topLeft.y,
      screenW: Math.max(80, obj.w * this.camera.zoom),
      screenH: Math.max(40, obj.h * this.camera.zoom),
      text: obj.text,
      type: obj.type,
      color: obj.color,
    });
  }

  resize = (): void => {
    const parent = this.canvas.parentElement;
    if (!parent) return;
    const rect = parent.getBoundingClientRect();
    this.width = Math.max(100, rect.width);
    this.height = Math.max(100, rect.height);
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(this.width * this.dpr);
    this.canvas.height = Math.round(this.height * this.dpr);
    this.canvas.style.width = `${this.width}px`;
    this.canvas.style.height = `${this.height}px`;
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.dirty = true;
  };

  private scheduleLoop(): void {
    const tick = (now: number) => {
      if (this.destroyed) return;
      const dt = now - this.lastFrameTime;
      this.lastFrameTime = now;
      this.frameCounter++;
      this.fpsAccum += dt;
      if (this.fpsAccum >= 500) {
        const fps = Math.round((this.frameCounter * 1000) / this.fpsAccum);
        this.callbacks.onFpsChange?.(fps);
        this.frameCounter = 0;
        this.fpsAccum = 0;
      }

      if (this.dirty) {
        this.dirty = false;
        renderBoard(this.ctx, {
          camera: this.camera,
          width: this.width,
          height: this.height,
          objectsById: this.objectsById,
          spatial: this.spatial,
          selectedIds: this.selectedIds,
          commentCounts: this.commentCounts,
          marquee: this.marquee,
          connectorDraft: this.connectorDraft,
          remotePresence: this.remotePresence,
          editingObjectId: this.editingObjectId,
        });
      }

      this.rafId = window.requestAnimationFrame(tick);
    };
    this.rafId = window.requestAnimationFrame(tick);
  }

  private getPointerPos(evt: PointerEvent | MouseEvent | WheelEvent): { sx: number; sy: number } {
    const rect = this.canvas.getBoundingClientRect();
    return { sx: evt.clientX - rect.left, sy: evt.clientY - rect.top };
  }

  private hitResizeHandle(wx: number, wy: number): { id: string; handle: ResizeHandle } | null {
    if (this.selectedIds.size !== 1) return null;
    const onlyId = Array.from(this.selectedIds)[0];
    const obj = this.objectsById.get(onlyId);
    if (!obj || obj.type === 'connector') return null;
    const tol = 9 / this.camera.zoom;
    for (const h of getResizeHandles(obj)) {
      if (Math.abs(wx - h.x) <= tol && Math.abs(wy - h.y) <= tol) {
        return { id: obj.id, handle: h.handle };
      }
    }
    return null;
  }

  private onPointerDown = (evt: PointerEvent): void => {
    this.canvas.setPointerCapture(evt.pointerId);
    const { sx, sy } = this.getPointerPos(evt);
    const world = screenToWorld(sx, sy, this.camera);

    if (this.editingObjectId) {
      this.stopEditing();
    }

    // Pan with middle mouse, Space+drag, or Hand tool
    if (evt.button === 1 || this.spacePressed || this.tool === 'hand') {
      this.drag = {
        kind: 'pan',
        startScreenX: sx,
        startScreenY: sy,
        origCamX: this.camera.x,
        origCamY: this.camera.y,
      };
      this.canvas.style.cursor = 'grabbing';
      return;
    }

    // Connector creation tool
    if (this.tool === 'connector') {
      if (!this.isEditable()) {
        this.callbacks.onReadOnlyAttempt?.();
        return;
      }
      const hit = this.spatial.hitTest(world.x, world.y, this.objectsById, 8 / this.camera.zoom);
      const fromObj = hit && hit.type !== 'connector' && hit.type !== 'frame' ? hit : null;
      const start = fromObj ? computeAnchorPoint(fromObj, 'auto', world) : world;
      this.drag = {
        kind: 'connector',
        draft: {
          fromId: fromObj?.id ?? null,
          fromAnchor: 'auto',
          startX: start.x,
          startY: start.y,
          endX: world.x,
          endY: world.y,
        },
      };
      this.connectorDraft = this.drag.draft;
      this.dirty = true;
      return;
    }

    // Shape creation tools (sticky, rect, ellipse, text, frame)
    if (this.tool !== 'select') {
      if (!this.isEditable()) {
        this.callbacks.onReadOnlyAttempt?.();
        this.setTool('select');
        this.callbacks.onToolReset?.('select');
        return;
      }
      const size = DEFAULT_OBJECT_SIZES[this.tool];
      const obj = createObjectInDoc(
        this.provider.doc,
        {
          type: this.tool,
          x: world.x - size.w / 2,
          y: world.y - size.h / 2,
          w: size.w,
          h: size.h,
          text:
            this.tool === 'sticky'
              ? 'New note'
              : this.tool === 'frame'
                ? 'Frame'
                : this.tool === 'text'
                  ? 'Text label'
                  : '',
        },
        this.provider.localUser.id,
        LOCAL_USER_ORIGIN,
      );
      this.setSelection([obj.id]);
      this.setTool('select');
      this.callbacks.onToolReset?.('select');
      this.dirty = true;
      return;
    }

    // Select mode: check resize handles first
    if (this.isEditable()) {
      const handleHit = this.hitResizeHandle(world.x, world.y);
      if (handleHit) {
        const obj = this.objectsById.get(handleHit.id)!;
        this.drag = {
          kind: 'resize',
          id: obj.id,
          handle: handleHit.handle,
          startWorldX: world.x,
          startWorldY: world.y,
          origX: obj.x,
          origY: obj.y,
          origW: obj.w,
          origH: obj.h,
        };
        return;
      }
    }

    const hit = this.spatial.hitTest(world.x, world.y, this.objectsById, 6 / this.camera.zoom);
    if (hit) {
      if (evt.shiftKey) {
        const next = new Set(this.selectedIds);
        if (next.has(hit.id)) next.delete(hit.id);
        else next.add(hit.id);
        this.setSelection(Array.from(next));
      } else if (!this.selectedIds.has(hit.id)) {
        this.setSelection([hit.id]);
      }

      if (this.isEditable() && hit.type !== 'connector') {
        // Include contained children when dragging a frame!
        const moveIds = new Set(this.selectedIds);
        for (const id of Array.from(moveIds)) {
          const maybeFrame = this.objectsById.get(id);
          if (maybeFrame?.type === 'frame') {
            this.objectsById.forEach((child) => {
              if (child.parentFrameId === id) moveIds.add(child.id);
            });
          }
        }
        const items = Array.from(moveIds)
          .map((id) => this.objectsById.get(id))
          .filter((o): o is RenderObject => Boolean(o) && o!.type !== 'connector')
          .map((o) => ({ id: o.id, origX: o.x, origY: o.y }));

        this.drag = { kind: 'move', startWorldX: world.x, startWorldY: world.y, items };
      }
      return;
    }

    // Clicked empty canvas -> start marquee selection
    if (!evt.shiftKey) this.setSelection([]);
    const box: MarqueeBox = { startX: world.x, startY: world.y, endX: world.x, endY: world.y };
    this.marquee = box;
    this.drag = { kind: 'marquee', box };
    this.dirty = true;
  };

  private onPointerMove = (evt: PointerEvent): void => {
    const { sx, sy } = this.getPointerPos(evt);
    const world = screenToWorld(sx, sy, this.camera);

    // Throttle live cursor awareness broadcasts (~30 Hz)
    const now = performance.now();
    if (now - this.lastCursorPush > 32) {
      this.lastCursorPush = now;
      this.provider.setCursor({ x: world.x, y: world.y });
    }

    if (!this.drag) return;

    if (this.drag.kind === 'pan') {
      const dx = (sx - this.drag.startScreenX) / this.camera.zoom;
      const dy = (sy - this.drag.startScreenY) / this.camera.zoom;
      this.camera = {
        ...this.camera,
        x: this.drag.origCamX - dx,
        y: this.drag.origCamY - dy,
      };
      this.callbacks.onCameraChange?.(this.camera);
      this.dirty = true;
      return;
    }

    if (this.drag.kind === 'move') {
      const dx = world.x - this.drag.startWorldX;
      const dy = world.y - this.drag.startWorldY;
      const items = this.drag.items;
      const snap = (v: number) => (this.snapToGrid ? Math.round(v / 16) * 16 : v);
      this.provider.doc.transact(() => {
        for (const item of items) {
          patchObjectInDoc(
            this.provider.doc,
            item.id,
            { x: snap(item.origX + dx), y: snap(item.origY + dy) },
            LOCAL_USER_ORIGIN,
          );
        }
      }, LOCAL_USER_ORIGIN);
      return;
    }

    if (this.drag.kind === 'resize') {
      const dx = world.x - this.drag.startWorldX;
      const dy = world.y - this.drag.startWorldY;
      let { origX: x, origY: y, origW: w, origH: h } = this.drag;
      const handle = this.drag.handle;
      const minW = 40;
      const minH = 30;

      if (handle.includes('e')) w = Math.max(minW, w + dx);
      if (handle.includes('s')) h = Math.max(minH, h + dy);
      if (handle.includes('w')) {
        const nw = Math.max(minW, w - dx);
        x += w - nw;
        w = nw;
      }
      if (handle.includes('n')) {
        const nh = Math.max(minH, h - dy);
        y += h - nh;
        h = nh;
      }

      patchObjectInDoc(this.provider.doc, this.drag.id, { x, y, w, h }, LOCAL_USER_ORIGIN);
      return;
    }

    if (this.drag.kind === 'marquee') {
      this.drag.box.endX = world.x;
      this.drag.box.endY = world.y;
      this.marquee = { ...this.drag.box };
      this.dirty = true;
      return;
    }

    if (this.drag.kind === 'connector') {
      this.drag.draft.endX = world.x;
      this.drag.draft.endY = world.y;
      this.connectorDraft = { ...this.drag.draft };
      this.dirty = true;
    }
  };

  private onPointerUp = (evt: PointerEvent): void => {
    if (this.canvas.hasPointerCapture(evt.pointerId)) {
      this.canvas.releasePointerCapture(evt.pointerId);
    }
    const { sx, sy } = this.getPointerPos(evt);
    const world = screenToWorld(sx, sy, this.camera);

    if (this.drag?.kind === 'marquee') {
      const b = this.drag.box;
      const minX = Math.min(b.startX, b.endX);
      const minY = Math.min(b.startY, b.endY);
      const maxX = Math.max(b.startX, b.endX);
      const maxY = Math.max(b.startY, b.endY);
      if (maxX - minX > 4 || maxY - minY > 4) {
        const ids = this.spatial.queryBounds({ minX, minY, maxX, maxY });
        this.setSelection(ids);
      }
      this.marquee = null;
      this.dirty = true;
    } else if (this.drag?.kind === 'connector') {
      const d = this.drag.draft;
      const hit = this.spatial.hitTest(world.x, world.y, this.objectsById, 8 / this.camera.zoom);
      const toObj = hit && hit.type !== 'connector' && hit.type !== 'frame' && hit.id !== d.fromId ? hit : null;
      const created = createObjectInDoc(
        this.provider.doc,
        {
          type: 'connector',
          x: d.startX,
          y: d.startY,
          w: Math.max(20, Math.abs(world.x - d.startX)),
          h: Math.max(20, Math.abs(world.y - d.startY)),
          fromId: d.fromId,
          toId: toObj?.id ?? null,
          fromAnchor: 'auto',
          toAnchor: 'auto',
        },
        this.provider.localUser.id,
        LOCAL_USER_ORIGIN,
      );
      this.connectorDraft = null;
      this.setSelection([created.id]);
      this.setTool('select');
      this.callbacks.onToolReset?.('select');
      this.dirty = true;
    } else if (this.drag?.kind === 'move') {
      // Auto-parent dropped non-frame/non-connector objects inside any containing frame
      const movedIds = this.drag.items.map((i) => i.id);
      const frames = Array.from(this.objectsById.values()).filter((o) => o.type === 'frame');
      this.provider.doc.transact(() => {
        for (const id of movedIds) {
          const obj = this.objectsById.get(id);
          if (!obj || obj.type === 'frame' || obj.type === 'connector') continue;
          const cx = obj.x + obj.w / 2;
          const cy = obj.y + obj.h / 2;
          const containing = frames.find(
            (f) => cx >= f.x && cx <= f.x + f.w && cy >= f.y && cy <= f.y + f.h,
          );
          const nextParent = containing?.id ?? null;
          if (obj.parentFrameId !== nextParent) {
            patchObjectInDoc(this.provider.doc, id, { parentFrameId: nextParent }, LOCAL_USER_ORIGIN);
          }
        }
      }, LOCAL_USER_ORIGIN);
    } else if (this.drag?.kind === 'pan') {
      this.canvas.style.cursor = this.tool === 'hand' ? 'grab' : 'default';
    }

    this.drag = null;
  };

  private onDoubleClick = (evt: MouseEvent): void => {
    const { sx, sy } = this.getPointerPos(evt);
    const world = screenToWorld(sx, sy, this.camera);
    const hit = this.spatial.hitTest(world.x, world.y, this.objectsById, 6 / this.camera.zoom);
    if (!hit) return;
    if (!this.isEditable()) {
      this.callbacks.onReadOnlyAttempt?.();
      return;
    }
    this.editingObjectId = hit.id;
    this.setSelection([hit.id]);
    this.emitEditingOverlay();
    this.dirty = true;
  };

  private onWheel = (evt: WheelEvent): void => {
    evt.preventDefault();
    const { sx, sy } = this.getPointerPos(evt);
    if (evt.ctrlKey || evt.metaKey) {
      const factor = evt.deltaY < 0 ? 1.12 : 0.89;
      this.zoomTo(this.camera.zoom * factor, sx, sy);
    } else {
      this.camera = {
        ...this.camera,
        x: this.camera.x + evt.deltaX / this.camera.zoom,
        y: this.camera.y + evt.deltaY / this.camera.zoom,
      };
      this.callbacks.onCameraChange?.(this.camera);
      if (this.editingObjectId) this.emitEditingOverlay();
      this.dirty = true;
    }
  };

  private onKeyDown = (evt: KeyboardEvent): void => {
    const target = evt.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
      return;
    }
    if (evt.code === 'Space') {
      this.spacePressed = true;
      this.canvas.style.cursor = 'grab';
      return;
    }
    const mod = evt.metaKey || evt.ctrlKey;
    const key = evt.key.toLowerCase();

    if (mod && key === 'z') {
      evt.preventDefault();
      if (evt.shiftKey) this.provider.redo();
      else this.provider.undo();
      return;
    }
    if (mod && key === 'y') {
      evt.preventDefault();
      this.provider.redo();
      return;
    }
    if (mod && key === 'a') {
      evt.preventDefault();
      this.setSelection(Array.from(this.objectsById.keys()));
      return;
    }
    if (mod && key === 'c') {
      this.clipboard = Array.from(this.selectedIds)
        .map((id) => this.objectsById.get(id))
        .filter((o): o is RenderObject => Boolean(o));
      return;
    }
    if (mod && key === 'v') {
      if (this.clipboard.length > 0) {
        evt.preventDefault();
        this.pasteItems(this.clipboard);
      }
      return;
    }
    if (mod && key === 'd') {
      evt.preventDefault();
      this.duplicateSelection();
      return;
    }
    if (evt.key === 'Delete' || evt.key === 'Backspace') {
      evt.preventDefault();
      this.deleteSelection();
      return;
    }
    if (evt.key === 'Escape') {
      this.setSelection([]);
      this.setTool('select');
      this.callbacks.onToolReset?.('select');
      return;
    }
    if (evt.key === ']') {
      this.bringToFront();
      return;
    }
    if (evt.key === '[') {
      this.sendToBack();
      return;
    }
    if (evt.key === '?') {
      this.callbacks.onToggleShortcuts?.();
      return;
    }
    if (
      this.selectedIds.size > 0 &&
      (evt.key === 'ArrowUp' || evt.key === 'ArrowDown' || evt.key === 'ArrowLeft' || evt.key === 'ArrowRight')
    ) {
      if (!this.isEditable()) return;
      evt.preventDefault();
      const step = evt.shiftKey ? 12 : 2;
      const dx = evt.key === 'ArrowLeft' ? -step : evt.key === 'ArrowRight' ? step : 0;
      const dy = evt.key === 'ArrowUp' ? -step : evt.key === 'ArrowDown' ? step : 0;
      this.provider.doc.transact(() => {
        for (const id of this.selectedIds) {
          const obj = this.objectsById.get(id);
          if (obj && obj.type !== 'connector') {
            patchObjectInDoc(this.provider.doc, id, { x: obj.x + dx, y: obj.y + dy }, LOCAL_USER_ORIGIN);
          }
        }
      }, LOCAL_USER_ORIGIN);
      return;
    }

    // Single-key tool shortcuts (when no Ctrl/Meta held)
    if (!mod && !evt.altKey) {
      const toolMap: Record<string, ToolMode> = {
        v: 'select',
        h: 'hand',
        s: 'sticky',
        r: 'rect',
        o: 'ellipse',
        t: 'text',
        c: 'connector',
        f: 'frame',
      };
      if (toolMap[key]) {
        const nextTool = toolMap[key];
        this.setTool(nextTool);
        this.callbacks.onToolReset?.(nextTool);
      } else if (key === 'g') {
        this.setSnapToGrid(!this.snapToGrid);
      }
    }
  };

  private onKeyUp = (evt: KeyboardEvent): void => {
    if (evt.code === 'Space') {
      this.spacePressed = false;
      this.canvas.style.cursor = this.tool === 'hand' ? 'grab' : 'default';
    }
  };

  private attachEvents(): void {
    this.canvas.addEventListener('pointerdown', this.onPointerDown);
    this.canvas.addEventListener('pointermove', this.onPointerMove);
    this.canvas.addEventListener('pointerup', this.onPointerUp);
    this.canvas.addEventListener('dblclick', this.onDoubleClick);
    this.canvas.addEventListener('wheel', this.onWheel, { passive: false });
    window.addEventListener('resize', this.resize);
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
  }

  destroy(): void {
    this.destroyed = true;
    if (this.rafId !== null) window.cancelAnimationFrame(this.rafId);
    getObjectsMap(this.provider.doc).unobserveDeep(this.handleDocChange);
    this.provider.awareness.off('change', this.handleAwarenessChange);
    this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    this.canvas.removeEventListener('pointermove', this.onPointerMove);
    this.canvas.removeEventListener('pointerup', this.onPointerUp);
    this.canvas.removeEventListener('dblclick', this.onDoubleClick);
    this.canvas.removeEventListener('wheel', this.onWheel);
    window.removeEventListener('resize', this.resize);
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
  }
}
