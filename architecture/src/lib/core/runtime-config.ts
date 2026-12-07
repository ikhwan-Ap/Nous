/**
 * runtime-config.ts — Centralized defaults and env parsing for Nous runtime.
 *
 * Stops spreading defaults across server/MCP files.
 * All env vars with defaults are declared HERE. Consumer files import
 * defaults + schema from this single source.
 *
 * Batch H1 of NOUS_CONFIG_DEHARDENING_AND_ROUTE_SPLIT_PLAN.
 */

import { z } from 'zod';

// ── Default constants (single source of truth) ──────────────────────────

export const DEFAULTS = {
  PROJECT_SLUG:       'nous',
  V2_PORT:            '4500',
  V2_BIND:            '127.0.0.1',
  N8N_BASE_URL:       'http://127.0.0.1:5678',
  V2_RATE_LIMIT_PER_MINUTE: '120',
  MAX_BODY_BYTES:     '262144',
  MAX_MESSAGE_CHARS:  '16000',
  TRUST_PROXY:         'false',
  MAX_BROWSER_SESSIONS: '4',
} as const;

export type DefaultKey = keyof typeof DEFAULTS;

// ── Shared env schema ───────────────────────────────────────────────────

export const sharedEnvSchema = z.object({
  NOUS_ROOT:                       z.string().min(1).default(process.cwd()),
  NOUS_DATABASE_URL:               z.string().optional().default(''),
  NOUS_PROJECT_SLUG:               z.string().min(1, 'NOUS_PROJECT_SLUG is required'),
  // The lifecycle event/state key paired with NOUS_PROJECT_SLUG. Declared here
  // because Zod strips undeclared keys: without it, server-side callers of
  // resolveRegisteredLifecycleProjectId lose the authoritative env pair that
  // lifecycle-worker (which reads process.env directly) stamps events with, and
  // silently fall back to the slug. Optional and never defaulted — an absent id
  // means "not mapped", which the resolver already fails closed on. It is NOT a
  // UUID and carries no projects.id semantics.
  NOUS_PROJECT_ID:                 z.string().min(1).optional(),
  N8N_BASE_URL:                      z.string().optional().default(DEFAULTS.N8N_BASE_URL),
  N8N_API_KEY:                       z.string().optional().default(''),
});

// ── Server-specific env schema ──────────────────────────────────────────

export const serverEnvSchema = sharedEnvSchema.extend({
  NOUS_V2_PORT:                    z.string().regex(/^\d{1,5}$/).refine((port) => Number(port) > 0 && Number(port) <= 65535).optional().default(DEFAULTS.V2_PORT),
  NOUS_V2_BIND:                    z.string().optional().default(DEFAULTS.V2_BIND),
  NOUS_V2_API_TOKEN:               z.string().min(32, 'NOUS_V2_API_TOKEN is required and must be at least 32 characters'),
  NOUS_V2_ALLOWED_ORIGIN:          z.string()
    .refine(
      (value) => !value.split(',').some((origin) => origin.trim() === '*'),
      'NOUS_V2_ALLOWED_ORIGIN must list explicit origins; wildcard credentials are forbidden',
    )
    .optional()
    .default(''),
  NOUS_V2_RATE_LIMIT_PER_MINUTE:   z.string().optional().default(DEFAULTS.V2_RATE_LIMIT_PER_MINUTE),
  NOUS_V2_MAX_BODY_BYTES:          z.string().optional().default(DEFAULTS.MAX_BODY_BYTES),
  NOUS_V2_MAX_MESSAGE_CHARS:       z.string().optional().default(DEFAULTS.MAX_MESSAGE_CHARS),
  NOUS_V2_TRUST_PROXY:             z.enum(['true', 'false']).optional().default(DEFAULTS.TRUST_PROXY),
  NOUS_MAX_BROWSER_SESSIONS:       z.string().optional().default(DEFAULTS.MAX_BROWSER_SESSIONS),
});

// ── Env parsing helpers ─────────────────────────────────────────────────

export type ServerEnv  = z.infer<typeof serverEnvSchema>;
export type SharedEnv  = z.infer<typeof sharedEnvSchema>;

/** Parse server env with full validation. Throws on invalid NOUS_V2_API_TOKEN. */
export function parseServerEnv(raw: Record<string, string | undefined>): ServerEnv {
  return serverEnvSchema.parse(raw);
}

/** Parse shared env (for MCP server or other consumers). */
export function parseSharedEnv(raw: Record<string, string | undefined>): SharedEnv {
  return sharedEnvSchema.parse(raw);
}

/**
 * Parse a non-negative integer requests-per-minute ceiling.
 * An explicit `'0'` opts out (returns `0`). Unset, empty, negative, or
 * malformed values fall back to `fallback` so a typo never silently disables
 * rate limiting.
 */
export function parseRateLimit(raw: string | undefined, fallback: number): number {
  if (raw === undefined) return fallback;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return fallback;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) ? parsed : fallback;
}

// ── URL / display helpers ───────────────────────────────────────────────

/** Build local dashboard URL from parsed env. */
export function localDashboardUrl(env: { NOUS_V2_BIND: string; NOUS_V2_PORT: string }): string {
  const host = env.NOUS_V2_BIND === '0.0.0.0' ? 'localhost' : env.NOUS_V2_BIND;
  return `http://${host}:${env.NOUS_V2_PORT}`;
}

/** Display-friendly bind+port label. */
export function bindDisplayLabel(env: { NOUS_V2_BIND: string; NOUS_V2_PORT: string }): string {
  return `${env.NOUS_V2_BIND}:${env.NOUS_V2_PORT}`;
}

/** Parse local request origin for CORS / URL matching. */
export function localOriginRegex(env: { NOUS_V2_BIND: string; NOUS_V2_PORT: string }): RegExp {
  const host = env.NOUS_V2_BIND === '0.0.0.0' ? 'localhost' : env.NOUS_V2_BIND;
  return new RegExp(`^https?://${host}:${env.NOUS_V2_PORT}`);
}