// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

/**
 * Live ACP desk state.
 *
 * The window holds the turn the operator is watching. Durable Nous rows are a
 * separate list: labels, status, and evidence pointers. They are not a second
 * copy of the message text.
 */

import {
  ACP_TEXT_LIMIT,
  type AcpConfigOption,
  type AcpConfigOptionChoice,
  type AcpPermissionOptionDto,
  type AcpToolCategory,
} from './acp-types';
import {
  ACTIVE_CREDENTIAL_SOURCES,
  HELD_FALLBACK_HARNESSES,
  THIRD_PARTY_AGY_BADGE,
  type ActiveCredentialSource,
  type ContextStatusDto,
  type FallbackReplayPendingPayload,
  type HandoffContextSummaryDto,
  type ResumableThreadRow,
} from './settings-types';

export type AgentRole = 'user' | 'agent' | 'thought';
export type AgentRunStatus = 'idle' | 'running' | 'waiting' | 'done' | 'interrupted' | 'history';

/** Five canonical lifecycle states rendered by `AgentToolCard`. */
export type AgentToolLifecycleState =
  | 'inProgress'
  | 'completed'
  | 'failed'
  | 'declined'
  | 'stopped';

/** Bounded thread-grant ceilings matching Rust `src-tauri/src/acp/permissions.rs`. */
export const PERMISSION_THREAD_GRANT_TTL_MINUTES = 30 as const;
export const PERMISSION_THREAD_GRANT_MAX_USES = 25 as const;

/** Shown on a non-resumable historical row. */
export const HISTORY_RESUME_NOTE =
  'History — read-only record (use Resume or Continue if listed as resumable)';

export interface AgentMessage {
  role: AgentRole;
  text: string;
  messageId?: string;
  turnIndex?: number;
}

export interface AgentTool {
  id: string;
  name: string;
  category?: AcpToolCategory | string;
  title: string;
  status: string;
  target: string;
  diff?: string;
  sha?: string;
  turnIndex?: number;
}

export interface AgentPermission {
  title: string;
  decision: string;
}

/** Transient Channel-1 pending interactive permission request (RAM/IPC only). */
export interface AgentPendingPermission {
  requestId: string;
  executionId: string;
  title: string;
  category: string;
  target: string;
  reasonCode?: string;
  toolKind?: string;
  allowThreadOption: boolean;
  options: readonly AcpPermissionOptionDto[];
}

export interface AgentPlanStep {
  title: string;
  status: string;
}

export interface AgentFile {
  path: string;
  status: string;
}

/** Transient Channel-1 commit summary from `acp_git_snapshot`. */
export interface GitCommitSummary {
  sha: string;
  shortSha: string;
  subject: string;
}

/** Transient Channel-1 changed file stat from `acp_git_snapshot`. */
export interface GitChangedFile {
  path: string;
  status: string;
  additions: number;
  deletions: number;
}

/** Transient Channel-1 workspace git snapshot (never persisted to Nous). */
export interface GitSnapshot {
  branch: string;
  baseSha: string | null;
  headSha: string | null;
  aheadCommits: readonly GitCommitSummary[];
  changedFiles: readonly GitChangedFile[];
  sensitiveChangedFiles?: readonly string[];
}

/** Transient Channel-1 single-file unified diff from `acp_file_diff`. */
export interface GitFileDiff {
  path: string;
  diff: string;
  additions: number;
  deletions: number;
  truncated: boolean;
}

export interface ContextUsageSummary {
  used: number;
  size: number;
  percent: number;
  tone: 'normal' | 'warn' | 'critical';
  label: string;
}

export type ThreadFallbackNotice =
  | {
      readonly kind: 'confirmed';
      readonly fromHarness: string;
      readonly toHarness: string;
      readonly reasonCode: string;
      readonly activeSource: ActiveCredentialSource;
    }
  | {
      readonly kind: 'cancelled';
      readonly fromHarness: string;
      readonly toHarness: string;
      readonly reasonCode: string;
    };

export type ThreadRecordedFactCategory =
  | 'read'
  | 'write'
  | 'command'
  | 'plan'
  | 'permission'
  | 'fallback'
  | 'session'
  | 'other';

/** Bounded live Channel-2 observation metadata attached to a thread for `AgentRecordedPanel`. */
export interface ThreadRecordedFact {
  readonly id: string;
  readonly label: string;
  readonly category: ThreadRecordedFactCategory;
  readonly status?: string;
  readonly path?: string;
  readonly headSha?: string;
  readonly digest?: string;
  readonly activeSource?: ActiveCredentialSource;
}

/** Transient Channel-1 error banner emitted on rate-limit, provider, or RPC errors. */
export interface ThreadErrorNotice {
  readonly reason: string;
  readonly message: string;
  readonly code?: number;
  readonly providerCode?: string;
  readonly resetAt?: string;
}

export interface AgentThread {
  executionId: string;
  priorExecutionId?: string | null;
  title: string;
  status: AgentRunStatus;
  harness: string;
  messages: AgentMessage[];
  tools: AgentTool[];
  plan: AgentPlanStep[];
  files: AgentFile[];
  openedFiles?: AgentFile[];
  editedFiles?: AgentFile[];
  permissions: AgentPermission[];
  pendingPermissions?: AgentPendingPermission[];
  step: string;
  usage?: string;
  model?: string;
  headSha?: string;
  baseSha?: string;
  thinkingActive?: boolean;
  thinkingMs?: number;
  /** Transient client-side timestamp for live thinking elapsed display only. */
  thinkingStartedAt?: number;
  configOptions?: readonly AcpConfigOption[];
  /** Transient Channel-1 local git inspection snapshot. */
  gitSnapshot?: GitSnapshot | null;
  /** Plumbed OQ-4 per-replay confirmation payload. */
  pendingFallbackReplay?: FallbackReplayPendingPayload | null;
  /** Dismissible banner after confirmed or declined/expired fallback replay. */
  fallbackNotice?: ThreadFallbackNotice | null;
  /** Transient Channel-1 error banner from `kind: "error"` (US-23 G1/G3). */
  lastError?: ThreadErrorNotice | null;
  /** Client-side queued follow-up count and bounded previews (US-23 G5). */
  queuedPrompts?: number;
  queuedMessages?: readonly string[];
  /** Live credential source enum from runtime or `acp_list_resumable` (never fabricated). */
  activeSource?: ActiveCredentialSource;
  /** K5 task-capsule attachment state from `context_status` / `acp_context_status`. */
  k5Attached?: boolean;
  k5CapsuleId?: string | null;
  /** Bounded summary of sections carried in a cross-harness handoff capsule. */
  handoffContext?: HandoffContextSummaryDto | null;
  /** Bounded live Channel-2 observations observed for this execution. */
  recordedFacts?: readonly ThreadRecordedFact[];
  /** True when backed by a host-indexed `acp_list_resumable` row (H9). */
  resumable?: boolean;
  resumableUpdatedAt?: string;
  /** Recent-work row that is not in the live runtime. */
  historical?: boolean;
  recordedStatus?: string;
  recordedOutcome?: string;
  recordedTime?: string | null;
}

export interface RecordedActivity {
  id: string;
  label: string;
  status?: string;
  outcome?: string;
  time: string | null;
  executionId: string | null;
}

/**
 * Fields `/api/lifecycle/recent-work` actually returns. Historical threads are
 * built from these only.
 */
export interface RecentWorkEntry extends RecordedActivity {
  operation?: string;
  duration?: number;
  runId?: string | null;
  taskId?: string | null;
  sessionId?: string | null;
  workerId?: string;
}

const TEXT_LIMIT = ACP_TEXT_LIMIT;
const MESSAGE_LIMIT = 48;
const MAX_PATH_LEN = 240;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

function optionalTurnIndex(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return undefined;
  return Math.trunc(value);
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function clipCodepoints(value: string, maxCodepoints: number): string {
  if (maxCodepoints <= 0) return '';
  if (value.length <= maxCodepoints) {
    return value;
  }
  let count = 0;
  let i = 0;
  while (i < value.length && count < maxCodepoints) {
    const hi = value.charCodeAt(i);
    const step =
      hi >= 0xd800 && hi <= 0xdbff && i + 1 < value.length
      && value.charCodeAt(i + 1) >= 0xdc00 && value.charCodeAt(i + 1) <= 0xdfff
        ? 2
        : 1;
    i += step;
    count += 1;
  }
  return value.slice(0, i);
}

export function countCodepoints(value: string): number {
  let count = 0;
  for (let i = 0; i < value.length; i += 1) {
    const hi = value.charCodeAt(i);
    if (
      hi >= 0xd800 && hi <= 0xdbff && i + 1 < value.length
      && value.charCodeAt(i + 1) >= 0xdc00 && value.charCodeAt(i + 1) <= 0xdfff
    ) {
      i += 1;
    }
    count += 1;
  }
  return count;
}

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? clipCodepoints(value, max) : '';
}

function optionalId(value: unknown, max = 160): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max || CONTROL_CHAR_RE.test(trimmed)) return undefined;
  return trimmed;
}

function statusOf(value: unknown, fallback: AgentRunStatus): AgentRunStatus {
  if (
    value === 'running'
    || value === 'waiting'
    || value === 'done'
    || value === 'interrupted'
    || value === 'idle'
    || value === 'history'
  ) {
    return value;
  }
  return fallback;
}

const HOST_CHATTER_LABEL = /^(?:tool|host):/;
const RAW_EXECUTION_ID = /^desktop\.exec\./;
const ACTIVE_SOURCE_SET = new Set<string>(ACTIVE_CREDENTIAL_SOURCES);
const HELD_HARNESS_SET = new Set<string>(HELD_FALLBACK_HARNESSES);

export interface HarnessReadinessBadge {
  readonly label: string;
  readonly tone: 'ready' | 'unverified' | 'signed_out' | 'missing';
}

/**
 * Honest compact status badge for a harness card.
 * `signedIn === null` always renders `'unverified'` (never `'installed'` or
 * masked behind a version number).
 */
export function describeHarnessReadinessBadge(card: {
  readonly installed: boolean;
  readonly signedIn: boolean | null;
  readonly version?: string;
}): HarnessReadinessBadge {
  if (!card.installed) {
    return { label: 'missing', tone: 'missing' };
  }
  if (card.signedIn === false) {
    return { label: 'signed out', tone: 'signed_out' };
  }
  if (card.signedIn === null) {
    return { label: 'unverified', tone: 'unverified' };
  }
  const version = card.version?.trim();
  return { label: version || 'signed in', tone: 'ready' };
}

export interface CompactTopBarSettingsInput {
  readonly providers?: Readonly<Partial<Record<string, {
    readonly enabled?: boolean;
    readonly binaryPath?: string;
    readonly launchArgs?: readonly string[];
    readonly authMode?: string;
    readonly apiKey?: {
      readonly kind: string;
      readonly configured?: boolean;
      readonly envVarName?: string;
    };
    readonly claudeApiKeyOnly?: boolean;
    readonly selectedModel?: string;
  }>>>;
  readonly fallback?: { readonly fallbackOrder?: readonly string[] };
  readonly provenance?: Readonly<Record<string, string>>;
}

/**
 * True when a held harness (`grok-build`, `claude-code`) has been explicitly
 * enabled or configured by the operator beyond untouched defaults.
 *
 * Rust `ProviderSettings::default_for` defaults `enabled` to `true` with
 * `provenance = 'default'`, so untouched defaults do not opt a held harness
 * into the compact top bar.
 */
export function isHeldHarnessExplicitlyEnabled(
  kind: string,
  effectiveSettings?: CompactTopBarSettingsInput | null,
): boolean {
  if (!HELD_HARNESS_SET.has(kind)) return true;
  if (!effectiveSettings) return false;
  const provider = effectiveSettings.providers?.[kind];
  if (!provider || provider.enabled === false) return false;

  const enabledProvenance = effectiveSettings.provenance?.[`providers.${kind}.enabled`];
  if (enabledProvenance && enabledProvenance !== 'default') return true;
  if (provider.binaryPath && provider.binaryPath.trim().length > 0) return true;
  if (Array.isArray(provider.launchArgs) && provider.launchArgs.length > 0) return true;
  if (provider.authMode === 'api_key') return true;
  if (provider.apiKey?.kind === 'keychain' && provider.apiKey.configured === true) return true;
  if (provider.apiKey?.kind === 'env_ref' && Boolean(provider.apiKey.envVarName?.trim())) return true;
  if (provider.claudeApiKeyOnly === true) return true;
  if (provider.selectedModel && provider.selectedModel.trim().length > 0) return true;
  if (effectiveSettings.fallback?.fallbackOrder?.includes(kind)) return true;
  return false;
}

/**
 * Filter harnesses for the compact top bar: first release shows Cursor + Agy;
 * held harnesses (`grok-build`, `claude-code`) are hidden unless selected,
 * active on the current thread, or explicitly enabled/configured.
 */
export function filterCompactTopBarHarnesses<T extends { readonly kind: string }>(
  cards: readonly T[],
  options: {
    readonly selectedHarness: string;
    readonly activeThreadHarness?: string | null;
    readonly effectiveSettings?: CompactTopBarSettingsInput | null;
    readonly enabledHeldHarnesses?: readonly string[];
  },
): T[] {
  const explicitSet = new Set(options.enabledHeldHarnesses ?? []);
  return cards.filter((card) => {
    if (!HELD_HARNESS_SET.has(card.kind)) return true;
    if (card.kind === options.selectedHarness) return true;
    if (options.activeThreadHarness && card.kind === options.activeThreadHarness) return true;
    if (explicitSet.has(card.kind)) return true;
    return isHeldHarnessExplicitlyEnabled(card.kind, options.effectiveSettings);
  });
}

/**
 * Decide whether the sign-in hint banner should be shown for the active harness.
 * Always hidden when the harness is verified signed in (unless an `auth_required`
 * refusal was just observed).
 */
export function shouldShowHarnessLoginHint(input: {
  readonly harnessCard: { readonly installed: boolean; readonly signedIn: boolean | null } | null;
  readonly catalogLoaded: boolean;
  readonly threadCount: number;
  readonly refusalReason: string | null;
}): boolean {
  if (input.refusalReason === 'auth_required') return true;
  if (input.harnessCard?.signedIn === true) return false;
  if (input.harnessCard?.signedIn === false) return true;
  return !input.catalogLoaded || input.threadCount === 0;
}

/**
 * Restore an optimistically cleared draft on failure without clobbering any
 * text the user typed in the meantime.
 */
export function restoreDraftIfEmpty(currentDraft: string, submittedDraft: string): string {
  return currentDraft.length > 0 ? currentDraft : submittedDraft;
}

/**
 * Seed a newly opened thread from `acp_open` into the live list if no
 * `nous://acp` event has created it yet, so draft-first sends select it
 * immediately while `acp_prompt` is in flight.
 */
export function ensureOpenedThread(
  threads: readonly AgentThread[],
  opened: {
    readonly executionId: string;
    readonly harness: string;
    readonly status?: string | null;
  },
): AgentThread[] {
  const execId = opened.executionId.trim();
  if (!execId) return [...threads];
  const nextStatus = statusOf(opened.status, 'waiting');
  const existingIdx = threads.findIndex((thread) => thread.executionId === execId);
  if (existingIdx >= 0) {
    const existing = threads[existingIdx];
    if (!existing) return [...threads];
    const updated: AgentThread = {
      ...existing,
      harness: existing.harness || opened.harness,
      historical: false,
    };
    return threads.map((thread, idx) => (idx === existingIdx ? updated : thread));
  }
  return [
    ...threads,
    {
      executionId: execId,
      title: 'New thread',
      status: nextStatus,
      harness: opened.harness,
      messages: [],
      tools: [],
      plan: [],
      files: [],
      permissions: [],
      step: '',
      historical: false,
    },
  ];
}

function parseActiveSource(value: unknown): ActiveCredentialSource | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return ACTIVE_SOURCE_SET.has(trimmed) ? (trimmed as ActiveCredentialSource) : undefined;
}

function upsertRecordedFact(
  facts: readonly ThreadRecordedFact[] | undefined,
  fact: ThreadRecordedFact,
): ThreadRecordedFact[] {
  const existing = facts ? [...facts] : [];
  const idx = existing.findIndex((item) => item.id === fact.id);
  if (idx >= 0) existing[idx] = fact;
  else existing.push(fact);
  return existing.length > 24 ? existing.slice(existing.length - 24) : existing;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function boundedCount(value: unknown): number {
  const n = finiteNumber(value);
  if (n === undefined || n < 0) return 0;
  return Math.min(10_000, Math.trunc(n));
}

function parseHandoffContextSummary(value: unknown): HandoffContextSummaryDto | undefined {
  if (!record(value)) return undefined;
  const fromHarness = optionalId(value.fromHarness, 32) ?? '';
  return {
    fromHarness,
    includesTask: value.includesTask === true,
    turnCount: boundedCount(value.turnCount),
    activeDecisionCount: boundedCount(value.activeDecisionCount),
    supersededDecisionCount: boundedCount(value.supersededDecisionCount),
    includesOpenItems: value.includesOpenItems === true,
    touchedPathCount: boundedCount(value.touchedPathCount),
  };
}

function optionalSha(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, 64) : undefined;
}

/** Classify a tool call into the 4 display buckets matching Rust `protocol.rs`. */
export function classifyToolCategory(
  name: string,
  explicitCategory?: string,
): 'read' | 'write' | 'command' | 'other' {
  const explicit = (explicitCategory ?? '').trim().toLowerCase();
  if (explicit === 'read' || explicit === 'write' || explicit === 'command' || explicit === 'other') {
    return explicit;
  }
  const lower = name.trim().toLowerCase();
  if (
    lower === 'read'
    || lower === 'view'
    || lower === 'grep'
    || lower === 'glob'
    || lower === 'search'
    || lower === 'list'
    || lower === 'open'
  ) {
    return 'read';
  }
  if (
    lower === 'edit'
    || lower === 'write'
    || lower === 'delete'
    || lower === 'move'
    || lower === 'patch'
    || lower === 'replace'
    || lower === 'create'
  ) {
    return 'write';
  }
  if (
    lower === 'bash'
    || lower === 'shell'
    || lower === 'terminal'
    || lower === 'execute'
    || lower === 'exec'
    || lower === 'run'
    || lower === 'command'
  ) {
    return 'command';
  }
  return 'other';
}

/** Normalize raw ACP tool statuses onto the 5 canonical UI lifecycle states. */
export function normalizeToolStatus(raw: string): AgentToolLifecycleState {
  const lower = raw.trim().toLowerCase();
  if (lower === 'completed' || lower === 'succeeded' || lower === 'done' || lower === 'ok') {
    return 'completed';
  }
  if (lower === 'failed' || lower === 'error') {
    return 'failed';
  }
  if (lower === 'declined' || lower === 'denied' || lower === 'rejected') {
    return 'declined';
  }
  if (lower === 'stopped' || lower === 'cancelled' || lower === 'canceled' || lower === 'interrupted') {
    return 'stopped';
  }
  return 'inProgress';
}

function isTerminalToolStatus(raw: string): boolean {
  return normalizeToolStatus(raw) !== 'inProgress';
}

/** Normalize a workspace-relative path, rejecting escapes, absolute paths, and control chars. */
export function normalizeRelativeWorkspacePath(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  if (CONTROL_CHAR_RE.test(raw)) return null;
  const norm = raw.replace(/\\/g, '/').trim().replace(/^\.\//, '');
  if (!norm || norm.length > MAX_PATH_LEN) return null;
  if (norm.startsWith('/') || /^[A-Za-z]:/.test(norm)) return null;
  const segments = norm.split('/');
  if (segments.some((seg) => !seg || seg === '.' || seg === '..')) return null;
  return norm;
}

/** Client-side display hint ONLY (Rust `permissions.rs` is sole permission authority). */
export function isSensitiveDisplayTarget(target: string): boolean {
  const norm = target.replace(/\\/g, '/').trim();
  if (!norm) return false;
  return norm
    .split('/')
    .filter((seg) => seg.length > 0 && seg !== '.')
    .some((seg) => {
      const lower = seg.trim().toLowerCase();
      return (
        lower === '.git'
        || lower === '.npmrc'
        || lower === '.pypirc'
        || lower === '.netrc'
        || lower.startsWith('.env')
        || lower.startsWith('id_rsa')
        || lower.startsWith('id_ed25519')
        || lower.startsWith('id_ecdsa')
        || lower.endsWith('.pem')
        || lower.endsWith('.key')
        || lower.endsWith('.p12')
        || lower.endsWith('.pfx')
        || lower.endsWith('.jks')
        || lower.endsWith('.keystore')
        || lower.includes('secret')
        || lower.includes('credentials')
      );
    });
}

/** OQ-2: true when an `agy` model identifier is a third-party `claude-*` model. */
export function isThirdPartyAgyModelId(modelId: string): boolean {
  return modelId.trim().toLowerCase().startsWith('claude-');
}

/** OQ-2: true when a config choice represents a third-party model exposed through `agy`. */
export function isThirdPartyAgyChoice(
  harness: string,
  option: Pick<AcpConfigOption, 'id' | 'category'>,
  choice: AcpConfigOptionChoice,
): boolean {
  if (harness !== 'agy') return false;
  if (option.id !== 'model' && option.category !== 'model') return false;
  return (
    isThirdPartyAgyModelId(choice.id)
    || (choice.description?.includes(THIRD_PARTY_AGY_BADGE) ?? false)
    || choice.label.includes(THIRD_PARTY_AGY_BADGE)
  );
}

/** Format a config choice label cleanly, separating any third-party-via-agy badge. */
export function describeConfigOptionChoice(
  harness: string,
  option: Pick<AcpConfigOption, 'id' | 'category'>,
  choice: AcpConfigOptionChoice,
): { readonly label: string; readonly isThirdPartyAgy: boolean; readonly badge: string | null } {
  const isThirdPartyAgy = isThirdPartyAgyChoice(harness, option, choice);
  const cleanedLabel = choice.label
    .replace(/\s*\(third-party via agy\)\s*/gi, '')
    .trim() || choice.id;
  return {
    label: cleanedLabel,
    isThirdPartyAgy,
    badge: isThirdPartyAgy ? THIRD_PARTY_AGY_BADGE : null,
  };
}

/**
 * Filter advertised options for display per `OQ-2`:
 * `hideThirdPartyAgyModels` defaults to `false` (show `claude-*` badged `"third-party via agy"`).
 * Only hides `claude-*` on `agy` when explicitly enabled.
 */
export function filterVisibleConfigOption(
  harness: string,
  option: AcpConfigOption,
  hideThirdPartyAgyModels = false,
): AcpConfigOption {
  if (harness === 'claude-code' && (option.id === 'mode' || option.category === 'mode')) {
    const visible = option.options.filter((choice) => !/bypass/i.test(choice.id));
    const currentAllowed = option.currentValue
      && visible.some((choice) => choice.id === option.currentValue);
    return {
      ...option,
      currentValue: currentAllowed ? option.currentValue : visible[0]?.id,
      options: visible,
    };
  }
  if (harness !== 'agy' || (option.id !== 'model' && option.category !== 'model')) {
    return option;
  }
  if (!hideThirdPartyAgyModels) {
    return option;
  }
  const visible = option.options.filter((choice) => !isThirdPartyAgyChoice(harness, option, choice));
  const currentAllowed = option.currentValue
    && visible.some((choice) => choice.id === option.currentValue);
  return {
    ...option,
    currentValue: currentAllowed ? option.currentValue : undefined,
    options: visible,
  };
}

/**
 * Pick a safe non-third-party default choice for a config option (`OQ-2`).
 * Never returns a `claude-*` or other third-party-via-agy model as default.
 */
export function pickSafeDefaultConfigChoice(
  harness: string,
  option: AcpConfigOption,
): AcpConfigOptionChoice | null {
  if (harness === 'agy' && (option.id === 'model' || option.category === 'model')) {
    const gemini = option.options.find(
      (choice) => !isThirdPartyAgyChoice(harness, option, choice)
        && choice.id.trim().toLowerCase().startsWith('gemini'),
    );
    if (gemini) return gemini;
    return option.options.find((choice) => !isThirdPartyAgyChoice(harness, option, choice)) ?? null;
  }
  return option.options[0] ?? null;
}

/**
 * Resolve the controlled `<select>` value for a config option (`OQ-2`).
 *
 * - Safe non-third-party `currentValue` choices are returned directly.
 * - A third-party-via-agy choice (e.g. `claude-*` on `agy`) is returned ONLY
 *   when `explicitlyPickedValue` matches that exact choice id (explicit
 *   operator selection).
 * - Whenever `currentValue` is unset, dropped by an options update, or an
 *   unpicked third-party-via-agy choice, falls back to
 *   `pickSafeDefaultConfigChoice(harness, option)?.id ?? ''` — never silently
 *   selecting a third-party-via-agy model.
 */
export function resolveConfigOptionDisplayValue(
  harness: string,
  option: AcpConfigOption,
  explicitlyPickedValue?: string | null,
): string {
  const current = option.currentValue?.trim() ?? '';
  const matched = current
    ? option.options.find((choice) => choice.id === current)
    : undefined;
  if (matched) {
    if (!isThirdPartyAgyChoice(harness, option, matched)) {
      return matched.id;
    }
    if (
      explicitlyPickedValue !== undefined
      && explicitlyPickedValue !== null
      && explicitlyPickedValue === matched.id
    ) {
      return matched.id;
    }
  }
  return pickSafeDefaultConfigChoice(harness, option)?.id ?? '';
}

/** OQ-2: true when a legacy `acp_models` choice is a third-party-via-agy model. */
export function isThirdPartyAgyModelOption(
  harness: string,
  option: { readonly id: string; readonly label: string },
): boolean {
  if (harness !== 'agy') return false;
  return (
    isThirdPartyAgyModelId(option.id)
    || option.label.includes(THIRD_PARTY_AGY_BADGE)
  );
}

/** OQ-2 safe-default selection for the legacy `acp_models` fallback `<select>`. */
export function resolveLegacyModelDisplayValue(
  harness: string,
  currentModel: string,
  options: readonly { readonly id: string; readonly label: string }[],
  explicitlyPickedModel?: string | null,
): string {
  const matched = options.find((opt) => opt.id === currentModel);
  if (matched) {
    if (!isThirdPartyAgyModelOption(harness, matched)) {
      return matched.id;
    }
    if (
      explicitlyPickedModel !== undefined
      && explicitlyPickedModel !== null
      && explicitlyPickedModel === matched.id
    ) {
      return matched.id;
    }
  }
  if (harness === 'agy') {
    const gemini = options.find(
      (opt) => !isThirdPartyAgyModelOption(harness, opt)
        && opt.id.trim().toLowerCase().startsWith('gemini'),
    );
    if (gemini) return gemini.id;
    const safe = options.find((opt) => !isThirdPartyAgyModelOption(harness, opt));
    return safe?.id ?? '';
  }
  return options.some((opt) => opt.id === 'default') ? 'default' : (options[0]?.id ?? '');
}

/** Parse `"used/size"` usage text into a percentage pill summary (amber >= 75%, red >= 90%). */
export function parseContextUsage(usage: string | undefined): ContextUsageSummary | null {
  if (!usage) return null;
  const match = /^\s*(\d+)\s*\/\s*(\d+)\s*$/.exec(usage);
  if (!match) return null;
  const used = Number(match[1]);
  const size = Number(match[2]);
  if (!Number.isFinite(used) || !Number.isFinite(size) || size <= 0 || used < 0) return null;
  const percent = Math.min(100, Math.max(0, Math.round((used / size) * 100)));
  const tone: ContextUsageSummary['tone'] =
    percent >= 90 ? 'critical' : percent >= 75 ? 'warn' : 'normal';
  return {
    used,
    size,
    percent,
    tone,
    label: `${percent}%`,
  };
}

/** Format thinking duration milliseconds for live pulsing and collapsed summary chips. */
export function formatThinkingDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0.0s';
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)}s`;
  const totalSeconds = Math.round(ms / 1000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const rem = totalSeconds % 60;
  return rem > 0 ? `${minutes}m ${rem}s` : `${minutes}m`;
}

/** Select the best harness optionId for Approve / Decline in `AgentPermissionBar`. */
export function pickPermissionOptionId(
  options: readonly AcpPermissionOptionDto[],
  mode: 'allow' | 'decline',
): string {
  const isAllowAlways = (opt: AcpPermissionOptionDto): boolean => {
    const kind = (opt.kind ?? '').toLowerCase();
    const id = opt.optionId.toLowerCase();
    return (
      kind === 'allow_always'
      || kind === 'allow-always'
      || id === 'allow_always'
      || id === 'allow-always'
      || id.includes('allow_always')
      || id.includes('allow-always')
      || id.includes('always_allow')
      || id.includes('always-allow')
      || id.includes('bypass')
    );
  };
  const isReject = (opt: AcpPermissionOptionDto): boolean => {
    const kind = (opt.kind ?? '').toLowerCase();
    const id = opt.optionId.toLowerCase();
    return (
      kind.includes('reject')
      || kind.includes('deny')
      || kind.includes('cancel')
      || id.includes('reject')
      || id.includes('deny')
      || id.includes('decline')
      || id.includes('cancel')
    );
  };
  if (mode === 'decline') {
    const rejectOnce = options.find((opt) => (opt.kind ?? '').toLowerCase() === 'reject_once');
    if (rejectOnce) return rejectOnce.optionId;
    const anyReject = options.find(isReject);
    return anyReject?.optionId ?? 'decline';
  }
  const allowOnce = options.find((opt) => {
    if (isAllowAlways(opt) || isReject(opt)) return false;
    const kind = (opt.kind ?? '').toLowerCase();
    const id = opt.optionId.toLowerCase();
    return (
      kind === 'allow_once'
      || kind === 'allow-once'
      || id === 'allow_once'
      || id === 'allow-once'
      || id.includes('allow_once')
      || id.includes('allow-once')
    );
  });
  if (allowOnce) return allowOnce.optionId;
  const anyAllow = options.find((opt) => {
    if (isReject(opt) || isAllowAlways(opt)) return false;
    const kind = (opt.kind ?? '').toLowerCase();
    const id = opt.optionId.toLowerCase();
    return kind.includes('allow') || id.includes('allow') || id.includes('approve');
  });
  if (anyAllow) return anyAllow.optionId;
  const nonReject = options.find((opt) => !isReject(opt) && !isAllowAlways(opt));
  return nonReject?.optionId ?? 'allow';
}

export function parseConfigOptions(value: unknown): AcpConfigOption[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 16).flatMap((item) => {
    if (!record(item) || typeof item.id !== 'string') return [];
    const label = typeof item.label === 'string'
      ? item.label
      : typeof item.name === 'string'
        ? item.name
        : item.id;
    const options = Array.isArray(item.options)
      ? item.options.slice(0, 64).flatMap((choice) => {
          if (!record(choice)) return [];
          const choiceId = typeof choice.id === 'string'
            ? choice.id
            : typeof choice.value === 'string'
              ? choice.value
              : typeof choice.modelId === 'string'
                ? choice.modelId
                : '';
          if (!choiceId) return [];
          const choiceLabel = typeof choice.label === 'string'
            ? choice.label
            : typeof choice.name === 'string'
              ? choice.name
              : choiceId;
          return [{
            id: choiceId.slice(0, 120),
            label: choiceLabel.slice(0, 80),
            description: typeof choice.description === 'string' ? choice.description.slice(0, 160) : undefined,
          }];
        })
      : [];
    return [{
      id: item.id.slice(0, 80),
      label: label.slice(0, 80),
      category: text(item.category, 40) || item.id.slice(0, 40),
      type: text(item.type, 40) || 'select',
      currentValue: typeof item.currentValue === 'string' ? item.currentValue.slice(0, 120) : undefined,
      options,
    }];
  });
}

function parsePermissionOptions(value: unknown): AcpPermissionOptionDto[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 8).flatMap((opt) => {
    if (!record(opt)) return [];
    const optionId = optionalId(opt.optionId ?? opt.id, 80);
    if (!optionId) return [];
    const label = typeof opt.label === 'string'
      ? opt.label.slice(0, 80)
      : typeof opt.name === 'string'
        ? opt.name.slice(0, 80)
        : undefined;
    const kind = typeof opt.kind === 'string' ? opt.kind.slice(0, 40) : undefined;
    return [{ optionId, ...(label ? { label } : {}), ...(kind ? { kind } : {}) }];
  });
}

function parsePendingPermission(
  raw: Record<string, unknown>,
  fallbackExecutionId: string,
): AgentPendingPermission | null {
  const executionId = optionalId(raw.executionId) ?? fallbackExecutionId;
  if (!executionId) return null;
  const requestId = optionalId(raw.requestId, 120);
  if (!requestId) return null;
  const title = text(raw.title, 80) || 'Permission';
  const target = text(raw.target, 120);
  const category = text(raw.category, 24) || 'permission';
  const reasonCode = typeof raw.reasonCode === 'string' ? raw.reasonCode.slice(0, 48) : undefined;
  const toolKind = typeof raw.toolKind === 'string' ? raw.toolKind.slice(0, 24) : undefined;
  const allowThreadOption = typeof raw.allowThreadOption === 'boolean'
    ? raw.allowThreadOption
    : reasonCode === 'sensitive_file'
      ? false
      : !isSensitiveDisplayTarget(target);
  const options = parsePermissionOptions(raw.options);
  return {
    requestId,
    executionId,
    title,
    category,
    target,
    ...(reasonCode ? { reasonCode } : {}),
    ...(toolKind ? { toolKind } : {}),
    allowThreadOption,
    options,
  };
}

function parseFiles(value: unknown): AgentFile[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((file) => {
    if (!record(file)) return [];
    const normalized = normalizeRelativeWorkspacePath(file.path);
    if (!normalized) return [];
    return [{ path: normalized, status: text(file.status, 20) }];
  });
}

function humanHistoryTitle(label: string, executionId: string): string {
  const title = label.trim().slice(0, 80);
  if (!title || title === executionId || RAW_EXECUTION_ID.test(title)) return 'Recorded work';
  return title;
}

/**
 * Coalesce streamed message chunks matching Rust `protocol::push_message_with_id`:
 * - When `messageId` is present, merge onto the most recent same-role message
 *   with that `messageId` in the current turn (stopping at a `user` boundary).
 * - When `messageId` is absent, merge onto the last message if role matches
 *   and the last message also has no `messageId`.
 */
function appendMessage(
  messages: AgentMessage[],
  role: AgentRole,
  chunk: string,
  messageId?: string,
  turnIndex?: number,
): AgentMessage[] {
  if (!chunk) return messages;
  const next = messages.slice();
  if (messageId) {
    for (let i = next.length - 1; i >= 0; i -= 1) {
      const msg = next[i];
      if (!msg) continue;
      if (role !== 'user' && msg.role === 'user') break;
      if (msg.role === role && msg.messageId === messageId) {
        if (countCodepoints(msg.text) < TEXT_LIMIT) {
          const resolvedTurn = msg.turnIndex ?? turnIndex;
          next[i] = {
            role,
            text: clipCodepoints(msg.text + chunk, TEXT_LIMIT),
            messageId,
            ...(resolvedTurn !== undefined ? { turnIndex: resolvedTurn } : {}),
          };
        }
        return next;
      }
    }
  } else {
    const last = next[next.length - 1];
    const sameTurn = last?.turnIndex === turnIndex;
    if (last && last.role === role && !last.messageId && sameTurn && countCodepoints(last.text) < TEXT_LIMIT) {
      const resolvedTurn = last.turnIndex ?? turnIndex;
      next[next.length - 1] = {
        role,
        text: clipCodepoints(last.text + chunk, TEXT_LIMIT),
        ...(resolvedTurn !== undefined ? { turnIndex: resolvedTurn } : {}),
      };
      return next;
    }
  }
  next.push({
    role,
    text: clipCodepoints(chunk, TEXT_LIMIT),
    ...(messageId ? { messageId } : {}),
    ...(turnIndex !== undefined ? { turnIndex } : {}),
  });
  return next.length > MESSAGE_LIMIT ? next.slice(next.length - MESSAGE_LIMIT) : next;
}

function settleThinking(thread: AgentThread, nowMs: number): AgentThread {
  if (!thread.thinkingActive) return thread;
  const elapsed = thread.thinkingStartedAt !== undefined
    ? Math.max(0, nowMs - thread.thinkingStartedAt)
    : 0;
  return {
    ...thread,
    thinkingActive: false,
    thinkingStartedAt: undefined,
    thinkingMs: (thread.thinkingMs ?? 0) + elapsed,
  };
}

function upsertFileList(
  files: readonly AgentFile[],
  path: string,
  status: string,
  preserveOpened: boolean,
): AgentFile[] {
  const index = files.findIndex((item) => item.path === path);
  if (index >= 0) {
    if (preserveOpened && files[index]?.status === 'opened') return [...files];
    return files.map((item, idx) => (idx === index ? { ...item, status } : item));
  }
  return [...files, { path, status }];
}

/** Apply one `nous://acp` payload. Unknown payloads leave the list unchanged. */
export function applyAcpUpdate(
  threads: readonly AgentThread[],
  payload: unknown,
  nowMs: number = Date.now(),
): AgentThread[] {
  if (!record(payload) || typeof payload.executionId !== 'string') return [...threads];
  const executionId = payload.executionId;
  const index = threads.findIndex((thread) => thread.executionId === executionId);
  const current: AgentThread = index >= 0
    ? threads[index]
    : {
        executionId,
        title: 'New thread',
        status: 'idle',
        harness: '',
        messages: [],
        tools: [],
        plan: [],
        files: [],
        permissions: [],
        step: '',
      };
  const nextStatus = statusOf(payload.status, current.status);
  const leftRunning = current.status === 'running' && nextStatus !== 'running';
  let next: AgentThread = {
    ...current,
    status: nextStatus,
    step: leftRunning || nextStatus === 'done' || nextStatus === 'interrupted' ? '' : current.step,
  };
  if (leftRunning || nextStatus === 'done' || nextStatus === 'interrupted') {
    next = settleThinking(next, nowMs);
  }

  if (payload.kind === 'message') {
    const role: AgentRole = payload.role === 'user' || payload.role === 'thought' ? payload.role : 'agent';
    const messageId = optionalId(payload.messageId);
    const turnIndex = optionalTurnIndex(payload.turnIndex);
    next = {
      ...next,
      ...(role === 'user' ? { lastError: null } : {}),
      messages: appendMessage(next.messages, role, text(payload.text, TEXT_LIMIT), messageId, turnIndex),
    };
    if (role === 'thought') {
      next = {
        ...next,
        thinkingActive: true,
        thinkingStartedAt: next.thinkingActive ? (next.thinkingStartedAt ?? nowMs) : nowMs,
      };
    } else if (role === 'agent') {
      next = settleThinking(next, nowMs);
    }
    if (role === 'user' && next.title === 'New thread') {
      const title = text(payload.text, 48).trim();
      if (title) next = { ...next, title };
    }
  } else if (payload.kind === 'tool') {
    next = settleThinking(next, nowMs);
    const id = text(payload.toolId, 160) || 'tool';
    const tools = next.tools.slice();
    const toolIndex = tools.findIndex((item) => item.id === id);
    const previous = toolIndex >= 0 ? tools[toolIndex] : undefined;
    const toolName = text(payload.toolName, 40) || previous?.name || 'tool';
    const explicitCat = text(payload.toolCategory ?? payload.category, 24) || previous?.category;
    const category = classifyToolCategory(toolName, explicitCat);
    const turnIndex = optionalTurnIndex(payload.turnIndex) ?? previous?.turnIndex;
    const tool: AgentTool = {
      id,
      name: toolName,
      category,
      title: text(payload.title, 80) || previous?.title || toolName || 'tool',
      status: text(payload.status, 20) || previous?.status || 'running',
      target: text(payload.target, 120) || previous?.target || '',
      diff: text(payload.diff, 4_000) || previous?.diff,
      sha: text(payload.sha, 40) || previous?.sha,
      ...(turnIndex !== undefined ? { turnIndex } : {}),
    };
    if (toolIndex >= 0) tools[toolIndex] = tool;
    else tools.push(tool);

    let files = next.files;
    let openedFiles = next.openedFiles;
    let editedFiles = next.editedFiles;
    const normalizedPath = normalizeRelativeWorkspacePath(payload.path);
    if (normalizedPath) {
      const isRead = payload.opened === true || category === 'read';
      const fileStatus = isRead ? 'opened' : tool.status;
      files = upsertFileList(files, normalizedPath, fileStatus, true);
      if (isRead) {
        openedFiles = upsertFileList(openedFiles ?? [], normalizedPath, 'opened', true);
      } else if (category === 'write') {
        editedFiles = upsertFileList(editedFiles ?? [], normalizedPath, tool.status, false);
      }
    }
    const nextHeadSha = tool.sha && tool.sha.length >= 7 ? tool.sha : next.headSha;
    const nextRecordedFacts = isTerminalToolStatus(tool.status)
      ? upsertRecordedFact(next.recordedFacts, {
          id: `tool:${tool.id}`,
          label: tool.title,
          category,
          status: normalizeToolStatus(tool.status),
          ...(normalizedPath ? { path: normalizedPath } : {}),
          ...(tool.sha && tool.sha.length >= 7 ? { headSha: tool.sha } : {}),
        })
      : next.recordedFacts;
    next = {
      ...next,
      tools,
      files,
      ...(openedFiles ? { openedFiles } : {}),
      ...(editedFiles ? { editedFiles } : {}),
      ...(nextHeadSha ? { headSha: nextHeadSha } : {}),
      ...(nextRecordedFacts ? { recordedFacts: nextRecordedFacts } : {}),
      step: isTerminalToolStatus(tool.status) ? '' : tool.title,
    };
  } else if (payload.kind === 'permission') {
    const title = text(payload.title, 80) || 'Permission';
    const decision = text(payload.decision, 20) || 'allowed';
    const reqId = optionalId(payload.requestId, 120);

    let pendingPermissions = next.pendingPermissions ?? [];
    if (decision !== 'pending' && reqId && pendingPermissions.length > 0) {
      pendingPermissions = pendingPermissions.filter((item) => item.requestId !== reqId);
    }
    const settled = next.permissions.filter((item) => item.decision !== 'pending');
    const pendingRows: AgentPermission[] = pendingPermissions.map((item) => ({
      title: item.title,
      decision: 'pending',
    }));
    const permissions = decision === 'pending'
      ? [...settled, ...pendingRows, { title, decision: 'pending' }].slice(-12)
      : [...settled, { title, decision }, ...pendingRows].slice(-12);
    const nextRecordedFacts = decision !== 'pending'
      ? upsertRecordedFact(next.recordedFacts, {
          id: `perm:${reqId ?? `${title}:${next.permissions.length}`}`,
          label: title,
          category: 'permission',
          status: decision,
        })
      : next.recordedFacts;
    next = {
      ...next,
      step: pendingPermissions[0]?.title ?? (decision === 'pending' ? title : ''),
      permissions,
      ...(next.pendingPermissions !== undefined || pendingPermissions.length > 0
        ? { pendingPermissions }
        : {}),
      ...(nextRecordedFacts ? { recordedFacts: nextRecordedFacts } : {}),
    };
  } else if (payload.kind === 'permission_pending') {
    const title = text(payload.title, 80) || 'Permission';
    const parsedPending = parsePendingPermission(payload, executionId);
    const existingPending = next.pendingPermissions ?? [];
    const pendingPermissions = parsedPending
      ? [
          ...existingPending.filter((item) => item.requestId !== parsedPending.requestId),
          parsedPending,
        ].slice(-12)
      : existingPending;
    next = {
      ...next,
      step: title,
      permissions: [...next.permissions, { title, decision: 'pending' }].slice(-12),
      ...(parsedPending || next.pendingPermissions !== undefined
        ? { pendingPermissions }
        : {}),
    };
  } else if (payload.kind === 'config_options') {
    const parsed = parseConfigOptions(payload.configOptions);
    const modelOpt = parsed.find((opt) => opt.id === 'model' || opt.category === 'model');
    next = {
      ...next,
      configOptions: parsed,
      ...(modelOpt?.currentValue ? { model: modelOpt.currentValue } : {}),
    };
  } else if (payload.kind === 'config_option_patch') {
    const configId = optionalId(payload.configId, 80);
    const value = text(payload.value, 120);
    if (configId && value) {
      const existing = next.configOptions ?? [];
      const hasExisting = existing.some((opt) => opt.id === configId);
      const updatedConfig = hasExisting
        ? existing.map((opt) =>
            opt.id === configId ? { ...opt, currentValue: value } : opt,
          )
        : [
            ...existing,
            {
              id: configId,
              label: configId === 'mode' ? 'Mode' : configId,
              category: configId,
              type: 'select',
              currentValue: value,
              options: [{ id: value, label: value }],
            },
          ];
      next = {
        ...next,
        configOptions: updatedConfig,
        ...(configId === 'model' ? { model: value } : {}),
      };
    }
  } else if (payload.kind === 'title') {
    const title = text(payload.title, 80);
    if (title) next = { ...next, title };
  } else if (payload.kind === 'usage') {
    next = { ...next, usage: text(payload.text, 40) };
  } else if (payload.kind === 'model') {
    const modelValue = text(payload.text, 120);
    const updatedConfig = next.configOptions?.map((opt) =>
      opt.id === 'model' || opt.category === 'model'
        ? { ...opt, currentValue: modelValue }
        : opt,
    );
    next = {
      ...next,
      model: modelValue,
      ...(updatedConfig ? { configOptions: updatedConfig } : {}),
    };
  } else if (payload.kind === 'plan' && Array.isArray(payload.entries)) {
    const plan = payload.entries.slice(0, 12).flatMap((entry) => {
      if (!record(entry) || typeof entry.title !== 'string') return [];
      return [{ title: entry.title.slice(0, 80), status: text(entry.status, 20) || 'pending' }];
    });
    const nextRecordedFacts = plan.length > 0
      ? upsertRecordedFact(next.recordedFacts, {
          id: 'plan:latest',
          label: `Plan updated (${plan.length} ${plan.length === 1 ? 'step' : 'steps'})`,
          category: 'plan',
          status: 'recorded',
        })
      : next.recordedFacts;
    next = {
      ...next,
      plan,
      ...(nextRecordedFacts ? { recordedFacts: nextRecordedFacts } : {}),
    };
  } else if (payload.kind === 'context_status') {
    const k5Attached = payload.k5Attached === true;
    const capsuleId = k5Attached ? (optionalId(payload.capsuleId) ?? null) : null;
    const handoff = parseHandoffContextSummary(payload.handoff);
    next = {
      ...next,
      k5Attached,
      k5CapsuleId: capsuleId,
      ...(handoff ? { handoffContext: handoff } : {}),
    };
  } else if (payload.kind === 'thread_continued') {
    const priorExecutionId = optionalId(payload.priorExecutionId) ?? next.priorExecutionId ?? null;
    const fromHarness = text(payload.fromHarness, 32);
    const toHarness = text(payload.toHarness, 32);
    const activeSource = parseActiveSource(payload.activeSource);
    const handoff = parseHandoffContextSummary(payload.handoff);
    const nextRecordedFacts = upsertRecordedFact(next.recordedFacts, {
      id: `continued:${priorExecutionId ?? executionId}`,
      label: fromHarness && toHarness
        ? `Continued from ${fromHarness} to ${toHarness}`
        : 'Thread continued',
      category: 'session',
      status: 'continued',
      ...(activeSource ? { activeSource } : {}),
    });
    next = {
      ...next,
      ...(priorExecutionId ? { priorExecutionId } : {}),
      ...(toHarness ? { harness: toHarness } : {}),
      ...(activeSource ? { activeSource } : {}),
      ...(handoff ? { handoffContext: handoff } : {}),
      recordedFacts: nextRecordedFacts,
    };
  } else if (payload.kind === 'fallback_replay_pending') {
    const requestId = optionalId(payload.requestId, 120);
    const fromHarness = text(payload.fromHarness, 32);
    const toHarness = text(payload.toHarness, 32);
    const reasonCode = text(payload.reasonCode, 48);
    if (requestId && fromHarness && toHarness) {
      const ctx = record(payload.contextScope) ? payload.contextScope : {};
      next = {
        ...next,
        pendingFallbackReplay: {
          executionId,
          kind: 'fallback_replay_pending',
          requestId,
          fromHarness: fromHarness as FallbackReplayPendingPayload['fromHarness'],
          toHarness: toHarness as FallbackReplayPendingPayload['toHarness'],
          reasonCode,
          promptBytes: finiteNumber(payload.promptBytes) ?? 0,
          contextScope: {
            includesPrompt: true,
            includesK5StartContext: ctx.includesK5StartContext === true,
            includesRehydratedSummary: ctx.includesRehydratedSummary === true,
          },
          expiresInMs: finiteNumber(payload.expiresInMs) ?? 60_000,
        },
      };
    }
  } else if (payload.kind === 'fallback_replay_cancelled') {
    const fromHarness = text(payload.fromHarness, 32);
    const toHarness = text(payload.toHarness, 32);
    const reasonCode = text(payload.reasonCode, 48) || 'consent_required';
    const nextRecordedFacts = toHarness
      ? upsertRecordedFact(next.recordedFacts, {
          id: `fallback-cancelled:${optionalId(payload.requestId, 120) ?? toHarness}`,
          label: `Fallback replay declined (${fromHarness || next.harness || 'harness'} → ${toHarness})`,
          category: 'fallback',
          status: 'cancelled',
        })
      : next.recordedFacts;
    next = {
      ...next,
      pendingFallbackReplay: null,
      ...(toHarness
        ? {
            fallbackNotice: {
              kind: 'cancelled',
              fromHarness: fromHarness || next.harness,
              toHarness,
              reasonCode,
            },
          }
        : {}),
      ...(nextRecordedFacts ? { recordedFacts: nextRecordedFacts } : {}),
    };
  } else if (payload.kind === 'provider_fallback') {
    const fromHarness = text(payload.fromHarness, 32);
    const toHarness = text(payload.toHarness, 32);
    const reasonCode = text(payload.reasonCode, 48) || 'provider_error';
    const activeSource = parseActiveSource(payload.activeSource) ?? 'none';
    const validBoundary = Boolean(fromHarness && toHarness && fromHarness !== toHarness);
    const nextRecordedFacts = validBoundary
      ? upsertRecordedFact(next.recordedFacts, {
          id: `fallback:${fromHarness}:${toHarness}:${reasonCode}`,
          label: `Provider fallback ${fromHarness} → ${toHarness} (${reasonCode})`,
          category: 'fallback',
          status: 'confirmed',
          activeSource,
        })
      : next.recordedFacts;
    next = {
      ...next,
      pendingFallbackReplay: null,
      ...(validBoundary ? { harness: toHarness, activeSource } : {}),
      ...(validBoundary
        ? {
            fallbackNotice: {
              kind: 'confirmed',
              fromHarness,
              toHarness,
              reasonCode,
              activeSource,
            },
          }
        : {}),
      ...(nextRecordedFacts ? { recordedFacts: nextRecordedFacts } : {}),
    };
  } else if (payload.kind === 'error') {
    const reason = optionalId(payload.reason, 64) ?? 'harness_error';
    const harnessForCopy = text(payload.harness, 32) || next.harness;
    const rawMsg = text(payload.message, 200).replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
    const resetAt = optionalId(payload.resetAt, 64);
    const code = finiteNumber(payload.code);
    const providerCode = optionalId(payload.providerCode, 64);
    const message =
      describeAcpRefusal(reason, harnessForCopy, {
        resetAt,
        errorMessage: rawMsg || null,
        errorCode: code ?? null,
      }) ?? (rawMsg || 'The harness reported an error.');
    next = {
      ...next,
      lastError: {
        reason,
        message,
        ...(code !== undefined ? { code: Math.trunc(code) } : {}),
        ...(providerCode ? { providerCode } : {}),
        ...(resetAt ? { resetAt } : {}),
      },
    };
  } else if (payload.kind === 'queue') {
    const queuedPrompts = boundedCount(payload.queuedPrompts);
    const queuedMessages = Array.isArray(payload.queuedMessages)
      ? payload.queuedMessages
          .slice(0, 8)
          .flatMap((entry) => {
            if (typeof entry !== 'string') return [];
            const cleaned = entry.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200);
            return cleaned ? [cleaned] : [];
          })
      : [];
    next = {
      ...next,
      queuedPrompts,
      queuedMessages,
    };
  }

  const copy = threads.slice();
  if (index >= 0) copy[index] = next;
  else copy.push(next);
  return copy;
}

/** Hydrate pending interactive permissions from `invoke('acp_pending_permissions')`. */
export function applyPendingPermissionsSnapshot(
  threads: readonly AgentThread[],
  rawDtos: unknown,
): AgentThread[] {
  if (!Array.isArray(rawDtos)) return [...threads];
  const byExecution = new Map<string, AgentPendingPermission[]>();
  for (const item of rawDtos) {
    if (!record(item)) continue;
    const parsed = parsePendingPermission(item, '');
    if (!parsed) continue;
    const list = byExecution.get(parsed.executionId) ?? [];
    list.push(parsed);
    byExecution.set(parsed.executionId, list);
  }
  return threads.map((thread) => {
    if (thread.historical) return thread;
    const pending = byExecution.get(thread.executionId) ?? [];
    const settled = thread.permissions.filter((item) => item.decision !== 'pending');
    const pendingRows: AgentPermission[] = pending.map((item) => ({
      title: item.title,
      decision: 'pending',
    }));
    return {
      ...thread,
      pendingPermissions: pending,
      permissions: [...settled, ...pendingRows].slice(-12),
      step: pending.length > 0 ? (pending[0]?.title ?? thread.step) : thread.step,
    };
  });
}

/** Optimistically clear one pending permission request after `acp_respond_permission`. */
export function removePendingPermission(
  threads: readonly AgentThread[],
  executionId: string,
  requestId: string,
): AgentThread[] {
  return threads.map((thread) => {
    if (thread.executionId !== executionId) return thread;
    const remaining = (thread.pendingPermissions ?? []).filter(
      (item) => item.requestId !== requestId,
    );
    const settled = thread.permissions.filter((item) => item.decision !== 'pending');
    const pendingRows: AgentPermission[] = remaining.map((item) => ({
      title: item.title,
      decision: 'pending',
    }));
    return {
      ...thread,
      pendingPermissions: remaining,
      permissions: [...settled, ...pendingRows].slice(-12),
      step: remaining[0]?.title ?? (thread.status === 'running' ? thread.step : ''),
    };
  });
}

/** Parse and validate a `GitSnapshot` returned by `invoke('acp_git_snapshot')`. */
export function parseGitSnapshot(raw: unknown): GitSnapshot | null {
  if (!record(raw)) return null;
  const branch = text(raw.branch, 120);
  const baseSha = optionalSha(raw.baseSha) ?? null;
  const headSha = optionalSha(raw.headSha) ?? null;
  const aheadCommits: GitCommitSummary[] = Array.isArray(raw.aheadCommits)
    ? raw.aheadCommits.slice(0, 10).flatMap((item) => {
        if (!record(item) || typeof item.sha !== 'string') return [];
        const sha = item.sha.trim().slice(0, 40);
        if (sha.length < 7) return [];
        return [{
          sha,
          shortSha: typeof item.shortSha === 'string' && item.shortSha
            ? item.shortSha.slice(0, 12)
            : sha.slice(0, 7),
          subject: text(item.subject, 120),
        }];
      })
    : [];
  const changedFiles: GitChangedFile[] = Array.isArray(raw.changedFiles)
    ? raw.changedFiles.slice(0, 200).flatMap((item) => {
        if (!record(item)) return [];
        const path = normalizeRelativeWorkspacePath(item.path);
        if (!path || isSensitiveDisplayTarget(path)) return [];
        return [{
          path,
          status: text(item.status, 20) || 'modified',
          additions: Math.max(0, Math.trunc(finiteNumber(item.additions) ?? 0)),
          deletions: Math.max(0, Math.trunc(finiteNumber(item.deletions) ?? 0)),
        }];
      })
    : [];
  const sensitiveChangedFiles: string[] = Array.isArray(raw.sensitiveChangedFiles)
    ? Array.from(
        new Set(
          raw.sensitiveChangedFiles.slice(0, 64).flatMap((item) => {
            const path = normalizeRelativeWorkspacePath(item);
            return path ? [path] : [];
          }),
        ),
      )
    : [];
  return { branch, baseSha, headSha, aheadCommits, changedFiles, sensitiveChangedFiles };
}

/** Attach transient Channel-1 git snapshot and update thread base/head SHAs. */
export function applyGitSnapshot(
  threads: readonly AgentThread[],
  executionId: string,
  snapshot: GitSnapshot | null,
): AgentThread[] {
  return threads.map((thread) => {
    if (thread.executionId !== executionId) return thread;
    return {
      ...thread,
      gitSnapshot: snapshot,
      baseSha: snapshot?.baseSha ?? thread.baseSha,
      headSha: snapshot?.headSha ?? thread.headSha,
    };
  });
}

function carried<T>(present: boolean, snapshotValue: T, priorValue: T | undefined): T | undefined {
  return present ? snapshotValue : priorValue;
}

/**
 * Replace the live list from host snapshots.
 *
 * Client-side permissions, the current step, and the selected model are not
 * on the snapshot, so a refresh keeps them. Files, thinking metrics, SHAs,
 * and config options come from the snapshot when it carries the field and
 * stay as they were when the field is absent.
 */
export function replaceThreads(snapshots: unknown, previous: readonly AgentThread[] = []): AgentThread[] {
  if (!Array.isArray(snapshots)) return [];
  return snapshots.flatMap((item) => {
    if (!record(item) || typeof item.executionId !== 'string') return [];
    const prior = previous.find((thread) => thread.executionId === item.executionId);
    const filesPresent = Array.isArray(item.files);
    const openedPresent = Array.isArray(item.openedFiles);
    const editedPresent = Array.isArray(item.editedFiles);
    const thinkingActivePresent = typeof item.thinkingActive === 'boolean';
    const thinkingMsPresent = finiteNumber(item.thinkingMs) !== undefined;
    const configPresent = Array.isArray(item.configOptions);
    const queuedPromptsPresent = finiteNumber(item.queuedPrompts) !== undefined;
    const queuedMessagesPresent = Array.isArray(item.queuedMessages);
    const headPresent = typeof item.headSha === 'string' || item.headSha === null;
    const basePresent = typeof item.baseSha === 'string' || item.baseSha === null;
    const nextStatus = statusOf(item.status, prior?.status ?? 'idle');
    const permissions = prior?.permissions ?? [];
    const pendingPermissions = prior?.pendingPermissions;
    const hasPendingPermission =
      permissions.some((permission) => permission.decision === 'pending')
      || (pendingPermissions?.length ?? 0) > 0;
    const leftRunning = prior?.status === 'running' && nextStatus !== 'running';
    const step = leftRunning
      || nextStatus === 'done'
      || nextStatus === 'interrupted'
      || (nextStatus !== 'running' && !hasPendingPermission)
      ? ''
      : (prior?.step ?? '');
    const nextThinkingActive = carried(
      thinkingActivePresent,
      item.thinkingActive === true,
      prior?.thinkingActive,
    );
    const nextThinkingStartedAt = nextThinkingActive === true
      ? (prior?.thinkingStartedAt ?? Date.now())
      : undefined;
    const nextConfigOptions = configPresent ? parseConfigOptions(item.configOptions) : prior?.configOptions;
    const modelFromConfig = nextConfigOptions?.find(
      (opt) => opt.id === 'model' || opt.category === 'model',
    )?.currentValue;

    return [{
      executionId: item.executionId,
      ...(typeof item.priorExecutionId === 'string' || item.priorExecutionId === null
        ? { priorExecutionId: item.priorExecutionId }
        : prior?.priorExecutionId !== undefined
          ? { priorExecutionId: prior.priorExecutionId }
          : {}),
      title: text(item.title, 80) || prior?.title || 'New thread',
      status: nextStatus,
      harness: text(item.harness, 40) || prior?.harness || '',
      messages: Array.isArray(item.messages)
        ? item.messages.flatMap((message) => {
            if (!record(message) || (message.role !== 'user' && message.role !== 'agent' && message.role !== 'thought')) return [];
            const messageId = optionalId(message.messageId);
            const turnIndex = optionalTurnIndex(message.turnIndex);
            return [{
              role: message.role,
              text: text(message.text, TEXT_LIMIT),
              ...(messageId ? { messageId } : {}),
              ...(turnIndex !== undefined ? { turnIndex } : {}),
            }];
          })
        : (prior?.messages ?? []),
      tools: Array.isArray(item.tools)
        ? item.tools.flatMap((tool) => {
            if (!record(tool) || typeof tool.id !== 'string') return [];
            const name = text(tool.name, 40);
            const category = classifyToolCategory(name, text(tool.category, 24) || undefined);
            const turnIndex = optionalTurnIndex(tool.turnIndex);
            return [{
              id: tool.id,
              name,
              category,
              title: text(tool.title, 80),
              status: text(tool.status, 20),
              target: text(tool.target, 120),
              diff: text(tool.diff, 4_000) || undefined,
              sha: text(tool.sha, 40) || undefined,
              ...(turnIndex !== undefined ? { turnIndex } : {}),
            }];
          })
        : (prior?.tools ?? []),
      plan: Array.isArray(item.plan)
        ? item.plan.flatMap((stepItem) => {
            if (!record(stepItem) || typeof stepItem.title !== 'string') return [];
            return [{ title: stepItem.title.slice(0, 80), status: text(stepItem.status, 20) }];
          })
        : (prior?.plan ?? []),
      files: filesPresent ? parseFiles(item.files) : (prior?.files ?? []),
      ...(openedPresent
        ? { openedFiles: parseFiles(item.openedFiles) }
        : prior?.openedFiles
          ? { openedFiles: prior.openedFiles }
          : {}),
      ...(editedPresent
        ? { editedFiles: parseFiles(item.editedFiles) }
        : prior?.editedFiles
          ? { editedFiles: prior.editedFiles }
          : {}),
      permissions,
      ...(pendingPermissions !== undefined ? { pendingPermissions } : {}),
      step,
      usage: text(item.usage, 40) || prior?.usage,
      model: modelFromConfig || prior?.model,
      headSha: carried(headPresent, optionalSha(item.headSha), prior?.headSha),
      baseSha: carried(basePresent, optionalSha(item.baseSha), prior?.baseSha),
      thinkingActive: nextThinkingActive,
      thinkingMs: carried(thinkingMsPresent, finiteNumber(item.thinkingMs), prior?.thinkingMs),
      ...(nextThinkingStartedAt !== undefined ? { thinkingStartedAt: nextThinkingStartedAt } : {}),
      configOptions: nextConfigOptions,
      ...(prior?.gitSnapshot !== undefined ? { gitSnapshot: prior.gitSnapshot } : {}),
      ...(prior?.pendingFallbackReplay !== undefined
        ? { pendingFallbackReplay: prior.pendingFallbackReplay }
        : {}),
      ...(prior?.fallbackNotice !== undefined ? { fallbackNotice: prior.fallbackNotice } : {}),
      ...(prior?.lastError !== undefined ? { lastError: prior.lastError } : {}),
      ...(queuedPromptsPresent
        ? { queuedPrompts: boundedCount(item.queuedPrompts) }
        : prior?.queuedPrompts !== undefined
          ? { queuedPrompts: prior.queuedPrompts }
          : {}),
      ...(queuedMessagesPresent
        ? {
            queuedMessages: (item.queuedMessages as unknown[])
              .slice(0, 8)
              .flatMap((entry) => {
                if (typeof entry !== 'string') return [];
                const cleaned = entry.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200);
                return cleaned ? [cleaned] : [];
              }),
          }
        : prior?.queuedMessages !== undefined
          ? { queuedMessages: prior.queuedMessages }
          : {}),
      ...(prior?.activeSource !== undefined ? { activeSource: prior.activeSource } : {}),
      ...(prior?.k5Attached !== undefined ? { k5Attached: prior.k5Attached } : {}),
      ...(prior?.k5CapsuleId !== undefined ? { k5CapsuleId: prior.k5CapsuleId } : {}),
      ...(prior?.handoffContext !== undefined ? { handoffContext: prior.handoffContext } : {}),
      ...(prior?.recordedFacts !== undefined ? { recordedFacts: prior.recordedFacts } : {}),
      historical: false,
    }];
  });
}

/** Hydrate K5 context attachment status from `invoke('acp_context_status')`. */
export function applyContextStatus(
  threads: readonly AgentThread[],
  dto: ContextStatusDto | null | undefined,
): AgentThread[] {
  if (!dto || !dto.executionId) return [...threads];
  const k5Attached = dto.k5Attached === true;
  const capsuleId = k5Attached ? (optionalId(dto.capsuleId) ?? null) : null;
  const handoff = parseHandoffContextSummary(dto.handoff);
  return threads.map((thread) =>
    thread.executionId === dto.executionId
      ? {
          ...thread,
          k5Attached,
          k5CapsuleId: capsuleId,
          ...(handoff ? { handoffContext: handoff } : {}),
        }
      : thread,
  );
}

/** Dismiss the transient fallback banner on one thread without touching history. */
export function dismissFallbackNotice(
  threads: readonly AgentThread[],
  executionId: string,
): AgentThread[] {
  return threads.map((thread) =>
    thread.executionId === executionId ? { ...thread, fallbackNotice: null } : thread,
  );
}

/**
 * Merge live threads, post-restart `acp_list_resumable` rows (`H9`), and
 * `/api/lifecycle/recent-work` entries without fabricating absent fields.
 */
export function mergeResumableThreads(
  live: readonly AgentThread[],
  resumable: readonly ResumableThreadRow[],
  recorded: readonly RecentWorkEntry[],
): AgentThread[] {
  const resumableById = new Map<string, ResumableThreadRow>();
  for (const row of resumable) {
    if (row.executionId && !resumableById.has(row.executionId)) {
      resumableById.set(row.executionId, row);
    }
  }
  const recordedById = new Map<string, RecentWorkEntry>();
  for (const entry of recorded) {
    if (
      typeof entry.executionId === 'string'
      && entry.executionId
      && !HOST_CHATTER_LABEL.test(entry.label)
      && !recordedById.has(entry.executionId)
    ) {
      recordedById.set(entry.executionId, entry);
    }
  }

  const enrichedLive = live.map((thread) => {
    const indexed = resumableById.get(thread.executionId);
    if (!indexed) return thread;
    return {
      ...thread,
      ...(thread.activeSource === undefined ? { activeSource: indexed.activeSource } : {}),
      ...(!thread.model && indexed.selectedModel ? { model: indexed.selectedModel } : {}),
      ...(thread.baseSha === undefined && indexed.baseSha ? { baseSha: indexed.baseSha } : {}),
      ...(thread.headSha === undefined && indexed.headSha ? { headSha: indexed.headSha } : {}),
    };
  });

  const liveIds = new Set(enrichedLive.map((thread) => thread.executionId));
  const resumableOnly: AgentThread[] = [];
  const seen = new Set<string>(liveIds);

  for (const row of resumable) {
    if (!row.executionId || seen.has(row.executionId)) continue;
    seen.add(row.executionId);
    const rec = recordedById.get(row.executionId);
    resumableOnly.push({
      executionId: row.executionId,
      title: row.title || (rec ? humanHistoryTitle(rec.label, row.executionId) : 'Resumable session'),
      status: 'history',
      harness: row.harness,
      messages: [],
      tools: [],
      plan: [],
      files: [],
      permissions: [],
      step: '',
      ...(row.selectedModel ? { model: row.selectedModel } : {}),
      ...(row.baseSha ? { baseSha: row.baseSha } : {}),
      ...(row.headSha ? { headSha: row.headSha } : {}),
      activeSource: row.activeSource,
      resumable: true,
      resumableUpdatedAt: row.updatedAt,
      historical: true,
      recordedStatus: rec?.status ?? row.status,
      recordedOutcome: rec?.outcome,
      recordedTime: rec?.time ?? (row.updatedAt || null),
    });
  }

  const remainingHistory = mergeHistoricalThreads([...enrichedLive, ...resumableOnly], recorded);
  return remainingHistory;
}

/**
 * Live runtime threads plus recent-work rows the runtime does not have.
 *
 * History rows use the recent-work fields only. They do not invent message
 * text, a harness, a SHA, or a path. `tool:` and `host:` labels are chatter.
 */
export function mergeHistoricalThreads(
  live: readonly AgentThread[],
  recorded: readonly RecentWorkEntry[],
): AgentThread[] {
  const liveIds = new Set(live.map((thread) => thread.executionId));
  const seen = new Set<string>();
  const history: AgentThread[] = [];
  for (const entry of recorded) {
    const executionId = typeof entry.executionId === 'string' ? entry.executionId : '';
    if (!executionId || liveIds.has(executionId) || seen.has(executionId)) continue;
    if (HOST_CHATTER_LABEL.test(entry.label)) continue;
    seen.add(executionId);
    history.push({
      executionId,
      title: humanHistoryTitle(entry.label, executionId),
      status: 'history',
      harness: '',
      messages: [],
      tools: [],
      plan: [],
      files: [],
      permissions: [],
      step: '',
      historical: true,
      recordedStatus: entry.status,
      recordedOutcome: entry.outcome,
      recordedTime: entry.time,
    });
  }
  return [...live, ...history];
}

/** Static sign-in copy. Never passed to a Tauri invoke. */
export function describeHarnessLoginHint(harness: string): string | null {
  if (harness === 'cursor-agent') return 'NO_OPEN_BROWSER=1 cursor-agent login';
  if (harness === 'grok-build') return 'grok login --device-auth';
  if (harness === 'agy') return 'agy acp --login';
  if (harness === 'claude-code') return 'Run `claude` in a terminal to sign in.';
  return null;
}

/** Rows Nous stored for this execution. The work canvas hides these as chatter. */
export function recordedForExecution(
  entries: readonly RecordedActivity[],
  executionId: string | null,
): RecordedActivity[] {
  if (!executionId) return [];
  return entries.filter((entry) => entry.executionId === executionId);
}

function refusalHarnessLabel(harness: string): string {
  if (harness === 'cursor-agent') return 'Cursor';
  if (harness === 'agy') return 'Agy';
  if (harness === 'claude-code') return 'Claude';
  if (harness === 'grok-build') return 'Grok Build';
  return 'The harness';
}

function formatIdleTimeoutBound(secs: number | null | undefined): string {
  if (typeof secs !== 'number' || !Number.isFinite(secs) || secs <= 0) {
    return '15 minutes';
  }
  const wholeSecs = Math.round(secs);
  if (wholeSecs % 60 === 0) {
    const mins = wholeSecs / 60;
    return mins === 1 ? '1 minute' : `${mins} minutes`;
  }
  if (wholeSecs < 60) {
    return wholeSecs === 1 ? '1 second' : `${wholeSecs} seconds`;
  }
  const mins = Math.floor(wholeSecs / 60);
  const rem = wholeSecs % 60;
  return `${mins}m ${rem}s`;
}

export interface AcpRefusalContext {
  readonly idleTimeoutSecs?: number | null;
  readonly resetAt?: string | null;
  readonly errorMessage?: string | null;
  readonly errorCode?: number | null;
}

function cleanVisibleError(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, 200) : null;
}

export function describeAcpRefusal(
  reason: string | null,
  harness: string,
  context?: AcpRefusalContext,
): string | null {
  if (!reason) return null;
  if (reason === 'rate_limit') {
    const label = refusalHarnessLabel(harness);
    const resetAt = cleanVisibleError(context?.resetAt);
    if (resetAt) {
      return `${label} reached its usage or rate limit (resets at ${resetAt}). Try again later or switch harnesses.`;
    }
    const detail = cleanVisibleError(context?.errorMessage);
    if (detail) {
      return `${label} reached its usage or rate limit: ${detail}`;
    }
    return `${label} reached its usage or rate limit. Try again later or switch harnesses.`;
  }
  if (reason === 'provider_error') {
    const label = refusalHarnessLabel(harness);
    const detail = cleanVisibleError(context?.errorMessage);
    if (detail) {
      return `${label}: ${detail}`;
    }
    return `${label} stopped this turn because of an upstream provider error.`;
  }
  if (reason === 'harness_error') {
    const label = refusalHarnessLabel(harness);
    const detail = cleanVisibleError(context?.errorMessage);
    if (detail) {
      return `${label}: ${detail}`;
    }
    return `${label} returned an internal error.`;
  }
  if (reason === 'queue_full') {
    return 'Too many follow-up messages are already queued for this thread. Wait for the current turn to finish.';
  }
  if (reason === 'auth_required' && harness === 'cursor-agent') {
    return 'Authentication required. Run NO_OPEN_BROWSER=1 cursor-agent login once and approve the link it prints. Nous will not start another login.';
  }
  if (reason === 'auth_required' && harness === 'agy') {
    return 'Authentication required. Run `agy acp --login` once on this machine. Nous will not start another login.';
  }
  if (reason === 'auth_required' && harness === 'claude-code') {
    return 'Authentication required. Sign in to Claude Code in a terminal (`claude`), or enable "API key only" in Settings to use an API key, Amazon Bedrock, or Google Vertex AI. Nous will not start a login.';
  }
  if (reason === 'auth_required') {
    return 'Authentication required. Run `grok login --device-auth` on this machine, or set XAI_API_KEY if this CLI offers that method.';
  }
  if (reason === 'harness_missing' && harness === 'cursor-agent') {
    return 'cursor-agent is not on PATH. Install the Cursor CLI, or choose another harness.';
  }
  if (reason === 'harness_missing' && harness === 'agy') {
    return 'agy is not on PATH. Install the Agy CLI, or choose another harness.';
  }
  if (reason === 'harness_missing' && harness === 'claude-code') {
    return 'claude-agent-acp is not on PATH. Install it with: npm i -g @agentclientprotocol/claude-agent-acp (Node >= 22), or choose another harness.';
  }
  if (reason === 'claude_cli_missing') {
    return 'Claude Code CLI was not found on PATH. Install Claude Code, then run `claude` in a terminal to sign in.';
  }
  if (reason === 'harness_missing') {
    return 'grok is not on PATH. Install the Grok Build CLI, or choose another harness.';
  }
  if (reason === 'harness_unsupported') {
    return 'That harness is not supported by this desk. Use Cursor, Agy, Claude, or Grok Build.';
  }
  if (reason === 'model_rejected') {
    if (harness === 'agy') {
      return 'That model or option is not advertised by this Agy session.';
    }
    if (harness === 'claude-code') {
      return 'That model or option is not allowed or advertised by this Claude session.';
    }
    return 'That model is not one this Cursor session advertised. The provider default stays selected.';
  }
  if (reason === 'no_default_model') {
    return 'Agy advertised no non-third-party default model. Pick a model explicitly or check your Agy configuration.';
  }
  if (reason === 'unknown_request') return 'That request already resolved or timed out.';
  if (reason === 'invalid_option') return 'That option is not valid for the pending request.';
  if (reason === 'invalid_input') return 'The request contained an invalid identifier or parameter.';
  if (reason === 'authority_unavailable') return 'Nous did not admit this session. Check that the backend and Postgres are running.';
  if (reason === 'resume_unavailable') return 'This harness did not resume the session. You can continue it in another harness instead.';
  if (reason === 'consent_required') return 'Cross-harness replay requires explicit confirmation and was cancelled.';
  if (reason === 'protocol_frame_too_large') return 'The harness returned a response frame that exceeded the safety bound.';
  if (reason === 'turn_idle_timeout') {
    return `${refusalHarnessLabel(harness)} stopped responding for ${formatIdleTimeoutBound(context?.idleTimeoutSecs)}; the turn was cancelled.`;
  }
  if (reason === 'turn_max_duration_exceeded') {
    return `${refusalHarnessLabel(harness)} reached the configured maximum turn duration; the turn was cancelled.`;
  }
  if (reason === 'harness_killed_after_cancel') {
    return `${refusalHarnessLabel(harness)} did not finish cancelling and its process was stopped. Send another message to continue.`;
  }
  if (reason === 'harness_timeout') {
    return `${refusalHarnessLabel(harness)} timed out before completing the request.`;
  }
  if (reason === 'cancel_pending') {
    return `${refusalHarnessLabel(harness)} is still cancelling the current turn.`;
  }
  if (reason === 'thread_running') {
    return 'Stop the running turn before switching harnesses.';
  }
  if (reason === 'harness_exited') {
    return `${refusalHarnessLabel(harness)} exited unexpectedly. Send another message to restart it.`;
  }
  if (reason === 'harness_refused') return 'The harness refused to open or resume the session.';
  if (reason === 'host_unavailable' || reason === 'not_running') return 'This window cannot reach the desktop host.';
  if (reason === 'busy') return 'This thread is already running.';
  if (reason === 'unknown_thread') return 'That thread is not open in this host.';
  return 'The harness did not accept that.';
}
