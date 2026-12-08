// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

import React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import {
  AlertTriangle,
  ArrowRightLeft,
  Check,
  Copy,
  FileDiff,
  GitBranch,
  RotateCcw,
  Settings,
  Square,
  X,
} from 'lucide-react';
import { SettingsDrawer } from '@/components/settings/SettingsDrawer';
import { AgentDiffDrawer } from '@/components/workspace/AgentDiffDrawer';
import {
  AgentPermissionBar,
  respondPermissionViaHost,
} from '@/components/workspace/AgentPermissionBar';
import { AgentRecordedPanel } from '@/components/workspace/AgentRecordedPanel';
import { AgentThreadSidebar } from '@/components/workspace/AgentThreadSidebar';
import { AgentTimeline } from '@/components/workspace/AgentTimeline';
import { bootstrapDesktopSession, desktopSessionToken } from '@/lib/desktop-api-transport';
import {
  HISTORY_RESUME_NOTE,
  applyAcpUpdate,
  applyContextStatus,
  applyGitSnapshot,
  applyPendingPermissionsSnapshot,
  describeAcpRefusal,
  describeConfigOptionChoice,
  describeHarnessLoginHint,
  describeHarnessReadinessBadge,
  dismissFallbackNotice,
  ensureOpenedThread,
  filterCompactTopBarHarnesses,
  filterVisibleConfigOption,
  isThirdPartyAgyModelOption,
  mergeResumableThreads,
  parseContextUsage,
  parseGitSnapshot,
  recordedForExecution,
  removePendingPermission,
  replaceThreads,
  resolveConfigOptionDisplayValue,
  resolveLegacyModelDisplayValue,
  restoreDraftIfEmpty,
  shouldShowHarnessLoginHint,
  type AgentThread,
  type CompactTopBarSettingsInput,
  type GitFileDiff,
  type RecentWorkEntry,
} from '@/lib/acp-desk';
import type { AcpConfigOption, AcpHarnessKind } from '@/lib/acp-types';
import {
  continueThreadViaHost,
  describeFallbackReplayPrompt,
  harnessDisplayLabel,
  listContinueTargets,
  parseResumableThreads,
  respondFallbackReplayViaHost,
  resumeThreadViaHost,
} from '@/lib/settings-logic';
import {
  CLAUDE_LOGIN_NOTE,
  THIRD_PARTY_AGY_BADGE,
  type ContextStatusDto,
  type ResumableThreadRow,
} from '@/lib/settings-types';

interface DeskReply {
  ok?: boolean;
  reason?: string | null;
  executionId?: string | null;
  harness?: string | null;
  status?: string | null;
  idleTimeoutSecs?: number | null;
  resetAt?: string | null;
  errorMessage?: string | null;
  errorCode?: number | null;
  queued?: boolean;
  queuedCount?: number;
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
  { kind: 'claude-code', label: 'Claude', installed: false, version: '', signedIn: null, authHint: '' },
];

function replyOf(value: unknown): DeskReply {
  return value && typeof value === 'object' ? value as DeskReply : {};
}

export function draftComposerPlaceholder(harness: string): string {
  if (harness === 'cursor-agent') return 'Message Cursor…';
  if (harness === 'agy') return 'Message Antigravity…';
  if (harness === 'claude-code') return 'Message Claude…';
  if (harness === 'grok-build') return 'Message Grok Build…';
  return 'Message the agent…';
}

export const NO_THREAD_COMPOSER_PLACEHOLDER = draftComposerPlaceholder(DEFAULT_HARNESS);

export function shouldShowResumeAction(
  selected: Pick<AgentThread, 'historical' | 'resumable' | 'status'> | null,
): boolean {
  if (!selected) return false;
  if (selected.historical) return selected.resumable === true;
  return selected.status === 'interrupted';
}

export interface AgentComposerState {
  readonly disabled: boolean;
  readonly mode: 'send' | 'stop';
  readonly canSubmit: boolean;
  readonly canStop: boolean;
  readonly stopping: boolean;
  readonly placeholder: string;
}

export function describeAgentComposer(input: {
  selected: Pick<AgentThread, 'executionId' | 'historical' | 'status'> | null;
  harness?: string;
  controlBusy?: boolean;
  sending?: boolean;
  interruptingId?: string | null;
  draft: string;
}): AgentComposerState {
  const isHistorical = input.selected?.historical === true;
  const isRunning = Boolean(
    input.selected && !isHistorical && input.selected.status === 'running',
  );
  const stopping = Boolean(
    isRunning
    && input.selected
    && input.interruptingId !== undefined
    && input.interruptingId !== null
    && input.interruptingId === input.selected.executionId,
  );
  const disabled = isHistorical;
  const placeholder = !input.selected
    ? draftComposerPlaceholder(input.harness ?? DEFAULT_HARNESS)
    : isHistorical
      ? HISTORY_RESUME_NOTE
      : 'Tell the agent what to do';
  const mode: 'send' | 'stop' = isRunning ? 'stop' : 'send';
  const canStop = isRunning && !stopping;
  const canSubmit = !isRunning
    && !disabled
    && !input.controlBusy
    && !input.sending
    && input.draft.trim().length > 0;
  return {
    disabled,
    mode,
    canSubmit,
    canStop,
    stopping,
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
  ensureSession?: () => Promise<string | null>;
  onThreadOpened?: (opened: {
    readonly executionId: string;
    readonly harness: string;
    readonly status: string | null;
  }) => void;
}): Promise<SubmitPromptOutcome> {
  const text = input.draft.trim();
  if (!text || input.selected?.historical) {
    return { kind: 'blocked', clearDraft: false };
  }

  let executionId = input.selected?.executionId ?? null;
  let effectiveHarness = input.harness;

  if (!executionId) {
    let session: string | null = null;
    try {
      if (input.ensureSession) {
        session = await input.ensureSession();
      } else {
        if (!desktopSessionToken()) await bootstrapDesktopSession();
        session = desktopSessionToken();
      }
    } catch {
      session = null;
    }
    if (!session) {
      return {
        kind: 'error',
        clearDraft: false,
        notice: 'Nous did not issue a desktop session. Check the backend.',
      };
    }

    try {
      const openResult = await invoke('acp_open', { session });
      const openReply = replyOf(openResult);
      if (
        openReply.ok !== true
        || typeof openReply.executionId !== 'string'
        || !openReply.executionId
      ) {
        const refusalHarness = typeof openReply.harness === 'string' && openReply.harness
          ? openReply.harness
          : input.harness;
        return {
          kind: 'refused',
          clearDraft: false,
          refusalReason: typeof openReply.reason === 'string' ? openReply.reason : null,
          notice: describeAcpRefusal(openReply.reason ?? null, refusalHarness, {
            idleTimeoutSecs: openReply.idleTimeoutSecs,
            resetAt: openReply.resetAt,
            errorMessage: openReply.errorMessage,
            errorCode: openReply.errorCode,
          }) ?? 'The host could not open a thread.',
        };
      }
      executionId = openReply.executionId;
      effectiveHarness = typeof openReply.harness === 'string' && openReply.harness
        ? openReply.harness
        : input.harness;
      input.onThreadOpened?.({
        executionId,
        harness: effectiveHarness,
        status: typeof openReply.status === 'string' ? openReply.status : 'waiting',
      });
    } catch {
      return {
        kind: 'error',
        clearDraft: false,
        notice: 'The host could not open a thread.',
      };
    }
  }

  try {
    const result = await invoke('acp_prompt', {
      executionId,
      text,
    });
    const reply = replyOf(result);
    if (reply.ok !== true) {
      return {
        kind: 'refused',
        clearDraft: false,
        refusalReason: typeof reply.reason === 'string' ? reply.reason : null,
        notice: describeAcpRefusal(
          reply.reason ?? null,
          reply.harness ?? effectiveHarness,
          {
            idleTimeoutSecs: reply.idleTimeoutSecs,
            resetAt: reply.resetAt,
            errorMessage: reply.errorMessage,
            errorCode: reply.errorCode,
          },
        ) ?? 'The prompt did not reach the harness.',
      };
    }
    return {
      kind: 'accepted',
      clearDraft: true,
      reply: {
        ...reply,
        executionId: reply.executionId ?? executionId,
        harness: reply.harness ?? effectiveHarness,
      },
    };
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
 * Visible notice rendered on the Agent desk whenever Claude (`claude-code`) is
 * selected in the harness/model picker (US-25 Owner Decision #3).
 */
export function ClaudeLoginNotice({ harness }: { readonly harness: string }) {
  if (harness !== 'claude-code') return null;
  return (
    <p
      role="note"
      data-claude-login-note="true"
      className="border-b border-amber-500/30 bg-amber-500/10 px-4 py-2 text-[12px] leading-relaxed text-foreground"
    >
      {CLAUDE_LOGIN_NOTE}
    </p>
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
  const [controlBusy, setControlBusy] = React.useState(false);
  const [interruptingId, setInterruptingId] = React.useState<string | null>(null);
  const [sendingTargets, setSendingTargets] = React.useState<readonly string[]>([]);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [refusalReason, setRefusalReason] = React.useState<string | null>(null);
  const [harness, setHarness] = React.useState(DEFAULT_HARNESS);
  const [catalog, setCatalog] = React.useState<HarnessCard[]>([]);
  const [effectiveSettings, setEffectiveSettings] = React.useState<CompactTopBarSettingsInput | null>(null);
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
  const [copiedLoginHint, setCopiedLoginHint] = React.useState(false);
  const [commitsOpen, setCommitsOpen] = React.useState(false);
  const [recordingSha, setRecordingSha] = React.useState(false);
  const [shaRecorded, setShaRecorded] = React.useState(false);
  const [settingsOpen, setSettingsOpen] = React.useState(false);
  const [resumableRows, setResumableRows] = React.useState<ResumableThreadRow[]>([]);
  const [respondingReplayId, setRespondingReplayId] = React.useState<string | null>(null);
  const [continuingHarness, setContinuingHarness] = React.useState<string | null>(null);

  const composingRef = React.useRef(false);
  const sendingTargetsRef = React.useRef<Set<string>>(new Set());
  const interruptingRef = React.useRef<string | null>(null);
  const copiedShaTimerRef = React.useRef<number | null>(null);
  const copiedLoginHintTimerRef = React.useRef<number | null>(null);

  React.useEffect(() => {
    setCopiedLoginHint(false);
    if (copiedLoginHintTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(copiedLoginHintTimerRef.current);
      copiedLoginHintTimerRef.current = null;
    }
  }, [harness]);

  React.useEffect(() => () => {
    if (typeof window === 'undefined') return;
    if (copiedShaTimerRef.current !== null) window.clearTimeout(copiedShaTimerRef.current);
    if (copiedLoginHintTimerRef.current !== null) window.clearTimeout(copiedLoginHintTimerRef.current);
  }, []);

  const refreshContextStatus = React.useCallback(async (executionId: string) => {
    try {
      const dto = await invoke<ContextStatusDto>('acp_context_status', { executionId });
      if (dto && typeof dto === 'object' && typeof dto.executionId === 'string') {
        setThreads((current) => applyContextStatus(current, dto));
      }
    } catch {
      // Optional in non-Tauri preview environments.
    }
  }, []);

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

  const refresh = React.useCallback(async (options?: { preserveNotice?: boolean }) => {
    try {
      const status = replyOf(await invoke('acp_status'));
      const reported = typeof status.harness === 'string' && status.harness
        ? status.harness
        : DEFAULT_HARNESS;
      if (typeof status.harness === 'string' && status.harness) setHarness(status.harness);
      if (!options?.preserveNotice) {
        if (status.ok === false) {
          setRefusalReason(typeof status.reason === 'string' ? status.reason : null);
          setNotice(describeAcpRefusal(status.reason ?? null, reported, {
            idleTimeoutSecs: status.idleTimeoutSecs,
            resetAt: status.resetAt,
            errorMessage: status.errorMessage,
            errorCode: status.errorCode,
          }));
        } else {
          setRefusalReason(null);
          setNotice(null);
        }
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
        const rawResumable = await invoke('acp_list_resumable');
        setResumableRows(parseResumableThreads(rawResumable));
      } catch {
        setNotice('Could not list resumable threads from the desktop host.');
      }
      try {
        const settingsView = await invoke('acp_settings_get') as {
          effective?: CompactTopBarSettingsInput & { hideThirdPartyAgyModels?: unknown };
        };
        if (settingsView?.effective && typeof settingsView.effective === 'object') {
          setEffectiveSettings(settingsView.effective);
          if (typeof settingsView.effective.hideThirdPartyAgyModels === 'boolean') {
            setHideThirdPartyAgyModels(settingsView.effective.hideThirdPartyAgyModels);
          }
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
          toHarness?: unknown;
        };
        if (typeof typed.executionId === 'string') {
          const execId = typed.executionId;
          setSelectedId((current) => current ?? execId);
          if (
            (typed.kind === 'provider_fallback' || typed.kind === 'thread_continued')
            && typeof typed.toHarness === 'string'
            && typed.toHarness
          ) {
            setHarness(typed.toHarness);
          }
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

  const visibleThreads = mergeResumableThreads(threads, resumableRows, recorded);
  const selected = visibleThreads.find((thread) => thread.executionId === selectedId) ?? null;

  React.useEffect(() => {
    if (!selected || selected.historical) return;
    void refreshGitSnapshot(selected.executionId);
    void refreshContextStatus(selected.executionId);
  }, [selected?.executionId, selected?.historical, refreshGitSnapshot, refreshContextStatus]);

  const selectedSending = selected
    ? sendingTargets.includes(selected.executionId)
    : sendingTargets.includes('__new__');
  const composer = describeAgentComposer({
    selected,
    harness,
    controlBusy,
    sending: selectedSending,
    interruptingId,
    draft,
  });
  const evidence = recordedForExecution(recorded, selected?.executionId ?? null);
  const selectedHarnessCard = catalog.find((card) => card.kind === harness) ?? null;
  const loginHint = describeHarnessLoginHint(harness);
  const showLoginHint = shouldShowHarnessLoginHint({
    harnessCard: selectedHarnessCard,
    catalogLoaded: catalog.length > 0,
    threadCount: visibleThreads.length,
    refusalReason,
  });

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

  const after = async (result: unknown, options?: { selectExecution?: boolean }) => {
    const reply = replyOf(result);
    if (typeof reply.harness === 'string') setHarness(reply.harness);
    const failed = reply.ok === false;
    setRefusalReason(failed && typeof reply.reason === 'string' ? reply.reason : null);
    setNotice(
      failed
        ? describeAcpRefusal(reply.reason ?? null, reply.harness ?? harness, {
            idleTimeoutSecs: reply.idleTimeoutSecs,
            resetAt: reply.resetAt,
            errorMessage: reply.errorMessage,
            errorCode: reply.errorCode,
          })
        : null,
    );
    if (options?.selectExecution !== false && reply.executionId) {
      setSelectedId(reply.executionId);
    }
    await queryClient.invalidateQueries({ queryKey: ['lifecycle-work'] });
    await refresh({ preserveNotice: failed });
  };

  const ensureDesktopSession = async (): Promise<string | null> => {
    try {
      if (!desktopSessionToken()) await bootstrapDesktopSession();
    } catch {
      // Fall through so Rust runtime can report exact refusal if session bootstrap failed.
    }
    return desktopSessionToken();
  };

  const selectHarness = async (kind: string) => {
    if (controlBusy) return;
    setControlBusy(true);
    try {
      const reply = replyOf(await invoke('acp_select', { kind }));
      if (reply.ok === false) {
        setRefusalReason(typeof reply.reason === 'string' ? reply.reason : null);
        setNotice(describeAcpRefusal(reply.reason ?? null, kind, {
          idleTimeoutSecs: reply.idleTimeoutSecs,
        }));
      } else {
        setHarness(kind);
        setRefusalReason(null);
        setNotice(null);
        setExplicitLegacyModelPick(null);
        await refresh();
      }
    } catch {
      setNotice('This window cannot reach the desktop host.');
    } finally {
      setControlBusy(false);
    }
  };

  const openThread = async () => {
    if (controlBusy) return;
    setControlBusy(true);
    try {
      const session = await ensureDesktopSession();
      if (!session) {
        setNotice('Nous did not issue a desktop session. Check the backend.');
        return;
      }
      await after(await invoke('acp_open', { session }));
    } catch {
      setNotice('The host could not open a thread.');
    } finally {
      setControlBusy(false);
    }
  };

  const send = async () => {
    const submittedDraft = draft;
    const text = submittedDraft.trim();
    if (!text || selected?.historical) return;
    if (selected && selected.status === 'running') return;
    if (!selected && controlBusy) return;

    let activeTargetKey = selected ? selected.executionId : '__new__';
    if (sendingTargetsRef.current.has(activeTargetKey)) return;

    const addSendingTarget = (key: string) => {
      sendingTargetsRef.current.add(key);
      setSendingTargets([...sendingTargetsRef.current]);
    };
    const removeSendingTarget = (key: string) => {
      sendingTargetsRef.current.delete(key);
      setSendingTargets([...sendingTargetsRef.current]);
    };

    let openingControl = !selected;
    addSendingTarget(activeTargetKey);
    if (openingControl) setControlBusy(true);
    setDraft('');

    try {
      const outcome = await submitAgentPrompt({
        selected,
        draft: submittedDraft,
        harness,
        ensureSession: ensureDesktopSession,
        onThreadOpened: (opened) => {
          if (openingControl) {
            openingControl = false;
            setControlBusy(false);
          }
          removeSendingTarget(activeTargetKey);
          activeTargetKey = opened.executionId;
          addSendingTarget(activeTargetKey);
          setHarness(opened.harness);
          setThreads((current) => ensureOpenedThread(current, opened));
          setSelectedId(opened.executionId);
        },
      });
      if (outcome.kind === 'blocked') {
        setDraft((current) => restoreDraftIfEmpty(current, submittedDraft));
        return;
      }
      if (outcome.kind === 'refused') {
        setDraft((current) => restoreDraftIfEmpty(current, submittedDraft));
        setRefusalReason(outcome.refusalReason);
        setNotice(outcome.notice);
        await queryClient.invalidateQueries({ queryKey: ['lifecycle-work'] });
        await refresh({ preserveNotice: true });
        return;
      }
      if (outcome.kind === 'error') {
        setDraft((current) => restoreDraftIfEmpty(current, submittedDraft));
        setNotice(outcome.notice);
        return;
      }
      setRefusalReason(null);
      setNotice(null);
      if (typeof outcome.reply.harness === 'string') setHarness(outcome.reply.harness);
      if (outcome.reply.executionId) setSelectedId(outcome.reply.executionId);
      await queryClient.invalidateQueries({ queryKey: ['lifecycle-work'] });
      await refresh();
    } finally {
      if (openingControl) setControlBusy(false);
      removeSendingTarget(activeTargetKey);
    }
  };

  const interrupt = async () => {
    if (!selected || selected.historical || selected.status !== 'running') return;
    const execId = selected.executionId;
    if (interruptingRef.current === execId) return;
    interruptingRef.current = execId;
    setInterruptingId(execId);
    try {
      await after(
        await invoke('acp_interrupt', { executionId: execId }),
        { selectExecution: false },
      );
    } catch {
      setNotice('This window cannot reach the desktop host.');
    } finally {
      if (interruptingRef.current === execId) {
        interruptingRef.current = null;
      }
      setInterruptingId((current) => (current === execId ? null : current));
    }
  };

  const resume = async (targetExecutionId?: string, targetHarness?: string) => {
    const execId = targetExecutionId ?? selected?.executionId;
    const isHistoryNonResumable = !targetExecutionId && selected?.historical && !selected?.resumable;
    if (!execId || isHistoryNonResumable || controlBusy) return;
    setControlBusy(true);
    try {
      const session = await ensureDesktopSession();
      const outcome = await resumeThreadViaHost({
        executionId: execId,
        harness: targetHarness ?? selected?.harness ?? harness,
        session,
      });
      if (!outcome.ok) {
        setRefusalReason(outcome.reason);
        setNotice(outcome.errorMessage ?? 'Could not resume this thread.');
        return;
      }
      setRefusalReason(null);
      setNotice(null);
      if (outcome.harness) setHarness(outcome.harness);
      if (outcome.executionId) setSelectedId(outcome.executionId);
      await queryClient.invalidateQueries({ queryKey: ['lifecycle-work'] });
      await refresh();
    } finally {
      setControlBusy(false);
    }
  };

  const continueInHarness = async (priorExecutionId: string, targetHarness: AcpHarnessKind) => {
    if (!priorExecutionId || controlBusy) return;
    setControlBusy(true);
    setContinuingHarness(targetHarness);
    try {
      const session = await ensureDesktopSession();
      const outcome = await continueThreadViaHost({
        priorExecutionId,
        targetHarness,
        session,
      });
      if (!outcome.ok) {
        setRefusalReason(outcome.reason);
        setNotice(
          outcome.errorMessage
            ?? `Could not continue this thread in ${harnessDisplayLabel(targetHarness)}.`,
        );
        return;
      }
      setRefusalReason(null);
      setNotice(null);
      if (outcome.harness) setHarness(outcome.harness);
      if (outcome.executionId) setSelectedId(outcome.executionId);
      await queryClient.invalidateQueries({ queryKey: ['lifecycle-work'] });
      await refresh();
    } finally {
      setContinuingHarness(null);
      setControlBusy(false);
    }
  };

  const handleRespondFallbackReplay = async (requestId: string, confirmed: boolean) => {
    if (!selected || selected.historical) return;
    setRespondingReplayId(requestId);
    try {
      const outcome = await respondFallbackReplayViaHost({
        requestId,
        confirmed,
      });
      if (!outcome.ok) {
        setRefusalReason(outcome.reason);
        setNotice(outcome.errorMessage ?? 'Could not deliver replay confirmation.');
        if (outcome.reason === 'unknown_request') {
          setThreads((current) =>
            current.map((thread) =>
              thread.executionId === selected.executionId
                && thread.pendingFallbackReplay?.requestId === requestId
                ? { ...thread, pendingFallbackReplay: null }
                : thread,
            ),
          );
        }
      } else {
        setRefusalReason(null);
        setNotice(null);
        setThreads((current) =>
          current.map((thread) =>
            thread.executionId === selected.executionId
              && thread.pendingFallbackReplay?.requestId === requestId
              ? { ...thread, pendingFallbackReplay: null }
              : thread,
          ),
        );
      }
    } finally {
      setRespondingReplayId(null);
    }
  };

  const openHistory = async (executionId: string) => {
    setSelectedId(executionId);
    setControlBusy(true);
    try {
      const outcome = await requestHistoryResume(executionId);
      if (outcome.kind === 'readonly_history') return;
      if (outcome.kind === 'error') {
        setNotice(outcome.notice);
        return;
      }
      await after(outcome.result);
    } finally {
      setControlBusy(false);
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
      if (copiedShaTimerRef.current !== null) window.clearTimeout(copiedShaTimerRef.current);
      copiedShaTimerRef.current = window.setTimeout(() => {
        setCopiedSha(false);
        copiedShaTimerRef.current = null;
      }, 1800);
    }).catch(() => undefined);
  };

  const copyLoginHint = () => {
    if (!loginHint || typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return;
    void navigator.clipboard.writeText(loginHint).then(() => {
      setCopiedLoginHint(true);
      if (copiedLoginHintTimerRef.current !== null) window.clearTimeout(copiedLoginHintTimerRef.current);
      copiedLoginHintTimerRef.current = window.setTimeout(() => {
        setCopiedLoginHint(false);
        copiedLoginHintTimerRef.current = null;
      }, 1800);
    }).catch(() => undefined);
  };

  const harnesses = catalog.length > 0 ? catalog : FALLBACK_HARNESSES;
  const topBarHarnesses = filterCompactTopBarHarnesses(harnesses, {
    selectedHarness: harness,
    activeThreadHarness: selected && !selected.historical ? selected.harness : null,
    effectiveSettings,
  });
  const threadConfigOptions = selected && !selected.historical ? (selected.configOptions ?? []) : [];
  const continueTargets = selected && (!selected.historical || selected.resumable)
    ? listContinueTargets(selected.harness || harness, harnesses)
    : [];
  const replayPrompt = selected && !selected.historical && selected.pendingFallbackReplay
    ? describeFallbackReplayPrompt(selected.pendingFallbackReplay)
    : null;
  const advertisedModelsByHarness: Record<string, readonly { readonly id: string; readonly label: string }[]> = {};
  for (const item of threads) {
    const modelOpt = item.configOptions?.find((opt) => opt.id === 'model' || opt.category === 'model');
    if (item.harness && modelOpt && modelOpt.options.length > 0) {
      advertisedModelsByHarness[item.harness] = modelOpt.options.map((choice) => ({
        id: choice.id,
        label: choice.description && !choice.label.includes(choice.description)
          ? `${choice.label} (${choice.description})`
          : choice.label,
      }));
    }
  }
  if (!advertisedModelsByHarness[activeHarness] && modelOptions.length > 0) {
    advertisedModelsByHarness[activeHarness] = modelOptions;
  }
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
          {topBarHarnesses.map((card) => {
            const badge = describeHarnessReadinessBadge(card);
            const badgeClass = badge.tone === 'unverified'
              ? 'ml-1 text-[10px] uppercase text-amber-700 dark:text-amber-300'
              : badge.tone === 'signed_out'
                ? 'ml-1 text-[10px] uppercase text-destructive'
                : 'ml-1 text-[10px] uppercase text-muted-foreground';
            return (
              <button
                key={card.kind}
                type="button"
                aria-pressed={harness === card.kind}
                disabled={controlBusy}
                data-harness-kind={card.kind}
                title={[card.installed ? 'installed' : 'not installed', card.signedIn === true ? 'signed in' : card.signedIn === false ? 'signed out' : 'unverified (sign-in not checked)', card.version].filter(Boolean).join(', ')}
                onClick={() => {
                  void selectHarness(card.kind);
                }}
                className={harness === card.kind
                  ? 'h-7 rounded-[var(--radius)] border border-border bg-accent px-2 text-[12px] text-foreground disabled:opacity-60'
                  : 'h-7 rounded-[var(--radius)] border border-border px-2 text-[12px] text-muted-foreground hover:bg-accent/50 disabled:opacity-60'}
              >
                {card.label}
                <span data-harness-status={badge.tone} className={badgeClass}>
                  {badge.label}
                </span>
              </button>
            );
          })}
          <button
            type="button"
            aria-label="Open settings"
            title="Settings"
            onClick={() => setSettingsOpen(true)}
            className="ml-1 flex h-7 w-7 items-center justify-center rounded-[var(--radius)] border border-border text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Settings aria-hidden="true" className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
      {notice && (
        <p role="alert" className="border-b border-destructive/30 bg-destructive/5 px-4 py-2 text-[12px] text-foreground">
          {notice}
        </p>
      )}
      <ClaudeLoginNotice
        harness={harness === 'claude-code' || activeHarness === 'claude-code' ? 'claude-code' : harness}
      />
      {showLoginHint && loginHint ? (
        <div data-login-hint="true" className="border-b border-border px-4 py-2">
          <p className="text-[12px] text-muted-foreground">
            {refusalReason === 'auth_required'
              ? 'Authentication required.'
              : catalog.length === 0
                ? 'Checking the harness.'
                : selectedHarnessCard?.signedIn === false
                  ? `${selectedHarnessCard.label} is signed out.`
                  : selectedHarnessCard?.signedIn === null
                    ? `${selectedHarnessCard.label} sign-in is unverified.`
                    : 'No thread yet.'}
          </p>
          <div className="mt-1 flex items-center gap-2">
            <input
              readOnly
              value={loginHint}
              aria-label="Sign-in hint"
              className="min-w-0 flex-1 bg-transparent font-mono text-[12px] text-foreground focus-visible:outline-none"
            />
            <button
              type="button"
              onClick={copyLoginHint}
              aria-label="Copy sign-in command"
              className="inline-flex h-6 shrink-0 items-center gap-1 rounded-[var(--radius)] border border-border bg-background px-2 text-[11px] text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {copiedLoginHint ? (
                <>
                  <Check aria-hidden="true" className="h-3 w-3 text-emerald-500" />
                  Copied
                </>
              ) : (
                <>
                  <Copy aria-hidden="true" className="h-3 w-3 text-muted-foreground" />
                  Copy
                </>
              )}
            </button>
          </div>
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
          onSelectResumable={(executionId) => {
            setSelectedId(executionId);
            setCommitsOpen(false);
          }}
          creating={controlBusy}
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
                  disabled={controlBusy || selected.status === 'running'}
                  onSelectOption={(configId, value) => {
                    void handleSelectConfigOption(configId, value);
                  }}
                />
              ) : !selected.historical && (activeHarness === DEFAULT_HARNESS || activeHarness === 'agy' || activeHarness === 'claude-code') ? (
                <div className="inline-flex items-center gap-1.5">
                  <label className="text-[11px] text-muted-foreground">
                    Model
                    <select
                      aria-label={
                        activeHarness === 'agy'
                          ? 'Agy model'
                          : activeHarness === 'claude-code'
                            ? 'Claude model'
                            : 'Cursor model'
                      }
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

              {!(selected.resumable && selected.historical) ? (
                <div className="ml-auto flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    data-toolbar-action="interrupt"
                    onClick={() => { void interrupt(); }}
                    disabled={interruptingId === selected.executionId || selected.historical || selected.status !== 'running'}
                    className="flex h-7 items-center gap-1 rounded-[var(--radius)] border border-border px-2 text-[12px] hover:bg-accent disabled:opacity-50"
                  >
                    <Square aria-hidden="true" className="h-3 w-3" />
                    {interruptingId === selected.executionId ? 'Stopping…' : 'Interrupt'}
                  </button>
                  {shouldShowResumeAction(selected) ? (
                    <button
                      type="button"
                      onClick={() => { void resume(selected.executionId, selected.harness); }}
                      disabled={controlBusy || selected.historical}
                      className="inline-flex h-7 items-center gap-1 rounded-[var(--radius)] border border-border px-2 text-[12px] hover:bg-accent disabled:opacity-50"
                    >
                      <RotateCcw aria-hidden="true" className="h-3 w-3" />
                      Resume
                    </button>
                  ) : null}
                  {continueTargets.map((target) => (
                    <button
                      key={target.harness}
                      type="button"
                      disabled={controlBusy || (!selected.historical && selected.status === 'running')}
                      onClick={() => { void continueInHarness(selected.executionId, target.harness); }}
                      className="inline-flex h-7 items-center gap-1 rounded-[var(--radius)] border border-border bg-card px-2 text-[12px] text-foreground hover:bg-accent disabled:opacity-50"
                    >
                      <ArrowRightLeft aria-hidden="true" className="h-3 w-3 text-muted-foreground" />
                      {continuingHarness === target.harness ? 'Continuing…' : target.buttonLabel}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}

          {selected?.resumable && selected.historical ? (
            <section
              role="region"
              aria-label="Resumable post-restart session"
              className="flex flex-none flex-wrap items-center justify-between gap-2 border-b border-sky-500/30 bg-sky-500/10 px-4 py-2 text-[12px]"
            >
              <div className="min-w-0 space-y-0.5">
                <p className="font-medium text-foreground">
                  Resumable session from prior run ({harnessDisplayLabel(selected.harness)})
                </p>
                <p className="text-[11px] text-muted-foreground">
                  Resume re-attaches via session/load on {harnessDisplayLabel(selected.harness)}, or continue on another harness with a bounded continuity handoff.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  disabled={controlBusy}
                  onClick={() => { void resume(selected.executionId, selected.harness); }}
                  className="inline-flex h-7 items-center gap-1 rounded-[var(--radius)] border border-primary/50 bg-primary px-2.5 text-[12px] font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
                >
                  <RotateCcw aria-hidden="true" className="h-3 w-3" />
                  Resume
                </button>
                {continueTargets.map((target) => (
                  <button
                    key={`banner-${target.harness}`}
                    type="button"
                    disabled={controlBusy}
                    onClick={() => { void continueInHarness(selected.executionId, target.harness); }}
                    className="inline-flex h-7 items-center gap-1 rounded-[var(--radius)] border border-border bg-background px-2.5 text-[12px] text-foreground hover:bg-accent disabled:opacity-50"
                  >
                    <ArrowRightLeft aria-hidden="true" className="h-3 w-3 text-muted-foreground" />
                    {continuingHarness === target.harness ? 'Continuing…' : target.buttonLabel}
                  </button>
                ))}
              </div>
            </section>
          ) : null}

          {selected?.fallbackNotice ? (
            <div
              role="status"
              data-fallback-banner={selected.fallbackNotice.kind}
              className={
                selected.fallbackNotice.kind === 'confirmed'
                  ? 'flex flex-none items-center justify-between gap-2 border-b border-amber-500/40 bg-amber-500/10 px-4 py-2 text-[12px] text-foreground'
                  : 'flex flex-none items-center justify-between gap-2 border-b border-border bg-muted/60 px-4 py-2 text-[12px] text-muted-foreground'
              }
            >
              <span>
                {selected.fallbackNotice.kind === 'confirmed'
                  ? `Fallback confirmed & switched ${harnessDisplayLabel(selected.fallbackNotice.fromHarness)} → ${harnessDisplayLabel(selected.fallbackNotice.toHarness)} (${selected.fallbackNotice.reasonCode}, source: ${selected.fallbackNotice.activeSource}). Recorded in Nous.`
                  : `Replay declined or expired — zero bytes sent to ${harnessDisplayLabel(selected.fallbackNotice.toHarness)}.`}
              </span>
              <button
                type="button"
                aria-label="Dismiss fallback notice"
                onClick={() => {
                  setThreads((current) => dismissFallbackNotice(current, selected.executionId));
                }}
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded border border-border text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <X aria-hidden="true" className="h-3 w-3" />
              </button>
            </div>
          ) : null}

          {!selected ? (
            <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
              <p className="text-[13px] text-muted-foreground">
                Send a message below to start a new thread, or click New thread.
              </p>
              {resumableRows.length > 0 ? (
                <p className="mt-1 text-[12px] text-muted-foreground">
                  Or select a resumable session in the sidebar to resume or continue it in another harness.
                </p>
              ) : null}
            </div>
          ) : (
            <AgentTimeline
              thread={selected}
              evidence={evidence}
              onOpenDiff={selected.historical ? undefined : (path, inlineDiff) => handleOpenDiff(path, inlineDiff)}
            />
          )}

          {selected ? (
            <AgentRecordedPanel thread={selected} evidence={evidence} />
          ) : null}

          {replayPrompt ? (
            <section
              role="region"
              aria-label="Confirm cross-harness replay"
              data-fallback-replay-request-id={replayPrompt.requestId}
              className="flex-none border-t border-amber-500/50 bg-amber-500/10 px-4 py-3 text-[12px]"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <AlertTriangle aria-hidden="true" className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                    <span className="font-semibold text-foreground">
                      Confirm cross-harness replay: {replayPrompt.fromLabel} → {replayPrompt.toLabel}
                    </span>
                    <span className="rounded-full border border-amber-500/40 bg-background/80 px-1.5 py-px font-mono text-[10px] text-amber-700 dark:text-amber-300">
                      {replayPrompt.reasonCode}
                    </span>
                  </div>
                  <ul aria-label="Replay payload scope" className="list-disc pl-5 text-[11px] text-foreground">
                    {replayPrompt.scopeItems.map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                  <p className="text-[11px] text-muted-foreground">
                    Expires in {replayPrompt.expiresSeconds}s — declining or timing out sends zero bytes to {replayPrompt.toLabel}. Every replay requires explicit confirmation (no remember option).
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    disabled={respondingReplayId === replayPrompt.requestId}
                    onClick={() => {
                      void handleRespondFallbackReplay(replayPrompt.requestId, true);
                    }}
                    className="h-7 rounded-[var(--radius)] border border-emerald-600/50 bg-emerald-600 px-2.5 text-[12px] font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
                  >
                    Confirm replay
                  </button>
                  <button
                    type="button"
                    disabled={respondingReplayId === replayPrompt.requestId}
                    onClick={() => {
                      void handleRespondFallbackReplay(replayPrompt.requestId, false);
                    }}
                    className="h-7 rounded-[var(--radius)] border border-destructive/50 bg-background px-2.5 text-[12px] text-destructive hover:bg-destructive/10 disabled:opacity-50"
                  >
                    Do not replay
                  </button>
                </div>
              </div>
            </section>
          ) : null}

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
              if (composer.canSubmit) void send();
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
                if (composer.canSubmit) void send();
              }}
              placeholder={composer.placeholder}
              className="min-w-0 flex-1 resize-none bg-transparent text-[13px] text-foreground placeholder:text-muted-foreground focus-visible:outline-none"
            />
            {composer.mode === 'stop' ? (
              <button
                type="button"
                data-composer-action="stop"
                disabled={!composer.canStop}
                title={composer.stopping ? 'Stopping current turn' : 'Stop current turn'}
                onClick={() => { void interrupt(); }}
                className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[var(--radius)] border border-destructive/60 bg-destructive px-3 text-[12px] font-medium text-destructive-foreground hover:bg-destructive/90 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Square aria-hidden="true" className="h-3 w-3 fill-current" />
                {composer.stopping ? 'Stopping…' : 'Stop'}
              </button>
            ) : (
              <button
                type="submit"
                data-composer-action="send"
                disabled={!composer.canSubmit}
                className="h-8 shrink-0 rounded-[var(--radius)] border border-border px-3 text-[12px] font-medium text-foreground hover:bg-accent disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                Send
              </button>
            )}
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
      <SettingsDrawer
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        advertisedModelsByHarness={advertisedModelsByHarness}
        onSettingsUpdated={(updatedView) => {
          setEffectiveSettings(updatedView.effective);
          setHideThirdPartyAgyModels(updatedView.effective.hideThirdPartyAgyModels);
          void refresh();
        }}
      />
    </section>
  );
}
