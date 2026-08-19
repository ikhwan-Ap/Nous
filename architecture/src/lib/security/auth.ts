import { timingSafeEqual } from 'crypto';

/**
 * Pure constant-time Bearer token check. No env reads, no localhost bypass,
 * no NODE_ENV gating. Caller is responsible for extracting the auth header
 * and providing the configured API token.
 *
 * Returns false for any missing/malformed input (fail-closed).
 */
export function isAuthorized(authHeader: string | null | undefined, apiToken: string): boolean {
  if (!apiToken) return false;
  if (!authHeader) return false;
  const header = String(authHeader);
  if (!header) return false;

  const bearerPrefix = 'Bearer ';
  const token = header.startsWith(bearerPrefix) ? header.slice(bearerPrefix.length) : header;
  if (!token) return false;

  const left = Buffer.from(token);
  const right = Buffer.from(apiToken);
  return left.length === right.length && timingSafeEqual(left, right);
}
