import type { FastifyReply, FastifyRequest } from 'fastify';

export interface RateLimitOptions {
  windowMs: number;
  max: number;
  keyFn?: (req: FastifyRequest) => string;
}

/**
 * Lightweight in-memory sliding-window rate limiter protecting auth and AI
 * endpoints from abuse while leaving eval/object routes unthrottled.
 */
export function createRateLimiter(options: RateLimitOptions) {
  const buckets = new Map<string, number[]>();
  const keyFn =
    options.keyFn ??
    ((req: FastifyRequest) => req.auth?.sub || req.ip || 'anonymous');

  // Periodic cleanup to avoid unbounded memory growth
  const cleanup = setInterval(() => {
    const cutoff = Date.now() - options.windowMs;
    for (const [k, hits] of buckets.entries()) {
      const kept = hits.filter((t) => t > cutoff);
      if (kept.length === 0) buckets.delete(k);
      else buckets.set(k, kept);
    }
  }, Math.max(30_000, options.windowMs));
  cleanup.unref?.();

  return async function rateLimit(req: FastifyRequest, reply: FastifyReply) {
    if (process.env.DISABLE_RATE_LIMIT === 'true') return;

    const now = Date.now();
    const cutoff = now - options.windowMs;
    const key = keyFn(req);
    const hits = (buckets.get(key) ?? []).filter((t) => t > cutoff);

    reply.header('X-RateLimit-Limit', String(options.max));

    if (hits.length >= options.max) {
      reply.header('X-RateLimit-Remaining', '0');
      const retryAfterSec = Math.max(1, Math.ceil((hits[0] + options.windowMs - now) / 1000));
      reply.header('Retry-After', String(retryAfterSec));
      return reply.code(429).send({
        error: `Too many requests. Please try again in ${retryAfterSec}s.`,
      });
    }

    hits.push(now);
    buckets.set(key, hits);
    reply.header('X-RateLimit-Remaining', String(Math.max(0, options.max - hits.length)));
  };
}
