// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

import React from 'react';
import { AlertTriangle, ChevronDown, ChevronRight, KeyRound, ShieldAlert, Trash2 } from 'lucide-react';
import { Switch } from '@/components/ui/switch';
import { Separator } from '@/components/ui/separator';
import {
  createDefaultProviderSettings,
  describeCredentialSource,
  describeSettingsModelOptions,
  harnessDisplayLabel,
  isValidEnvVarName,
  isValidK2Adapter,
  saveKeychainSecretSafely,
  validateK2Endpoint,
  validateLaunchArgsInput,
  validateSelectedModelId,
} from '@/lib/settings-logic';
import {
  CLAUDE_LOGIN_NOTE,
  HELD_FALLBACK_HARNESSES,
  K2_SETTINGS_ADAPTER_KINDS,
  OQ5_OWNER_SKIPPED_STATUS,
  PROVIDER_IDS,
  type AuthMode,
  type EffectiveSettingsDto,
  type K2SettingsAdapterKind,
  type ProviderId,
  type ProviderSettingsDto,
  type ProviderSettingsPatchDto,
  type ProviderStatusDto,
  type SettingProvenanceLayer,
} from '@/lib/settings-types';

const MASKED_SECRET_STYLE = {
  WebkitTextSecurity: 'disc',
} as React.CSSProperties;

const DEFAULT_ENV_HINT: Readonly<Record<ProviderId, string>> = Object.freeze({
  'cursor-agent': 'CURSOR_API_KEY',
  agy: 'GEMINI_API_KEY',
  'claude-code': 'ANTHROPIC_API_KEY',
  'grok-build': 'XAI_API_KEY',
  jev: 'NOUS_K2_JEV_TOKEN',
});

const PROVIDER_DISPLAY_ORDER: readonly ProviderId[] = [
  'cursor-agent',
  'agy',
  'claude-code',
  'grok-build',
  'jev',
];

function provenanceFor(
  effective: EffectiveSettingsDto,
  key: string,
): SettingProvenanceLayer {
  return effective.provenance[key] ?? 'default';
}

function ProvenancePill({ layer }: { readonly layer: SettingProvenanceLayer }) {
  const tone =
    layer === 'env'
      ? 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
      : layer === 'project'
        ? 'border-primary/40 bg-primary/10 text-primary'
        : 'border-border bg-muted/60 text-muted-foreground';
  return (
    <span
      data-provenance={layer}
      className={`rounded-full border px-1.5 py-px font-mono text-[10px] uppercase ${tone}`}
    >
      {layer}
    </span>
  );
}

export interface ProviderSettingsSectionProps {
  readonly scope: 'global' | 'project';
  readonly effective: EffectiveSettingsDto;
  readonly statuses: readonly ProviderStatusDto[];
  readonly advertisedModelsByHarness?: Readonly<
    Partial<Record<string, readonly { readonly id: string; readonly label: string }[]>>
  >;
  readonly saving: boolean;
  readonly onUpdateTopLevel: (patch: {
    useOsKeychain?: boolean;
    hideThirdPartyAgyModels?: boolean;
  }) => Promise<void>;
  readonly onUpdateProvider: (
    provider: ProviderId,
    patch: ProviderSettingsPatchDto,
  ) => Promise<void>;
  readonly onSecretSaved: (status: ProviderStatusDto) => void;
  readonly onDeleteSecret: (provider: ProviderId) => Promise<void>;
  readonly invokeSecretSet?: (provider: ProviderId, secret: string) => Promise<ProviderStatusDto>;
}

interface ProviderCardProps {
  readonly providerId: ProviderId;
  readonly settings: ProviderSettingsDto;
  readonly status: ProviderStatusDto;
  readonly effective: EffectiveSettingsDto;
  readonly hideThirdPartyAgyModels: boolean;
  readonly advertisedModels: readonly { readonly id: string; readonly label: string }[];
  readonly saving: boolean;
  readonly onUpdateProvider: (
    provider: ProviderId,
    patch: ProviderSettingsPatchDto,
  ) => Promise<void>;
  readonly onSecretSaved: (status: ProviderStatusDto) => void;
  readonly onDeleteSecret: (provider: ProviderId) => Promise<void>;
  readonly invokeSecretSet?: (provider: ProviderId, secret: string) => Promise<ProviderStatusDto>;
}

function ProviderCard({
  providerId,
  settings,
  status,
  effective,
  hideThirdPartyAgyModels,
  advertisedModels,
  saving,
  onUpdateProvider,
  onSecretSaved,
  onDeleteSecret,
  invokeSecretSet,
}: ProviderCardProps) {
  const [secretMode, setSecretMode] = React.useState<'keychain' | 'env_ref'>(
    settings.apiKey.kind === 'env_ref' ? 'env_ref' : 'keychain',
  );
  const [secretDraft, setSecretDraft] = React.useState('');
  const [secretBusy, setSecretBusy] = React.useState(false);
  const [secretFeedback, setSecretFeedback] = React.useState<string | null>(null);
  const [envVarDraft, setEnvVarDraft] = React.useState(
    settings.apiKey.kind === 'env_ref' ? settings.apiKey.envVarName : DEFAULT_ENV_HINT[providerId],
  );
  const [advancedOpen, setAdvancedOpen] = React.useState(false);
  const [binaryDraft, setBinaryDraft] = React.useState(settings.binaryPath);
  const [argsDraft, setArgsDraft] = React.useState(settings.launchArgs.join(' '));
  const [jevAdapter, setJevAdapter] = React.useState<K2SettingsAdapterKind>(
    settings.adapter ?? 'jev',
  );
  const [jevEndpoint, setJevEndpoint] = React.useState(settings.endpoint ?? '');
  const [jevModel, setJevModel] = React.useState(settings.selectedModel ?? '');
  const [explicitAgyPick, setExplicitAgyPick] = React.useState<string | null>(null);
  const [cardError, setCardError] = React.useState<string | null>(null);
  const secretInputRef = React.useRef<HTMLInputElement | null>(null);

  React.useEffect(() => {
    setSecretMode(settings.apiKey.kind === 'env_ref' ? 'env_ref' : 'keychain');
    if (settings.apiKey.kind === 'env_ref') {
      setEnvVarDraft(settings.apiKey.envVarName);
    }
    setBinaryDraft(settings.binaryPath);
    setArgsDraft(settings.launchArgs.join(' '));
    setJevAdapter(settings.adapter ?? 'jev');
    setJevEndpoint(settings.endpoint ?? '');
    setJevModel(settings.selectedModel ?? '');
  }, [settings]);

  const cred = describeCredentialSource(status);
  const isJev = providerId === 'jev';
  const isAgy = providerId === 'agy';
  const isClaude = providerId === 'claude-code';

  const modelView = describeSettingsModelOptions({
    harness: providerId,
    options: advertisedModels,
    currentModel: settings.selectedModel,
    hideThirdPartyAgyModels,
    explicitSelection: explicitAgyPick,
  });

  const clearSecretImmediately = () => {
    setSecretDraft('');
    if (secretInputRef.current) {
      secretInputRef.current.value = '';
    }
  };

  const handleSaveSecret = async (event: React.FormEvent) => {
    event.preventDefault();
    setCardError(null);
    setSecretFeedback(null);
    setSecretBusy(true);
    try {
      const result = await saveKeychainSecretSafely({
        provider: providerId,
        draft: secretDraft,
        clearDraft: clearSecretImmediately,
        invokeSecretSet,
      });
      if (!result.ok) {
        setCardError(result.error ?? 'Could not save secret.');
        return;
      }
      if (result.status) {
        onSecretSaved(result.status);
      }
      setSecretFeedback('Saved to OS keychain (redacted).');
    } finally {
      clearSecretImmediately();
      setSecretBusy(false);
    }
  };

  const handleSaveEnvRef = async (event: React.FormEvent) => {
    event.preventDefault();
    setCardError(null);
    setSecretFeedback(null);
    const trimmed = envVarDraft.trim();
    if (!isValidEnvVarName(trimmed)) {
      setCardError('Env var name must be 2–64 uppercase letters, digits, or underscores (e.g. XAI_API_KEY).');
      return;
    }
    await onUpdateProvider(providerId, {
      apiKey: { kind: 'env_ref', envVarName: trimmed },
    });
    setSecretFeedback(`Saved env reference ${trimmed}.`);
  };

  const handleSwitchSecretMode = async (nextMode: 'keychain' | 'env_ref') => {
    setCardError(null);
    setSecretFeedback(null);
    clearSecretImmediately();
    setSecretMode(nextMode);
    if (nextMode === 'keychain' && settings.apiKey.kind === 'env_ref') {
      await onUpdateProvider(providerId, {
        apiKey: { kind: 'keychain', configured: status.apiKey.kind === 'keychain' ? status.apiKey.configured : false },
      });
    }
  };

  const handleSaveJevConfig = async (event: React.FormEvent) => {
    event.preventDefault();
    setCardError(null);
    if (!isValidK2Adapter(jevAdapter)) {
      setCardError('Adapter must be jev, grok-build, or cursor-agent.');
      return;
    }
    const ep = validateK2Endpoint(jevEndpoint);
    if (!ep.ok) {
      setCardError(ep.reason);
      return;
    }
    const mod = validateSelectedModelId(jevModel);
    if (!mod.ok) {
      setCardError(mod.reason);
      return;
    }
    await onUpdateProvider('jev', {
      adapter: jevAdapter,
      endpoint: ep.endpoint,
      selectedModel: mod.model,
    });
  };

  const handleSaveAdvanced = async (event: React.FormEvent) => {
    event.preventDefault();
    setCardError(null);
    const parsedArgs = validateLaunchArgsInput(argsDraft);
    if (!parsedArgs.ok) {
      setCardError(parsedArgs.reason);
      return;
    }
    const bin = binaryDraft.trim();
    if (bin.startsWith('-')) {
      setCardError('Binary path cannot start with a dash.');
      return;
    }
    await onUpdateProvider(providerId, {
      binaryPath: bin,
      launchArgs: parsedArgs.args,
    });
  };

  const handleAuthModeChange = async (nextMode: AuthMode) => {
    setCardError(null);
    await onUpdateProvider(providerId, { authMode: nextMode });
  };

  const handleModelSelect = async (nextModel: string) => {
    setCardError(null);
    if (isAgy) {
      setExplicitAgyPick(nextModel);
    }
    await onUpdateProvider(providerId, { selectedModel: nextModel });
  };

  const enabledId = `provider-enabled-${providerId}`;
  const secretInputId = `provider-secret-${providerId}`;
  const envInputId = `provider-env-${providerId}`;

  return (
    <article
      data-provider-card={providerId}
      className="space-y-2.5 rounded-[var(--radius)] border border-border bg-card/70 p-3 text-[12px]"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <h4 className="text-[12px] font-medium text-foreground">
            {status.label || harnessDisplayLabel(providerId)}
          </h4>
          <span
            data-active-source={cred.activeSource}
            className="rounded-full border border-border bg-background px-1.5 py-px font-mono text-[10px] text-foreground"
            title={`Active credential source: ${cred.sourceLabel}`}
          >
            activeSource: {cred.activeSource}
          </span>
          <span
            data-secret-status={cred.secretStatus}
            className={
              cred.secretStatus === 'set'
                ? 'rounded-full border border-emerald-500/40 bg-emerald-500/10 px-1.5 py-px text-[10px] font-medium text-emerald-700 dark:text-emerald-300'
                : 'rounded-full border border-border bg-muted px-1.5 py-px text-[10px] text-muted-foreground'
            }
          >
            {cred.secretStatus === 'set' ? 'Set' : 'Not set'}
          </span>
          {status.acceptanceHeld ? (
            <span className="rounded-full border border-amber-500/40 bg-amber-500/10 px-1.5 py-px text-[10px] text-amber-700 dark:text-amber-300">
              {providerId === 'grok-build'
                ? 'acceptance held (OQ-7)'
                : 'acceptance held (live unproven)'}
            </span>
          ) : null}
          {isClaude ? (
        <div
          role="note"
          data-claude-login-note="true"
          className="rounded border border-amber-500/40 bg-amber-500/10 px-2.5 py-2 text-[11px] leading-relaxed text-foreground"
        >
          {CLAUDE_LOGIN_NOTE}
        </div>
      ) : null}

      {isClaude ? (
        <div className="flex items-start justify-between gap-3 rounded border border-border/80 bg-background/60 px-2.5 py-2 text-[11px]">
          <div className="min-w-0 space-y-0.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <label htmlFor="claude-api-key-only" className="font-medium text-foreground">
                API key only
              </label>
              <ProvenancePill layer={provenanceFor(effective, 'providers.claude-code.claudeApiKeyOnly')} />
            </div>
            <p className="text-[10px] text-muted-foreground">
              Passes <span className="font-mono">--hide-claude-auth</span> to block Claude.ai subscription logins and injects your configured Claude API key (or passes through Bedrock / Vertex env vars).
            </p>
          </div>
          <Switch
            id="claude-api-key-only"
            aria-label="API key only"
            checked={Boolean(settings.claudeApiKeyOnly)}
            disabled={saving}
            onCheckedChange={(checked) => {
              void onUpdateProvider('claude-code', { claudeApiKeyOnly: checked });
            }}
          />
        </div>
      ) : null}

      {!isJev && !isClaude ? (
            <span className="text-[10px] text-muted-foreground">
              {status.installed
                ? status.signedIn === true
                  ? 'signed in'
                  : status.signedIn === false
                    ? 'signed out'
                    : 'installed'
                : 'not installed'}
            </span>
          ) : null}
        </div>
        <div className="flex items-center gap-1.5">
          <ProvenancePill layer={provenanceFor(effective, `providers.${providerId}.enabled`)} />
          <label htmlFor={enabledId} className="sr-only">
            Enable {status.label}
          </label>
          <Switch
            id={enabledId}
            aria-label={`Enable ${status.label}`}
            checked={settings.enabled}
            disabled={saving}
            onCheckedChange={(checked) => {
              void onUpdateProvider(providerId, { enabled: checked });
            }}
          />
        </div>
      </div>

      {cred.envShadowWarning ? (
        <div
          role="status"
          data-env-shadow="true"
          className="flex items-center gap-1.5 rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-[11px] text-amber-800 dark:text-amber-200"
        >
          <AlertTriangle aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
          <span>{cred.envShadowWarning}</span>
        </div>
      ) : null}

      {isClaude ? (
        <div
          role="note"
          data-claude-login-note="true"
          className="rounded border border-amber-500/40 bg-amber-500/10 px-2.5 py-2 text-[11px] leading-relaxed text-foreground"
        >
          {CLAUDE_LOGIN_NOTE}
        </div>
      ) : null}

      {isClaude ? (
        <div className="flex items-start justify-between gap-3 rounded border border-border/80 bg-background/60 px-2.5 py-2 text-[11px]">
          <div className="min-w-0 space-y-0.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <label htmlFor="claude-api-key-only" className="font-medium text-foreground">
                API key only
              </label>
              <ProvenancePill layer={provenanceFor(effective, 'providers.claude-code.claudeApiKeyOnly')} />
            </div>
            <p className="text-[10px] text-muted-foreground">
              Passes <span className="font-mono">--hide-claude-auth</span> to block Claude.ai subscription logins and injects your configured Claude API key (or passes through Bedrock / Vertex env vars).
            </p>
          </div>
          <Switch
            id="claude-api-key-only"
            aria-label="API key only"
            checked={Boolean(settings.claudeApiKeyOnly)}
            disabled={saving}
            onCheckedChange={(checked) => {
              void onUpdateProvider('claude-code', { claudeApiKeyOnly: checked });
            }}
          />
        </div>
      ) : null}

      {!isJev && !isClaude ? (
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <div className="flex items-center gap-1.5">
            <label htmlFor={`auth-mode-${providerId}`} className="text-muted-foreground">
              Auth mode
            </label>
            <select
              id={`auth-mode-${providerId}`}
              aria-label={`${status.label} auth mode`}
              value={settings.authMode}
              disabled={saving}
              onChange={(event) => {
                const val = event.target.value;
                if (val === 'cli_login' || val === 'api_key') {
                  void handleAuthModeChange(val);
                }
              }}
              className="rounded border border-border bg-background px-1.5 py-0.5 text-[11px] text-foreground"
            >
              <option value="cli_login">CLI login</option>
              <option value="api_key">API key</option>
            </select>
          </div>
          <span className="text-[10px] text-muted-foreground">
            Default (owner skipped OQ-5: {OQ5_OWNER_SKIPPED_STATUS})
          </span>
        </div>
      ) : null}

      <div className="space-y-1.5 rounded border border-border/80 bg-background/60 p-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-foreground">
            <KeyRound aria-hidden="true" className="h-3 w-3 text-muted-foreground" />
            Credential ({cred.redactedCaption})
          </span>
          <div className="inline-flex rounded border border-border p-0.5 text-[10px]" role="group" aria-label={`${status.label} credential mode`}>
            <button
              type="button"
              aria-pressed={secretMode === 'keychain'}
              onClick={() => { void handleSwitchSecretMode('keychain'); }}
              className={
                secretMode === 'keychain'
                  ? 'rounded bg-accent px-1.5 py-0.5 font-medium text-foreground'
                  : 'rounded px-1.5 py-0.5 text-muted-foreground hover:text-foreground'
              }
            >
              OS Keychain
            </button>
            <button
              type="button"
              aria-pressed={secretMode === 'env_ref'}
              onClick={() => { void handleSwitchSecretMode('env_ref'); }}
              className={
                secretMode === 'env_ref'
                  ? 'rounded bg-accent px-1.5 py-0.5 font-medium text-foreground'
                  : 'rounded px-1.5 py-0.5 text-muted-foreground hover:text-foreground'
              }
            >
              Env Reference
            </button>
          </div>
        </div>

        {secretMode === 'keychain' ? (
          cred.keyringBlockedMessage ? (
            <p className="flex items-center gap-1.5 text-[11px] text-amber-700 dark:text-amber-300">
              <ShieldAlert aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
              <span>{cred.keyringBlockedMessage}</span>
            </p>
          ) : (
            <form onSubmit={(event) => { void handleSaveSecret(event); }} className="flex flex-wrap items-center gap-1.5">
              <label htmlFor={secretInputId} className="sr-only">
                {status.label} keychain secret
              </label>
              <input
                ref={secretInputRef}
                id={secretInputId}
                type="text"
                style={MASKED_SECRET_STYLE}
                autoComplete="off"
                spellCheck={false}
                data-1p-ignore="true"
                data-redacted-secret="true"
                aria-label={`${status.label} API key (redacted)`}
                placeholder={
                  cred.secretStatus === 'set'
                    ? 'Stored in OS keychain — paste to replace'
                    : 'Paste API key (cleared immediately on save)'
                }
                value={secretDraft}
                disabled={secretBusy || saving}
                onChange={(event) => setSecretDraft(event.target.value)}
                className="min-w-0 flex-1 rounded border border-border bg-background px-2 py-1 font-mono text-[11px] text-foreground placeholder:text-muted-foreground"
              />
              <button
                type="submit"
                disabled={secretBusy || saving || secretDraft.trim().length === 0}
                className="h-7 rounded border border-border bg-primary px-2 text-[11px] font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
              >
                Save key
              </button>
              {status.apiKey.kind === 'keychain' && status.apiKey.configured ? (
                <button
                  type="button"
                  disabled={secretBusy || saving}
                  onClick={() => {
                    setCardError(null);
                    setSecretFeedback(null);
                    void onDeleteSecret(providerId);
                  }}
                  aria-label={`Clear ${status.label} key`}
                  className="inline-flex h-7 items-center gap-1 rounded border border-destructive/40 px-2 text-[11px] text-destructive hover:bg-destructive/10 disabled:opacity-50"
                >
                  <Trash2 aria-hidden="true" className="h-3 w-3" />
                  Clear
                </button>
              ) : null}
            </form>
          )
        ) : (
          <form onSubmit={(event) => { void handleSaveEnvRef(event); }} className="flex flex-wrap items-center gap-1.5">
            <label htmlFor={envInputId} className="sr-only">
              {status.label} environment variable name
            </label>
            <input
              id={envInputId}
              type="text"
              autoComplete="off"
              spellCheck={false}
              aria-label={`${status.label} env var name`}
              placeholder={DEFAULT_ENV_HINT[providerId]}
              value={envVarDraft}
              disabled={saving}
              onChange={(event) => setEnvVarDraft(event.target.value)}
              className="min-w-0 flex-1 rounded border border-border bg-background px-2 py-1 font-mono text-[11px] text-foreground"
            />
            <button
              type="submit"
              disabled={saving}
              className="h-7 rounded border border-border bg-secondary px-2 text-[11px] text-foreground hover:bg-accent disabled:opacity-50"
            >
              Save ref
            </button>
          </form>
        )}
        {secretFeedback ? (
          <p role="status" className="text-[11px] text-emerald-700 dark:text-emerald-300">
            {secretFeedback}
          </p>
        ) : null}
      </div>

      {isJev ? (
        <form
          onSubmit={(event) => { void handleSaveJevConfig(event); }}
          aria-label="Jev K2 configuration"
          className="space-y-2 rounded border border-border/80 bg-background/60 p-2"
        >
          <p className="text-[11px] font-medium text-foreground">K2 System One (Jev) configuration</p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
              <span>Adapter</span>
              <select
                aria-label="Jev K2 adapter"
                value={jevAdapter}
                disabled={saving}
                onChange={(event) => {
                  const val = event.target.value;
                  if (isValidK2Adapter(val)) setJevAdapter(val);
                }}
                className="rounded border border-border bg-background px-1.5 py-1 text-[11px] text-foreground"
              >
                {K2_SETTINGS_ADAPTER_KINDS.map((kind) => (
                  <option key={kind} value={kind}>
                    {kind}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-[11px] text-muted-foreground sm:col-span-2">
              <span>Endpoint URL</span>
              <input
                type="text"
                aria-label="Jev K2 endpoint"
                placeholder="https://api.example.com/v1"
                value={jevEndpoint}
                disabled={saving}
                onChange={(event) => setJevEndpoint(event.target.value)}
                className="rounded border border-border bg-background px-2 py-1 font-mono text-[11px] text-foreground"
              />
            </label>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <label className="flex min-w-0 flex-1 flex-col gap-1 text-[11px] text-muted-foreground">
              <span>Selected model (operator-declared, no network discovery)</span>
              <input
                type="text"
                aria-label="Jev K2 selected model"
                placeholder="e.g. grok-3-mini"
                value={jevModel}
                disabled={saving}
                onChange={(event) => setJevModel(event.target.value)}
                className="rounded border border-border bg-background px-2 py-1 font-mono text-[11px] text-foreground"
              />
            </label>
            <button
              type="submit"
              disabled={saving}
              className="h-7 rounded border border-border bg-secondary px-2.5 text-[11px] text-foreground hover:bg-accent disabled:opacity-50"
            >
              Save K2 config
            </button>
          </div>
        </form>
      ) : null}

      {!isJev && modelView.options.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          <label className="inline-flex items-center gap-1.5 text-muted-foreground">
            <span>Advertised model</span>
            <select
              aria-label={`${status.label} advertised model`}
              value={modelView.selectedValue}
              disabled={saving}
              onChange={(event) => {
                const next = event.target.value;
                if (next) void handleModelSelect(next);
              }}
              className="rounded border border-border bg-background px-1.5 py-0.5 text-[11px] text-foreground"
            >
              {!modelView.selectedValue ? (
                <option value="" disabled>
                  Select model…
                </option>
              ) : null}
              {modelView.options.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.badge ? `${opt.label} — ${opt.badge}` : opt.label}
                </option>
              ))}
            </select>
          </label>
          {modelView.selectedBadge ? (
            <span
              data-badge="third-party-via-agy"
              className="rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-px text-[10px] font-medium text-amber-700 dark:text-amber-300"
            >
              {modelView.selectedBadge}
            </span>
          ) : null}
          {isAgy ? (
            <span className="text-[10px] text-muted-foreground">
              Third-party claude-* models are never default or auto-fallback; explicit pick allowed (OQ-2).
            </span>
          ) : null}
        </div>
      ) : null}

      <div>
        <button
          type="button"
          aria-expanded={advancedOpen}
          onClick={() => setAdvancedOpen((prev) => !prev)}
          className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
        >
          {advancedOpen ? (
            <ChevronDown aria-hidden="true" className="h-3 w-3" />
          ) : (
            <ChevronRight aria-hidden="true" className="h-3 w-3" />
          )}
          Advanced binary &amp; launch args
        </button>
        {advancedOpen ? (
          <form onSubmit={(event) => { void handleSaveAdvanced(event); }} className="mt-2 space-y-2 rounded border border-border/70 bg-background/60 p-2">
            <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
              <span>Binary path (blank = resolve on PATH)</span>
              <input
                type="text"
                aria-label={`${status.label} binary path`}
                value={binaryDraft}
                disabled={saving}
                onChange={(event) => setBinaryDraft(event.target.value)}
                className="rounded border border-border bg-background px-2 py-1 font-mono text-[11px] text-foreground"
              />
            </label>
            <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
              <span>Launch args (space-separated; login and --always-approve disallowed)</span>
              <input
                type="text"
                aria-label={`${status.label} launch args`}
                value={argsDraft}
                disabled={saving}
                onChange={(event) => setArgsDraft(event.target.value)}
                className="rounded border border-border bg-background px-2 py-1 font-mono text-[11px] text-foreground"
              />
            </label>
            <button
              type="submit"
              disabled={saving}
              className="h-7 rounded border border-border bg-secondary px-2 text-[11px] text-foreground hover:bg-accent disabled:opacity-50"
            >
              Save launch settings
            </button>
          </form>
        ) : null}
      </div>

      {cardError ? (
        <p role="alert" className="rounded border border-destructive/40 bg-destructive/10 px-2 py-1 text-[11px] text-destructive">
          {cardError}
        </p>
      ) : null}
    </article>
  );
}

/**
 * Compact Providers, OS Keychain / Env secrets, OQ-2 model visibility, and
 * Jev K2 configuration section rendered inside `SettingsDrawer`.
 */
export function ProviderSettingsSection({
  scope,
  effective,
  statuses,
  advertisedModelsByHarness,
  saving,
  onUpdateTopLevel,
  onUpdateProvider,
  onSecretSaved,
  onDeleteSecret,
  invokeSecretSet,
}: ProviderSettingsSectionProps) {
  const statusByProvider = new Map<ProviderId, ProviderStatusDto>();
  for (const row of statuses) {
    statusByProvider.set(row.provider, row);
  }

  return (
    <section id="settings-section-providers" aria-label="Providers and secrets" className="space-y-3">
      <div className="space-y-2">
        <h3 className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          Providers &amp; Credentials
        </h3>

        <div className="space-y-2 rounded-[var(--radius)] border border-border bg-card/50 p-3 text-[12px]">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 space-y-0.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <label htmlFor="settings-use-os-keychain" className="font-medium text-foreground">
                  Use OS Keychain
                </label>
                <ProvenancePill layer={provenanceFor(effective, 'useOsKeychain')} />
              </div>
              <p className="text-[11px] text-muted-foreground">
                Default (owner skipped OQ-5: {effective.ownerSkippedDefaults.useOsKeychain}). When off, only env vars or native CLI login are used (zero keyfiles).
              </p>
            </div>
            <Switch
              id="settings-use-os-keychain"
              aria-label="Use OS Keychain"
              checked={effective.useOsKeychain}
              disabled={saving || scope === 'project'}
              onCheckedChange={(checked) => {
                void onUpdateTopLevel({ useOsKeychain: checked });
              }}
            />
          </div>

          <Separator />

          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 space-y-0.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <label htmlFor="settings-hide-third-party-agy" className="font-medium text-foreground">
                  Hide third-party models on Agy
                </label>
                <ProvenancePill layer={provenanceFor(effective, 'hideThirdPartyAgyModels')} />
              </div>
              <p className="text-[11px] text-muted-foreground">
                Off by default (OQ-2): claude-* models remain visible with a &quot;third-party via agy&quot; badge, are never default or auto-fallback, and can still be picked explicitly.
              </p>
            </div>
            <Switch
              id="settings-hide-third-party-agy"
              aria-label="Hide third-party models on Agy"
              checked={effective.hideThirdPartyAgyModels}
              disabled={saving}
              onCheckedChange={(checked) => {
                void onUpdateTopLevel({ hideThirdPartyAgyModels: checked });
              }}
            />
          </div>
        </div>
      </div>

      <div className="space-y-2.5">
        {PROVIDER_DISPLAY_ORDER.filter((id) => PROVIDER_IDS.includes(id)).map((providerId) => {
          const settings = effective.providers[providerId] ?? createDefaultProviderSettings(providerId);
          const fallbackStatus: ProviderStatusDto = {
            provider: providerId,
            label: harnessDisplayLabel(providerId),
            enabled: settings.enabled,
            installed: false,
            signedIn: null,
            authMode: settings.authMode,
            authModeDecisionStatus: OQ5_OWNER_SKIPPED_STATUS,
            apiKey: settings.apiKey,
            activeSource: 'none',
            envShadowingKeychain: false,
            keyringAvailable: true,
            fallbackEligible: false,
            acceptanceHeld: (HELD_FALLBACK_HARNESSES as readonly string[]).includes(providerId),
            adapter: settings.adapter,
            endpoint: settings.endpoint,
            selectedModel: settings.selectedModel,
          };
          const status = statusByProvider.get(providerId) ?? fallbackStatus;
          return (
            <ProviderCard
              key={providerId}
              providerId={providerId}
              settings={settings}
              status={status}
              effective={effective}
              hideThirdPartyAgyModels={effective.hideThirdPartyAgyModels}
              advertisedModels={advertisedModelsByHarness?.[providerId] ?? []}
              saving={saving}
              onUpdateProvider={onUpdateProvider}
              onSecretSaved={onSecretSaved}
              onDeleteSecret={onDeleteSecret}
              invokeSecretSet={invokeSecretSet}
            />
          );
        })}
      </div>
    </section>
  );
}
