// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

import React from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Settings, X } from 'lucide-react';
import { Separator } from '@/components/ui/separator';
import { ProviderSettingsSection } from '@/components/settings/ProviderSettingsSection';
import { PolicyAndDiagnosticsSection } from '@/components/settings/PolicyAndDiagnosticsSection';
import { WorkspaceFolderChip } from '@/components/workspace/WorkspaceFolderChip';
import {
  buildSettingsUpdatePatch,
  createDefaultGlobalSettings,
  describeSettingsRefusal,
  parseWorkspaceCwdDto,
} from '@/lib/settings-logic';
import {
  DEFAULT_DESK_FALLBACK_ORDER,
  type DiagnosticsSnapshotDto,
  type FallbackSettingsPatchDto,
  type PermissionSettingsPatchDto,
  type ProviderId,
  type ProviderSettingsPatchDto,
  type ProviderStatusDto,
  type SettingsUpdateInputDto,
  type SettingsViewDto,
  type WorkspaceCwdDto,
} from '@/lib/settings-types';

function fallbackSettingsView(projectId: string | null): SettingsViewDto {
  const global = createDefaultGlobalSettings();
  return {
    global,
    projectId,
    projectOverride: null,
    effective: {
      useOsKeychain: global.useOsKeychain,
      hideThirdPartyAgyModels: global.hideThirdPartyAgyModels,
      providers: global.providers,
      permissions: global.permissions,
      fallback: global.fallback,
      effectiveFallbackOrder: [...DEFAULT_DESK_FALLBACK_ORDER],
      provenance: {},
      envOverrides: {},
      ownerSkippedDefaults: global.ownerSkippedDefaults,
    },
  };
}

export interface SettingsDrawerProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly projectId?: string | null;
  readonly isDesktop?: boolean;
  readonly workspaceCwd?: WorkspaceCwdDto | null;
  readonly onWorkspaceCwdChanged?: (next: WorkspaceCwdDto) => void;
  readonly advertisedModelsByHarness?: Readonly<
    Partial<Record<string, readonly { readonly id: string; readonly label: string }[]>>
  >;
  readonly onSettingsUpdated?: (view: SettingsViewDto) => void;
  /** Optional deterministic initial state for SSR/unit tests. */
  readonly initialView?: SettingsViewDto;
  readonly initialStatuses?: readonly ProviderStatusDto[];
  readonly initialDiagnostics?: DiagnosticsSnapshotDto | null;
}

/**
 * Compact slide-over Settings drawer consuming WP-12 Rust IPC:
 * `acp_settings_get`, `acp_settings_update`, `acp_secret_set`,
 * `acp_secret_delete`, `acp_provider_status`, `acp_diagnostics_snapshot`.
 *
 * Uses `<h2>` (never `<h1>`) so the Work stage keeps its single-`<h1>` guarantee.
 */
export function SettingsDrawer({
  open,
  onClose,
  projectId = null,
  isDesktop,
  workspaceCwd = null,
  onWorkspaceCwdChanged,
  advertisedModelsByHarness,
  onSettingsUpdated,
  initialView,
  initialStatuses,
  initialDiagnostics,
}: SettingsDrawerProps) {
  const [scope, setScope] = React.useState<'global' | 'project'>('global');
  const [view, setView] = React.useState<SettingsViewDto>(
    () => initialView ?? fallbackSettingsView(projectId),
  );
  const [statuses, setStatuses] = React.useState<readonly ProviderStatusDto[]>(
    () => initialStatuses ?? [],
  );
  const [diagnostics, setDiagnostics] = React.useState<DiagnosticsSnapshotDto | null>(
    () => initialDiagnostics ?? null,
  );
  const [localWorkspaceCwd, setLocalWorkspaceCwd] = React.useState<WorkspaceCwdDto | null>(
    () => workspaceCwd,
  );
  const [loading, setLoading] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [refreshingDiag, setRefreshingDiag] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (workspaceCwd) setLocalWorkspaceCwd(workspaceCwd);
  }, [workspaceCwd]);

  const effectiveProjectId = view.projectId ?? projectId ?? null;

  const loadAll = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    const args = projectId ? { projectId } : {};
    try {
      const [nextView, nextStatuses, nextDiag, nextCwd] = await Promise.all([
        invoke<SettingsViewDto>('acp_settings_get', args),
        invoke<ProviderStatusDto[]>('acp_provider_status', args),
        invoke<DiagnosticsSnapshotDto>('acp_diagnostics_snapshot', args),
        invoke<unknown>('acp_get_workspace_cwd', args).catch(() => null),
      ]);
      if (nextView && typeof nextView === 'object' && 'effective' in nextView) {
        setView(nextView);
      }
      if (Array.isArray(nextStatuses)) {
        setStatuses(nextStatuses);
      }
      if (nextDiag && typeof nextDiag === 'object' && 'providers' in nextDiag) {
        setDiagnostics(nextDiag);
      }
      const parsedCwd = parseWorkspaceCwdDto(nextCwd);
      if (parsedCwd) {
        setLocalWorkspaceCwd(parsedCwd);
      }
    } catch (err) {
      setError(describeSettingsRefusal(err, 'Could not load settings from the desktop host.'));
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  React.useEffect(() => {
    if (!open) return;
    void loadAll();
  }, [open, loadAll]);

  React.useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const applyPatch = async (rawPatch: SettingsUpdateInputDto) => {
    setSaving(true);
    setError(null);
    try {
      const scoped: SettingsUpdateInputDto =
        scope === 'project' && effectiveProjectId
          ? { ...rawPatch, projectId: effectiveProjectId }
          : rawPatch;
      const patch = buildSettingsUpdatePatch(scoped);
      const updated = await invoke<SettingsViewDto>('acp_settings_update', { patch });
      if (updated && typeof updated === 'object' && 'effective' in updated) {
        setView(updated);
        onSettingsUpdated?.(updated);
      }
      const queryArgs = effectiveProjectId ? { projectId: effectiveProjectId } : {};
      const [nextStatuses, nextDiag] = await Promise.all([
        invoke<ProviderStatusDto[]>('acp_provider_status', queryArgs).catch(() => null),
        invoke<DiagnosticsSnapshotDto>('acp_diagnostics_snapshot', queryArgs).catch(() => null),
      ]);
      if (Array.isArray(nextStatuses)) setStatuses(nextStatuses);
      if (nextDiag && typeof nextDiag === 'object' && 'providers' in nextDiag) {
        setDiagnostics(nextDiag);
      }
    } catch (err) {
      setError(describeSettingsRefusal(err, 'Could not update settings.'));
    } finally {
      setSaving(false);
    }
  };

  const handleRefreshDiagnostics = async () => {
    setRefreshingDiag(true);
    setError(null);
    const args = effectiveProjectId ? { projectId: effectiveProjectId } : {};
    try {
      const [nextStatuses, nextDiag] = await Promise.all([
        invoke<ProviderStatusDto[]>('acp_provider_status', args),
        invoke<DiagnosticsSnapshotDto>('acp_diagnostics_snapshot', args),
      ]);
      if (Array.isArray(nextStatuses)) setStatuses(nextStatuses);
      if (nextDiag && typeof nextDiag === 'object' && 'providers' in nextDiag) {
        setDiagnostics(nextDiag);
      }
    } catch (err) {
      setError(describeSettingsRefusal(err, 'Could not refresh diagnostics.'));
    } finally {
      setRefreshingDiag(false);
    }
  };

  const handleSecretSaved = (updatedStatus: ProviderStatusDto) => {
    setStatuses((prev) => {
      const idx = prev.findIndex((row) => row.provider === updatedStatus.provider);
      if (idx >= 0) {
        return prev.map((row, i) => (i === idx ? updatedStatus : row));
      }
      return [...prev, updatedStatus];
    });
    void handleRefreshDiagnostics();
  };

  const handleDeleteSecret = async (provider: ProviderId) => {
    setSaving(true);
    setError(null);
    try {
      const updatedStatus = await invoke<ProviderStatusDto>('acp_secret_delete', { provider });
      if (updatedStatus && typeof updatedStatus === 'object' && 'provider' in updatedStatus) {
        handleSecretSaved(updatedStatus);
      }
    } catch (err) {
      setError(describeSettingsRefusal(err, 'Could not delete secret from OS keychain.'));
    } finally {
      setSaving(false);
    }
  };

  const jumpTo = (id: string) => {
    if (typeof document === 'undefined') return;
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-background/60 backdrop-blur-[1px]">
      <div
        aria-hidden="true"
        className="flex-1"
        onClick={onClose}
      />
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
        className="flex h-full w-[35rem] max-w-[94vw] flex-col border-l border-border bg-background shadow-xl"
      >
        <div className="flex flex-none items-center justify-between gap-2 border-b border-border px-4 py-3">
          <div className="flex min-w-0 items-center gap-2">
            <Settings aria-hidden="true" className="h-4 w-4 text-primary" />
            <h2 className="text-[14px] font-semibold text-foreground">Settings</h2>
            {loading ? (
              <span className="text-[11px] text-muted-foreground">Loading…</span>
            ) : null}
          </div>
          <button
            type="button"
            aria-label="Close settings"
            onClick={onClose}
            className="flex h-7 w-7 items-center justify-center rounded-[var(--radius)] border border-border text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <X aria-hidden="true" className="h-4 w-4" />
          </button>
        </div>

        <div className="flex flex-none flex-wrap items-center justify-between gap-2 border-b border-border bg-card/50 px-4 py-2 text-[11px]">
          <div className="flex items-center gap-1" role="group" aria-label="Settings sections">
            {[
              { id: 'settings-section-workspace', label: 'Workspace' },
              { id: 'settings-section-providers', label: 'Providers' },
              { id: 'settings-section-permissions', label: 'Permissions' },
              { id: 'settings-section-fallback', label: 'Fallback' },
              { id: 'settings-section-diagnostics', label: 'Diagnostics' },
            ].map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => jumpTo(item.id)}
                className="rounded border border-border bg-background px-2 py-0.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                {item.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1.5">
            <div className="inline-flex rounded border border-border p-0.5" role="group" aria-label="Settings scope">
              <button
                type="button"
                aria-pressed={scope === 'global'}
                onClick={() => setScope('global')}
                className={
                  scope === 'global'
                    ? 'rounded bg-accent px-2 py-0.5 font-medium text-foreground'
                    : 'rounded px-2 py-0.5 text-muted-foreground hover:text-foreground'
                }
              >
                Global
              </button>
              <button
                type="button"
                aria-pressed={scope === 'project'}
                disabled={!effectiveProjectId}
                onClick={() => setScope('project')}
                className={
                  scope === 'project'
                    ? 'rounded bg-accent px-2 py-0.5 font-medium text-foreground disabled:opacity-40'
                    : 'rounded px-2 py-0.5 text-muted-foreground hover:text-foreground disabled:opacity-40'
                }
              >
                Project
              </button>
            </div>
            {scope === 'project' && view.projectOverride ? (
              <button
                type="button"
                disabled={saving}
                onClick={() => {
                  void applyPatch({ clearProjectOverrides: true });
                }}
                className="rounded border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
              >
                Reset project
              </button>
            ) : null}
          </div>
        </div>

        {error ? (
          <div
            role="alert"
            className="flex-none border-b border-destructive/40 bg-destructive/10 px-4 py-2 text-[12px] text-destructive"
          >
            {error}
          </div>
        ) : null}

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4 scrollbar-thin">
          <WorkspaceFolderChip
            variant="settings"
            cwd={localWorkspaceCwd?.cwd ?? view.effective.workspaceCwd ?? null}
            source={
              localWorkspaceCwd?.source
              ?? (view.effective.envOverrides.workspaceCwd
                ? 'env'
                : view.effective.workspaceCwd
                  ? 'settings'
                  : null)
            }
            isDesktop={isDesktop}
            projectId={scope === 'project' ? effectiveProjectId : null}
            disabled={saving}
            onWorkspaceChanged={(next) => {
              setLocalWorkspaceCwd(next);
              onWorkspaceCwdChanged?.(next);
              void loadAll();
            }}
          />

          <Separator />

          <ProviderSettingsSection
            scope={scope}
            effective={view.effective}
            statuses={statuses}
            advertisedModelsByHarness={advertisedModelsByHarness}
            saving={saving}
            onUpdateTopLevel={async (patch) => {
              await applyPatch(patch);
            }}
            onUpdateProvider={async (provider: ProviderId, providerPatch: ProviderSettingsPatchDto) => {
              await applyPatch({ providers: { [provider]: providerPatch } });
            }}
            onSecretSaved={handleSecretSaved}
            onDeleteSecret={handleDeleteSecret}
          />

          <Separator />

          <PolicyAndDiagnosticsSection
            effective={view.effective}
            diagnostics={diagnostics}
            saving={saving}
            refreshingDiagnostics={refreshingDiag}
            onUpdatePermissions={async (permissionsPatch: PermissionSettingsPatchDto) => {
              await applyPatch({ permissions: permissionsPatch });
            }}
            onUpdateFallback={async (fallbackPatch: FallbackSettingsPatchDto) => {
              await applyPatch({ fallback: fallbackPatch });
            }}
            onRefreshDiagnostics={handleRefreshDiagnostics}
          />
        </div>
      </aside>
    </div>
  );
}
