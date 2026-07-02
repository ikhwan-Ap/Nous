/**
 * runtime-config.ts — Centralized defaults and env parsing for Hermes runtime.
 *
 * Stops spreading defaults across server/gateway/MCP files.
 * All env vars with defaults are declared HERE. Consumer files import
 * defaults + schema from this single source.
 *
 * Batch H1 of HERMES_CONFIG_DEHARDENING_AND_ROUTE_SPLIT_PLAN.
 */

import { z } from 'zod';

// ── Default constants (single source of truth) ──────────────────────────

export const DEFAULTS = {
  PROJECT_SLUG:       'my-monorepo',
  V2_PORT:            '8731',
  V2_BIND:            '0.0.0.0',
  N8N_BASE_URL:       'http://127.0.0.1:5678',
  LLM_MODEL_DEFAULT:  'Hermes-Nous',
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
  TRUST_PROXY:        'false',
  TELEGRAM_DRY_RUN:   'true',
  POLICY_EXPORT:      'false',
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

// ── Shared env schema (server + telegram) ───────────────────────────────

export const sharedEnvSchema = z.object({
  HERMES_ROOT:                       z.string().min(1).default(process.cwd()),
  HERMES_DATABASE_URL:               z.string().optional().default(''),
  HERMES_PROJECT_SLUG:               z.string().min(1).default(DEFAULTS.PROJECT_SLUG),
  HERMES_LLM_MODEL_DEFAULT:          z.string().optional().default(DEFAULTS.LLM_MODEL_DEFAULT),
  HERMES_LLM_MODEL_RAG:              z.string().optional().default(DEFAULTS.LLM_MODEL_RAG),
  HERMES_LLM_MODEL_AUDIT:            z.string().optional().default(DEFAULTS.LLM_MODEL_AUDIT),
  HERMES_LLM_MODEL_REVIEWER:         z.string().optional().default(DEFAULTS.LLM_MODEL_REVIEWER),
  HERMES_LLM_MODEL_PLANNER:          z.string().optional().default(DEFAULTS.LLM_MODEL_PLANNER),
  HERMES_LLM_MODEL_EXECUTOR:         z.string().optional().default(DEFAULTS.LLM_MODEL_EXECUTOR),
  N8N_BASE_URL:                      z.string().optional().default(DEFAULTS.N8N_BASE_URL),
  N8N_API_KEY:                       z.string().optional().default(''),
});

// ── Server-specific env schema ──────────────────────────────────────────

export const serverEnvSchema = sharedEnvSchema.extend({
  HERMES_V2_PORT:                    z.string().optional().default(DEFAULTS.V2_PORT),
  HERMES_V2_BIND:                    z.string().optional().default(DEFAULTS.V2_BIND),
  HERMES_V2_API_TOKEN:               z.string().min(1, 'HERMES_V2_API_TOKEN is required and must be non-empty'),
  HERMES_V2_ALLOWED_ORIGIN:          z.string().optional().default(''),
  HERMES_V2_RATE_LIMIT_PER_MINUTE:   z.string().optional().default(DEFAULTS.RATE_LIMIT_PER_MIN),
  HERMES_V2_STREAM_CHUNK_SIZE:       z.string().optional().default(DEFAULTS.STREAM_CHUNK_SIZE),
  HERMES_V2_STREAM_DELAY_MS:         z.string().optional().default(DEFAULTS.STREAM_DELAY_MS),
  HERMES_V2_MAX_BODY_BYTES:          z.string().optional().default(DEFAULTS.MAX_BODY_BYTES),
  HERMES_V2_MAX_MESSAGE_CHARS:       z.string().optional().default(DEFAULTS.MAX_MESSAGE_CHARS),
  HERMES_V2_TRUST_PROXY:             z.enum(['true', 'false']).optional().default(DEFAULTS.TRUST_PROXY),
});

// ── Telegram-specific env schema ────────────────────────────────────────

export const telegramEnvSchema = sharedEnvSchema.extend({
  TELEGRAM_ALLOWED_CHAT_ID:          z.string().optional().default(''),
  HERMES_POLICY_EXPORT_ENABLE:        z.enum(['true', 'false']).default(DEFAULTS.POLICY_EXPORT),
  HERMES_TELEGRAM_DRY_RUN:           z.enum(['true', 'false']).default(DEFAULTS.TELEGRAM_DRY_RUN),
});

// ── Env parsing helpers ─────────────────────────────────────────────────

export type ServerEnv  = z.infer<typeof serverEnvSchema>;
export type TelegramEnv = z.infer<typeof telegramEnvSchema>;
export type SharedEnv  = z.infer<typeof sharedEnvSchema>;

/** Parse server env with full validation. Throws on invalid HERMES_V2_API_TOKEN. */
export function parseServerEnv(raw: Record<string, string | undefined>): ServerEnv {
  return serverEnvSchema.parse(raw);
}

/** Parse telegram env with full validation. */
export function parseTelegramEnv(raw: Record<string, string | undefined>): TelegramEnv {
  return telegramEnvSchema.parse(raw);
}

/** Parse shared env (for MCP server or other consumers). */
export function parseSharedEnv(raw: Record<string, string | undefined>): SharedEnv {
  return sharedEnvSchema.parse(raw);
}

// ── URL / display helpers ───────────────────────────────────────────────

/** Build local dashboard URL from parsed env. */
export function localDashboardUrl(env: { HERMES_V2_BIND: string; HERMES_V2_PORT: string }): string {
  const host = env.HERMES_V2_BIND === '0.0.0.0' ? 'localhost' : env.HERMES_V2_BIND;
  return `http://${host}:${env.HERMES_V2_PORT}`;
}

/** Display-friendly bind+port label. */
export function bindDisplayLabel(env: { HERMES_V2_BIND: string; HERMES_V2_PORT: string }): string {
  return `${env.HERMES_V2_BIND}:${env.HERMES_V2_PORT}`;
}

/** Parse local request origin for CORS / URL matching. */
export function localOriginRegex(env: { HERMES_V2_BIND: string; HERMES_V2_PORT: string }): RegExp {
  const host = env.HERMES_V2_BIND === '0.0.0.0' ? 'localhost' : env.HERMES_V2_BIND;
  return new RegExp(`^https?://${host}:${env.HERMES_V2_PORT}`);
}