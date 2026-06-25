/**
 * CORS headers helper.
 * Extracted from hermes-v2-server.ts (Batch R1).
 */
import type { IncomingMessage } from 'http';

export function resolveOrigin(req: IncomingMessage, allowedOrigins: string[]): string | null {
  const origin = req.headers.origin;
  if (typeof origin !== 'string' || !origin) return null;
  if (allowedOrigins.includes('*')) return origin;
  return allowedOrigins.includes(origin) ? origin : null;
}

export function corsHeaders(
  req: IncomingMessage,
  allowedOrigins: string[],
  extra: Record<string, string> = {},
): Record<string, string> {
  const headers: Record<string, string> = {
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    Vary: 'Origin',
    ...extra,
  };
  const allowed = resolveOrigin(req, allowedOrigins);
  if (allowed) {
    headers['Access-Control-Allow-Origin'] = allowed;
    headers['Access-Control-Allow-Credentials'] = 'true';
  }
  return headers;
}