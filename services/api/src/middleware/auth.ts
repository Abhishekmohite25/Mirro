import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Role } from '@mirro/shared';
import { verifyAccessToken, type AuthClaims } from '../auth/jwt.js';
import type { ApiConfig } from '../config.js';
import type { ApiRepository } from '../db/repository.js';

declare module 'fastify' {
  interface FastifyRequest {
    auth?: AuthClaims;
  }
}

export function extractBearerToken(req: FastifyRequest): string | null {
  const header = req.headers.authorization;
  if (header && header.startsWith('Bearer ')) {
    const tok = header.slice(7).trim();
    if (tok) return tok;
  }
  const q = req.query as Record<string, unknown> | undefined;
  if (q && typeof q.token === 'string' && q.token.trim()) {
    return q.token.trim();
  }
  return null;
}

export function createAuthHook(config: ApiConfig) {
  return async function requireAuth(req: FastifyRequest, reply: FastifyReply) {
    const token = extractBearerToken(req);
    if (!token) {
      return reply.code(401).send({ error: 'Missing Authorization Bearer token' });
    }
    const claims = await verifyAccessToken(token, config.jwtSecret);
    if (!claims) {
      return reply.code(401).send({ error: 'Invalid or expired token' });
    }
    req.auth = claims;
  };
}

export async function resolveBoardRole(
  repo: ApiRepository,
  boardId: string,
  claims: AuthClaims,
): Promise<Role | null> {
  if (claims.shareBoardId === boardId && claims.shareRole) {
    return claims.shareRole;
  }
  return repo.getBoardMemberRole(boardId, claims.sub);
}

export function requireInternalSecret(config: ApiConfig) {
  return async function checkSecret(req: FastifyRequest, reply: FastifyReply) {
    const secret = req.headers['x-internal-secret'];
    if (secret !== config.internalServiceSecret) {
      return reply.code(401).send({ error: 'Unauthorized internal request' });
    }
  };
}
