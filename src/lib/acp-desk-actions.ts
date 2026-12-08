// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

/**
 * Headless ACP desk action helpers: composer state derivation, draft-first
 * prompt submission, and history resume IPC requests.
 */

import { invoke } from '@tauri-apps/api/core';
import { bootstrapDesktopSession, desktopSessionToken } from './desktop-api-transport';
import { HISTORY_RESUME_NOTE, type AgentThread } from './acp-desk-types';
import { describeAcpRefusal } from './acp-desk-options';
import { HARNESS_INTEGRATIONS, getHarnessIntegration } from '../integrations/index';

export interface DeskReply {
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

export interface HarnessCard {
  kind: string;
  label: string;
  installed: boolean;
  version: string;
  signedIn: boolean | null;
  authHint: string;
}

export interface ModelState {
  current?: string;
  options?: Array<{ id?: string; label?: string }>;
}

export const DEFAULT_HARNESS = 'cursor-agent';

export const FALLBACK_HARNESSES: readonly HarnessCard[] = [
  { kind: 'cursor-agent', label: HARNESS_INTEGRATIONS['cursor-agent'].label, installed: false, version: '', signedIn: null, authHint: '' },
  { kind: 'grok-build', label: HARNESS_INTEGRATIONS['grok-build'].label, installed: false, version: '', signedIn: null, authHint: '' },
  { kind: 'agy', label: HARNESS_INTEGRATIONS.agy.label, installed: false, version: '', signedIn: null, authHint: '' },
  { kind: 'claude-code', label: HARNESS_INTEGRATIONS['claude-code'].label, installed: false, version: '', signedIn: null, authHint: '' },
];

export function replyOf(value: unknown): DeskReply {
  return value && typeof value === 'object' ? value as DeskReply : {};
}

export function draftComposerPlaceholder(harness: string): string {
  return getHarnessIntegration(harness)?.placeholder ?? 'Message the agent…';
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
