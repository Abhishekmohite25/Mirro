import type { IncomingMessage } from 'node:http';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import { jwtVerify } from 'jose';
import type { WebSocket } from 'ws';
import {
  canEdit,
  encodeErrorFrame,
  MSG_AWARENESS,
  MSG_PING,
  MSG_PONG,
  MSG_SYNC,
  type Role,
} from '@mirro/shared';
import type { SyncConfig } from '../config.js';
import type { ClientInfo, RoomManager } from '../rooms/room-manager.js';
import type { SyncStorage } from '../storage/types.js';

export interface VerifiedWsAuth {
  userId: string;
  userName: string;
  role: Role;
}

export async function authenticateWsRequest(
  req: IncomingMessage,
  boardId: string,
  config: SyncConfig,
  storage: SyncStorage,
): Promise<VerifiedWsAuth | null> {
  const url = new URL(req.url ?? '/', 'http://localhost');
  let token = url.searchParams.get('token') ?? '';
  if (!token) {
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      token = authHeader.slice(7).trim();
    }
  }
  if (!token) return null;

  try {
    const secret = new TextEncoder().encode(config.jwtSecret);
    const { payload } = await jwtVerify(token, secret);
    const userId = typeof payload.sub === 'string' ? payload.sub : '';
    if (!userId) return null;
    const userName = typeof payload.name === 'string' ? payload.name : 'Collaborator';
    const shareBoardId = typeof payload.shareBoardId === 'string' ? payload.shareBoardId : undefined;
    const shareRole = payload.shareRole as Exclude<Role, 'owner'> | undefined;

    const role = await storage.resolveUserBoardRole(boardId, userId, shareBoardId, shareRole);
    if (!role) return null;
    return { userId, userName, role };
  } catch {
    return null;
  }
}

export async function handleWsConnection(
  ws: WebSocket,
  boardId: string,
  auth: VerifiedWsAuth,
  roomManager: RoomManager,
): Promise<void> {
  const room = await roomManager.getOrCreateRoom(boardId);
  const client: ClientInfo = {
    ws,
    userId: auth.userId,
    userName: auth.userName,
    role: auth.role,
    awarenessClientIds: new Set(),
  };
  room.addClient(client);

  // Server-side WebSocket liveness heartbeat (30s ping/pong) prevents ghost cursors
  let isAlive = true;
  ws.on('pong', () => {
    isAlive = true;
  });
  const heartbeat = setInterval(() => {
    if (!isAlive) {
      clearInterval(heartbeat);
      room.removeClient(ws);
      ws.terminate();
      return;
    }
    isAlive = false;
    if (ws.readyState === ws.OPEN) {
      ws.ping();
    }
  }, 30_000);
  heartbeat.unref?.();

  // Send initial SyncStep1 (server state vector)
  const syncEnc = encoding.createEncoder();
  encoding.writeVarUint(syncEnc, MSG_SYNC);
  syncProtocol.writeSyncStep1(syncEnc, room.doc);
  if (ws.readyState === ws.OPEN) {
    ws.send(encoding.toUint8Array(syncEnc));
  }

  // Send current awareness states
  const awarenessStates = room.awareness.getStates();
  if (awarenessStates.size > 0 && ws.readyState === ws.OPEN) {
    const awEnc = encoding.createEncoder();
    encoding.writeVarUint(awEnc, MSG_AWARENESS);
    encoding.writeVarUint8Array(
      awEnc,
      awarenessProtocol.encodeAwarenessUpdate(room.awareness, Array.from(awarenessStates.keys())),
    );
    ws.send(encoding.toUint8Array(awEnc));
  }

  ws.on('message', (data: Buffer | ArrayBuffer | Buffer[]) => {
    try {
      const buf = Buffer.isBuffer(data)
        ? new Uint8Array(data)
        : Array.isArray(data)
          ? new Uint8Array(Buffer.concat(data))
          : new Uint8Array(data);
      const decoder = decoding.createDecoder(buf);
      const msgType = decoding.readVarUint(decoder);

      if (msgType === MSG_SYNC) {
        // Peek sync sub-type to strictly enforce RBAC write gate:
        //   0 = SyncStep1 (allowed for all roles)
        //   1 = SyncStep2 (write — owner/editor ONLY)
        //   2 = Update    (write — owner/editor ONLY)
        const syncSubType = decoding.readVarUint(decoder);

        if (syncSubType === syncProtocol.messageYjsSyncStep1) {
          const encoder = encoding.createEncoder();
          encoding.writeVarUint(encoder, MSG_SYNC);
          syncProtocol.readSyncStep1(decoder, encoder, room.doc);
          if (encoding.length(encoder) > 1 && ws.readyState === ws.OPEN) {
            ws.send(encoding.toUint8Array(encoder));
          }
          return;
        }

        if (
          syncSubType === syncProtocol.messageYjsSyncStep2 ||
          syncSubType === syncProtocol.messageYjsUpdate
        ) {
          if (!canEdit(client.role)) {
            if (ws.readyState === ws.OPEN) {
              ws.send(
                encodeErrorFrame(
                  'FORBIDDEN_READ_ONLY',
                  `Role "${client.role}" cannot modify board objects`,
                ),
              );
            }
            return;
          }

          if (syncSubType === syncProtocol.messageYjsSyncStep2) {
            syncProtocol.readSyncStep2(decoder, room.doc, client);
          } else {
            syncProtocol.readUpdate(decoder, room.doc, client);
          }
        }
        return;
      }

      if (msgType === MSG_AWARENESS) {
        const update = decoding.readVarUint8Array(decoder);
        // Track clientIDs belonging to this socket for clean disconnect removal
        try {
          const awDec = decoding.createDecoder(update);
          const count = decoding.readVarUint(awDec);
          for (let i = 0; i < count; i++) {
            const clientId = decoding.readVarUint(awDec);
            decoding.readVarUint(awDec); // clock
            const stateStr = decoding.readVarString(awDec);
            if (stateStr === 'null') {
              client.awarenessClientIds.delete(clientId);
            } else {
              client.awarenessClientIds.add(clientId);
            }
          }
        } catch {
          // ignore malformed awareness tracking peek
        }
        awarenessProtocol.applyAwarenessUpdate(room.awareness, update, client);
        return;
      }

      if (msgType === MSG_PING) {
        const pong = encoding.createEncoder();
        encoding.writeVarUint(pong, MSG_PONG);
        if (ws.readyState === ws.OPEN) {
          ws.send(encoding.toUint8Array(pong));
        }
      }
    } catch {
      if (ws.readyState === ws.OPEN) {
        ws.send(encodeErrorFrame('BAD_FRAME', 'Malformed binary WebSocket message'));
      }
    }
  });

  const cleanup = () => {
    clearInterval(heartbeat);
    room.removeClient(ws);
  };

  ws.on('close', cleanup);
  ws.on('error', cleanup);
}
