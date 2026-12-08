/**
 * CORS headers helper.
 * Extracted from nous-v2-server.ts (Batch R1).
 */
import type { IncomingMessage } from 'http';
import { BRAND_SESSION_HEADER } from '../brand/brand-identity.js';

/**
 * The exact request headers a browser may present.
 *
 * `X-Nous-Session` is not CORS-safelisted, so a cross-origin browser preflights
 * it and drops the real request unless it is named here. The list stays an
 * explicit enumeration rather than a wildcard: the client sends these three and
 * nothing else. Non-breaking read alias parity (e.g. `X-Lifecycle-Session`) is
 * handled server-side in `resolveSessionHeader` without widening the preflight
 * allow-list or mutating `X-Nous-Session` emission.
 */
const ALLOWED_REQUEST_HEADERS = `Content-Type, Authorization, ${BRAND_SESSION_HEADER}`;

export function resolveOrigin(req: IncomingMessage, allowedOrigins: string[]): string | null {
  const origin = req.headers.origin;
  if (typeof origin !== 'string' || !origin) return null;
  return allowedOrigins.includes(origin) ? origin : null;
}

export function corsHeaders(
  req: IncomingMessage,
  allowedOrigins: string[],
  extra: Record<string, string> = {},
): Record<string, string> {
  const headers: Record<string, string> = {
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': ALLOWED_REQUEST_HEADERS,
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