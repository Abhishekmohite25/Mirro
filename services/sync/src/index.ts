import http from 'node:http';
import { WebSocketServer } from 'ws';
import { loadSyncConfig, type SyncConfig } from './config.js';
import { handleGatewayRequest } from './gateway/routes.js';
import { InMemorySyncPubSub } from './pubsub/memory.js';
import { RedisSyncPubSub } from './pubsub/redis.js';
import type { SyncPubSub } from './pubsub/types.js';
import { RoomManager } from './rooms/room-manager.js';
import { InMemorySyncStorage } from './storage/memory.js';
import { PostgresSyncStorage } from './storage/postgres.js';
import type { SyncStorage } from './storage/types.js';
import { authenticateWsRequest, handleWsConnection } from './ws/handler.js';

export interface RunningSyncServer {
  server: http.Server;
  wss: WebSocketServer;
  roomManager: RoomManager;
  storage: SyncStorage;
  pubsub: SyncPubSub;
  config: SyncConfig;
  port: number;
  url: string;
  wsUrl: string;
  close(): Promise<void>;
}

export async function createSyncServer(options: {
  config?: Partial<SyncConfig>;
  storage?: SyncStorage;
  pubsub?: SyncPubSub;
} = {}): Promise<RunningSyncServer> {
  const config = loadSyncConfig(options.config);

  const storage: SyncStorage =
    options.storage ??
    (config.storageMode === 'postgres' && config.databaseUrl
      ? new PostgresSyncStorage(config.databaseUrl)
      : new InMemorySyncStorage());

  const pubsub: SyncPubSub =
    options.pubsub ??
    (config.redisUrl
      ? new RedisSyncPubSub(config.redisUrl, config.instanceId)
      : new InMemorySyncPubSub(config.instanceId));

  const roomManager = new RoomManager(config, storage, pubsub);

  const server = http.createServer((req, res) => {
    void handleGatewayRequest(req, res, config, roomManager, storage, pubsub).then((handled) => {
      if (!handled) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Not found' }));
      }
    });
  });

  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', async (req, socket, head) => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const match = /^\/ws\/([^/]+)$/.exec(url.pathname);
      if (!match) {
        socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
        socket.destroy();
        return;
      }
      const boardId = decodeURIComponent(match[1]);
      const auth = await authenticateWsRequest(req, boardId, config, storage);
      if (!auth) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }

      wss.handleUpgrade(req, socket, head, (ws) => {
        void handleWsConnection(ws, boardId, auth, roomManager);
      });
    } catch {
      socket.write('HTTP/1.1 500 Internal Server Error\r\n\r\n');
      socket.destroy();
    }
  });

  const bindHost = process.env.HOST ?? '0.0.0.0';
  await new Promise<void>((resolve) => {
    server.listen(config.port, bindHost, () => resolve());
  });

  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : config.port;

  return {
    server,
    wss,
    roomManager,
    storage,
    pubsub,
    config,
    port: actualPort,
    url: `http://127.0.0.1:${actualPort}`,
    wsUrl: `ws://127.0.0.1:${actualPort}`,
    async close() {
      await roomManager.closeAll();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await pubsub.close();
      await storage.close();
    },
  };
}

export * from './config.js';
export * from './storage/types.js';
export * from './storage/memory.js';
export * from './storage/postgres.js';
export * from './pubsub/types.js';
export * from './pubsub/memory.js';
export * from './pubsub/redis.js';
export * from './rooms/room-manager.js';

// Run directly if executed as entrypoint
if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, '/')}` || process.argv[1]?.endsWith('services/sync/dist/index.js') || process.argv[1]?.endsWith('services\\sync\\dist\\index.js')) {
  createSyncServer().then((srv) => {
    console.log(`[mirro-sync] instance=${srv.config.instanceId} listening on ${srv.url}`);
    const shutdown = async (signal: string) => {
      console.log(`[mirro-sync] received ${signal}, flushing active rooms and shutting down...`);
      await srv.close();
      process.exit(0);
    };
    process.once('SIGTERM', () => void shutdown('SIGTERM'));
    process.once('SIGINT', () => void shutdown('SIGINT'));
  }).catch((err) => {
    console.error('[mirro-sync] failed to start:', err);
    process.exit(1);
  });
}
