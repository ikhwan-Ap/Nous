/**
 * Generic HTTP server helper utilities.
 * Extracted from hermes-v2-server.ts to reduce file size and improve reusability.
 */

import type { IncomingMessage } from 'http';
import { timingSafeEqual } from 'crypto';

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const MAX_BODY_BYTES = 262144; // 256KB default
const MAX_MESSAGE_CHARS = 16000;
const TRUST_PROXY = process.env.HERMES_V2_TRUST_PROXY === 'true';

export async function readJson(req: IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<unknown> {
  const contentType = (req.headers['content-type'] || '').toString().toLowerCase();
  if (contentType && !contentType.includes('application/json')) {
    throw new HttpError(415, 'unsupported content type, expected application/json');
  }
  const declared = Number(req.headers['content-length'] || '0');
  if (declared > maxBytes) throw new HttpError(413, 'request body too large');
  
  return await new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let received = 0;
    let aborted = false;
    
    req.on('data', (chunk: Buffer) => {
      if (aborted) return;
      received += chunk.length;
      if (received > maxBytes) {
        aborted = true;
        reject(new HttpError(413, 'request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    
    req.on('end', () => {
      if (aborted) return;
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        const message = err instanceof Error ? err.message : 'invalid json';
        reject(new HttpError(400, `invalid json: ${message}`));
      }
    });
    
    req.on('error', (err) => {
      if (!aborted) reject(new HttpError(400, err.message));
    });
  });
}

export function resolveOrigin(req: IncomingMessage): string | null {
  const origin = req.headers.origin || req.headers.referer;
  return origin ? String(origin).replace(/\/$/, '') : null;
}

export function corsHeaders(req: IncomingMessage, extra: Record<string, string> = {}): Record<string, string> {
  const origin = resolveOrigin(req);
  const allowedOrigins = [
    /^http:\/\/localhost(:\d+)?$/,
    /^http:\/\/127\.0\.0\.1(:\d+)?$/,
    /^http:\/\/\[::1\](:\d+)?$/,
  ];
  
  const allowed = origin && allowedOrigins.some(pat => pat.test(origin));
  
  return {
    'Access-Control-Allow-Origin': allowed ? origin : '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Session-Token',
    'Access-Control-Max-Age': '86400',
    ...extra,
  };
}

export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  try {
    return timingSafeEqual(Buffer.from(a), Buffer.from(b));
  } catch {
    return false;
  }
}

export function authorized(req: IncomingMessage, hermesSecret?: string): boolean {
  const secret = hermesSecret || process.env.HERMES_SECRET;
  if (!secret) return true; // No auth configured
  
  const auth = req.headers.authorization;
  if (!auth) return false;
  
  const match = auth.match(/^Bearer\s+(.+)$/i);
  if (!match) return false;
  
  return constantTimeEqual(match[1], secret);
}

export function clientIp(req: IncomingMessage): string {
  if (TRUST_PROXY) {
    const forwarded = req.headers['x-forwarded-for'];
    if (forwarded) {
      const ips = String(forwarded).split(',').map(s => s.trim());
      if (ips[0]) return ips[0];
    }
  }
  return req.socket.remoteAddress || 'unknown';
}

const RATE_LIMIT_WINDOW_MS = 60_000; // 1 minute
const RATE_LIMIT_MAX_REQUESTS = 120; // 120 req/min
const rateLimitStore = new Map<string, { count: number; resetAt: number }>();

export function rateLimited(req: IncomingMessage): boolean {
  const ip = clientIp(req);
  const now = Date.now();
  const entry = rateLimitStore.get(ip);
  
  if (!entry || now > entry.resetAt) {
    rateLimitStore.set(ip, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return false;
  }
  
  entry.count++;
  if (entry.count > RATE_LIMIT_MAX_REQUESTS) {
    return true;
  }
  
  return false;
}

const COMPOSE_RATE_LIMIT_WINDOW_MS = 60_000;
const COMPOSE_RATE_LIMIT_MAX = 30;
const composeRateLimitStore = new Map<string, { count: number; resetAt: number }>();

export function composeRateLimited(req: IncomingMessage): boolean {
  const ip = clientIp(req);
  const now = Date.now();
  const entry = composeRateLimitStore.get(ip);
  
  if (!entry || now > entry.resetAt) {
    composeRateLimitStore.set(ip, { count: 1, resetAt: now + COMPOSE_RATE_LIMIT_WINDOW_MS });
    return false;
  }
  
  entry.count++;
  return entry.count > COMPOSE_RATE_LIMIT_MAX;
}

export function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export function chunkText(text: string, size: number): string[] {
  const chunks: string[] = [];
  for (let i = 0; i < text.length; i += size) {
    chunks.push(text.slice(i, i + size));
  }
  return chunks.length > 0 ? chunks : [text];
}

export function requiresProtection(url: string): boolean {
  const publicPaths = ['/', '/v1/models', '/v1/chat/completions', '/health', '/dashboard'];
  return !publicPaths.some(p => url === p || url.startsWith(p + '/'));
}

export function sanitizeString(value: unknown, maxLength = 200): string {
  return String(value || '').trim().slice(0, maxLength);
}

export function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}
