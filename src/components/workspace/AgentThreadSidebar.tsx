// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

import React, { type KeyboardEvent } from 'react';
import { Plus } from 'lucide-react';
import { HISTORY_RESUME_NOTE, type AgentThread } from '@/lib/acp-desk';
import {
  formatContinueFromLabel,
  formatCredentialSourceLabel,
} from '@/lib/settings-logic';

export type ThreadDotStatus =
  | 'running'
  | 'waiting'
  | 'approval'
  | 'interrupted'
  | 'done'
  | 'resumable'
  | 'history'
  | 'idle';

const RAW_EXECUTION_ID = /^desktop\.exec\./;

const DOT_CLASS: Record<ThreadDotStatus, string> = {
  running: 'bg-emerald-500',
  waiting: 'bg-amber-500',
  approval: 'bg-orange-500',
  interrupted: 'bg-rose-500',
  done: 'bg-muted-foreground/70',
  resumable: 'bg-sky-500/70 ring-1 ring-sky-500/40',
  history: 'bg-transparent ring-1 ring-muted-foreground/50',
  idle: 'bg-muted-foreground/40',
};

export function visibleThreadTitle(
  thread: Pick<AgentThread, 'title' | 'executionId' | 'historical' | 'handoffContext'>,
  priorHarness?: string | null,
): string {
  const title = thread.title.trim();
  if (!title || title === thread.executionId || RAW_EXECUTION_ID.test(title)) {
    return thread.historical ? 'Recorded work' : 'New thread';
  }
  return formatContinueFromLabel(title, thread.handoffContext?.fromHarness ?? priorHarness);
}

export function harnessPill(harness: string): string | null {
  if (harness === 'grok-build') return 'Grok';
  if (harness === 'cursor-agent') return 'Cursor';
  if (harness === 'agy') return 'Agy';
  if (harness === 'claude-code') return 'Claude';
  return null;
}

export function threadStatusDot(thread: AgentThread): ThreadDotStatus {
  if (thread.resumable && thread.historical) return 'resumable';
  if (thread.historical || thread.status === 'history') return 'history';
  if (thread.pendingFallbackReplay || thread.permissions.some((item) => item.decision === 'pending')) return 'approval';
  if (
    thread.status === 'running'
    || thread.status === 'waiting'
    || thread.status === 'interrupted'
    || thread.status === 'done'
  ) {
    return thread.status;
  }
  return 'idle';
}

export function shortExecutionId(executionId: string): string {
  const stripped = executionId.replace(RAW_EXECUTION_ID, '') || executionId;
  if (stripped.length <= 12) return stripped;
  return `${stripped.slice(0, 8)}…`;
}

function moveFocus(current: HTMLButtonElement, key: 'ArrowDown' | 'ArrowUp'): void {
  const list = current.closest('[aria-label="Threads"]');
  if (!list) return;
  const buttons = [...list.querySelectorAll<HTMLButtonElement>('button[data-execution-id]')];
  const index = buttons.indexOf(current);
  if (index < 0) return;
  const next = key === 'ArrowDown' ? buttons[index + 1] : buttons[index - 1];
  next?.focus();
}

export function AgentThreadSidebar({
  threads,
  selectedId,
  priorHarnessByExecutionId,
  onSelect,
  onCreate,
  onOpenHistory,
  onSelectResumable,
  creating = false,
}: {
  threads: readonly AgentThread[];
  selectedId: string | null;
  priorHarnessByExecutionId?: Readonly<Record<string, string>>;
  onSelect: (executionId: string) => void;
  onCreate: () => void;
  onOpenHistory: (executionId: string) => void;
  onSelectResumable?: (executionId: string) => void;
  creating?: boolean;
}) {
  const countLabel = React.useMemo(
    () => (threads.length === 1 ? '1 thread' : `${threads.length} threads`),
    [threads.length],
  );
  const selected = threads.find((thread) => thread.executionId === selectedId) ?? null;

  const onRowKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    moveFocus(event.currentTarget, event.key);
  };

  return (
    <aside className="flex min-h-0 w-60 shrink-0 flex-col border-r border-border bg-card">
      <div className="flex flex-none items-center justify-between gap-2 border-b border-border px-3 py-2">
        <p className="text-[12px] font-medium text-foreground">{countLabel}</p>
        <button
          type="button"
          onClick={onCreate}
          disabled={creating}
          className="flex h-7 items-center gap-1 rounded-[var(--radius)] border border-border px-2 text-[12px] text-foreground hover:bg-accent disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Plus aria-hidden="true" className="h-3.5 w-3.5" />
          New thread
        </button>
      </div>
      <ul aria-label="Threads" className="min-h-0 flex-1 overflow-y-auto">
        {threads.length === 0 && (
          <li className="px-3 py-3 text-[12px] text-muted-foreground">No thread yet.</li>
        )}
        {threads.map((thread) => {
          const priorHarness = thread.priorExecutionId
            ? priorHarnessByExecutionId?.[thread.priorExecutionId]
            : undefined;
          const title = visibleThreadTitle(thread, priorHarness);
          const live = !thread.historical;
          const isResumable = thread.historical === true && thread.resumable === true;
          const pill = (live || isResumable) ? harnessPill(thread.harness) : null;
          const dot = threadStatusDot(thread);
          const sha = (live || isResumable) && thread.headSha ? thread.headSha.slice(0, 7) : '';
          const selectedRow = thread.executionId === selectedId;
          const rowKind = live ? 'live' : isResumable ? 'resumable' : 'history';
          return (
            <li key={thread.executionId}>
              <button
                type="button"
                data-execution-id={thread.executionId}
                data-thread-kind={rowKind}
                title={thread.executionId}
                aria-current={selectedRow ? 'true' : undefined}
                onClick={() => {
                  if (isResumable) {
                    if (onSelectResumable) onSelectResumable(thread.executionId);
                    else onSelect(thread.executionId);
                  } else if (thread.historical) {
                    onOpenHistory(thread.executionId);
                  } else {
                    onSelect(thread.executionId);
                  }
                }}
                onKeyDown={onRowKeyDown}
                className="flex w-full flex-col items-start gap-1 px-3 py-2 text-left hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-[current=true]:bg-accent"
              >
                <span className="flex w-full min-w-0 items-center gap-2">
                  <span
                    data-status={dot}
                    aria-label={dot}
                    className={`h-1.5 w-1.5 flex-none rounded-full ${DOT_CLASS[dot]}`}
                  />
                  <span className="min-w-0 flex-1 truncate text-[12px] text-foreground">{title}</span>
                </span>
                <span className="flex w-full min-w-0 flex-wrap items-center gap-1 pl-3.5">
                  {isResumable ? (
                    <span className="rounded-full border border-sky-500/40 bg-sky-500/10 px-1.5 py-px text-[9px] font-medium uppercase tracking-wide text-sky-700 dark:text-sky-300">
                      Resumable
                    </span>
                  ) : null}
                  {pill ? (
                    <span className="rounded-full border border-border px-1.5 py-px text-[10px] uppercase tracking-wide text-muted-foreground">
                      {pill}
                    </span>
                  ) : null}
                  {sha ? (
                    <span title={thread.headSha} className="font-mono text-[10px] text-muted-foreground">
                      {sha}
                    </span>
                  ) : null}
                  {isResumable && thread.activeSource ? (
                    <span
                      data-active-source={thread.activeSource}
                      className="font-mono text-[10px] text-muted-foreground"
                    >
                      {formatCredentialSourceLabel(thread.activeSource)}
                    </span>
                  ) : null}
                  {thread.historical && !isResumable ? (
                    <span className="min-w-0 truncate text-[10px] text-muted-foreground">
                      {[thread.recordedStatus, thread.recordedOutcome].filter(Boolean).join(' · ')}
                      {thread.recordedTime ? ` ${thread.recordedTime}` : ''}
                      {` ${shortExecutionId(thread.executionId)}`}
                    </span>
                  ) : null}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {selected?.historical ? (
        <p role="status" className="flex-none border-t border-border px-3 py-2 text-[11px] leading-snug text-muted-foreground">
          {selected.resumable
            ? 'Resumable post-restart session — use Resume or Continue in another harness.'
            : HISTORY_RESUME_NOTE}
        </p>
      ) : null}
    </aside>
  );
}
