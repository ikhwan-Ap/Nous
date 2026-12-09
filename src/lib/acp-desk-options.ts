// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

/**
 * ACP desk readiness badges, tool/path classification, config-option helpers,
 * permission-option selection, and refusal copy helpers.
 */

import type {
  AcpConfigOption,
  AcpConfigOptionChoice,
  AcpPermissionOptionDto,
} from './acp-types';
import {
  HELD_FALLBACK_HARNESSES,
  THIRD_PARTY_AGY_BADGE,
} from './settings-types';
import { getHarnessIntegration } from '../integrations/index';
import {
  isThirdPartyAgyChoice,
  isThirdPartyAgyModelOption,
} from '../integrations/antigravity/model-policy';
import type {
  AgentToolLifecycleState,
  ContextUsageSummary,
} from './acp-desk-types';

const MAX_PATH_LEN = 240;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const HELD_HARNESS_SET = new Set<string>(HELD_FALLBACK_HARNESSES);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function clipOptionText(value: unknown, maxCodepoints: number): string {
  if (typeof value !== 'string' || maxCodepoints <= 0) return '';
  if (value.length <= maxCodepoints) return value;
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

export interface HarnessReadinessBadge {
  readonly label: string;
  readonly tone: 'ready' | 'unverified' | 'signed_out' | 'missing';
}

/**
 * Honest compact status badge for a harness card.
 * `signedIn === null` always renders `'sign-in not checked'` (never `'installed'` or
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
    return { label: 'sign-in not checked', tone: 'unverified' };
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
    if (!isRecord(item) || typeof item.id !== 'string') return [];
    const label = typeof item.label === 'string'
      ? item.label
      : typeof item.name === 'string'
        ? item.name
        : item.id;
    const options = Array.isArray(item.options)
      ? item.options.slice(0, 64).flatMap((choice) => {
          if (!isRecord(choice)) return [];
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
      category: clipOptionText(item.category, 40) || item.id.slice(0, 40),
      type: clipOptionText(item.type, 40) || 'select',
      currentValue: typeof item.currentValue === 'string' ? item.currentValue.slice(0, 120) : undefined,
      options,
    }];
  });
}

/** Static sign-in copy. Never passed to a Tauri invoke. */
export function describeHarnessLoginHint(harness: string): string | null {
  return getHarnessIntegration(harness)?.loginHint ?? null;
}

function refusalHarnessLabel(harness: string): string {
  return getHarnessIntegration(harness)?.label ?? 'The harness';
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
