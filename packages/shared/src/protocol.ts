import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';

// Binary WebSocket message opcodes
export const MSG_SYNC = 0;
export const MSG_AWARENESS = 1;
export const MSG_SYNC_AI_EDIT = 2;
export const MSG_ERROR = 3;
export const MSG_PING = 4;
export const MSG_PONG = 5;

// Yjs transaction origins
export const LOCAL_USER_ORIGIN = 'local-user';
export const REMOTE_USER_ORIGIN = 'remote-user';
export const AI_FACILITATOR_ORIGIN = 'ai-facilitator';
export const REDIS_RELAY_ORIGIN = 'redis-relay';
export const VERSION_RESTORE_ORIGIN = 'version-restore';
export const GATEWAY_ORIGIN = 'internal-gateway';

// Redis Pub/Sub binary envelope kinds
export const REDIS_KIND_UPDATE = 0;
export const REDIS_KIND_AI_EDIT = 1;
export const REDIS_KIND_AWARENESS = 2;

export type AiOriginToken = {
  type: 'ai';
  batchId: string;
};

export function makeAiOrigin(batchId: string): AiOriginToken {
  return { type: 'ai', batchId };
}

export function isAiOrigin(origin: unknown): origin is AiOriginToken {
  return (
    typeof origin === 'object' &&
    origin !== null &&
    (origin as AiOriginToken).type === 'ai' &&
    typeof (origin as AiOriginToken).batchId === 'string'
  );
}

export function encodeAiEditFrame(batchId: string, update: Uint8Array): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MSG_SYNC_AI_EDIT);
  encoding.writeVarString(encoder, batchId);
  encoding.writeVarUint8Array(encoder, update);
  return encoding.toUint8Array(encoder);
}

export function decodeAiEditPayload(decoder: decoding.Decoder): {
  batchId: string;
  update: Uint8Array;
} {
  const batchId = decoding.readVarString(decoder);
  const update = decoding.readVarUint8Array(decoder);
  return { batchId, update };
}

export function encodeErrorFrame(code: string, message: string): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MSG_ERROR);
  encoding.writeVarString(encoder, code);
  encoding.writeVarString(encoder, message);
  return encoding.toUint8Array(encoder);
}

export function decodeErrorPayload(decoder: decoding.Decoder): {
  code: string;
  message: string;
} {
  const code = decoding.readVarString(decoder);
  const message = decoding.readVarString(decoder);
  return { code, message };
}

export function uuidToBytes(uuid: string): Uint8Array {
  const hex = uuid.replace(/-/g, '').padEnd(32, '0').slice(0, 32);
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 16; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16) || 0;
  }
  return bytes;
}

export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Binary Redis Pub/Sub envelope:
 * [16-byte instanceId][1-byte messageKind][N-byte payload]
 */
export function encodeRedisEnvelope(
  instanceIdBytes: Uint8Array,
  kind: number,
  payload: Uint8Array,
): Uint8Array {
  const out = new Uint8Array(16 + 1 + payload.byteLength);
  out.set(instanceIdBytes.subarray(0, 16), 0);
  out[16] = kind & 0xff;
  out.set(payload, 17);
  return out;
}

export function decodeRedisEnvelope(buf: Uint8Array): {
  instanceIdBytes: Uint8Array;
  kind: number;
  payload: Uint8Array;
} | null {
  if (buf.byteLength < 17) return null;
  return {
    instanceIdBytes: buf.subarray(0, 16),
    kind: buf[16],
    payload: buf.subarray(17),
  };
}
