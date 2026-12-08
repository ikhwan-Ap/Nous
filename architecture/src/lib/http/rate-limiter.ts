/**
 * Bounded per-client fixed-window rate limiter for HTTP endpoints.
 *
 * Caps in-memory bucket cardinality at `maxBuckets` (default 4,096) so spoofed
 * `X-Forwarded-For` floods under `TRUST_PROXY=true` cannot exhaust heap memory.
 */
import type { IncomingMessage } from 'http';

export const MAX_BUCKETS = 4_096;
export const DEFAULT_WINDOW_MS = 60_000;
const MAX_CLIENT_IP_CHARS = 128;

export interface FixedWindowLimiterOptions {
  limit: number;
  windowMs?: number;
  maxBuckets?: number;
  now?: () => number;
}

interface Bucket {
  count: number;
  resetAt: number;
}

/**
 * Resolve the rate-limit client key from an HTTP request.
 * Only trusts `X-Forwarded-For` when `trustProxy` is explicitly enabled.
 */
export function clientIp(
  req: Pick<IncomingMessage, 'headers' | 'socket'>,
  trustProxy: boolean,
): string {
  if (trustProxy) {
    const raw = req.headers['x-forwarded-for'];
    const forwarded = Array.isArray(raw) ? raw[0] : raw;
    if (typeof forwarded === 'string') {
      const first = forwarded.split(',', 1)[0]?.trim();
      if (first) return first.slice(0, MAX_CLIENT_IP_CHARS);
    }
  }
  const remote = req.socket?.remoteAddress;
  return typeof remote === 'string' && remote.length > 0
    ? remote.slice(0, MAX_CLIENT_IP_CHARS)
    : 'unknown';
}

export class FixedWindowLimiter {
  readonly limit: number;
  readonly windowMs: number;
  readonly maxBuckets: number;

  private readonly nowFn: () => number;
  private readonly buckets = new Map<string, Bucket>();
  // When `now` is monotonically non-decreasing, insertion order matches
  // `resetAt` order, letting expired sweeps terminate at the first live entry.
  private orderedByResetAt = true;
  private lastInsertAt = -Infinity;

  constructor(options: FixedWindowLimiterOptions) {
    this.limit = Number.isFinite(options.limit) ? Math.max(0, Math.floor(options.limit)) : 0;
    this.windowMs = Number.isFinite(options.windowMs)
      ? Math.max(1, Math.floor(options.windowMs!))
      : DEFAULT_WINDOW_MS;
    this.maxBuckets = Number.isFinite(options.maxBuckets)
      ? Math.max(1, Math.floor(options.maxBuckets!))
      : MAX_BUCKETS;
    this.nowFn = options.now ?? Date.now;
  }

  get size(): number {
    return this.buckets.size;
  }

  has(key: string): boolean {
    return this.buckets.has(key);
  }

  /**
   * Record one request for `key` and return `true` when the client has exceeded
   * `limit` within the active fixed window.
   */
  isLimited(key: string, nowOverride?: number): boolean {
    if (this.limit <= 0) return false;
    const now = nowOverride ?? this.nowFn();
    const existing = this.buckets.get(key);
    if (existing && now < existing.resetAt) {
      existing.count += 1;
      return existing.count > this.limit;
    }
    if (existing) {
      // Remove expired entry first so re-insertion lands at the newest slot.
      this.buckets.delete(key);
    }
    if (this.buckets.size >= this.maxBuckets) {
      this.sweep(now);
      while (this.buckets.size >= this.maxBuckets) {
        const oldestKey = this.buckets.keys().next().value;
        if (oldestKey === undefined) break;
        this.buckets.delete(oldestKey);
      }
    }
    if (now < this.lastInsertAt) {
      this.orderedByResetAt = false;
    } else {
      this.lastInsertAt = now;
    }
    this.buckets.set(key, { count: 1, resetAt: now + this.windowMs });
    return 1 > this.limit;
  }

  /** Evict all expired buckets as of `now` and return the number removed. */
  sweep(nowOverride?: number): number {
    const now = nowOverride ?? this.nowFn();
    let evicted = 0;
    if (this.orderedByResetAt) {
      for (const [key, bucket] of this.buckets) {
        if (now >= bucket.resetAt) {
          this.buckets.delete(key);
          evicted += 1;
        } else {
          break;
        }
      }
    } else {
      for (const [key, bucket] of this.buckets) {
        if (now >= bucket.resetAt) {
          this.buckets.delete(key);
          evicted += 1;
        }
      }
    }
    if (this.buckets.size === 0) {
      this.orderedByResetAt = true;
      this.lastInsertAt = -Infinity;
    }
    return evicted;
  }

  clear(): void {
    this.buckets.clear();
    this.orderedByResetAt = true;
    this.lastInsertAt = -Infinity;
  }
}
