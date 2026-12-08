/**
 * Server-scoped bounded HTTP rate limiters and periodic sweep wiring.
 *
 * Extracted from architecture/src/server.ts (US-12a).
 */
import type { IncomingMessage } from 'http';
import {
  FixedWindowLimiter,
  MAX_BUCKETS,
  clientIp as resolveClientIp,
} from './rate-limiter.js';

export { FixedWindowLimiter, MAX_BUCKETS, resolveClientIp };

export interface ServerRateLimiterOptions {
  rateLimit: number;
  mutationRateLimit: number;
  trustProxy: boolean;
  windowMs?: number;
  cleanupIntervalMs?: number;
}

export interface ServerRateLimiters {
  clientIp: (req: IncomingMessage) => string;
  rateLimited: (req: IncomingMessage) => boolean;
  mutationRateLimited: (req: IncomingMessage) => boolean;
  rateLimiter: FixedWindowLimiter;
  mutationLimiter: FixedWindowLimiter;
  dispose: () => void;
}

export function createServerRateLimiters(options: ServerRateLimiterOptions): ServerRateLimiters {
  const windowMs = options.windowMs ?? 60_000;
  const cleanupIntervalMs = options.cleanupIntervalMs ?? 60_000;

  const rateLimiter = new FixedWindowLimiter({
    limit: options.rateLimit,
    windowMs,
    maxBuckets: MAX_BUCKETS,
  });

  // Lower per-client limit for expensive mutation endpoints.
  const mutationLimiter = new FixedWindowLimiter({
    limit: options.mutationRateLimit,
    windowMs,
    maxBuckets: MAX_BUCKETS,
  });

  function clientIp(req: IncomingMessage): string {
    return resolveClientIp(req, options.trustProxy);
  }

  function rateLimited(req: IncomingMessage): boolean {
    return rateLimiter.isLimited(clientIp(req));
  }

  function mutationRateLimited(req: IncomingMessage): boolean {
    return mutationLimiter.isLimited(clientIp(req));
  }

  // Cleanup stale rate limit buckets every 60 seconds; unref so shutdown is not held open.
  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    rateLimiter.sweep(now);
    mutationLimiter.sweep(now);
  }, cleanupIntervalMs).unref();

  return {
    clientIp,
    rateLimited,
    mutationRateLimited,
    rateLimiter,
    mutationLimiter,
    dispose: () => {
      clearInterval(cleanupTimer);
    },
  };
}
