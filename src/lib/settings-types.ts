/**
 * Frozen TypeScript schemas and DTOs for the Rust OS keychain, T3-style settings
 * store (`src-tauri/src/settings_store.rs`), Channel 1 per-replay fallback
 * confirmation payloads (`OQ-4` / v2.4 `M11`), and restart rehydration rows
 * (`src-tauri/src/acp/thread_index.rs`, v2.4 `H9`).
 */

import type { AcpHarnessKind, AcpRunStatus } from './acp-types';

export const PROVIDER_IDS = ['grok-build', 'cursor-agent', 'agy', 'claude-code', 'jev'] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

export const K2_SETTINGS_ADAPTER_KINDS = ['jev', 'grok-build', 'cursor-agent'] as const;
export type K2SettingsAdapterKind = (typeof K2_SETTINGS_ADAPTER_KINDS)[number];

export const ACTIVE_CREDENTIAL_SOURCES = ['env', 'keychain', 'cli_login', 'none'] as const;
export type ActiveCredentialSource = (typeof ACTIVE_CREDENTIAL_SOURCES)[number];

export const AUTH_MODES = ['cli_login', 'api_key'] as const;
export type AuthMode = (typeof AUTH_MODES)[number];

export const WORKSPACE_CWD_SOURCES = ['env', 'settings', 'default'] as const;
export type WorkspaceCwdSource = (typeof WORKSPACE_CWD_SOURCES)[number];

export const WORKSPACE_CWD_ERROR_CODES = [
  'unauthorized_window',
  'host_unavailable',
  'thread_running',
  'invalid_path',
  'relative_path',
  'not_found',
  'not_a_directory',
  'filesystem_root',
  'home_directory',
  'sensitive_directory',
  'invalid_project_id',
  'settings_io_failed',
] as const;
export type WorkspaceCwdErrorCode = (typeof WORKSPACE_CWD_ERROR_CODES)[number];

export interface WorkspaceCwdDto {
  readonly cwd: string;
  readonly source: WorkspaceCwdSource;
}

export const SETTING_PROVENANCE_LAYERS = ['project', 'global', 'env', 'default'] as const;
export type SettingProvenanceLayer = (typeof SETTING_PROVENANCE_LAYERS)[number];

export const OQ5_OWNER_SKIPPED_STATUS = 'default, owner skipped' as const;
export type OwnerSkippedStatus = typeof OQ5_OWNER_SKIPPED_STATUS;

export const SENSITIVE_FILE_POLICY = 'ask' as const;
export type SensitiveFilePolicy = typeof SENSITIVE_FILE_POLICY;
export const SENSITIVE_FILE_TIMEOUT_SECONDS = 60 as const;

export const CROSS_HARNESS_REPLAY_CONFIRMATION = 'always_confirm' as const;
export type CrossHarnessReplayConfirmation = typeof CROSS_HARNESS_REPLAY_CONFIRMATION;
export const FALLBACK_REPLAY_EXPIRES_IN_MS = 60_000 as const;

export const MAX_FALLBACK_HOPS = 1 as const;
export const DEFAULT_FALLBACK_COOLDOWN_SECONDS = 300 as const;
export const FALLBACK_COOLDOWN_MS = 300_000 as const;
export const DEFAULT_DESK_FALLBACK_ORDER = Object.freeze(['cursor-agent', 'agy'] as const);
export const HELD_FALLBACK_HARNESSES = Object.freeze(['grok-build', 'claude-code'] as const);
export const THIRD_PARTY_AGY_BADGE = 'third-party via agy' as const;
export const PLATFORM_KEYCHAIN_UNPROVEN = 'UNPROVEN' as const;

/**
 * Visible UI note required wherever Claude (`claude-code`) is chosen
 * (Settings provider card AND desk harness/model picker). Pinned verbatim by unit test.
 */
export const CLAUDE_LOGIN_NOTE =
  'Claude runs through your own Claude Code login. Anthropic\'s terms restrict third-party apps from using Claude.ai subscription logins, so using a Pro or Max login here may put your account at risk. To avoid this, use an API key, Amazon Bedrock or Google Vertex AI (turn on "API key only" in Settings).' as const;

export type SecretSettingDto =
  | {
      readonly kind: 'keychain';
      readonly configured: boolean;
    }
  | {
      readonly kind: 'env_ref';
      readonly envVarName: string;
    };

export interface ProviderSettingsDto {
  readonly enabled: boolean;
  readonly binaryPath: string;
  readonly launchArgs: readonly string[];
  readonly authMode: AuthMode;
  readonly apiKey: SecretSettingDto;
  readonly claudeApiKeyOnly?: boolean;
  readonly adapter?: K2SettingsAdapterKind;
  readonly endpoint?: string;
  readonly selectedModel?: string;
}

export interface PermissionSettingsDto {
  readonly workspaceAutoAllow: boolean;
  readonly askPathlessCommands: boolean;
  readonly askAllWrites: boolean;
  readonly sensitiveFilePolicy: SensitiveFilePolicy;
  readonly sensitiveFileTimeoutSeconds: number;
}

/**
 * Fallback policy settings (`OQ-1`, `OQ-4`, `OQ-7`).
 * Note: `crossVendorFallbackConsent` is intentionally absent (`OQ-4`); every
 * cross-harness prompt + context replay confirms interactively per event.
 */
export interface FallbackSettingsDto {
  readonly autoFallbackEnabled: boolean;
  readonly fallbackOrder: readonly AcpHarnessKind[];
  readonly cooldownSeconds: number;
  readonly maxHops: typeof MAX_FALLBACK_HOPS;
  readonly crossHarnessReplayConfirmation: CrossHarnessReplayConfirmation;
}

export interface OwnerSkippedDefaultsMetaDto {
  readonly useOsKeychain: OwnerSkippedStatus;
  readonly authMode: OwnerSkippedStatus;
}

export interface ProviderSettingsPatchDto {
  readonly enabled?: boolean;
  readonly binaryPath?: string;
  readonly launchArgs?: readonly string[];
  readonly authMode?: AuthMode;
  readonly apiKey?: SecretSettingDto;
  readonly claudeApiKeyOnly?: boolean;
  readonly adapter?: K2SettingsAdapterKind;
  readonly endpoint?: string;
  readonly selectedModel?: string;
}

export interface PermissionSettingsPatchDto {
  readonly workspaceAutoAllow?: boolean;
  readonly askPathlessCommands?: boolean;
  readonly askAllWrites?: boolean;
  readonly sensitiveFilePolicy?: SensitiveFilePolicy;
}

export interface FallbackSettingsPatchDto {
  readonly autoFallbackEnabled?: boolean;
  readonly fallbackOrder?: readonly AcpHarnessKind[];
  readonly cooldownSeconds?: number;
  readonly maxHops?: typeof MAX_FALLBACK_HOPS;
  readonly crossHarnessReplayConfirmation?: CrossHarnessReplayConfirmation;
}

export interface ProjectSettingsPatchDto {
  readonly hideThirdPartyAgyModels?: boolean;
  readonly workspaceCwd?: string;
  readonly providers?: Readonly<Partial<Record<ProviderId, ProviderSettingsPatchDto>>>;
  readonly permissions?: PermissionSettingsPatchDto;
  readonly fallback?: FallbackSettingsPatchDto;
}

export interface GlobalSettingsDto {
  readonly schemaVersion: number;
  readonly useOsKeychain: boolean;
  readonly hideThirdPartyAgyModels: boolean;
  readonly workspaceCwd?: string;
  readonly providers: Readonly<Record<ProviderId, ProviderSettingsDto>>;
  readonly permissions: PermissionSettingsDto;
  readonly fallback: FallbackSettingsDto;
  readonly ownerSkippedDefaults: OwnerSkippedDefaultsMetaDto;
  readonly projects?: Readonly<Record<string, ProjectSettingsPatchDto>>;
}

export interface EffectiveSettingsDto {
  readonly useOsKeychain: boolean;
  readonly hideThirdPartyAgyModels: boolean;
  readonly workspaceCwd?: string;
  readonly providers: Readonly<Record<ProviderId, ProviderSettingsDto>>;
  readonly permissions: PermissionSettingsDto;
  readonly fallback: FallbackSettingsDto;
  readonly effectiveFallbackOrder: readonly AcpHarnessKind[];
  readonly provenance: Readonly<Record<string, SettingProvenanceLayer>>;
  readonly envOverrides: Readonly<Record<string, string>>;
  readonly ownerSkippedDefaults: OwnerSkippedDefaultsMetaDto;
}

export interface SettingsViewDto {
  readonly global: GlobalSettingsDto;
  readonly projectId: string | null;
  readonly projectOverride: ProjectSettingsPatchDto | null;
  readonly effective: EffectiveSettingsDto;
}

export interface SettingsUpdateInputDto {
  readonly projectId?: string;
  readonly clearProjectOverrides?: boolean;
  readonly useOsKeychain?: boolean;
  readonly hideThirdPartyAgyModels?: boolean;
  readonly workspaceCwd?: string;
  readonly providers?: Readonly<Partial<Record<ProviderId, ProviderSettingsPatchDto>>>;
  readonly permissions?: PermissionSettingsPatchDto;
  readonly fallback?: FallbackSettingsPatchDto;
}

export interface ProviderStatusDto {
  readonly provider: ProviderId;
  readonly label: string;
  readonly enabled: boolean;
  readonly installed: boolean;
  readonly signedIn: boolean | null;
  readonly authMode: AuthMode;
  readonly authModeDecisionStatus: OwnerSkippedStatus;
  readonly apiKey: SecretSettingDto;
  readonly activeSource: ActiveCredentialSource;
  readonly envShadowingKeychain: boolean;
  readonly overridingEnvVar?: string;
  readonly keyringAvailable: boolean;
  readonly keyringReason?: string;
  readonly fallbackEligible: boolean;
  readonly acceptanceHeld: boolean;
  readonly adapter?: K2SettingsAdapterKind;
  readonly endpoint?: string;
  readonly selectedModel?: string;
}

export interface PlatformKeychainVerificationDto {
  readonly linuxSecretService: string;
  readonly macosKeychain: string;
  readonly windowsCredentialManager: string;
}

export interface ProviderDiagnosticLineDto {
  readonly provider: ProviderId;
  readonly label: string;
  readonly activeSource: ActiveCredentialSource;
  readonly configured: boolean;
  readonly envShadowingKeychain: boolean;
  readonly overridingEnvVar?: string;
  readonly installed: boolean;
  readonly signedIn: boolean | null;
  readonly acceptanceHeld: boolean;
}

export interface DiagnosticsSnapshotDto {
  readonly keyringAvailable: boolean;
  readonly keyringBackend: string;
  readonly keyringReason?: string;
  readonly useOsKeychain: boolean;
  readonly useOsKeychainDecisionStatus: OwnerSkippedStatus;
  readonly platformVerification: PlatformKeychainVerificationDto;
  readonly providers: readonly ProviderDiagnosticLineDto[];
  readonly activeHarness: AcpHarnessKind | string;
  readonly childRunning: boolean;
  readonly effectiveFallbackOrder: readonly AcpHarnessKind[];
  readonly stderrExcerpt: string;
}

export interface K2DispatchOnceReplyDto {
  readonly contractVersion: 'k2_dispatch_once/v1';
  readonly ok: boolean;
  readonly status: 'claimed' | 'empty' | 'rejected';
  readonly capsuleId?: string;
  readonly reason?: string;
  readonly activeSource: ActiveCredentialSource;
  readonly exitCode: number;
}

export interface FallbackReplayContextScope {
  readonly includesPrompt: true;
  readonly includesK5StartContext: boolean;
  readonly includesRehydratedSummary: boolean;
}

export interface ProviderFallbackPayload {
  readonly executionId: string;
  readonly kind: 'provider_fallback';
  readonly fromHarness: AcpHarnessKind;
  readonly toHarness: AcpHarnessKind;
  readonly reasonCode: string;
  readonly activeSource: ActiveCredentialSource;
}

export interface FallbackReplayPendingPayload {
  readonly executionId: string;
  readonly kind: 'fallback_replay_pending';
  readonly requestId: string;
  readonly fromHarness: AcpHarnessKind;
  readonly toHarness: AcpHarnessKind;
  readonly reasonCode: string;
  readonly promptBytes: number;
  readonly contextScope: FallbackReplayContextScope;
  readonly expiresInMs: number;
}

export interface FallbackReplayCancelledPayload {
  readonly executionId: string;
  readonly kind: 'fallback_replay_cancelled';
  readonly requestId: string;
  readonly fromHarness: AcpHarnessKind;
  readonly toHarness: AcpHarnessKind;
  readonly reasonCode: 'consent_required' | string;
}

export type DeskFallbackUpdatePayload =
  | ProviderFallbackPayload
  | FallbackReplayPendingPayload
  | FallbackReplayCancelledPayload;

export interface ResumableThreadRow {
  readonly executionId: string;
  readonly harness: AcpHarnessKind;
  readonly acpSessionId: string;
  readonly cwdDigest: string;
  readonly title: string;
  readonly status: AcpRunStatus | string;
  readonly baseSha?: string | null;
  readonly headSha?: string | null;
  readonly selectedModel?: string | null;
  readonly selectedOptions?: Readonly<Record<string, string>>;
  readonly activeSource: ActiveCredentialSource;
  readonly updatedAt: string;
}

export interface HandoffContextSummaryDto {
  readonly fromHarness: string;
  readonly includesTask: boolean;
  readonly turnCount: number;
  readonly activeDecisionCount: number;
  readonly supersededDecisionCount: number;
  readonly includesOpenItems: boolean;
  readonly touchedPathCount: number;
}

export interface ContextStatusDto {
  readonly executionId: string;
  readonly k5Attached: boolean;
  readonly capsuleId?: string;
  readonly handoff?: HandoffContextSummaryDto;
}
