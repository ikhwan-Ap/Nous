// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

/**
 * Pure Settings, Keychain redaction, OQ-2 model-safety, OQ-4 per-replay
 * confirmation, and H9 resumable/continue view-model helpers for US-08.
 *
 * Security invariants:
 * - Literal secrets never enter persisted settings, logs, error strings, or
 *   view-model return objects.
 * - `crossVendorFallbackConsent` is forbidden (`OQ-4`); every cross-harness
 *   replay confirms interactively per event with no "remember" option.
 * - `autoFallbackEnabled` defaults to `true` (`OQ-1`).
 * - `hideThirdPartyAgyModels` defaults to `false` (`OQ-2`); `claude-*` and
 *   other third-party-via-agy models are badged, never auto-defaulted, and
 *   may still be picked explicitly.
 */

import { invoke } from '@tauri-apps/api/core';
import {
  ACP_HARNESS_KINDS,
  type AcpHarnessKind,
} from './acp-types';
import {
  describeAcpRefusal,
  resolveLegacyModelDisplayValue,
} from './acp-desk';
import { HARNESS_INTEGRATIONS, getHarnessIntegration } from '../integrations/index';
import { isThirdPartyAgyModelOption } from '../integrations/antigravity/model-policy';
import {
  ACTIVE_CREDENTIAL_SOURCES,
  CROSS_HARNESS_REPLAY_CONFIRMATION,
  DEFAULT_DESK_FALLBACK_ORDER,
  DEFAULT_FALLBACK_COOLDOWN_SECONDS,
  FALLBACK_REPLAY_EXPIRES_IN_MS,
  HELD_FALLBACK_HARNESSES,
  K2_SETTINGS_ADAPTER_KINDS,
  MAX_FALLBACK_HOPS,
  OQ5_OWNER_SKIPPED_STATUS,
  PROVIDER_IDS,
  SENSITIVE_FILE_POLICY,
  SENSITIVE_FILE_TIMEOUT_SECONDS,
  THIRD_PARTY_AGY_BADGE,
  WORKSPACE_CWD_SOURCES,
  type ActiveCredentialSource,
  type AuthMode,
  type FallbackReplayPendingPayload,
  type FallbackSettingsDto,
  type FallbackSettingsPatchDto,
  type GlobalSettingsDto,
  type K2SettingsAdapterKind,
  type PermissionSettingsDto,
  type ProviderId,
  type ProviderSettingsDto,
  type ProviderStatusDto,
  type ResumableThreadRow,
  type SettingProvenanceLayer,
  type SettingsUpdateInputDto,
  type WorkspaceCwdDto,
  type WorkspaceCwdSource,
} from './settings-types';

export const DEFAULT_AUTO_FALLBACK_ENABLED = true as const;
export const DEFAULT_HIDE_THIRD_PARTY_AGY_MODELS = false as const;
export const DEFAULT_USE_OS_KEYCHAIN = true as const;
export const DEFAULT_AUTH_MODE: AuthMode = 'cli_login';
export const REDACTED_KEYCHAIN_CAPTION = 'Stored in OS keychain (redacted)' as const;
export const HEADLESS_KEYRING_MESSAGE =
  'OS keyring unavailable (headless mode); use an environment variable.' as const;
export const OQ4_REPLAY_POLICY_CALLOUT =
  'Cross-harness replay policy: per-project consent OFF (always_confirm) — every prompt + context replay requires explicit confirmation with no remember option.' as const;

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const SHELL_METACHAR_RE = /[;|&$`><(){}\0]/;
const ENV_VAR_NAME_RE = /^[A-Z_][A-Z0-9_]{1,63}$/;
const MODEL_ID_RE = /^[A-Za-z0-9._:/[\]=,@-]{1,120}$/;
const HEX_40_RE = /^[0-9a-fA-F]{40}$/;
const HEX_64_RE = /^[0-9a-fA-F]{64}$/;
const DESK_HARNESS_SET = new Set<string>(ACP_HARNESS_KINDS);
const ACTIVE_SOURCE_SET = new Set<string>(ACTIVE_CREDENTIAL_SOURCES);
const K2_ADAPTER_SET = new Set<string>(K2_SETTINGS_ADAPTER_KINDS);
const HELD_HARNESS_SET = new Set<string>(HELD_FALLBACK_HARNESSES);

export const HARNESS_DISPLAY_LABELS: Readonly<Record<AcpHarnessKind, string>> = Object.freeze({
  'cursor-agent': HARNESS_INTEGRATIONS['cursor-agent'].label,
  agy: HARNESS_INTEGRATIONS.agy.label,
  'claude-code': HARNESS_INTEGRATIONS['claude-code'].label,
  'grok-build': HARNESS_INTEGRATIONS['grok-build'].label,
});

export function harnessDisplayLabel(harness: string): string {
  const integration = getHarnessIntegration(harness);
  if (integration) return integration.label;
  if (harness === 'jev') return 'K2 System One (Jev)';
  return harness || 'ACP';
}

export function createDefaultFallbackSettings(): FallbackSettingsDto {
  return {
    autoFallbackEnabled: DEFAULT_AUTO_FALLBACK_ENABLED,
    fallbackOrder: [...DEFAULT_DESK_FALLBACK_ORDER],
    cooldownSeconds: DEFAULT_FALLBACK_COOLDOWN_SECONDS,
    maxHops: MAX_FALLBACK_HOPS,
    crossHarnessReplayConfirmation: CROSS_HARNESS_REPLAY_CONFIRMATION,
  };
}

export function createDefaultPermissionSettings(): PermissionSettingsDto {
  return {
    workspaceAutoAllow: true,
    askPathlessCommands: true,
    askAllWrites: false,
    sensitiveFilePolicy: SENSITIVE_FILE_POLICY,
    sensitiveFileTimeoutSeconds: SENSITIVE_FILE_TIMEOUT_SECONDS,
  };
}

export function createDefaultProviderSettings(provider: ProviderId): ProviderSettingsDto {
  return {
    enabled: true,
    binaryPath: '',
    launchArgs: [],
    authMode: DEFAULT_AUTH_MODE,
    apiKey: { kind: 'keychain', configured: false },
    ...(provider === 'claude-code' ? { claudeApiKeyOnly: false } : {}),
    ...(provider === 'jev' ? { adapter: 'jev' as K2SettingsAdapterKind, endpoint: '', selectedModel: '' } : {}),
  };
}

export function createDefaultGlobalSettings(): GlobalSettingsDto {
  const providers = {} as Record<ProviderId, ProviderSettingsDto>;
  for (const id of PROVIDER_IDS) {
    providers[id] = createDefaultProviderSettings(id);
  }
  return {
    schemaVersion: 1,
    useOsKeychain: DEFAULT_USE_OS_KEYCHAIN,
    hideThirdPartyAgyModels: DEFAULT_HIDE_THIRD_PARTY_AGY_MODELS,
    providers,
    permissions: createDefaultPermissionSettings(),
    fallback: createDefaultFallbackSettings(),
    ownerSkippedDefaults: {
      useOsKeychain: OQ5_OWNER_SKIPPED_STATUS,
      authMode: OQ5_OWNER_SKIPPED_STATUS,
    },
  };
}

/**
 * Resolve effective setting value across `env > project > global > default`.
 * Empty or whitespace-only env overrides NEVER shadow lower layers (Decision 2).
 */
export function resolveEffectiveSetting<T>(
  globalVal: T | undefined,
  projectVal: T | undefined,
  envOverride: T | string | null | undefined,
  defaultVal?: T,
): {
  readonly effective: T | undefined;
  readonly sourceLayer: SettingProvenanceLayer;
  readonly overridden: boolean;
} {
  const hasNonEmptyEnv =
    envOverride !== undefined
    && envOverride !== null
    && (typeof envOverride !== 'string' || envOverride.trim().length > 0);
  if (hasNonEmptyEnv) {
    const normalized = typeof envOverride === 'string' ? (envOverride.trim() as T) : (envOverride as T);
    return {
      effective: normalized,
      sourceLayer: 'env',
      overridden: true,
    };
  }
  if (projectVal !== undefined) {
    return {
      effective: projectVal,
      sourceLayer: 'project',
      overridden: globalVal !== undefined && projectVal !== globalVal,
    };
  }
  if (globalVal !== undefined) {
    return {
      effective: globalVal,
      sourceLayer: 'global',
      overridden: false,
    };
  }
  return {
    effective: defaultVal,
    sourceLayer: 'default',
    overridden: false,
  };
}

export interface CredentialSourcePresentation {
  readonly activeSource: ActiveCredentialSource;
  readonly sourceLabel: string;
  readonly secretStatus: 'set' | 'not set';
  readonly redactedCaption: string;
  readonly envShadowWarning: string | null;
  readonly keyringBlockedMessage: string | null;
}

const SOURCE_LABELS: Readonly<Record<ActiveCredentialSource, string>> = Object.freeze({
  env: 'Environment',
  keychain: 'OS Keychain',
  cli_login: 'CLI sign-in',
  none: 'Not configured',
});

const CONTINUE_FROM_EXEC_ID_RE = /^Continue(?:d)? from\s+desktop\.exec\.[A-Za-z0-9._-]+$/i;
const WORKSPACE_CWD_SOURCE_SET = new Set<string>(WORKSPACE_CWD_SOURCES);

/**
 * Display-only credential source label (Jargon #6: maps wire `'cli_login'`
 * to `'CLI sign-in'` while keeping DB/wire tokens unchanged).
 */
export function formatCredentialSourceLabel(source: ActiveCredentialSource | string | undefined): string {
  if (!source) return '';
  if (ACTIVE_SOURCE_SET.has(source)) {
    return SOURCE_LABELS[source as ActiveCredentialSource];
  }
  return source;
}

/**
 * Display-only mapping for thread/activity labels that start with
 * `"Continue from desktop.exec.<id>"` (Jargon #6).
 */
export function formatContinueFromLabel(rawLabel: string, fromHarness?: string | null): string {
  const trimmed = rawLabel.trim();
  if (!trimmed) return '';
  if (CONTINUE_FROM_EXEC_ID_RE.test(trimmed)) {
    const cleanHarness = fromHarness?.trim();
    return cleanHarness
      ? `Continue from ${harnessDisplayLabel(cleanHarness)}`
      : 'Continue from prior session';
  }
  return trimmed;
}

/** Display-only label for a continued-thread badge (keeps wire `priorExecutionId` in tooltip/data-attr). */
export function describeContinuedFromBadge(fromHarness?: string | null): string {
  const cleanHarness = fromHarness?.trim();
  return cleanHarness
    ? `Continue from ${harnessDisplayLabel(cleanHarness)}`
    : 'Continue from prior session';
}

/** Extract the final path segment (basename) from a POSIX or Windows path. */
export function extractWorkspaceBasename(path: string | null | undefined): string {
  if (typeof path !== 'string') return 'Workspace';
  const trimmed = path.trim();
  if (!trimmed) return 'Workspace';
  const withoutTrailing = trimmed.replace(/[\\/]+$/, '');
  if (!withoutTrailing) return trimmed;
  const parts = withoutTrailing.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? withoutTrailing;
}

/** Validate a `WorkspaceCwdDto` returned by `acp_get_workspace_cwd` / `acp_set_workspace_cwd`. */
export function parseWorkspaceCwdDto(raw: unknown): WorkspaceCwdDto | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.cwd !== 'string') return null;
  const cwd = obj.cwd.trim();
  if (!cwd || cwd.length > 4096 || CONTROL_CHAR_RE.test(cwd)) return null;
  if (typeof obj.source !== 'string' || !WORKSPACE_CWD_SOURCE_SET.has(obj.source)) return null;
  return {
    cwd,
    source: obj.source as WorkspaceCwdSource,
  };
}

/** Plain-English explanation for every Rust `WorkspaceCwdError` / `Refusal` code. */
export function describeWorkspaceCwdError(err: unknown): string {
  const raw = typeof err === 'string'
    ? err
    : err && typeof err === 'object'
      ? typeof (err as { reason?: unknown }).reason === 'string'
        ? (err as { reason: string }).reason
        : typeof (err as { message?: unknown }).message === 'string'
          ? (err as { message: string }).message
          : ''
      : '';
  const lower = raw.trim().toLowerCase();
  if (lower.includes('thread_running') || lower.includes('threadrunning') || lower.includes('request_conflict')) {
    return 'Stop the running turn before changing the workspace folder.';
  }
  if (lower.includes('unauthorized_window') || lower.includes('unauthorizedwindow')) {
    return 'Workspace folder changes are only permitted from the authorized operator window.';
  }
  if (lower.includes('host_unavailable') || lower.includes('hostunavailable')) {
    return 'Desktop host is currently unavailable.';
  }
  if (lower.includes('relative_path') || lower.includes('relativepath')) {
    return 'Enter an absolute folder path (relative or ~ paths are not accepted).';
  }
  if (lower.includes('not_found') || lower.includes('notfound')) {
    return 'That folder does not exist on disk.';
  }
  if (lower.includes('not_a_directory') || lower.includes('notadirectory')) {
    return 'That path is not a directory.';
  }
  if (lower.includes('filesystem_root') || lower.includes('filesystemroot')) {
    return 'The filesystem root cannot be selected as a workspace folder.';
  }
  if (lower.includes('home_directory') || lower.includes('homedirectory')) {
    return 'Your home directory itself cannot be selected; choose a project subfolder.';
  }
  if (lower.includes('sensitive_directory') || lower.includes('sensitivedirectory')) {
    return 'System, credential, or .git directories cannot be selected as a workspace folder.';
  }
  if (lower.includes('invalid_project_id') || lower.includes('invalidprojectid')) {
    return 'Invalid project identifier.';
  }
  if (lower.includes('settings_io_failed') || lower.includes('settingsiofailed')) {
    return 'Could not save the workspace folder to settings.';
  }
  if (lower.includes('invalid_path') || lower.includes('invalidpath')) {
    return 'That path is invalid (empty, too long, UNC, or contains disallowed characters).';
  }
  return 'Could not change the workspace folder.';
}

export interface BrowseDirsResponse {
  readonly current: string;
  readonly parent: string | null;
  readonly entries: readonly string[];
}

export function parseBrowseDirsResponse(raw: unknown): BrowseDirsResponse | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.current !== 'string' || !Array.isArray(obj.entries)) return null;
  const current = obj.current.trim();
  if (!current || CONTROL_CHAR_RE.test(current)) return null;
  const parent = typeof obj.parent === 'string' && !CONTROL_CHAR_RE.test(obj.parent)
    ? obj.parent.trim()
    : null;
  const entries = obj.entries
    .slice(0, 200)
    .flatMap((entry) => {
      if (typeof entry !== 'string') return [];
      const clean = entry.trim();
      if (!clean || CONTROL_CHAR_RE.test(clean) || clean.includes('/') || clean.includes('\\') || clean === '..' || clean === '.') {
        return [];
      }
      return [clean];
    });
  return { current, parent, entries };
}

function isWindowsStylePath(path: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(path);
}

function isAbsolutePathString(path: string): boolean {
  return path.startsWith('/') || isWindowsStylePath(path);
}

function joinPlatformPath(base: string, relativePath: string): string {
  const win = isWindowsStylePath(base);
  const sep = win ? '\\' : '/';
  const cleanBase = base.replace(/[\\/]+$/, '');
  const segments = relativePath
    .split(/[\\/]/)
    .filter((seg) => seg.length > 0 && seg !== '.');
  if (segments.length === 0) return cleanBase || sep;
  return `${cleanBase}${sep}${segments.join(sep)}`;
}

/**
 * Infer the absolute root directory backing `/api/browse-dirs` by matching one
 * of the root directory entries against an ancestor segment of `currentCwd`.
 */
export function inferBrowseRoot(
  currentCwd: string | null | undefined,
  rootEntries: readonly string[],
): string | null {
  if (!currentCwd || !isAbsolutePathString(currentCwd) || rootEntries.length === 0) return null;
  const win = isWindowsStylePath(currentCwd);
  const entrySet = new Set(win ? rootEntries.map((e) => e.toLowerCase()) : rootEntries);
  const trimmed = currentCwd.replace(/[\\/]+$/, '');
  const parts = trimmed.split(/[\\/]/).filter(Boolean);
  if (win) {
    // parts[0] is e.g. 'C:'
    for (let i = parts.length - 1; i >= 1; i -= 1) {
      const seg = parts[i] ?? '';
      if (entrySet.has(seg.toLowerCase())) {
        return i === 1 ? `${parts[0]}\\` : `${parts[0]}\\${parts.slice(1, i).join('\\')}`;
      }
    }
    return null;
  }
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const seg = parts[i] ?? '';
    if (entrySet.has(seg)) {
      return i === 0 ? '/' : `/${parts.slice(0, i).join('/')}`;
    }
  }
  return null;
}

/** Join a `/api/browse-dirs` relative `current` + optional `entryName` onto `browseRoot`. */
export function resolveBrowseTargetPath(input: {
  readonly browseRoot: string | null;
  readonly browseCurrent: string;
  readonly entryName?: string;
}): string | null {
  const relParts: string[] = [];
  if (input.browseCurrent && input.browseCurrent !== '.') {
    relParts.push(input.browseCurrent);
  }
  if (input.entryName) {
    relParts.push(input.entryName);
  }
  const combined = relParts.join('/');
  if (isAbsolutePathString(input.browseCurrent)) {
    return input.entryName ? joinPlatformPath(input.browseCurrent, input.entryName) : input.browseCurrent;
  }
  if (!input.browseRoot) return null;
  return joinPlatformPath(input.browseRoot, combined);
}

/**
 * Describe a provider's credential state strictly using metadata (`activeSource`,
 * `configured`, env var name). Never accepts or returns literal secret values.
 */
export function describeCredentialSource(
  status: Pick<
    ProviderStatusDto,
    'activeSource' | 'apiKey' | 'envShadowingKeychain' | 'overridingEnvVar' | 'keyringAvailable'
  >,
): CredentialSourcePresentation {
  const activeSource: ActiveCredentialSource = ACTIVE_SOURCE_SET.has(status.activeSource)
    ? status.activeSource
    : 'none';
  const envVar = typeof status.overridingEnvVar === 'string' ? status.overridingEnvVar.trim() : '';
  const envShadowWarning =
    status.envShadowingKeychain === true && envVar.length > 0
      ? `Overridden by env var (${envVar})`
      : null;

  let secretStatus: 'set' | 'not set' = 'not set';
  let redactedCaption = 'Not set';
  if (status.apiKey.kind === 'keychain') {
    secretStatus = status.apiKey.configured ? 'set' : 'not set';
    redactedCaption = status.apiKey.configured ? REDACTED_KEYCHAIN_CAPTION : 'Not set';
  } else {
    const refName = status.apiKey.envVarName.trim();
    secretStatus = activeSource === 'env' ? 'set' : 'not set';
    redactedCaption = refName
      ? `Env ref: ${refName} (value never read by UI)`
      : 'Env ref not configured';
  }

  const keyringBlockedMessage = status.keyringAvailable ? null : HEADLESS_KEYRING_MESSAGE;

  return {
    activeSource,
    sourceLabel: SOURCE_LABELS[activeSource],
    secretStatus,
    redactedCaption,
    envShadowWarning,
    keyringBlockedMessage,
  };
}

export function looksLikeRawSecretToken(text: string): boolean {
  const s = text.trim();
  if (!s) return false;
  if (s.includes('-----BEGIN ') && s.includes('PRIVATE KEY')) return true;
  const lower = s.toLowerCase();
  if (lower.startsWith('bearer ') && s.length > 14) return true;
  for (const prefix of ['sk-', 'xai-', 'aiza', 'ghp_', 'gho_', 'ghu_', 'ghs_', 'akia']) {
    if (lower.startsWith(prefix) && s.length >= prefix.length + 8) return true;
  }
  return false;
}

export function isValidEnvVarName(name: string): boolean {
  return ENV_VAR_NAME_RE.test(name.trim());
}

export function isValidK2Adapter(value: string): value is K2SettingsAdapterKind {
  return K2_ADAPTER_SET.has(value.trim());
}

export function validateK2Endpoint(
  raw: string,
): { readonly ok: true; readonly endpoint: string } | { readonly ok: false; readonly reason: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, endpoint: '' };
  if (trimmed.length > 512 || /[\s,]/.test(trimmed) || CONTROL_CHAR_RE.test(trimmed)) {
    return { ok: false, reason: 'Endpoint URL must not contain spaces, commas, or control characters.' };
  }
  const rest = trimmed.startsWith('https://')
    ? trimmed.slice('https://'.length)
    : trimmed.startsWith('http://')
      ? trimmed.slice('http://'.length)
      : null;
  if (rest === null) {
    return { ok: false, reason: 'Endpoint URL must start with https:// or http://.' };
  }
  const authority = rest.split('/')[0] ?? '';
  if (!authority || authority.includes('@')) {
    return { ok: false, reason: 'Endpoint URL must include a valid host without embedded credentials.' };
  }
  return { ok: true, endpoint: trimmed };
}

export function validateSelectedModelId(
  raw: string,
): { readonly ok: true; readonly model: string } | { readonly ok: false; readonly reason: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, model: '' };
  if (trimmed.startsWith('-') || trimmed.includes('--') || !MODEL_ID_RE.test(trimmed)) {
    return { ok: false, reason: 'Model ID contains unsupported characters or leading dashes.' };
  }
  return { ok: true, model: trimmed };
}

export function validateLaunchArgsInput(
  raw: string,
): { readonly ok: true; readonly args: string[] } | { readonly ok: false; readonly reason: string } {
  if (
    CONTROL_CHAR_RE.test(raw)
    || SHELL_METACHAR_RE.test(raw)
    || raw.includes('"')
    || raw.includes('\'')
    || raw.includes('\\')
  ) {
    return { ok: false, reason: 'Launch arguments cannot contain quotes, backslashes, or shell metacharacters.' };
  }
  const tokens = raw
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (tokens.length > 32) {
    return { ok: false, reason: 'At most 32 launch arguments are allowed.' };
  }
  for (const token of tokens) {
    if (token.length > 256) {
      return { ok: false, reason: 'Each launch argument must be at most 256 characters.' };
    }
    const lower = token.toLowerCase();
    if (
      lower === 'login'
      || lower === '--login'
      || lower === '-login'
      || lower.startsWith('--login=')
      || lower === '--always-approve'
      || lower.startsWith('--always-approve=')
      || lower === '--dangerously-skip-permissions'
    ) {
      return { ok: false, reason: 'Forbidden launch flag: login and permission-bypass flags are disallowed.' };
    }
    if (looksLikeRawSecretToken(token)) {
      return { ok: false, reason: 'Raw secret tokens are forbidden in launch arguments; use OS Keychain or Env Reference.' };
    }
  }
  return { ok: true, args: tokens };
}

/**
 * Strip/reject forbidden standing-consent fields (`OQ-4`) and normalize a
 * fallback settings patch before dispatch to Rust `acp_settings_update`.
 */
export function sanitizeFallbackPatch(
  raw: FallbackSettingsPatchDto & Record<string, unknown>,
): { readonly ok: true; readonly patch: FallbackSettingsPatchDto } | { readonly ok: false; readonly reason: string } {
  if ('crossVendorFallbackConsent' in raw || 'cross_vendor_fallback_consent' in raw) {
    return {
      ok: false,
      reason: 'Standing cross-vendor fallback consent is removed (OQ-4); every replay confirms interactively.',
    };
  }
  const out: {
    autoFallbackEnabled?: boolean;
    fallbackOrder?: AcpHarnessKind[];
    cooldownSeconds?: number;
    maxHops?: typeof MAX_FALLBACK_HOPS;
    crossHarnessReplayConfirmation?: typeof CROSS_HARNESS_REPLAY_CONFIRMATION;
  } = {};
  if (typeof raw.autoFallbackEnabled === 'boolean') {
    out.autoFallbackEnabled = raw.autoFallbackEnabled;
  }
  if (Array.isArray(raw.fallbackOrder)) {
    const seen = new Set<AcpHarnessKind>();
    const clean: AcpHarnessKind[] = [];
    for (const item of raw.fallbackOrder) {
      if (typeof item !== 'string' || !DESK_HARNESS_SET.has(item)) {
        return { ok: false, reason: 'Fallback order contains an unsupported harness.' };
      }
      const typed = item as AcpHarnessKind;
      if (!seen.has(typed)) {
        seen.add(typed);
        clean.push(typed);
      }
    }
    out.fallbackOrder = clean;
  }
  if (raw.cooldownSeconds !== undefined) {
    if (
      typeof raw.cooldownSeconds !== 'number'
      || !Number.isFinite(raw.cooldownSeconds)
      || raw.cooldownSeconds < 1
      || raw.cooldownSeconds > 86_400
    ) {
      return { ok: false, reason: 'Cooldown must be between 1 and 86,400 seconds.' };
    }
    out.cooldownSeconds = Math.trunc(raw.cooldownSeconds);
  }
  if (raw.maxHops !== undefined) {
    if (raw.maxHops !== MAX_FALLBACK_HOPS) {
      return { ok: false, reason: 'Fallback hops are capped at 1.' };
    }
    out.maxHops = MAX_FALLBACK_HOPS;
  }
  if (raw.crossHarnessReplayConfirmation !== undefined) {
    if (raw.crossHarnessReplayConfirmation !== CROSS_HARNESS_REPLAY_CONFIRMATION) {
      return { ok: false, reason: 'Cross-harness replay confirmation must stay always_confirm.' };
    }
    out.crossHarnessReplayConfirmation = CROSS_HARNESS_REPLAY_CONFIRMATION;
  }
  return { ok: true, patch: out };
}

/** Reject any forbidden consent keys on a full settings update payload. */
export function hasForbiddenConsentField(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some(hasForbiddenConsentField);
  for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
    if (key === 'crossVendorFallbackConsent' || key === 'cross_vendor_fallback_consent') {
      return true;
    }
    if (hasForbiddenConsentField(nested)) return true;
  }
  return false;
}

export interface SecretSaveResult {
  readonly ok: boolean;
  readonly status: ProviderStatusDto | null;
  readonly error: string | null;
}

/**
 * Send a keychain secret once to Rust `acp_secret_set` and immediately clear
 * the caller's draft buffer via `clearDraft()` whether save succeeds or fails.
 * Never logs or echoes the secret in return values or error text.
 */
export async function saveKeychainSecretSafely(input: {
  readonly provider: ProviderId;
  readonly draft: string;
  readonly clearDraft: () => void;
  readonly invokeSecretSet?: (provider: ProviderId, secret: string) => Promise<ProviderStatusDto>;
}): Promise<SecretSaveResult> {
  const secretValue = input.draft.trim();
  if (!secretValue) {
    input.clearDraft();
    return { ok: false, status: null, error: 'Enter a non-empty API key before saving.' };
  }
  const sender =
    input.invokeSecretSet
    ?? ((provider: ProviderId, secret: string) =>
      invoke<ProviderStatusDto>('acp_secret_set', { provider, secret }));
  try {
    const requestPromise = sender(input.provider, secretValue);
    // Clear React state immediately once dispatched so the literal secret never sits in state.
    input.clearDraft();
    const status = await requestPromise;
    return { ok: true, status, error: null };
  } catch (err) {
    input.clearDraft();
    return {
      ok: false,
      status: null,
      error: describeSettingsRefusal(err, 'Could not store secret in the OS keychain.'),
    };
  }
}

export function describeSettingsRefusal(err: unknown, fallback = 'Settings update was refused.'): string {
  const raw = typeof err === 'string'
    ? err
    : err && typeof err === 'object' && 'message' in err && typeof (err as { message: unknown }).message === 'string'
      ? (err as { message: string }).message
      : '';
  const lower = raw.toLowerCase();
  if (lower.includes('unauthorizedwindow') || lower.includes('unauthorized_window')) {
    return 'Settings changes are only permitted from the authorized operator window.';
  }
  if (lower.includes('hostunavailable') || lower.includes('host_unavailable')) {
    return 'OS keychain or desktop host is currently unavailable.';
  }
  if (lower.includes('invalidrequest') || lower.includes('invalid_request')) {
    return 'The desktop host rejected one or more invalid settings fields.';
  }
  return fallback;
}

export interface SettingsModelChoiceItem {
  readonly id: string;
  readonly label: string;
  readonly isThirdPartyAgy: boolean;
  readonly badge: string | null;
  readonly canBeDefault: boolean;
  readonly canBeAutoFallback: boolean;
}

export interface SettingsModelPickerView {
  readonly options: readonly SettingsModelChoiceItem[];
  readonly selectedValue: string;
  readonly selectedBadge: string | null;
  readonly hasThirdPartyHidden: boolean;
}

/**
 * OQ-2 safe model presentation for Settings:
 * - On `agy`, `claude-*` and any third-party-via-agy models get the
 *   `"third-party via agy"` badge, are never selected as default, and are never
 *   auto-fallback targets, while still allowing explicit operator selection.
 * - Hidden only when `hideThirdPartyAgyModels === true`.
 */
export function describeSettingsModelOptions(input: {
  readonly harness: string;
  readonly options: readonly { readonly id: string; readonly label: string }[];
  readonly currentModel?: string;
  readonly hideThirdPartyAgyModels?: boolean;
  readonly explicitSelection?: string | null;
}): SettingsModelPickerView {
  const hide = input.hideThirdPartyAgyModels === true;
  let hasThirdPartyHidden = false;
  const visibleRaw: { readonly id: string; readonly label: string }[] = [];
  for (const opt of input.options) {
    const thirdParty = isThirdPartyAgyModelOption(input.harness, opt);
    if (hide && thirdParty) {
      hasThirdPartyHidden = true;
      continue;
    }
    visibleRaw.push(opt);
  }

  const options: SettingsModelChoiceItem[] = visibleRaw.map((opt) => {
    const isThirdPartyAgy = isThirdPartyAgyModelOption(input.harness, opt);
    const cleanLabel = opt.label.replace(/\s*\(third-party via agy\)\s*/gi, '').trim() || opt.id;
    return {
      id: opt.id,
      label: cleanLabel,
      isThirdPartyAgy,
      badge: isThirdPartyAgy ? THIRD_PARTY_AGY_BADGE : null,
      canBeDefault: !isThirdPartyAgy,
      canBeAutoFallback: !isThirdPartyAgy,
    };
  });

  const selectedValue = resolveLegacyModelDisplayValue(
    input.harness,
    input.currentModel ?? '',
    visibleRaw,
    input.explicitSelection,
  );
  const selectedItem = options.find((opt) => opt.id === selectedValue);

  return {
    options,
    selectedValue,
    selectedBadge: selectedItem?.badge ?? null,
    hasThirdPartyHidden,
  };
}

export interface FallbackReplayPromptModel {
  readonly requestId: string;
  readonly executionId: string;
  readonly fromHarness: AcpHarnessKind;
  readonly toHarness: AcpHarnessKind;
  readonly fromLabel: string;
  readonly toLabel: string;
  readonly reasonCode: string;
  readonly promptBytes: number;
  readonly scopeItems: readonly string[];
  readonly expiresSeconds: number;
  readonly allowRemember: false;
  readonly autoConfirm: false;
}

/**
 * Build the OQ-4 interactive confirmation card model for a single
 * `fallback_replay_pending` event. Never supports auto-confirm or "remember".
 */
export function describeFallbackReplayPrompt(
  payload: FallbackReplayPendingPayload,
): FallbackReplayPromptModel {
  const scopeItems: string[] = [
    `Active user prompt (${Math.max(0, Math.trunc(payload.promptBytes))} bytes)`,
  ];
  if (payload.contextScope.includesK5StartContext) {
    scopeItems.push('K5 task start-context metadata block');
  }
  if (payload.contextScope.includesRehydratedSummary) {
    scopeItems.push('Bounded continuity handoff metadata summary');
  }
  scopeItems.push('Local workspace files stay on disk (not uploaded)');

  const rawExpires = Number.isFinite(payload.expiresInMs) && payload.expiresInMs > 0
    ? payload.expiresInMs
    : FALLBACK_REPLAY_EXPIRES_IN_MS;

  return {
    requestId: payload.requestId,
    executionId: payload.executionId,
    fromHarness: payload.fromHarness,
    toHarness: payload.toHarness,
    fromLabel: harnessDisplayLabel(payload.fromHarness),
    toLabel: harnessDisplayLabel(payload.toHarness),
    reasonCode: payload.reasonCode || 'provider_error',
    promptBytes: Math.max(0, Math.trunc(payload.promptBytes)),
    scopeItems,
    expiresSeconds: Math.max(1, Math.round(rawExpires / 1000)),
    allowRemember: false,
    autoConfirm: false,
  };
}

export interface FallbackReplayRespondResult {
  readonly ok: boolean;
  readonly reason: string | null;
  readonly status: string | null;
  readonly errorMessage: string | null;
}

/**
 * Dispatch an explicit per-replay confirmation decision (`confirmed: true | false`)
 * to Rust `acp_respond_fallback_replay`. Never persists or reuses consent across requests.
 */
export async function respondFallbackReplayViaHost(input: {
  readonly requestId: string;
  readonly confirmed: boolean;
  readonly invokeFn?: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
}): Promise<FallbackReplayRespondResult> {
  const reqId = input.requestId.trim();
  if (!reqId) {
    return {
      ok: false,
      reason: 'unknown_request',
      status: null,
      errorMessage: 'That fallback replay confirmation request is no longer valid.',
    };
  }
  const call = input.invokeFn ?? ((command: string, args?: Record<string, unknown>) => invoke(command, args));
  try {
    const raw = await call('acp_respond_fallback_replay', {
      requestId: reqId,
      confirmed: input.confirmed === true,
    });
    const reply = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    const ok = reply.ok === true;
    const reason = typeof reply.reason === 'string' ? reply.reason : null;
    const status = typeof reply.status === 'string' ? reply.status : null;
    return {
      ok,
      reason,
      status,
      errorMessage: ok
        ? null
        : describeAcpRefusal(reason, '') ?? 'Could not deliver the replay confirmation decision.',
    };
  } catch {
    return {
      ok: false,
      reason: 'host_unavailable',
      status: null,
      errorMessage: 'This window cannot reach the desktop host to confirm replay.',
    };
  }
}

function safeShortString(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed || CONTROL_CHAR_RE.test(trimmed)) return '';
  return trimmed.slice(0, max);
}

/** Parse and validate `acp_list_resumable` rows returned from Rust `thread_index.rs`. */
export function parseResumableThreads(raw: unknown): ResumableThreadRow[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: ResumableThreadRow[] = [];
  for (const item of raw.slice(0, 200)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const executionId = safeShortString(obj.executionId, 160);
    const harness = safeShortString(obj.harness, 32);
    const acpSessionId = safeShortString(obj.acpSessionId, 200);
    const cwdDigest = safeShortString(obj.cwdDigest, 64).toLowerCase();
    if (!executionId || seen.has(executionId)) continue;
    if (!DESK_HARNESS_SET.has(harness)) continue;
    if (!acpSessionId || !HEX_64_RE.test(cwdDigest)) continue;
    const activeSourceRaw = safeShortString(obj.activeSource, 24);
    const activeSource: ActiveCredentialSource = ACTIVE_SOURCE_SET.has(activeSourceRaw)
      ? (activeSourceRaw as ActiveCredentialSource)
      : 'none';
    const rawBaseSha = safeShortString(obj.baseSha, 40);
    const rawHeadSha = safeShortString(obj.headSha, 40);
    const selectedModel = safeShortString(obj.selectedModel, 120);
    const selectedOptions: Record<string, string> = {};
    if (obj.selectedOptions && typeof obj.selectedOptions === 'object' && !Array.isArray(obj.selectedOptions)) {
      for (const [optKey, optVal] of Object.entries(obj.selectedOptions as Record<string, unknown>).slice(0, 16)) {
        const cleanKey = safeShortString(optKey, 160);
        const cleanVal = safeShortString(optVal, 120);
        if (cleanKey && cleanVal) {
          selectedOptions[cleanKey] = cleanVal;
        }
      }
    }
    const title = safeShortString(obj.title, 80) || `${harnessDisplayLabel(harness)} session`;
    const status = safeShortString(obj.status, 24) || 'waiting';
    const updatedAt = safeShortString(obj.updatedAt, 40);
    seen.add(executionId);
    out.push({
      executionId,
      harness: harness as AcpHarnessKind,
      acpSessionId,
      cwdDigest,
      title,
      status,
      baseSha: HEX_40_RE.test(rawBaseSha) ? rawBaseSha.toLowerCase() : null,
      headSha: HEX_40_RE.test(rawHeadSha) ? rawHeadSha.toLowerCase() : null,
      ...(selectedModel ? { selectedModel } : {}),
      ...(Object.keys(selectedOptions).length > 0 ? { selectedOptions } : {}),
      activeSource,
      updatedAt,
    });
  }
  return out;
}

export interface ContinueTargetOption {
  readonly harness: AcpHarnessKind;
  readonly label: string;
  readonly buttonLabel: string;
  readonly installed: boolean;
  readonly acceptanceHeld: boolean;
}

/**
 * Determine `"Continue in <harness>"` targets for a live or post-restart thread.
 * Offers alternate desk harnesses (`Cursor`, `Agy`, plus `Grok Build` when installed)
 * so operators can hand off a thread across harnesses via `acp_continue_thread`.
 */
export function listContinueTargets(
  currentHarness: string,
  catalog: readonly { readonly kind: string; readonly label: string; readonly installed: boolean }[] = [],
): ContinueTargetOption[] {
  const installedMap = new Map<string, boolean>();
  for (const card of catalog) {
    installedMap.set(card.kind, card.installed);
  }
  const order: readonly AcpHarnessKind[] = ['cursor-agent', 'agy', 'claude-code', 'grok-build'];
  const targets: ContinueTargetOption[] = [];
  for (const kind of order) {
    if (kind === currentHarness) continue;
    const installed = installedMap.get(kind) ?? !HELD_HARNESS_SET.has(kind);
    if (HELD_HARNESS_SET.has(kind) && !installed) continue;
    const label = harnessDisplayLabel(kind);
    targets.push({
      harness: kind,
      label,
      buttonLabel: `Continue in ${label}`,
      installed,
      acceptanceHeld: HELD_HARNESS_SET.has(kind),
    });
  }
  return targets;
}

export interface ThreadActionOutcome {
  readonly ok: boolean;
  readonly executionId: string | null;
  readonly priorExecutionId: string | null;
  readonly harness: string | null;
  readonly status: string | null;
  readonly reason: string | null;
  readonly errorMessage: string | null;
  readonly rawReply: unknown;
}

/**
 * Invoke `acp_resume` for a live or post-restart resumable thread.
 * Always surfaces errors visibly (never swallowed).
 */
export async function resumeThreadViaHost(input: {
  readonly executionId: string;
  readonly harness?: string;
  readonly session?: string | null;
  readonly invokeFn?: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
}): Promise<ThreadActionOutcome> {
  const execId = input.executionId.trim();
  if (!execId) {
    return {
      ok: false,
      executionId: null,
      priorExecutionId: null,
      harness: null,
      status: null,
      reason: 'invalid_input',
      errorMessage: 'No thread selected to resume.',
      rawReply: null,
    };
  }
  const call = input.invokeFn ?? ((command: string, args?: Record<string, unknown>) => invoke(command, args));
  const payload: Record<string, unknown> = { executionId: execId };
  const session = input.session?.trim();
  if (session) payload.session = session;
  try {
    const raw = await call('acp_resume', payload);
    const reply = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    const ok = reply.ok === true;
    const reason = typeof reply.reason === 'string' ? reply.reason : null;
    const harness = typeof reply.harness === 'string' ? reply.harness : (input.harness ?? null);
    const executionId = typeof reply.executionId === 'string' ? reply.executionId : (ok ? execId : null);
    const status = typeof reply.status === 'string' ? reply.status : null;
    const refusalContext = {
      idleTimeoutSecs: typeof reply.idleTimeoutSecs === 'number' ? reply.idleTimeoutSecs : undefined,
      resetAt: typeof reply.resetAt === 'string' ? reply.resetAt : undefined,
      errorMessage: typeof reply.errorMessage === 'string' ? reply.errorMessage : undefined,
      errorCode: typeof reply.errorCode === 'number' ? reply.errorCode : undefined,
    };
    return {
      ok,
      executionId,
      priorExecutionId: null,
      harness,
      status,
      reason,
      errorMessage: ok
        ? null
        : describeAcpRefusal(reason ?? 'resume_unavailable', harness ?? '', refusalContext)
          ?? 'Could not resume this thread.',
      rawReply: raw,
    };
  } catch {
    return {
      ok: false,
      executionId: null,
      priorExecutionId: null,
      harness: input.harness ?? null,
      status: null,
      reason: 'host_unavailable',
      errorMessage: 'This window cannot reach the desktop host to resume the thread.',
      rawReply: null,
    };
  }
}

/**
 * Invoke `acp_continue_thread` to continue a prior thread in `targetHarness`.
 * Always surfaces refusals and transport failures visibly (never swallowed).
 */
export async function continueThreadViaHost(input: {
  readonly priorExecutionId: string;
  readonly targetHarness: AcpHarnessKind;
  readonly session?: string | null;
  readonly invokeFn?: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
}): Promise<ThreadActionOutcome> {
  const priorId = input.priorExecutionId.trim();
  if (!priorId) {
    return {
      ok: false,
      executionId: null,
      priorExecutionId: null,
      harness: input.targetHarness,
      status: null,
      reason: 'invalid_input',
      errorMessage: 'No prior thread selected to continue.',
      rawReply: null,
    };
  }
  const call = input.invokeFn ?? ((command: string, args?: Record<string, unknown>) => invoke(command, args));
  const payload: Record<string, unknown> = {
    priorExecutionId: priorId,
    targetHarness: input.targetHarness,
  };
  const session = input.session?.trim();
  if (session) payload.session = session;
  try {
    const raw = await call('acp_continue_thread', payload);
    const reply = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    const ok = reply.ok === true;
    const reason = typeof reply.reason === 'string' ? reply.reason : null;
    const harness = typeof reply.harness === 'string' ? reply.harness : input.targetHarness;
    const executionId = typeof reply.executionId === 'string' ? reply.executionId : null;
    const priorExecutionId = typeof reply.priorExecutionId === 'string' ? reply.priorExecutionId : priorId;
    const status = typeof reply.status === 'string' ? reply.status : null;
    const refusalContext = {
      idleTimeoutSecs: typeof reply.idleTimeoutSecs === 'number' ? reply.idleTimeoutSecs : undefined,
      resetAt: typeof reply.resetAt === 'string' ? reply.resetAt : undefined,
      errorMessage: typeof reply.errorMessage === 'string' ? reply.errorMessage : undefined,
      errorCode: typeof reply.errorCode === 'number' ? reply.errorCode : undefined,
    };
    return {
      ok,
      executionId,
      priorExecutionId,
      harness,
      status,
      reason,
      errorMessage: ok
        ? null
        : describeAcpRefusal(reason, harness, refusalContext)
          ?? `Could not continue this thread in ${harnessDisplayLabel(input.targetHarness)}.`,
      rawReply: raw,
    };
  } catch {
    return {
      ok: false,
      executionId: null,
      priorExecutionId: priorId,
      harness: input.targetHarness,
      status: null,
      reason: 'host_unavailable',
      errorMessage: `This window cannot reach the desktop host to continue in ${harnessDisplayLabel(input.targetHarness)}.`,
      rawReply: null,
    };
  }
}

export function buildSettingsUpdatePatch(patch: SettingsUpdateInputDto): SettingsUpdateInputDto {
  if (hasForbiddenConsentField(patch)) {
    throw new Error('forbidden_cross_vendor_fallback_consent');
  }
  return patch;
}
