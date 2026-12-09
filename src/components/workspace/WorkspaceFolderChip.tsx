// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

import * as React from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import {
  ChevronRight,
  ChevronUp,
  Folder,
  FolderOpen,
  RefreshCw,
  X,
} from 'lucide-react';
import { apiBaseUrl, authHeaders } from '@/lib/api';
import {
  describeWorkspaceCwdError,
  extractWorkspaceBasename,
  inferBrowseRoot,
  parseBrowseDirsResponse,
  parseWorkspaceCwdDto,
  resolveBrowseTargetPath,
  type BrowseDirsResponse,
} from '@/lib/settings-logic';
import type { WorkspaceCwdDto, WorkspaceCwdSource } from '@/lib/settings-types';

export const WEB_PREVIEW_FOLDER_REASON = 'Desktop app required';
export const WEB_PREVIEW_FOLDER_DETAIL =
  'Workspace folder is read-only in web preview. Run npm run desktop to choose a folder.';

export type BrowseDirsLoader = (relativePath: string) => Promise<
  | { readonly ok: true; readonly data: BrowseDirsResponse }
  | { readonly ok: false; readonly error: string }
>;

export async function fetchBrowseDirs(relativePath = ''): Promise<
  | { readonly ok: true; readonly data: BrowseDirsResponse }
  | { readonly ok: false; readonly error: string }
> {
  const query = relativePath && relativePath !== '.'
    ? `?path=${encodeURIComponent(relativePath)}`
    : '';
  try {
    const res = await fetch(`${apiBaseUrl()}/api/browse-dirs${query}`, {
      method: 'GET',
      headers: authHeaders(),
    });
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      const serverErr = body && typeof body === 'object' && 'error' in body && typeof (body as { error: unknown }).error === 'string'
        ? (body as { error: string }).error
        : null;
      return {
        ok: false,
        error: serverErr && res.status !== 401
          ? serverErr
          : 'Directory browse list is unavailable here; enter an absolute folder path above.',
      };
    }
    const parsed = parseBrowseDirsResponse(body);
    if (!parsed) {
      return {
        ok: false,
        error: 'Directory browse list returned an unreadable response; enter an absolute folder path above.',
      };
    }
    return { ok: true, data: parsed };
  } catch {
    return {
      ok: false,
      error: 'Directory browse list is unavailable here; enter an absolute folder path above.',
    };
  }
}

export async function setWorkspaceCwdViaHost(input: {
  readonly path: string;
  readonly projectId?: string | null;
  readonly invokeFn?: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
}): Promise<
  | { readonly ok: true; readonly dto: WorkspaceCwdDto }
  | { readonly ok: false; readonly error: string }
> {
  const trimmed = input.path.trim();
  if (!trimmed) {
    return { ok: false, error: describeWorkspaceCwdError('invalid_path') };
  }
  const call = input.invokeFn ?? ((command: string, args?: Record<string, unknown>) => invoke(command, args));
  const payload: Record<string, unknown> = { path: trimmed };
  if (input.projectId) payload.projectId = input.projectId;
  try {
    const raw = await call('acp_set_workspace_cwd', payload);
    const parsed = parseWorkspaceCwdDto(raw);
    if (!parsed) {
      return { ok: false, error: describeWorkspaceCwdError(raw) };
    }
    return { ok: true, dto: parsed };
  } catch (err) {
    return { ok: false, error: describeWorkspaceCwdError(err) };
  }
}

export interface WorkspaceFolderChipProps {
  readonly cwd: string | null;
  readonly source: WorkspaceCwdSource | null;
  readonly isDesktop?: boolean;
  readonly projectId?: string | null;
  readonly disabled?: boolean;
  readonly variant?: 'chip' | 'settings';
  readonly onWorkspaceChanged?: (next: WorkspaceCwdDto) => void;
  readonly invokeSetWorkspaceCwd?: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
  readonly loadBrowseDirs?: BrowseDirsLoader;
}

/**
 * Interactive Workspace Folder chip & path picker wired to Rust
 * `acp_set_workspace_cwd` and `/api/browse-dirs`.
 *
 * Respects every Rust refusal (including `thread_running`, `sensitive_directory`,
 * `relative_path`, and `not_found`) by displaying the returned error verbatim —
 * never bypassing host validation. Read-only in web preview (`!isTauri()`).
 */
export function WorkspaceFolderChip({
  cwd,
  source,
  isDesktop,
  projectId = null,
  disabled = false,
  variant = 'chip',
  onWorkspaceChanged,
  invokeSetWorkspaceCwd,
  loadBrowseDirs = fetchBrowseDirs,
}: WorkspaceFolderChipProps): React.ReactElement {
  const desktopMode = isDesktop ?? isTauri();
  const [open, setOpen] = React.useState(false);
  const [pathDraft, setPathDraft] = React.useState(cwd ?? '');
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [statusMessage, setStatusMessage] = React.useState<string | null>(null);
  const [browse, setBrowse] = React.useState<BrowseDirsResponse | null>(null);
  const [browseRoot, setBrowseRoot] = React.useState<string | null>(null);
  const [browseLoading, setBrowseLoading] = React.useState(false);
  const [browseNote, setBrowseNote] = React.useState<string | null>(null);
  const popoverId = React.useId();

  React.useEffect(() => {
    setPathDraft(cwd ?? '');
  }, [cwd]);

  const refreshBrowse = React.useCallback(async (relativePath: string) => {
    setBrowseLoading(true);
    setBrowseNote(null);
    const result = await loadBrowseDirs(relativePath);
    if (result.ok) {
      setBrowse(result.data);
      if (result.data.current === '.') {
        const inferred = inferBrowseRoot(cwd, result.data.entries);
        if (inferred) setBrowseRoot(inferred);
      }
    } else {
      setBrowseNote(result.error);
    }
    setBrowseLoading(false);
  }, [cwd, loadBrowseDirs]);

  const pickerVisible = variant === 'settings' ? desktopMode : (desktopMode && open);

  React.useEffect(() => {
    if (!pickerVisible || !desktopMode) return;
    void refreshBrowse('');
  }, [pickerVisible, desktopMode, refreshBrowse]);

  React.useEffect(() => {
    if (variant !== 'chip' || !open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [variant, open]);

  const basename = extractWorkspaceBasename(cwd);
  const isEnvOverride = source === 'env';

  const applyPath = async (candidatePath: string) => {
    if (!desktopMode || saving) return;
    setSaving(true);
    setError(null);
    setStatusMessage(null);
    try {
      const outcome = await setWorkspaceCwdViaHost({
        path: candidatePath,
        projectId,
        invokeFn: invokeSetWorkspaceCwd,
      });
      if (!outcome.ok) {
        setError(outcome.error);
        return;
      }
      setPathDraft(outcome.dto.cwd);
      onWorkspaceChanged?.(outcome.dto);
      if (outcome.dto.source === 'env') {
        setStatusMessage(
          'Saved to settings for future runs; NOUS_HARNESS_CWD currently overrides the active folder.',
        );
      } else {
        setStatusMessage(null);
        if (variant === 'chip') setOpen(false);
      }
    } finally {
      setSaving(false);
    }
  };

  const handleEntryOpen = (entryName: string) => {
    const currentRel = browse?.current ?? '.';
    const nextRel = currentRel === '.' ? entryName : `${currentRel}/${entryName}`;
    const resolvedAbs = resolveBrowseTargetPath({
      browseRoot,
      browseCurrent: currentRel,
      entryName,
    });
    if (resolvedAbs) {
      setPathDraft(resolvedAbs);
    }
    void refreshBrowse(nextRel);
  };

  const handleEntryUse = (entryName: string) => {
    const currentRel = browse?.current ?? '.';
    const resolvedAbs = resolveBrowseTargetPath({
      browseRoot,
      browseCurrent: currentRel,
      entryName,
    });
    if (resolvedAbs) {
      setPathDraft(resolvedAbs);
      void applyPath(resolvedAbs);
    } else {
      handleEntryOpen(entryName);
    }
  };

  const pickerBody = (
    <div className="space-y-2.5 text-[12px]">
      {cwd ? (
        <div className="space-y-0.5">
          <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Current folder</p>
          <p
            title={cwd}
            className="truncate rounded border border-border bg-muted/40 px-2 py-1 font-mono text-[11px] text-foreground"
          >
            {cwd}
          </p>
        </div>
      ) : null}

      {isEnvOverride ? (
        <p
          role="status"
          data-workspace-env-override="true"
          className="rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-[11px] text-amber-800 dark:text-amber-200"
        >
          Overridden by NOUS_HARNESS_CWD. Applying a folder updates saved settings for runs without that env var.
        </p>
      ) : null}

      <form
        onSubmit={(event) => {
          event.preventDefault();
          void applyPath(pathDraft);
        }}
        className="flex items-center gap-1.5"
      >
        <label htmlFor={`${popoverId}-input`} className="sr-only">
          Workspace folder path
        </label>
        <input
          id={`${popoverId}-input`}
          type="text"
          aria-label="Workspace folder path"
          value={pathDraft}
          disabled={saving || disabled}
          onChange={(event) => {
            setPathDraft(event.target.value);
            if (error) setError(null);
          }}
          placeholder="/absolute/path/to/repo"
          className="min-w-0 flex-1 rounded-[var(--radius)] border border-border bg-background px-2 py-1 font-mono text-[11px] text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
        />
        <button
          type="submit"
          disabled={saving || disabled || pathDraft.trim().length === 0}
          className="h-7 shrink-0 rounded-[var(--radius)] border border-border bg-secondary px-2.5 text-[11px] font-medium text-foreground hover:bg-accent disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {saving ? 'Applying…' : 'Apply'}
        </button>
      </form>

      {error ? (
        <p
          role="alert"
          data-workspace-error="true"
          className="rounded border border-destructive/40 bg-destructive/10 px-2 py-1.5 text-[11px] text-destructive"
        >
          {error}
        </p>
      ) : null}

      {statusMessage ? (
        <p role="status" className="rounded border border-border bg-muted/50 px-2 py-1 text-[11px] text-muted-foreground">
          {statusMessage}
        </p>
      ) : null}

      <div className="space-y-1.5 rounded border border-border/80 bg-card/60 p-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <FolderOpen aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <span className="truncate font-mono text-[11px] text-muted-foreground">
              {browse ? browse.current : 'Browse folders'}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {browse?.parent !== null && browse?.parent !== undefined ? (
              <button
                type="button"
                disabled={browseLoading}
                onClick={() => {
                  const parentRel = browse.parent ?? '.';
                  const resolvedParent = resolveBrowseTargetPath({
                    browseRoot,
                    browseCurrent: parentRel,
                  });
                  if (resolvedParent) setPathDraft(resolvedParent);
                  void refreshBrowse(parentRel === '.' ? '' : parentRel);
                }}
                aria-label="Parent folder"
                className="inline-flex h-6 items-center gap-0.5 rounded border border-border bg-background px-1.5 text-[10px] text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
              >
                <ChevronUp aria-hidden="true" className="h-3 w-3" />
                Up
              </button>
            ) : null}
            <button
              type="button"
              disabled={browseLoading}
              aria-label="Refresh folders"
              onClick={() => {
                const cur = browse?.current;
                void refreshBrowse(cur && cur !== '.' ? cur : '');
              }}
              className="flex h-6 w-6 items-center justify-center rounded border border-border bg-background text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
            >
              <RefreshCw
                aria-hidden="true"
                className={browseLoading ? 'h-3 w-3 animate-spin' : 'h-3 w-3'}
              />
            </button>
          </div>
        </div>

        {browseNote ? (
          <p className="text-[11px] text-muted-foreground">{browseNote}</p>
        ) : browse && browse.entries.length > 0 ? (
          <ul
            aria-label="Browse folders"
            className="max-h-36 space-y-0.5 overflow-y-auto pr-0.5 scrollbar-thin"
          >
            {browse.entries.map((entry) => {
              const resolvedAbs = resolveBrowseTargetPath({
                browseRoot,
                browseCurrent: browse.current,
                entryName: entry,
              });
              return (
                <li key={entry} className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={browseLoading || saving}
                    onClick={() => handleEntryOpen(entry)}
                    className="flex min-w-0 flex-1 items-center gap-1.5 rounded px-1.5 py-1 text-left font-mono text-[11px] text-foreground hover:bg-accent disabled:opacity-50"
                  >
                    <Folder aria-hidden="true" className="h-3 w-3 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate">{entry}</span>
                    <ChevronRight aria-hidden="true" className="h-3 w-3 shrink-0 text-muted-foreground" />
                  </button>
                  {resolvedAbs ? (
                    <button
                      type="button"
                      disabled={saving || disabled}
                      aria-label={`Use ${entry}`}
                      onClick={() => handleEntryUse(entry)}
                      className="h-6 shrink-0 rounded border border-border bg-background px-1.5 text-[10px] text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
                    >
                      Use
                    </button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : !browseLoading ? (
          <p className="text-[11px] text-muted-foreground">No subfolders found here.</p>
        ) : null}
      </div>
    </div>
  );

  if (variant === 'settings') {
    return (
      <section
        id="settings-section-workspace"
        aria-label="Workspace folder"
        data-workspace-folder-section="true"
        className="space-y-2.5"
      >
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
            Workspace Folder
          </h3>
          {source ? (
            <span
              data-workspace-source={source}
              className="rounded-full border border-border bg-muted/60 px-1.5 py-px font-mono text-[10px] uppercase text-muted-foreground"
            >
              {source}
            </span>
          ) : null}
        </div>
        <div className="space-y-2.5 rounded-[var(--radius)] border border-border bg-card/70 p-3 text-[12px]">
          {!desktopMode ? (
            <div data-readonly="true" className="space-y-1">
              <div className="flex items-center gap-1.5 text-foreground">
                <Folder aria-hidden="true" className="h-3.5 w-3.5 text-muted-foreground" />
                <span className="font-medium" title={cwd ?? undefined}>{basename}</span>
                <span className="rounded-full border border-border bg-muted px-1.5 py-px text-[10px] text-muted-foreground">
                  {WEB_PREVIEW_FOLDER_REASON}
                </span>
              </div>
              <p className="text-[11px] text-muted-foreground">{WEB_PREVIEW_FOLDER_DETAIL}</p>
            </div>
          ) : (
            pickerBody
          )}
        </div>
      </section>
    );
  }

  if (!desktopMode) {
    return (
      <span
        data-workspace-folder-chip="true"
        data-readonly="true"
        title={cwd ? `${cwd} — ${WEB_PREVIEW_FOLDER_DETAIL}` : WEB_PREVIEW_FOLDER_DETAIL}
        aria-label={`Workspace folder ${basename} (read-only: ${WEB_PREVIEW_FOLDER_REASON})`}
        className="inline-flex h-7 max-w-[16rem] shrink-0 items-center gap-1.5 rounded-[var(--radius)] border border-border bg-muted/40 px-2 text-[12px] text-muted-foreground"
      >
        <Folder aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
        <span className="truncate font-medium text-foreground">{basename}</span>
        <span className="shrink-0 text-[10px] text-muted-foreground">
          {WEB_PREVIEW_FOLDER_REASON}
        </span>
      </span>
    );
  }

  return (
    <div className="relative inline-flex shrink-0 items-center">
      <button
        type="button"
        data-workspace-folder-chip="true"
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        aria-haspopup="dialog"
        disabled={disabled}
        title={cwd ?? 'Choose workspace folder'}
        onClick={() => {
          setError(null);
          setStatusMessage(null);
          setOpen((prev) => !prev);
        }}
        className="inline-flex h-7 max-w-[14rem] items-center gap-1.5 rounded-[var(--radius)] border border-border bg-card px-2 text-[12px] font-medium text-foreground hover:bg-accent disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Folder aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-primary" />
        <span className="truncate">{basename}</span>
        {isEnvOverride ? (
          <span
            title="Overridden by NOUS_HARNESS_CWD"
            className="shrink-0 rounded-full border border-amber-500/40 bg-amber-500/10 px-1 py-px font-mono text-[9px] uppercase text-amber-700 dark:text-amber-300"
          >
            env
          </span>
        ) : null}
      </button>

      {open ? (
        <div
          id={popoverId}
          role="dialog"
          aria-label="Choose workspace folder"
          className="absolute left-0 top-8 z-30 w-96 max-w-[90vw] rounded-[var(--radius)] border border-border bg-popover p-3 shadow-lg"
        >
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="text-[12px] font-semibold text-foreground">Workspace folder</span>
            <button
              type="button"
              aria-label="Close workspace folder picker"
              onClick={() => setOpen(false)}
              className="flex h-6 w-6 items-center justify-center rounded border border-border text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <X aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
          </div>
          {pickerBody}
        </div>
      ) : null}
    </div>
  );
}
