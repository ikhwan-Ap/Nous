// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

import React from 'react';
import { ArrowDown, ArrowUp, RefreshCw, ShieldCheck } from 'lucide-react';
import { Switch } from '@/components/ui/switch';
import { Separator } from '@/components/ui/separator';
import {
  OQ4_REPLAY_POLICY_CALLOUT,
  harnessDisplayLabel,
  sanitizeFallbackPatch,
} from '@/lib/settings-logic';
import {
  HELD_FALLBACK_HARNESSES,
  MAX_FALLBACK_HOPS,
  SENSITIVE_FILE_TIMEOUT_SECONDS,
  type DiagnosticsSnapshotDto,
  type EffectiveSettingsDto,
  type FallbackSettingsPatchDto,
  type PermissionSettingsPatchDto,
  type SettingProvenanceLayer,
} from '@/lib/settings-types';
import type { AcpHarnessKind } from '@/lib/acp-types';

const HELD_SET = new Set<string>(HELD_FALLBACK_HARNESSES);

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

export interface PolicyAndDiagnosticsSectionProps {
  readonly effective: EffectiveSettingsDto;
  readonly diagnostics: DiagnosticsSnapshotDto | null;
  readonly saving: boolean;
  readonly refreshingDiagnostics: boolean;
  readonly onUpdatePermissions: (patch: PermissionSettingsPatchDto) => Promise<void>;
  readonly onUpdateFallback: (patch: FallbackSettingsPatchDto) => Promise<void>;
  readonly onRefreshDiagnostics: () => Promise<void>;
}

/**
 * Compact Permissions (OQ-3 / Decision B), Auto-Fallback (OQ-1 / OQ-4 —
 * per-replay confirmation only, zero standing consent toggle), and Diagnostics
 * (`activeSource`, keyring status, redacted stderr) section.
 */
export function PolicyAndDiagnosticsSection({
  effective,
  diagnostics,
  saving,
  refreshingDiagnostics,
  onUpdatePermissions,
  onUpdateFallback,
  onRefreshDiagnostics,
}: PolicyAndDiagnosticsSectionProps) {
  const [cooldownDraft, setCooldownDraft] = React.useState(
    String(effective.fallback.cooldownSeconds),
  );
  const [fallbackError, setFallbackError] = React.useState<string | null>(null);

  React.useEffect(() => {
    setCooldownDraft(String(effective.fallback.cooldownSeconds));
  }, [effective.fallback.cooldownSeconds]);

  const provenance = (key: string): SettingProvenanceLayer =>
    effective.provenance[key] ?? 'default';

  const applyFallbackPatch = async (raw: FallbackSettingsPatchDto) => {
    setFallbackError(null);
    const checked = sanitizeFallbackPatch(raw as FallbackSettingsPatchDto & Record<string, unknown>);
    if (!checked.ok) {
      setFallbackError(checked.reason);
      return;
    }
    await onUpdateFallback(checked.patch);
  };

  const moveFallbackOrder = async (index: number, delta: -1 | 1) => {
    const order = [...effective.fallback.fallbackOrder];
    const target = index + delta;
    if (target < 0 || target >= order.length) return;
    const currentItem = order[index];
    const swapItem = order[target];
    if (!currentItem || !swapItem) return;
    order[index] = swapItem;
    order[target] = currentItem;
    await applyFallbackPatch({ fallbackOrder: order as AcpHarnessKind[] });
  };

  const handleSaveCooldown = async (event: React.FormEvent) => {
    event.preventDefault();
    const parsed = Number(cooldownDraft);
    await applyFallbackPatch({ cooldownSeconds: parsed });
  };

  return (
    <div className="space-y-4">
      <section id="settings-section-permissions" aria-label="Permissions policy" className="space-y-2.5">
        <h3 className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          Session Permissions
        </h3>
        <div className="space-y-2.5 rounded-[var(--radius)] border border-border bg-card/70 p-3 text-[12px]">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 space-y-0.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <label htmlFor="perm-workspace-auto-allow" className="font-medium text-foreground">
                  Workspace auto-allow
                </label>
                <ProvenancePill layer={provenance('permissions.workspaceAutoAllow')} />
              </div>
              <p className="text-[11px] text-muted-foreground">
                Allow canonicalized in-workspace operations without prompting (excluding sensitive files).
              </p>
            </div>
            <Switch
              id="perm-workspace-auto-allow"
              aria-label="Workspace auto-allow"
              checked={effective.permissions.workspaceAutoAllow}
              disabled={saving}
              onCheckedChange={(checked) => {
                void onUpdatePermissions({ workspaceAutoAllow: checked });
              }}
            />
          </div>

          <Separator />

          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 space-y-0.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <label htmlFor="perm-ask-pathless" className="font-medium text-foreground">
                  Ask for pathless commands
                </label>
                <ProvenancePill layer={provenance('permissions.askPathlessCommands')} />
              </div>
              <p className="text-[11px] text-muted-foreground">
                Commands without a resolvable workspace path prompt interactively (Decision 5).
              </p>
            </div>
            <Switch
              id="perm-ask-pathless"
              aria-label="Ask for pathless commands"
              checked={effective.permissions.askPathlessCommands}
              disabled={saving}
              onCheckedChange={(checked) => {
                void onUpdatePermissions({ askPathlessCommands: checked });
              }}
            />
          </div>

          <Separator />

          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 space-y-0.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <label htmlFor="perm-ask-writes" className="font-medium text-foreground">
                  Ask on all writes
                </label>
                <ProvenancePill layer={provenance('permissions.askAllWrites')} />
              </div>
              <p className="text-[11px] text-muted-foreground">
                Require explicit interactive approval before any file write inside the workspace.
              </p>
            </div>
            <Switch
              id="perm-ask-writes"
              aria-label="Ask on all writes"
              checked={effective.permissions.askAllWrites}
              disabled={saving}
              onCheckedChange={(checked) => {
                void onUpdatePermissions({ askAllWrites: checked });
              }}
            />
          </div>

          <div className="rounded border border-border/80 bg-muted/50 px-2.5 py-2 text-[11px] text-muted-foreground space-y-1">
            <p className="flex items-center gap-1.5 font-medium text-foreground">
              <ShieldCheck aria-hidden="true" className="h-3.5 w-3.5 text-primary" />
              Locked host boundaries (operator-window IPC only)
            </p>
            <p>
              In-workspace sensitive files (.env*, *.pem, *.key, *secret*, *credentials*) stay{' '}
              <span className="font-mono text-foreground">{effective.permissions.sensitiveFilePolicy}</span>{' '}
              ({effective.permissions.sensitiveFileTimeoutSeconds || SENSITIVE_FILE_TIMEOUT_SECONDS}s timeout → cancelled, never auto-allowed; OQ-3).
            </p>
            <p>
              Outside-workspace paths and symlink escapes are permanently Denied. Policy switches emit bounded{' '}
              <span className="font-mono text-foreground">permission_policy_changed</span> facts.
            </p>
          </div>
        </div>
      </section>

      <Separator />

      <section id="settings-section-fallback" aria-label="Provider fallback policy" className="space-y-2.5">
        <h3 className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          Provider Fallback
        </h3>
        <div className="space-y-3 rounded-[var(--radius)] border border-border bg-card/70 p-3 text-[12px]">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 space-y-0.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <label htmlFor="fallback-auto-enabled" className="font-medium text-foreground">
                  Auto-fallback (ACP desk)
                </label>
                <ProvenancePill layer={provenance('fallback.autoFallbackEnabled')} />
              </div>
              <p className="text-[11px] text-muted-foreground">
                On by default (OQ-1). Visible, toggleable, and recorded in Nous; K2 fallback remains gated on a passing calibration receipt.
              </p>
            </div>
            <Switch
              id="fallback-auto-enabled"
              aria-label="Auto-fallback (ACP desk)"
              checked={effective.fallback.autoFallbackEnabled}
              disabled={saving}
              onCheckedChange={(checked) => {
                void applyFallbackPatch({ autoFallbackEnabled: checked });
              }}
            />
          </div>

          <div
            role="note"
            data-replay-policy={effective.fallback.crossHarnessReplayConfirmation}
            className="rounded border border-primary/30 bg-primary/5 px-2.5 py-2 text-[11px] text-foreground"
          >
            {OQ4_REPLAY_POLICY_CALLOUT}
          </div>

          <div className="space-y-1.5">
            <p className="text-[11px] font-medium text-foreground">Fallback order</p>
            <ul aria-label="Fallback order" className="space-y-1">
              {effective.fallback.fallbackOrder.map((kind, idx) => {
                const isHeld = HELD_SET.has(kind);
                return (
                  <li
                    key={kind}
                    className="flex items-center justify-between gap-2 rounded border border-border bg-background px-2 py-1 text-[11px]"
                  >
                    <span className="flex items-center gap-1.5">
                      <span className="font-mono text-[10px] text-muted-foreground">{idx + 1}.</span>
                      <span className="text-foreground">{harnessDisplayLabel(kind)}</span>
                      {isHeld ? (
                        <span className="rounded-full border border-amber-500/40 bg-amber-500/10 px-1.5 py-px text-[10px] text-amber-700 dark:text-amber-300">
                          held (excluded)
                        </span>
                      ) : null}
                    </span>
                    <span className="flex items-center gap-1">
                      <button
                        type="button"
                        aria-label={`Move ${harnessDisplayLabel(kind)} up`}
                        disabled={saving || idx === 0}
                        onClick={() => { void moveFallbackOrder(idx, -1); }}
                        className="flex h-6 w-6 items-center justify-center rounded border border-border text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40"
                      >
                        <ArrowUp aria-hidden="true" className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        aria-label={`Move ${harnessDisplayLabel(kind)} down`}
                        disabled={saving || idx === effective.fallback.fallbackOrder.length - 1}
                        onClick={() => { void moveFallbackOrder(idx, 1); }}
                        className="flex h-6 w-6 items-center justify-center rounded border border-border text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40"
                      >
                        <ArrowDown aria-hidden="true" className="h-3 w-3" />
                      </button>
                    </span>
                  </li>
                );
              })}
            </ul>
            <p className="text-[10px] text-muted-foreground">
              Effective eligible order:{' '}
              <span className="font-mono text-foreground">
                {effective.effectiveFallbackOrder.length > 0
                  ? effective.effectiveFallbackOrder.join(' → ')
                  : 'none currently eligible'}
              </span>
            </p>
          </div>

          <form onSubmit={(event) => { void handleSaveCooldown(event); }} className="flex flex-wrap items-end gap-2">
            <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
              <span>Cooldown (seconds)</span>
              <input
                type="number"
                min={1}
                max={86400}
                aria-label="Fallback cooldown seconds"
                value={cooldownDraft}
                disabled={saving}
                onChange={(event) => setCooldownDraft(event.target.value)}
                className="w-28 rounded border border-border bg-background px-2 py-1 font-mono text-[11px] text-foreground"
              />
            </label>
            <button
              type="submit"
              disabled={saving}
              className="h-7 rounded border border-border bg-secondary px-2 text-[11px] text-foreground hover:bg-accent disabled:opacity-50"
            >
              Save cooldown
            </button>
          </form>

          <div className="flex flex-wrap gap-1.5 text-[10px] text-muted-foreground">
            <span className="rounded-full border border-border bg-background px-2 py-0.5">
              Max {effective.fallback.maxHops || MAX_FALLBACK_HOPS} hop
            </span>
            <span className="rounded-full border border-border bg-background px-2 py-0.5">
              {Math.round(effective.fallback.cooldownSeconds / 60)}m cooldown
            </span>
            <span className="rounded-full border border-border bg-background px-2 py-0.5">
              No ping-pong
            </span>
            <span className="rounded-full border border-border bg-background px-2 py-0.5">
              Agy claude-* excluded (OQ-2)
            </span>
            <span className="rounded-full border border-border bg-background px-2 py-0.5">
              K2 calibration receipt required
            </span>
          </div>

          {fallbackError ? (
            <p role="alert" className="rounded border border-destructive/40 bg-destructive/10 px-2 py-1 text-[11px] text-destructive">
              {fallbackError}
            </p>
          ) : null}
        </div>
      </section>

      <Separator />

      <section id="settings-section-diagnostics" aria-label="Diagnostics" className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
            Diagnostics &amp; Credential Sources
          </h3>
          <button
            type="button"
            disabled={refreshingDiagnostics}
            onClick={() => { void onRefreshDiagnostics(); }}
            className="inline-flex h-6 items-center gap-1 rounded border border-border px-2 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
          >
            <RefreshCw
              aria-hidden="true"
              className={refreshingDiagnostics ? 'h-3 w-3 animate-spin' : 'h-3 w-3'}
            />
            Refresh
          </button>
        </div>

        {!diagnostics ? (
          <p className="rounded-[var(--radius)] border border-border bg-card/50 p-3 text-[11px] text-muted-foreground">
            Diagnostics unavailable in preview mode.
          </p>
        ) : (
          <div className="space-y-2.5 rounded-[var(--radius)] border border-border bg-card/70 p-3 text-[11px]">
            <div className="grid grid-cols-2 gap-2">
              <div className="rounded border border-border bg-background p-2">
                <p className="text-[10px] uppercase text-muted-foreground">Keyring</p>
                <p className="font-mono text-foreground">
                  {diagnostics.keyringAvailable ? 'available' : 'unavailable'} ({diagnostics.keyringBackend})
                </p>
                {diagnostics.keyringReason ? (
                  <p className="text-[10px] text-amber-700 dark:text-amber-300">
                    {diagnostics.keyringReason}
                  </p>
                ) : null}
              </div>
              <div className="rounded border border-border bg-background p-2">
                <p className="text-[10px] uppercase text-muted-foreground">Active runtime</p>
                <p className="font-mono text-foreground">
                  {diagnostics.activeHarness || 'none'} · {diagnostics.childRunning ? 'running' : 'idle'}
                </p>
                <p className="text-[10px] text-muted-foreground">
                  useOsKeychain: {diagnostics.useOsKeychainDecisionStatus}
                </p>
              </div>
            </div>

            <div className="space-y-1">
              <p className="font-medium text-foreground">Provider activeSource lines</p>
              <ul aria-label="Provider diagnostics" className="space-y-1">
                {diagnostics.providers.map((line) => (
                  <li
                    key={line.provider}
                    data-diagnostic-provider={line.provider}
                    data-diagnostic-source={line.activeSource}
                    className="flex flex-wrap items-center justify-between gap-2 rounded border border-border bg-background px-2 py-1"
                  >
                    <span className="font-medium text-foreground">{line.label}</span>
                    <span className="flex flex-wrap items-center gap-1.5 font-mono text-[10px]">
                      <span className="rounded border border-border px-1.5 py-px text-foreground">
                        activeSource: {line.activeSource}
                      </span>
                      <span className="text-muted-foreground">
                        {line.configured ? 'Set' : 'Not set'}
                      </span>
                      {line.envShadowingKeychain && line.overridingEnvVar ? (
                        <span className="text-amber-700 dark:text-amber-300">
                          env:{line.overridingEnvVar}
                        </span>
                      ) : null}
                    </span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="flex flex-wrap gap-2 text-[10px] text-muted-foreground">
              <span>Linux: {diagnostics.platformVerification.linuxSecretService}</span>
              <span>macOS: {diagnostics.platformVerification.macosKeychain}</span>
              <span>Windows: {diagnostics.platformVerification.windowsCredentialManager}</span>
            </div>

            {diagnostics.stderrExcerpt ? (
              <div className="space-y-1">
                <p className="text-[10px] uppercase text-muted-foreground">Redacted stderr excerpt</p>
                <pre className="max-h-28 overflow-auto whitespace-pre-wrap break-words rounded border border-border bg-background p-2 font-mono text-[10px] text-muted-foreground">
                  {diagnostics.stderrExcerpt}
                </pre>
              </div>
            ) : null}
          </div>
        )}
      </section>
    </div>
  );
}
