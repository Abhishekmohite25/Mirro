import type { FastifyInstance } from 'fastify';
import { LoginSchema, RegisterSchema } from '@mirro/shared';
import { signAccessToken } from '../auth/jwt.js';
import { hashPassword, verifyPassword } from '../auth/password.js';
import type { ApiConfig } from '../config.js';
import type { ApiRepository } from '../db/repository.js';
import { createAuthHook } from '../middleware/auth.js';
import { createRateLimiter } from '../middleware/rate-limit.js';

const AVATAR_COLORS = ['#2563eb', '#16a34a', '#ea580c', '#9333ea', '#db2777', '#0891b2', '#ca8a04'];

function pickColor(seed: string): string {
  let sum = 0;
  for (let i = 0; i < seed.length; i++) sum = (sum + seed.charCodeAt(i)) % AVATAR_COLORS.length;
  return AVATAR_COLORS[sum];
}

export function registerAuthRoutes(app: FastifyInstance, config: ApiConfig, repo: ApiRepository) {
  const requireAuth = createAuthHook(config);
  const authLimit = createRateLimiter({ windowMs: 60_000, max: 30, keyFn: (req) => req.ip || 'anon' });

  app.post('/api/auth/register', { preHandler: authLimit }, async (req, reply) => {
    const parsed = RegisterSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid registration input', details: parsed.error.flatten() });
    }
    const { email, name, password } = parsed.data;
    const passwordHash = await hashPassword(password);
    try {
      const user = await repo.createUser({
        email,
        name,
        passwordHash,
        avatarColor: pickColor(email),
      });

      // Automatically create a starter workspace for the new user
      const slugBase = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'workspace';
      await repo.createWorkspace({
        name: `${name}'s Workspace`,
        slug: `${slugBase}-${user.id.slice(0, 6)}`,
        ownerId: user.id,
      });

      const token = await signAccessToken(
        { sub: user.id, email: user.email, name: user.name },
        config.jwtSecret,
      );
      const { passwordHash: _ph, ...safeUser } = user;
      return reply.code(201).send({ user: safeUser, token });
    } catch (err) {
      if ((err as { code?: string }).code === '23505') {
        return reply.code(409).send({ error: 'Email is already registered' });
      }
      throw err;
    }
  });

  app.post('/api/auth/login', { preHandler: authLimit }, async (req, reply) => {
    const parsed = LoginSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid login credentials' });
    }
    const { email, password } = parsed.data;
    const user = await repo.findUserByEmail(email);
    if (!user) {
      return reply.code(401).send({ error: 'Invalid email or password' });
    }
    const valid = await verifyPassword(password, user.passwordHash);
    if (!valid) {
      return reply.code(401).send({ error: 'Invalid email or password' });
    }
    const token = await signAccessToken(
      { sub: user.id, email: user.email, name: user.name },
      config.jwtSecret,
    );
    const { passwordHash: _ph, ...safeUser } = user;
    return reply.send({ user: safeUser, token });
  });

  app.get('/api/auth/me', { preHandler: requireAuth }, async (req, reply) => {
    const claims = req.auth!;
    const user = await repo.findUserById(claims.sub);
    if (!user) {
      return reply.send({
        user: {
          id: claims.sub,
          email: claims.email,
          name: claims.name,
          avatarColor: '#2563eb',
          shareBoardId: claims.shareBoardId,
          shareRole: claims.shareRole,
        },
      });
    }
    const { passwordHash: _ph, ...safeUser } = user;
    return reply.send({ user: safeUser });
  });
}
