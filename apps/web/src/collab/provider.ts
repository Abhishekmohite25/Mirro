'use client';

import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as syncProtocol from 'y-protocols/sync';
import { IndexeddbPersistence } from 'y-indexeddb';
import * as Y from 'yjs';
import {
  AI_FACILITATOR_ORIGIN,
  decodeAiEditPayload,
  decodeErrorPayload,
  getObjectsMap,
  LOCAL_USER_ORIGIN,
  MSG_AWARENESS,
  MSG_ERROR,
  MSG_PING,
  MSG_SYNC,
  MSG_SYNC_AI_EDIT,
  REMOTE_USER_ORIGIN,
  type AwarenessUser,
} from '@mirro/shared';
import { getWsBase } from '@/lib/api';

export type ConnectionStatus = 'connecting' | 'connected' | 'offline';

export interface CollabProviderCallbacks {
  onStatusChange?: (status: ConnectionStatus) => void;
  onError?: (code: string, message: string) => void;
  onAiEditApplied?: (batchId: string) => void;
  onUndoChange?: (canUndo: boolean, canRedo: boolean) => void;
}

/**
 * Manages the live Yjs Y.Doc, IndexedDB offline persistence, WebSocket binary
 * sync, awareness cursors, and universal Y.UndoManager (tracking BOTH local
 * user edits and incoming AI Facilitator edits).
 */
export class MirroCollabProvider {
  readonly doc: Y.Doc;
  readonly awareness: awarenessProtocol.Awareness;
  readonly undoManager: Y.UndoManager;
  private persistence: IndexeddbPersistence | null = null;
  private ws: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private pingTimer: number | null = null;
  private reconnectAttempts = 0;
  private destroyed = false;
  private status: ConnectionStatus = 'connecting';

  constructor(
    readonly boardId: string,
    private token: string,
    readonly localUser: AwarenessUser,
    private callbacks: CollabProviderCallbacks = {},
  ) {
    this.doc = new Y.Doc({ guid: boardId });
    this.awareness = new awarenessProtocol.Awareness(this.doc);

    // Track BOTH local human edits AND collaborative AI facilitator edits
    this.undoManager = new Y.UndoManager([getObjectsMap(this.doc)], {
      trackedOrigins: new Set([LOCAL_USER_ORIGIN, AI_FACILITATOR_ORIGIN]),
      captureTimeout: 450,
    });

    this.undoManager.on('stack-item-added', () => this.emitUndoState());
    this.undoManager.on('stack-item-popped', () => this.emitUndoState());

    this.doc.on('update', this.handleLocalDocUpdate);
    this.awareness.on('update', this.handleLocalAwarenessUpdate);

    // Seed local presence
    this.awareness.setLocalStateField('user', this.localUser);

    // IndexedDB offline persistence (browser only)
    if (typeof window !== 'undefined' && typeof window.indexedDB !== 'undefined') {
      try {
        this.persistence = new IndexeddbPersistence(`mirro-board-${boardId}`, this.doc);
        // Once IndexedDB finishes loading any offline edits, re-sync State Vector
        // with the server so offline deltas are guaranteed to merge even if WS opened first.
        this.persistence.once('synced', () => {
          this.sendSyncStep1();
        });
      } catch {
        // gracefully continue without IDB if restricted
      }
    }

    if (typeof window !== 'undefined') {
      window.addEventListener('online', this.handleBrowserOnline);
      window.addEventListener('offline', this.handleBrowserOffline);
    }

    this.connect();
  }

  private sendSyncStep1(): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const syncEnc = encoding.createEncoder();
    encoding.writeVarUint(syncEnc, MSG_SYNC);
    syncProtocol.writeSyncStep1(syncEnc, this.doc);
    this.ws.send(encoding.toUint8Array(syncEnc));
  }

  private handleBrowserOnline = (): void => {
    if (this.destroyed) return;
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      if (this.reconnectTimer !== null) {
        window.clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
      this.reconnectAttempts = 0;
      this.connect();
    }
  };

  private handleBrowserOffline = (): void => {
    this.setStatus('offline');
  };

  private emitUndoState(): void {
    this.callbacks.onUndoChange?.(
      this.undoManager.undoStack.length > 0,
      this.undoManager.redoStack.length > 0,
    );
  }

  private setStatus(status: ConnectionStatus): void {
    if (this.status === status) return;
    this.status = status;
    this.callbacks.onStatusChange?.(status);
  }

  private connect(): void {
    if (this.destroyed || typeof window === 'undefined') return;
    this.setStatus(this.reconnectAttempts === 0 ? 'connecting' : 'offline');

    const url = `${getWsBase()}/ws/${encodeURIComponent(this.boardId)}?token=${encodeURIComponent(this.token)}`;
    const ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;

    ws.onopen = () => {
      this.reconnectAttempts = 0;
      this.setStatus('connected');

      // Send client StateVector (SyncStep1) for minimal delta merge (including offline edits)
      this.sendSyncStep1();

      // Push initial awareness
      const awEnc = encoding.createEncoder();
      encoding.writeVarUint(awEnc, MSG_AWARENESS);
      encoding.writeVarUint8Array(
        awEnc,
        awarenessProtocol.encodeAwarenessUpdate(this.awareness, [this.doc.clientID]),
      );
      ws.send(encoding.toUint8Array(awEnc));

      // Keep WebSocket alive across proxies & NATs (20s MSG_PING)
      if (this.pingTimer !== null) window.clearInterval(this.pingTimer);
      this.pingTimer = window.setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          const pingEnc = encoding.createEncoder();
          encoding.writeVarUint(pingEnc, MSG_PING);
          ws.send(encoding.toUint8Array(pingEnc));
        }
      }, 20_000);
    };

    ws.onmessage = (evt: MessageEvent) => {
      if (!(evt.data instanceof ArrayBuffer)) return;
      const dec = decoding.createDecoder(new Uint8Array(evt.data));
      const msgType = decoding.readVarUint(dec);

      if (msgType === MSG_SYNC) {
        const enc = encoding.createEncoder();
        encoding.writeVarUint(enc, MSG_SYNC);
        syncProtocol.readSyncMessage(dec, enc, this.doc, REMOTE_USER_ORIGIN);
        if (encoding.length(enc) > 1 && ws.readyState === WebSocket.OPEN) {
          ws.send(encoding.toUint8Array(enc));
        }
        return;
      }

      if (msgType === MSG_AWARENESS) {
        const update = decoding.readVarUint8Array(dec);
        awarenessProtocol.applyAwarenessUpdate(this.awareness, update, REMOTE_USER_ORIGIN);
        return;
      }

      if (msgType === MSG_SYNC_AI_EDIT) {
        // Bracket with stopCapturing() so the entire AI batch forms ONE atomic undo step
        const { batchId, update } = decodeAiEditPayload(dec);
        this.undoManager.stopCapturing();
        Y.applyUpdate(this.doc, update, AI_FACILITATOR_ORIGIN);
        this.undoManager.stopCapturing();
        this.emitUndoState();
        this.callbacks.onAiEditApplied?.(batchId);
        return;
      }

      if (msgType === MSG_ERROR) {
        const { code, message } = decodeErrorPayload(dec);
        this.callbacks.onError?.(code, message);
      }
    };

    ws.onclose = () => {
      if (this.pingTimer !== null) {
        window.clearInterval(this.pingTimer);
        this.pingTimer = null;
      }
      if (this.destroyed) return;
      this.setStatus('offline');
      this.ws = null;
      const delay = Math.min(8000, 500 * Math.pow(1.6, this.reconnectAttempts++));
      this.reconnectTimer = window.setTimeout(() => this.connect(), delay);
    };

    ws.onerror = () => {
      ws.close();
    };
  }

  private handleLocalDocUpdate = (update: Uint8Array, origin: unknown): void => {
    if (origin === REMOTE_USER_ORIGIN || origin === AI_FACILITATOR_ORIGIN) return;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, MSG_SYNC);
      syncProtocol.writeUpdate(enc, update);
      this.ws.send(encoding.toUint8Array(enc));
    }
  };

  private handleLocalAwarenessUpdate = (
    { added, updated, removed }: { added: number[]; updated: number[]; removed: number[] },
    origin: unknown,
  ): void => {
    if (origin === REMOTE_USER_ORIGIN) return;
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const changed = added.concat(updated, removed);
    if (changed.length === 0) return;
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, MSG_AWARENESS);
    encoding.writeVarUint8Array(
      enc,
      awarenessProtocol.encodeAwarenessUpdate(this.awareness, changed),
    );
    this.ws.send(encoding.toUint8Array(enc));
  };

  setCursor(cursor: { x: number; y: number } | null): void {
    this.awareness.setLocalStateField('cursor', cursor);
  }

  setSelection(selectedIds: string[]): void {
    this.awareness.setLocalStateField('selectedIds', selectedIds);
  }

  undo(): void {
    this.undoManager.undo();
    this.emitUndoState();
  }

  redo(): void {
    this.undoManager.redo();
    this.emitUndoState();
  }

  getStatus(): ConnectionStatus {
    return this.status;
  }

  destroy(): void {
    this.destroyed = true;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', this.handleBrowserOnline);
      window.removeEventListener('offline', this.handleBrowserOffline);
    }
    this.doc.off('update', this.handleLocalDocUpdate);
    this.awareness.off('update', this.handleLocalAwarenessUpdate);
    awarenessProtocol.removeAwarenessStates(this.awareness, [this.doc.clientID], 'local-destroy');
    this.ws?.close();
    void this.persistence?.destroy();
    this.awareness.destroy();
    this.undoManager.destroy();
    this.doc.destroy();
  }
}
