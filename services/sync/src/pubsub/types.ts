export type PubSubHandler = (kind: number, payload: Uint8Array) => void;

export interface SyncPubSub {
  subscribe(boardId: string, handler: PubSubHandler): Promise<void>;
  unsubscribe(boardId: string): Promise<void>;
  publish(boardId: string, kind: number, payload: Uint8Array): Promise<void>;
  acquireLock(key: string, ttlMs: number): Promise<boolean>;
  releaseLock(key: string): Promise<void>;
  ping(): Promise<boolean>;
  close(): Promise<void>;
}
