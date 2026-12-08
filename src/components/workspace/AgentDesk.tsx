// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

import React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { SettingsDrawer } from '@/components/settings/SettingsDrawer';
import {
  AgentConfigOptionsPicker,
  type AgentConfigOptionsPickerProps,
} from '@/components/workspace/AgentConfigOptionsPicker';
import { AgentDeskHeader } from '@/components/workspace/AgentDeskHeader';
import { AgentDiffDrawer } from '@/components/workspace/AgentDiffDrawer';
import {
  AgentFallbackNoticeBanner,
  AgentFallbackReplayBar,
} from '@/components/workspace/AgentFallbackReplayBar';
import {
  AgentPermissionBar,
  respondPermissionViaHost,
} from '@/components/workspace/AgentPermissionBar';
import { AgentPromptComposer } from '@/components/workspace/AgentPromptComposer';
import { AgentRecordedPanel } from '@/components/workspace/AgentRecordedPanel';
import { AgentThreadSidebar, visibleThreadTitle } from '@/components/workspace/AgentThreadSidebar';
import { AgentThreadToolbar } from '@/components/workspace/AgentThreadToolbar';
import { AgentTimeline } from '@/components/workspace/AgentTimeline';
import { bootstrapDesktopSession, desktopSessionToken } from '@/lib/desktop-api-transport';
import {
  applyAcpUpdate,
  applyContextStatus,
  applyGitSnapshot,
  applyPendingPermissionsSnapshot,
  describeAcpRefusal,
  describeHarnessLoginHint,
  dismissFallbackNotice,
  ensureOpenedThread,
  filterCompactTopBarHarnesses,
  isThirdPartyAgyModelOption,
  mergeResumableThreads,
  parseContextUsage,
  parseGitSnapshot,
  recordedForExecution,
  removePendingPermission,
  replaceThreads,
  resolveLegacyModelDisplayValue,
  restoreDraftIfEmpty,
  shouldShowHarnessLoginHint,
  type AgentThread,
  type CompactTopBarSettingsInput,
  type GitFileDiff,
  type RecentWorkEntry,
} from '@/lib/acp-desk';
import {
  DEFAULT_HARNESS,
  FALLBACK_HARNESSES,
  NO_THREAD_COMPOSER_PLACEHOLDER,
  describeAgentComposer,
  draftComposerPlaceholder,
  replyOf,
  requestHistoryResume,
  shouldShowResumeAction,
  submitAgentPrompt,
  type AgentComposerState,
  type HarnessCard,
  type HistoryResumeOutcome,
  type ModelState,
  type SubmitPromptOutcome,
} from '@/lib/acp-desk-actions';
import type { AcpHarnessKind } from '@/lib/acp-types';
import {
  continueThreadViaHost,
  describeFallbackReplayPrompt,
  harnessDisplayLabel,
  listContinueTargets,
  parseResumableThreads,
  parseWorkspaceCwdDto,
  respondFallbackReplayViaHost,
  resumeThreadViaHost,
} from '@/lib/settings-logic';
import type {
  ContextStatusDto,
  ResumableThreadRow,
  WorkspaceCwdDto,
} from '@/lib/settings-types';
import { ClaudeLoginNotice } from '@/integrations/claude/ClaudeLoginNotice';

export {
  AgentConfigOptionsPicker,
  ClaudeLoginNotice,
  NO_THREAD_COMPOSER_PLACEHOLDER,
  describeAgentComposer,
  draftComposerPlaceholder,
  requestHistoryResume,
  shouldShowResumeAction,
  submitAgentPrompt,
  type AgentComposerState,
  type AgentConfigOptionsPickerProps,
  type HistoryResumeOutcome,
  type SubmitPromptOutcome,
};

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
  const [recordingSha, setRecordingSha] = React.useState(false);
  const [shaRecorded, setShaRecorded] = React.useState(false);
  const [settingsOpen, setSettingsOpen] = React.useState(false);
  const [resumableRows, setResumableRows] = React.useState<ResumableThreadRow[]>([]);
  const [respondingReplayId, setRespondingReplayId] = React.useState<string | null>(null);
  const [continuingHarness, setContinuingHarness] = React.useState<string | null>(null);
  const [workspaceCwd, setWorkspaceCwd] = React.useState<WorkspaceCwdDto | null>(null);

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
      try {
        const rawCwd = await invoke('acp_get_workspace_cwd');
        const parsedCwd = parseWorkspaceCwdDto(rawCwd);
        if (parsedCwd) setWorkspaceCwd(parsedCwd);
      } catch {
        // Optional in preview environments without Tauri workspace IPC.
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
  const priorHarnessByExecutionId = React.useMemo(() => {
    const map: Record<string, string> = {};
    for (const item of visibleThreads) {
      if (item.harness) map[item.executionId] = item.harness;
    }
    return map;
  }, [visibleThreads]);
  const selectedPriorHarness = selected?.priorExecutionId
    ? (selected.handoffContext?.fromHarness ?? priorHarnessByExecutionId[selected.priorExecutionId] ?? null)
    : null;
  const desktopRuntime = isTauri();
  const handleWorkspaceCwdChanged = React.useCallback((next: WorkspaceCwdDto) => {
    setWorkspaceCwd(next);
    setNotice(null);
    setRefusalReason(null);
    if (next.source !== 'env') {
      setDiffDrawerOpen(false);
      setSelectedId(null);
    }
    void refresh();
  }, [refresh]);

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

  const handleSelectLegacyModel = (next: string) => {
    void invoke('acp_model', { model: next }).then((value) => {
      const reply = replyOf(value);
      if (reply.ok === false) {
        setNotice(describeAcpRefusal(reply.reason ?? 'model_rejected', activeHarness));
      } else {
        setModel(next);
        setExplicitLegacyModelPick(next);
      }
    });
  };

  return (
    <section aria-label="Agent desk" className="flex min-h-0 flex-1 flex-col bg-background">
      <AgentDeskHeader
        harness={harness}
        activeHarness={activeHarness}
        harnesses={harnesses}
        topBarHarnesses={topBarHarnesses}
        catalogLoaded={catalog.length > 0}
        selectedHarnessCard={selectedHarnessCard}
        threadTitle={selected ? visibleThreadTitle(selected, selectedPriorHarness) : null}
        workspaceCwd={workspaceCwd}
        isDesktop={desktopRuntime}
        controlBusy={controlBusy}
        notice={notice}
        refusalReason={refusalReason}
        showLoginHint={showLoginHint}
        loginHint={loginHint}
        copiedLoginHint={copiedLoginHint}
        onSelectHarness={(kind) => { void selectHarness(kind); }}
        onOpenSettings={() => setSettingsOpen(true)}
        onCopyLoginHint={copyLoginHint}
        onWorkspaceCwdChanged={handleWorkspaceCwdChanged}
      />
      <div className="flex min-h-0 flex-1">
        <AgentThreadSidebar
          threads={visibleThreads}
          selectedId={selectedId}
          priorHarnessByExecutionId={priorHarnessByExecutionId}
          onSelect={(id) => {
            setSelectedId(id);
          }}
          onCreate={() => { void openThread(); }}
          onOpenHistory={(executionId) => { void openHistory(executionId); }}
          onSelectResumable={(executionId) => {
            setSelectedId(executionId);
          }}
          creating={controlBusy}
        />
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <AgentThreadToolbar
            selected={selected}
            activeHarness={activeHarness}
            usageSummary={usageSummary}
            gitSnapshot={gitSnapshot}
            activeHeadSha={activeHeadSha}
            copiedSha={copiedSha}
            changedCount={changedCount}
            threadConfigOptions={threadConfigOptions}
            hideThirdPartyAgyModels={hideThirdPartyAgyModels}
            selectedExplicitPicks={selectedExplicitPicks}
            legacySelectedModel={legacySelectedModel}
            legacyVisibleModels={legacyVisibleModels}
            legacyModelIsThirdPartyAgy={legacyModelIsThirdPartyAgy}
            controlBusy={controlBusy}
            interruptingId={interruptingId}
            continueTargets={continueTargets}
            continuingHarness={continuingHarness}
            onCopyActiveSha={copyActiveSha}
            onOpenDiff={() => handleOpenDiff()}
            onSelectConfigOption={(configId, value) => {
              void handleSelectConfigOption(configId, value);
            }}
            onSelectLegacyModel={handleSelectLegacyModel}
            onInterrupt={() => { void interrupt(); }}
            onResume={(executionId, targetHarness) => { void resume(executionId, targetHarness); }}
            onContinueInHarness={(executionId, targetHarness) => {
              void continueInHarness(executionId, targetHarness);
            }}
          />

          <AgentFallbackNoticeBanner
            notice={selected?.fallbackNotice}
            onDismiss={() => {
              if (selected) {
                setThreads((current) => dismissFallbackNotice(current, selected.executionId));
              }
            }}
          />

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
            <AgentRecordedPanel
              thread={selected}
              evidence={evidence}
              priorHarness={selectedPriorHarness}
            />
          ) : null}

          <AgentFallbackReplayBar
            replayPrompt={replayPrompt}
            respondingReplayId={respondingReplayId}
            onRespond={(requestId, confirmed) => {
              void handleRespondFallbackReplay(requestId, confirmed);
            }}
          />

          {selected && !selected.historical && (selected.pendingPermissions?.length ?? 0) > 0 ? (
            <AgentPermissionBar
              pending={selected.pendingPermissions ?? []}
              respondingId={respondingPermissionId}
              onRespond={(requestId, optionId, allowInThread) => {
                void handleRespondPermission(requestId, optionId, allowInThread);
              }}
            />
          ) : null}

          <AgentPromptComposer
            draft={draft}
            composer={composer}
            composingRef={composingRef}
            onDraftChange={setDraft}
            onSubmit={() => { void send(); }}
            onInterrupt={() => { void interrupt(); }}
          />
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
        isDesktop={desktopRuntime}
        workspaceCwd={workspaceCwd}
        onWorkspaceCwdChanged={handleWorkspaceCwdChanged}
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
