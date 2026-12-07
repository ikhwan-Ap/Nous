// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

import React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { Check, Copy, FileDiff, GitBranch, Square } from 'lucide-react';
import { AgentDiffDrawer } from '@/components/workspace/AgentDiffDrawer';
import {
  AgentPermissionBar,
  respondPermissionViaHost,
} from '@/components/workspace/AgentPermissionBar';
import { AgentThreadSidebar } from '@/components/workspace/AgentThreadSidebar';
import { AgentTimeline } from '@/components/workspace/AgentTimeline';
import { bootstrapDesktopSession, desktopSessionToken } from '@/lib/desktop-api-transport';
import {
  HISTORY_RESUME_NOTE,
  applyAcpUpdate,
  applyGitSnapshot,
  applyPendingPermissionsSnapshot,
  describeAcpRefusal,
  describeConfigOptionChoice,
  describeHarnessLoginHint,
  filterVisibleConfigOption,
  isThirdPartyAgyModelOption,
  mergeHistoricalThreads,
  parseContextUsage,
  parseGitSnapshot,
  recordedForExecution,
  removePendingPermission,
  replaceThreads,
  resolveConfigOptionDisplayValue,
  resolveLegacyModelDisplayValue,
  type AgentThread,
  type GitFileDiff,
  type RecentWorkEntry,
} from '@/lib/acp-desk';
import type { AcpConfigOption } from '@/lib/acp-types';
import { THIRD_PARTY_AGY_BADGE } from '@/lib/settings-types';

interface DeskReply {
  ok?: boolean;
  reason?: string | null;
  executionId?: string | null;
  harness?: string | null;
  status?: string | null;
}

interface HarnessCard {
  kind: string;
  label: string;
  installed: boolean;
  version: string;
  signedIn: boolean | null;
  authHint: string;
}

interface ModelState {
  current?: string;
  options?: Array<{ id?: string; label?: string }>;
}

const DEFAULT_HARNESS = 'cursor-agent';

const FALLBACK_HARNESSES: readonly HarnessCard[] = [
  { kind: 'cursor-agent', label: 'Cursor', installed: false, version: '', signedIn: null, authHint: '' },
  { kind: 'grok-build', label: 'Grok Build', installed: false, version: '', signedIn: null, authHint: '' },
  { kind: 'agy', label: 'Agy', installed: false, version: '', signedIn: null, authHint: '' },
];

function replyOf(value: unknown): DeskReply {
  return value && typeof value === 'object' ? value as DeskReply : {};
}

export const NO_THREAD_COMPOSER_PLACEHOLDER = 'Open a thread to start a session';

export interface AgentComposerState {
  readonly disabled: boolean;
  readonly canSubmit: boolean;
  readonly placeholder: string;
}

export function describeAgentComposer(input: {
  selected: Pick<AgentThread, 'historical'> | null;
  busy: boolean;
  draft: string;
}): AgentComposerState {
  const disabled = !input.selected || input.selected.historical === true;
  const placeholder = !input.selected
    ? NO_THREAD_COMPOSER_PLACEHOLDER
    : input.selected.historical
      ? HISTORY_RESUME_NOTE
      : 'Tell the agent what to do';
  return {
    disabled,
    canSubmit: !input.busy && !disabled && input.draft.trim().length > 0,
    placeholder,
  };
}

export type SubmitPromptOutcome =
  | { readonly kind: 'blocked'; readonly clearDraft: false }
  | { readonly kind: 'accepted'; readonly clearDraft: true; readonly reply: DeskReply }
  | {
      readonly kind: 'refused';
      readonly clearDraft: false;
      readonly refusalReason: string | null;
      readonly notice: string;
    }
  | { readonly kind: 'error'; readonly clearDraft: false; readonly notice: string };

export async function submitAgentPrompt(input: {
  selected: Pick<AgentThread, 'executionId' | 'historical'> | null;
  draft: string;
  harness: string;
}): Promise<SubmitPromptOutcome> {
  const text = input.draft.trim();
  if (!text || !input.selected || input.selected.historical) {
    return { kind: 'blocked', clearDraft: false };
  }
  try {
    const result = await invoke('acp_prompt', {
      executionId: input.selected.executionId,
      text,
    });
    const reply = replyOf(result);
    if (reply.ok !== true) {
      return {
        kind: 'refused',
        clearDraft: false,
        refusalReason: typeof reply.reason === 'string' ? reply.reason : null,
        notice: describeAcpRefusal(reply.reason ?? null, reply.harness ?? input.harness)
          ?? 'The prompt did not reach the harness.',
      };
    }
    return { kind: 'accepted', clearDraft: true, reply };
  } catch {
    return {
      kind: 'error',
      clearDraft: false,
      notice: 'The prompt did not reach the harness.',
    };
  }
}

export type HistoryResumeOutcome =
  | { readonly kind: 'readonly_history' }
  | { readonly kind: 'reply'; readonly result: unknown }
  | { readonly kind: 'error'; readonly notice: string };

export async function requestHistoryResume(executionId: string): Promise<HistoryResumeOutcome> {
  try {
    const result = await invoke('acp_resume', { executionId });
    const reply = replyOf(result);
    if (reply.reason === 'unknown_thread') return { kind: 'readonly_history' };
    return { kind: 'reply', result };
  } catch {
    return { kind: 'error', notice: 'This window cannot reach the desktop host.' };
  }
}

export interface AgentConfigOptionsPickerProps {
  readonly harness: string;
  readonly configOptions: readonly AcpConfigOption[];
  readonly hideThirdPartyAgyModels?: boolean;
  readonly explicitSelections?: Readonly<Record<string, string>>;
  readonly disabled?: boolean;
  readonly onSelectOption: (configId: string, value: string) => void;
}

/**
 * Dynamic advertised `configOptions` selectors (`model`, `mode`, `thought_level`).
 *
 * Enforces OQ-2 for `agy`: `claude-*` choices stay visible by default
 * (`hideThirdPartyAgyModels = false`), carry the `"third-party via agy"` badge,
 * fall back to a safe non-third-party default unless explicitly picked by the
 * operator, and allow explicit operator pick.
 */
export function AgentConfigOptionsPicker({
  harness,
  configOptions,
  hideThirdPartyAgyModels = false,
  explicitSelections,
  disabled = false,
  onSelectOption,
}: AgentConfigOptionsPickerProps) {
  if (configOptions.length === 0) return null;

  return (
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Session options">
      {configOptions.map((rawOption) => {
        const option = filterVisibleConfigOption(harness, rawOption, hideThirdPartyAgyModels);
        if (option.options.length === 0) return null;
        const selectedValue = resolveConfigOptionDisplayValue(
          harness,
          option,
          explicitSelections?.[option.id],
        );
        const selectedChoice = option.options.find((choice) => choice.id === selectedValue);
        const selectedMeta = selectedChoice
          ? describeConfigOptionChoice(harness, option, selectedChoice)
          : null;

        return (
          <div key={option.id} className="inline-flex items-center gap-1.5">
            <label className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
              <span>{option.label}</span>
              <select
                aria-label={option.label}
                disabled={disabled}
                value={selectedValue}
                onChange={(event) => {
                  const nextValue = event.target.value;
                  if (nextValue) onSelectOption(option.id, nextValue);
                }}
                className="rounded-[var(--radius)] border border-border bg-background px-1.5 py-0.5 text-[12px] text-foreground disabled:opacity-50"
              >
                {!selectedValue ? (
                  <option value="" disabled>
                    Select {option.label.toLowerCase()}…
                  </option>
                ) : null}
                {option.options.map((choice) => {
                  const meta = describeConfigOptionChoice(harness, option, choice);
                  return (
                    <option key={choice.id} value={choice.id}>
                      {meta.badge ? `${meta.label} — ${meta.badge}` : meta.label}
                    </option>
                  );
                })}
              </select>
            </label>
            {selectedMeta?.badge ? (
              <span
                data-badge="third-party-via-agy"
                className="rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-px text-[10px] font-medium text-amber-700 dark:text-amber-300"
              >
                {selectedMeta.badge}
              </span>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

/**
 * Full-height ACP stage: one thread list, one Channel-1 timeline, one composer,
 * interactive permission bar, dynamic configOptions picker, and transient diff drawer.
 *
 * Host PTY controls stay on the work page, behind the diagnostics toggle.
 */
export function AgentDesk({ recorded }: { recorded: readonly RecentWorkEntry[] }) {
  const queryClient = useQueryClient();
  const [threads, setThreads] = React.useState<AgentThread[]>([]);
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [draft, setDraft] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [refusalReason, setRefusalReason] = React.useState<string | null>(null);
  const [harness, setHarness] = React.useState(DEFAULT_HARNESS);
  const [catalog, setCatalog] = React.useState<HarnessCard[]>([]);
  const [model, setModel] = React.useState('default');
  const [modelOptions, setModelOptions] = React.useState<Array<{ id: string; label: string }>>([
    { id: 'default', label: 'Provider default' },
  ]);
  const [hideThirdPartyAgyModels, setHideThirdPartyAgyModels] = React.useState(false);
  const [explicitOptionPicks, setExplicitOptionPicks] = React.useState<Record<string, string>>({});
  const [explicitLegacyModelPick, setExplicitLegacyModelPick] = React.useState<string | null>(null);
  const [respondingPermissionId, setRespondingPermissionId] = React.useState<string | null>(null);
  const [diffDrawerOpen, setDiffDrawerOpen] = React.useState(false);
  const [diffSelectedPath, setDiffSelectedPath] = React.useState<string | null>(null);
  const [diffInlineFallback, setDiffInlineFallback] = React.useState<string | undefined>(undefined);
  const [fileDiff, setFileDiff] = React.useState<GitFileDiff | null>(null);
  const [diffLoading, setDiffLoading] = React.useState(false);
  const [diffError, setDiffError] = React.useState<string | null>(null);
  const [copiedSha, setCopiedSha] = React.useState(false);
  const [commitsOpen, setCommitsOpen] = React.useState(false);
  const [recordingSha, setRecordingSha] = React.useState(false);
  const [shaRecorded, setShaRecorded] = React.useState(false);

  const composingRef = React.useRef(false);
  const sendingRef = React.useRef(false);

  const refreshPendingPermissions = React.useCallback(async (executionId?: string) => {
    try {
      const pending = executionId
        ? await invoke('acp_pending_permissions', { executionId })
        : await invoke('acp_pending_permissions');
      setThreads((current) => applyPendingPermissionsSnapshot(current, pending));
    } catch {
      // Optional in non-Tauri preview environments.
    }
  }, []);

  const refreshGitSnapshot = React.useCallback(async (executionId: string) => {
    try {
      const raw = await invoke('acp_git_snapshot', { executionId });
      const parsed = parseGitSnapshot(raw);
      if (parsed) {
        setThreads((current) => applyGitSnapshot(current, executionId, parsed));
      }
    } catch {
      // Non-git workspace or preview mode: keep transient snapshot absent cleanly.
    }
  }, []);

  const refresh = React.useCallback(async () => {
    try {
      const status = replyOf(await invoke('acp_status'));
      const reported = typeof status.harness === 'string' && status.harness
        ? status.harness
        : DEFAULT_HARNESS;
      if (typeof status.harness === 'string' && status.harness) setHarness(status.harness);
      if (status.ok === false) {
        setRefusalReason(typeof status.reason === 'string' ? status.reason : null);
        setNotice(describeAcpRefusal(status.reason ?? null, reported));
      } else {
        setRefusalReason(null);
        setNotice(null);
      }
      const cards = await invoke('acp_catalog');
      if (Array.isArray(cards)) setCatalog(cards as HarnessCard[]);
      const models = await invoke('acp_models') as ModelState;
      if (models && Array.isArray(models.options)) {
        const options = models.options.flatMap((option) => {
          if (!option || typeof option.id !== 'string' || typeof option.label !== 'string') return [];
          return [{ id: option.id, label: option.label }];
        });
        if (options.length > 0) setModelOptions(options);
        if (typeof models.current === 'string') setModel(models.current);
      }
      const snapshots = await invoke('acp_threads');
      setThreads((current) => replaceThreads(snapshots, current));
      try {
        const settingsView = await invoke('acp_settings_get') as {
          effective?: { hideThirdPartyAgyModels?: unknown };
        };
        if (typeof settingsView?.effective?.hideThirdPartyAgyModels === 'boolean') {
          setHideThirdPartyAgyModels(settingsView.effective.hideThirdPartyAgyModels);
        }
      } catch {
        // Default hideThirdPartyAgyModels stays false per OQ-2.
      }
      await refreshPendingPermissions();
    } catch {
      setNotice('This window cannot reach the desktop host.');
    }
  }, [refreshPendingPermissions]);

  React.useEffect(() => {
    void refresh();
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void listen('nous://acp', (event) => {
      setThreads((current) => applyAcpUpdate(current, event.payload));
      const payload = event.payload;
      if (payload && typeof payload === 'object' && 'executionId' in payload) {
        const typed = payload as {
          executionId?: unknown;
          kind?: unknown;
          status?: unknown;
          toolCategory?: unknown;
        };
        if (typeof typed.executionId === 'string') {
          const execId = typed.executionId;
          setSelectedId((current) => current ?? execId);
          if (typed.kind === 'permission_pending') {
            void refreshPendingPermissions(execId);
          } else if (
            (typed.kind === 'tool' && typed.toolCategory === 'write' && typed.status === 'completed')
            || (typed.kind === 'status' && (typed.status === 'waiting' || typed.status === 'done'))
          ) {
            void refreshGitSnapshot(execId);
          }
        }
      }
    }, { target: { kind: 'WebviewWindow', label: 'operator' } }).then((stop) => {
      if (cancelled) stop();
      else unlisten = stop;
    }).catch(() => undefined);
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [refresh, refreshGitSnapshot, refreshPendingPermissions]);

  React.useEffect(() => {
    if (selectedId || threads.length === 0) return;
    const first = threads[0]?.executionId;
    if (first) setSelectedId(first);
  }, [threads, selectedId]);

  const visibleThreads = mergeHistoricalThreads(threads, recorded);
  const selected = visibleThreads.find((thread) => thread.executionId === selectedId) ?? null;

  React.useEffect(() => {
    if (!selected || selected.historical) return;
    void refreshGitSnapshot(selected.executionId);
  }, [selected?.executionId, selected?.historical, refreshGitSnapshot]);

  const composer = describeAgentComposer({ selected, busy, draft });
  const evidence = recordedForExecution(recorded, selected?.executionId ?? null);
  const loginHint = describeHarnessLoginHint(harness);
  const showLoginHint = catalog.length === 0 || visibleThreads.length === 0 || refusalReason === 'auth_required';

  const activeHarness = selected && !selected.historical && selected.harness
    ? selected.harness
    : harness;
  const usageSummary = parseContextUsage(selected?.usage);
  const gitSnapshot = selected?.gitSnapshot ?? null;
  const activeHeadSha = gitSnapshot?.headSha ?? selected?.headSha ?? null;
  const activeBaseSha = gitSnapshot?.baseSha ?? selected?.baseSha ?? null;
  const changedCount = gitSnapshot?.changedFiles.length
    ?? selected?.editedFiles?.length
    ?? selected?.files.filter((file) => file.status !== 'opened').length
    ?? 0;

  const after = async (result: unknown) => {
    const reply = replyOf(result);
    if (typeof reply.harness === 'string') setHarness(reply.harness);
    setRefusalReason(reply.ok === false && typeof reply.reason === 'string' ? reply.reason : null);
    setNotice(reply.ok === false ? describeAcpRefusal(reply.reason ?? null, reply.harness ?? harness) : null);
    if (reply.executionId) setSelectedId(reply.executionId);
    await queryClient.invalidateQueries({ queryKey: ['lifecycle-work'] });
    await refresh();
  };

  const openThread = async () => {
    setBusy(true);
    try {
      if (!desktopSessionToken()) await bootstrapDesktopSession();
      const session = desktopSessionToken();
      if (!session) {
        setNotice('Nous did not issue a desktop session. Check the backend.');
        return;
      }
      await after(await invoke('acp_open', { session }));
    } catch {
      setNotice('The host could not open a thread.');
    } finally {
      setBusy(false);
    }
  };

  const send = async () => {
    const text = draft.trim();
    if (sendingRef.current || !text || !selected || selected.historical) return;
    sendingRef.current = true;
    setBusy(true);
    try {
      const outcome = await submitAgentPrompt({ selected, draft, harness });
      if (outcome.kind === 'blocked') return;
      if (outcome.kind === 'refused') {
        setRefusalReason(outcome.refusalReason);
        setNotice(outcome.notice);
        return;
      }
      if (outcome.kind === 'error') {
        setNotice(outcome.notice);
        return;
      }
      setDraft('');
      setRefusalReason(null);
      setNotice(null);
      if (typeof outcome.reply.harness === 'string') setHarness(outcome.reply.harness);
      if (outcome.reply.executionId) setSelectedId(outcome.reply.executionId);
      await queryClient.invalidateQueries({ queryKey: ['lifecycle-work'] });
      await refresh();
    } finally {
      sendingRef.current = false;
      setBusy(false);
    }
  };

  const interrupt = async () => {
    if (!selected || selected.historical) return;
    setBusy(true);
    try {
      await after(await invoke('acp_interrupt', { executionId: selected.executionId }));
    } finally {
      setBusy(false);
    }
  };

  const resume = async () => {
    if (!selected || selected.historical) return;
    setBusy(true);
    try {
      await after(await invoke('acp_resume', { executionId: selected.executionId }));
    } finally {
      setBusy(false);
    }
  };

  const openHistory = async (executionId: string) => {
    setSelectedId(executionId);
    setBusy(true);
    try {
      const outcome = await requestHistoryResume(executionId);
      if (outcome.kind === 'readonly_history') return;
      if (outcome.kind === 'error') {
        setNotice(outcome.notice);
        return;
      }
      await after(outcome.result);
    } finally {
      setBusy(false);
    }
  };

  const handleSelectConfigOption = async (configId: string, value: string) => {
    if (!selected || selected.historical) return;
    const execId = selected.executionId;
    try {
      const reply = replyOf(await invoke('acp_set_option', {
        executionId: execId,
        configId,
        value,
      }));
      if (reply.ok === false) {
        setNotice(describeAcpRefusal(reply.reason ?? 'model_rejected', activeHarness));
      } else {
        setNotice(null);
        setExplicitOptionPicks((prev) => ({
          ...prev,
          [`${execId}:${configId}`]: value,
        }));
      }
      await refresh();
    } catch {
      setNotice('This window cannot reach the desktop host.');
    }
  };

  const handleRespondPermission = async (
    requestId: string,
    optionId: string,
    allowInThread: boolean,
  ) => {
    if (!selected || selected.historical) return;
    setRespondingPermissionId(requestId);
    try {
      const outcome = await respondPermissionViaHost({
        requestId,
        optionId,
        allowInThread,
      });
      if (!outcome.ok) {
        setNotice(describeAcpRefusal(outcome.reason, activeHarness));
      } else {
        setNotice(null);
        setThreads((current) =>
          removePendingPermission(current, selected.executionId, requestId),
        );
      }
      await refreshPendingPermissions(selected.executionId);
    } finally {
      setRespondingPermissionId(null);
    }
  };

  const loadFileDiff = React.useCallback(async (
    executionId: string,
    relativePath: string,
    inlineFallback?: string,
  ) => {
    setDiffSelectedPath(relativePath);
    setDiffInlineFallback(inlineFallback);
    setDiffLoading(true);
    setDiffError(null);
    setFileDiff(null);
    try {
      const raw = await invoke('acp_file_diff', { executionId, relativePath });
      if (raw && typeof raw === 'object' && 'diff' in raw) {
        setFileDiff(raw as GitFileDiff);
      }
    } catch {
      if (!inlineFallback) {
        setDiffError('Could not inspect local diff (file may be sensitive or outside workspace).');
      }
    } finally {
      setDiffLoading(false);
    }
  }, []);

  const handleOpenDiff = (path?: string, inlineDiff?: string) => {
    if (!selected || selected.historical) return;
    setDiffDrawerOpen(true);
    void refreshGitSnapshot(selected.executionId);
    const targetPath = path ?? gitSnapshot?.changedFiles[0]?.path ?? null;
    if (targetPath) {
      void loadFileDiff(selected.executionId, targetPath, inlineDiff);
    }
  };

  const handleRecordGitSha = async () => {
    if (!selected || selected.historical) return;
    setRecordingSha(true);
    try {
      const reply = replyOf(await invoke('acp_record_git_sha', {
        executionId: selected.executionId,
      }));
      if (reply.ok) {
        setShaRecorded(true);
        window.setTimeout(() => setShaRecorded(false), 2000);
        await queryClient.invalidateQueries({ queryKey: ['lifecycle-work'] });
      } else {
        setNotice(describeAcpRefusal(reply.reason ?? null, activeHarness));
      }
    } catch {
      setNotice('Could not record git SHA observation.');
    } finally {
      setRecordingSha(false);
    }
  };

  const copyActiveSha = () => {
    const sha = activeHeadSha || activeBaseSha;
    if (!sha || typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return;
    void navigator.clipboard.writeText(sha).then(() => {
      setCopiedSha(true);
      window.setTimeout(() => setCopiedSha(false), 1800);
    }).catch(() => undefined);
  };

  const harnesses = catalog.length > 0 ? catalog : FALLBACK_HARNESSES;
  const threadConfigOptions = selected && !selected.historical ? (selected.configOptions ?? []) : [];
  const selectedExplicitPicks: Record<string, string> = {};
  if (selected && !selected.historical) {
    const prefix = `${selected.executionId}:`;
    for (const [key, val] of Object.entries(explicitOptionPicks)) {
      if (key.startsWith(prefix)) {
        selectedExplicitPicks[key.slice(prefix.length)] = val;
      }
    }
  }

  const legacyVisibleModels = activeHarness === 'agy' && hideThirdPartyAgyModels
    ? modelOptions.filter((option) => !isThirdPartyAgyModelOption(activeHarness, option))
    : modelOptions;
  const legacySelectedModel = resolveLegacyModelDisplayValue(
    activeHarness,
    model,
    legacyVisibleModels,
    explicitLegacyModelPick,
  );
  const legacySelectedOption = legacyVisibleModels.find(
    (option) => option.id === legacySelectedModel,
  );
  const legacyModelIsThirdPartyAgy = legacySelectedOption
    ? isThirdPartyAgyModelOption(activeHarness, legacySelectedOption)
    : false;

  return (
    <section aria-label="Agent desk" className="flex min-h-0 flex-1 flex-col bg-background">
      <div className="flex flex-none items-center justify-between gap-3 border-b border-border px-4 py-2">
        <div className="min-w-0">
          <h1 className="text-[13px] font-medium text-foreground">Agent</h1>
          <p className="truncate text-[11px] text-muted-foreground">
            {(harnesses.find((card) => card.kind === harness)?.label ?? 'Checking the harness')} over ACP. Turns are recorded in Nous as evidence, not as a chat log.
          </p>
        </div>
        <div className="flex items-center gap-1" role="group" aria-label="Harness">
          {harnesses.map((card) => (
            <button
              key={card.kind}
              type="button"
              aria-pressed={harness === card.kind}
              title={[card.installed ? 'installed' : 'not installed', card.signedIn === true ? 'signed in' : card.signedIn === false ? 'signed out' : 'sign-in not checked', card.version].filter(Boolean).join(', ')}
              onClick={() => {
                void invoke('acp_select', { kind: card.kind }).then((value) => {
                  const reply = replyOf(value);
                  if (reply.ok === false) {
                    setRefusalReason(typeof reply.reason === 'string' ? reply.reason : null);
                    setNotice(describeAcpRefusal(reply.reason ?? null, card.kind));
                  } else {
                    setHarness(card.kind);
                    setExplicitLegacyModelPick(null);
                    void refresh();
                  }
                }).catch(() => setNotice('This window cannot reach the desktop host.'));
              }}
              className={harness === card.kind
                ? 'h-7 rounded-[var(--radius)] border border-border bg-accent px-2 text-[12px] text-foreground'
                : 'h-7 rounded-[var(--radius)] border border-border px-2 text-[12px] text-muted-foreground'}
            >
              {card.label}
              <span className="ml-1 text-[10px] uppercase text-muted-foreground">
                {card.installed ? (card.signedIn === false ? 'signed out' : card.version || 'installed') : 'missing'}
              </span>
            </button>
          ))}
        </div>
      </div>
      {notice && (
        <p role="status" className="border-b border-border px-4 py-2 text-[12px] text-muted-foreground">{notice}</p>
      )}
      {showLoginHint && loginHint ? (
        <div className="border-b border-border px-4 py-2">
          <p className="text-[12px] text-muted-foreground">
            {refusalReason === 'auth_required'
              ? 'Authentication required.'
              : catalog.length === 0
                ? 'Checking the harness.'
                : 'No thread yet.'}
          </p>
          <input
            readOnly
            value={loginHint}
            aria-label="Sign-in hint"
            className="mt-1 w-full bg-transparent font-mono text-[12px] text-foreground focus-visible:outline-none"
          />
        </div>
      ) : null}
      <div className="flex min-h-0 flex-1">
        <AgentThreadSidebar
          threads={visibleThreads}
          selectedId={selectedId}
          onSelect={(id) => {
            setSelectedId(id);
            setCommitsOpen(false);
          }}
          onCreate={() => { void openThread(); }}
          onOpenHistory={(executionId) => { void openHistory(executionId); }}
          creating={busy}
        />
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {selected ? (
            <div className="flex flex-none flex-wrap items-center gap-2 border-b border-border px-4 py-2">
              <span className="rounded-full border border-border px-2 py-0.5 text-[10px] uppercase tracking-wide text-muted-foreground">
                {selected.historical ? 'history' : selected.status}
              </span>
              {selected.step ? (
                <span className="min-w-0 truncate text-[12px] text-foreground">Now: {selected.step}</span>
              ) : null}
              {usageSummary ? (
                <span
                  aria-label="Context used"
                  title={`${usageSummary.used.toLocaleString()} / ${usageSummary.size.toLocaleString()} tokens`}
                  data-usage-tone={usageSummary.tone}
                  className={
                    usageSummary.tone === 'critical'
                      ? 'rounded-full border border-destructive/40 bg-destructive/10 px-2 py-0.5 font-mono text-[11px] font-medium text-destructive'
                      : usageSummary.tone === 'warn'
                        ? 'rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 font-mono text-[11px] font-medium text-amber-700 dark:text-amber-300'
                        : 'rounded-full border border-border bg-muted/60 px-2 py-0.5 font-mono text-[11px] text-muted-foreground'
                  }
                >
                  Context {usageSummary.label}
                </span>
              ) : selected.usage ? (
                <span className="text-[11px] text-muted-foreground" aria-label="Context used">{selected.usage}</span>
              ) : null}

              {!selected.historical && (gitSnapshot?.branch || activeHeadSha) ? (
                <div className="relative inline-flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={copyActiveSha}
                    title={activeHeadSha ? `Copy commit SHA ${activeHeadSha}` : 'Git branch'}
                    className="inline-flex h-6 items-center gap-1 rounded-full border border-border bg-card px-2 font-mono text-[11px] text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <GitBranch aria-hidden="true" className="h-3 w-3 text-muted-foreground" />
                    <span>{gitSnapshot?.branch || 'HEAD'}</span>
                    {activeHeadSha ? (
                      <>
                        <span className="text-muted-foreground">@</span>
                        <span>
                          {activeBaseSha && activeBaseSha !== activeHeadSha
                            ? `${activeBaseSha.slice(0, 7)}→${activeHeadSha.slice(0, 7)}`
                            : activeHeadSha.slice(0, 7)}
                        </span>
                        {copiedSha ? (
                          <Check aria-hidden="true" className="h-3 w-3 text-emerald-500" />
                        ) : (
                          <Copy aria-hidden="true" className="h-3 w-3 text-muted-foreground" />
                        )}
                      </>
                    ) : null}
                  </button>
                  {copiedSha ? (
                    <span role="status" className="text-[10px] text-emerald-600 dark:text-emerald-400">
                      Copied
                    </span>
                  ) : null}
                  {gitSnapshot && gitSnapshot.aheadCommits.length > 0 ? (
                    <div className="relative">
                      <button
                        type="button"
                        aria-expanded={commitsOpen}
                        onClick={() => setCommitsOpen((prev) => !prev)}
                        className="h-6 rounded-full border border-border bg-background px-2 font-mono text-[10px] text-muted-foreground hover:bg-accent hover:text-foreground"
                      >
                        +{gitSnapshot.aheadCommits.length} {gitSnapshot.aheadCommits.length === 1 ? 'commit' : 'commits'}
                      </button>
                      {commitsOpen ? (
                        <div
                          role="region"
                          aria-label="Ahead commits"
                          className="absolute left-0 top-7 z-20 w-72 rounded-[var(--radius)] border border-border bg-popover p-2 shadow-md"
                        >
                          <ul className="space-y-1 text-[11px]">
                            {gitSnapshot.aheadCommits.map((commit) => (
                              <li key={commit.sha} className="flex items-baseline gap-1.5">
                                <span className="shrink-0 font-mono text-[10px] text-primary">
                                  {commit.shortSha}
                                </span>
                                <span className="truncate text-foreground">{commit.subject || '(no subject)'}</span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ) : null}

              {!selected.historical ? (
                <button
                  type="button"
                  onClick={() => handleOpenDiff()}
                  className="inline-flex h-6 items-center gap-1 rounded-[var(--radius)] border border-border px-2 text-[11px] text-foreground hover:bg-accent"
                >
                  <FileDiff aria-hidden="true" className="h-3 w-3 text-muted-foreground" />
                  Changes ({changedCount})
                </button>
              ) : null}

              {!selected.historical && threadConfigOptions.length > 0 ? (
                <AgentConfigOptionsPicker
                  harness={activeHarness}
                  configOptions={threadConfigOptions}
                  hideThirdPartyAgyModels={hideThirdPartyAgyModels}
                  explicitSelections={selectedExplicitPicks}
                  disabled={busy}
                  onSelectOption={(configId, value) => {
                    void handleSelectConfigOption(configId, value);
                  }}
                />
              ) : !selected.historical && (activeHarness === DEFAULT_HARNESS || activeHarness === 'agy') ? (
                <div className="inline-flex items-center gap-1.5">
                  <label className="text-[11px] text-muted-foreground">
                    Model
                    <select
                      aria-label={activeHarness === 'agy' ? 'Agy model' : 'Cursor model'}
                      value={legacySelectedModel}
                      onChange={(event) => {
                        const next = event.target.value;
                        if (!next) return;
                        void invoke('acp_model', { model: next }).then((value) => {
                          const reply = replyOf(value);
                          if (reply.ok === false) {
                            setNotice(describeAcpRefusal(reply.reason ?? 'model_rejected', activeHarness));
                          } else {
                            setModel(next);
                            setExplicitLegacyModelPick(next);
                          }
                        });
                      }}
                      className="ml-1 rounded-[var(--radius)] border border-border bg-background px-1.5 py-0.5 text-[12px] text-foreground"
                    >
                      {!legacySelectedModel ? (
                        <option value="" disabled>Select model…</option>
                      ) : null}
                      {legacyVisibleModels.map((option) => {
                        const thirdParty = isThirdPartyAgyModelOption(activeHarness, option);
                        const label = thirdParty && !option.label.includes(THIRD_PARTY_AGY_BADGE)
                          ? `${option.label} — ${THIRD_PARTY_AGY_BADGE}`
                          : option.label;
                        return (
                          <option key={option.id} value={option.id}>{label}</option>
                        );
                      })}
                    </select>
                  </label>
                  {legacyModelIsThirdPartyAgy ? (
                    <span
                      data-badge="third-party-via-agy"
                      className="rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-px text-[10px] font-medium text-amber-700 dark:text-amber-300"
                    >
                      {THIRD_PARTY_AGY_BADGE}
                    </span>
                  ) : null}
                </div>
              ) : null}

              <div className="ml-auto flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => { void interrupt(); }}
                  disabled={busy || selected.historical || selected.status !== 'running'}
                  className="flex h-7 items-center gap-1 rounded-[var(--radius)] border border-border px-2 text-[12px] disabled:opacity-50"
                >
                  <Square className="h-3 w-3" /> Interrupt
                </button>
                <button
                  type="button"
                  onClick={() => { void resume(); }}
                  disabled={busy || selected.historical}
                  className="h-7 rounded-[var(--radius)] border border-border px-2 text-[12px] disabled:opacity-50"
                >
                  Resume
                </button>
              </div>
            </div>
          ) : null}

          {!selected ? (
            <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
              <p className="text-[13px] text-muted-foreground">Open a thread to start a session.</p>
            </div>
          ) : (
            <AgentTimeline
              thread={selected}
              evidence={evidence}
              onOpenDiff={selected.historical ? undefined : (path, inlineDiff) => handleOpenDiff(path, inlineDiff)}
            />
          )}

          {selected && !selected.historical && (selected.pendingPermissions?.length ?? 0) > 0 ? (
            <AgentPermissionBar
              pending={selected.pendingPermissions ?? []}
              respondingId={respondingPermissionId}
              onRespond={(requestId, optionId, allowInThread) => {
                void handleRespondPermission(requestId, optionId, allowInThread);
              }}
            />
          ) : null}

          <form
            className="flex flex-none items-end gap-2 border-t border-border px-4 py-3"
            onSubmit={(event) => {
              event.preventDefault();
              void send();
            }}
          >
            <label htmlFor="agent-prompt" className="sr-only">Prompt</label>
            <textarea
              id="agent-prompt"
              rows={2}
              value={draft}
              disabled={composer.disabled}
              onChange={(event) => setDraft(event.target.value)}
              onCompositionStart={() => { composingRef.current = true; }}
              onCompositionEnd={() => { composingRef.current = false; }}
              onKeyDown={(event) => {
                if (composer.disabled) return;
                if (event.key !== 'Enter' || event.shiftKey) return;
                if (event.nativeEvent.isComposing || composingRef.current) return;
                event.preventDefault();
                void send();
              }}
              placeholder={composer.placeholder}
              className="min-w-0 flex-1 resize-none bg-transparent text-[13px] text-foreground placeholder:text-muted-foreground focus-visible:outline-none"
            />
            <button type="submit" disabled={!composer.canSubmit} className="h-7 rounded-[var(--radius)] border border-border px-2 text-[12px] disabled:opacity-50">
              Send
            </button>
          </form>
        </div>

        {selected && !selected.historical ? (
          <AgentDiffDrawer
            open={diffDrawerOpen}
            onClose={() => setDiffDrawerOpen(false)}
            snapshot={gitSnapshot}
            selectedPath={diffSelectedPath}
            onSelectPath={(path) => {
              void loadFileDiff(selected.executionId, path);
            }}
            diff={fileDiff}
            inlineDiff={diffInlineFallback}
            loading={diffLoading}
            error={diffError}
            onRefresh={() => {
              void refreshGitSnapshot(selected.executionId);
              if (diffSelectedPath) {
                void loadFileDiff(selected.executionId, diffSelectedPath, diffInlineFallback);
              }
            }}
            onRecordSha={() => { void handleRecordGitSha(); }}
            recordingSha={recordingSha}
            shaRecorded={shaRecorded}
          />
        ) : null}
      </div>
    </section>
  );
}
