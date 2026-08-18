/**
 * runtime-config.ts — Centralized defaults and env parsing for Nous runtime.
 *
 * Stops spreading defaults across server/gateway/MCP files.
 * All env vars with defaults are declared HERE. Consumer files import
 * defaults + schema from this single source.
 *
 * Batch H1 of NOUS_CONFIG_DEHARDENING_AND_ROUTE_SPLIT_PLAN.
 */

import { z } from 'zod';

// ── Default constants (single source of truth) ──────────────────────────

export const DEFAULTS = {
  PROJECT_SLUG:       'my-monorepo',
  V2_PORT:            '8731',
  V2_BIND:            '127.0.0.1',
  N8N_BASE_URL:       'http://127.0.0.1:5678',
  LLM_MODEL_DEFAULT:  'Nous-Nous',
  LLM_MODEL_RAG:      'Planner',
  LLM_MODEL_AUDIT:    'Planner',
  LLM_MODEL_REVIEWER: 'Planner',
  LLM_MODEL_PLANNER:  'Planner',
  LLM_MODEL_EXECUTOR: 'Executor',
  LLM_MODEL_ARCHITECT: 'Thinking-agent',
  RATE_LIMIT_PER_MIN: '60',
  STREAM_CHUNK_SIZE:  '80',
  STREAM_DELAY_MS:    '25',
  MAX_BODY_BYTES:     '262144',
  MAX_MESSAGE_CHARS:  '16000',
  TRUST_PROXY:         'false',
  MAX_BROWSER_SESSIONS: '4',
} as const;

export type DefaultKey = keyof typeof DEFAULTS;

// ── Model alias map ─────────────────────────────────────────────────────

export const DEFAULT_MODEL_ALIAS_MAP: Record<string, string> = {
  default:   DEFAULTS.LLM_MODEL_DEFAULT,
  rag:       DEFAULTS.LLM_MODEL_RAG,
  audit:     DEFAULTS.LLM_MODEL_AUDIT,
  reviewer:  DEFAULTS.LLM_MODEL_REVIEWER,
  planner:   DEFAULTS.LLM_MODEL_PLANNER,
  executor:  DEFAULTS.LLM_MODEL_EXECUTOR,
  architect: DEFAULTS.LLM_MODEL_ARCHITECT,
};

// ── Shared env schema ───────────────────────────────────────────────────

export const sharedEnvSchema = z.object({
  NOUS_ROOT:                       z.string().min(1).default(process.cwd()),
  NOUS_DATABASE_URL:               z.string().optional().default(''),
  NOUS_PROJECT_SLUG:               z.string().min(1, 'NOUS_PROJECT_SLUG is required'),
  NOUS_LLM_MODEL_DEFAULT:          z.string().optional().default(DEFAULTS.LLM_MODEL_DEFAULT),
  NOUS_LLM_MODEL_RAG:              z.string().optional().default(DEFAULTS.LLM_MODEL_RAG),
  NOUS_LLM_MODEL_AUDIT:            z.string().optional().default(DEFAULTS.LLM_MODEL_AUDIT),
  NOUS_LLM_MODEL_REVIEWER:         z.string().optional().default(DEFAULTS.LLM_MODEL_REVIEWER),
  NOUS_LLM_MODEL_PLANNER:          z.string().optional().default(DEFAULTS.LLM_MODEL_PLANNER),
  NOUS_LLM_MODEL_EXECUTOR:         z.string().optional().default(DEFAULTS.LLM_MODEL_EXECUTOR),
  N8N_BASE_URL:                      z.string().optional().default(DEFAULTS.N8N_BASE_URL),
  N8N_API_KEY:                       z.string().optional().default(''),
});

// ── Server-specific env schema ──────────────────────────────────────────

export const serverEnvSchema = sharedEnvSchema.extend({
  NOUS_V2_PORT:                    z.string().optional().default(DEFAULTS.V2_PORT),
  NOUS_V2_BIND:                    z.string().optional().default(DEFAULTS.V2_BIND),
  NOUS_V2_API_TOKEN:               z.string().min(32, 'NOUS_V2_API_TOKEN is required and must be at least 32 characters'),
  NOUS_V2_ALLOWED_ORIGIN:          z.string().optional().default(''),
  NOUS_V2_RATE_LIMIT_PER_MINUTE:   z.string().optional().default(DEFAULTS.RATE_LIMIT_PER_MIN),
  NOUS_V2_STREAM_CHUNK_SIZE:       z.string().optional().default(DEFAULTS.STREAM_CHUNK_SIZE),
  NOUS_V2_STREAM_DELAY_MS:         z.string().optional().default(DEFAULTS.STREAM_DELAY_MS),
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