// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

import React from 'react';
import { ShieldCheck, ShieldX } from 'lucide-react';
import { AgentPlanCard } from '@/components/workspace/AgentPlanCard';
import { AgentThinkingCard } from '@/components/workspace/AgentThinkingCard';
import {
  AgentReadGroupCard,
  AgentToolCard,
  groupTimelineTools,
} from '@/components/workspace/AgentToolCard';
import {
  HISTORY_RESUME_NOTE,
  type AgentMessage,
  type AgentThread,
  type GitChangedFile,
  type RecordedActivity,
} from '@/lib/acp-desk';
import { describeLogAnchor, isNearBottom } from '@/lib/work-canvas';

export interface AgentTimelineProps {
  readonly thread: AgentThread;
  readonly evidence: readonly RecordedActivity[];
  readonly onOpenDiff?: (path: string, inlineDiff?: string) => void;
}

function renderMessageRow(
  message: AgentMessage,
  key: string,
  thoughtMeta?: { active: boolean; startedAt?: number; durationMs?: number },
) {
  if (message.role === 'thought') {
    return (
      <AgentThinkingCard
        key={key}
        text={message.text}
        active={thoughtMeta?.active ?? false}
        startedAt={thoughtMeta?.startedAt}
        durationMs={thoughtMeta?.durationMs}
      />
    );
  }
  if (message.role === 'user') {
    return (
      <div
        key={key}
        data-message-role="user"
        className="rounded-[var(--radius)] border border-border bg-secondary/50 px-3 py-2 text-[13px] text-foreground"
      >
        <span className="mb-0.5 block text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
          You
        </span>
        <p className="whitespace-pre-wrap break-words leading-relaxed">{message.text}</p>
      </div>
    );
  }
  return (
    <div
      key={key}
      data-message-role="agent"
      className="text-[13px] leading-relaxed text-foreground"
    >
      <span className="mr-2 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
        Agent
      </span>
      <span className="whitespace-pre-wrap break-words">{message.text}</span>
    </div>
  );
}

/**
 * Auto-scroll-pinned Channel-1 live timeline for one ACP thread.
 *
 * Turn order: User prompt -> Thinking card -> Grouped Reads / Tool Cards /
 * Plan Card / Resolved Permissions -> Coalesced Assistant Message.
 */
export function AgentTimeline({ thread, evidence, onOpenDiff }: AgentTimelineProps) {
  const scrollRef = React.useRef<HTMLDivElement | null>(null);
  const pinnedRef = React.useRef(true);
  const lastExecutionRef = React.useRef<string | null>(null);
  const lastFingerprintRef = React.useRef('');

  const activityFingerprint = [
    thread.messages.length,
    thread.messages.reduce((sum, msg) => sum + msg.text.length, 0),
    thread.tools
      .map((tool) => `${tool.id}:${tool.status}:${tool.diff?.length ?? 0}:${tool.sha ?? ''}`)
      .join('|'),
    thread.plan.map((step) => `${step.title}:${step.status}`).join('|'),
    thread.permissions.map((perm) => `${perm.decision}:${perm.title}`).join('|'),
  ].join('#');

  React.useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const taskChanged = lastExecutionRef.current !== thread.executionId;
    const appended = activityFingerprint !== lastFingerprintRef.current;
    const anchor = describeLogAnchor({
      taskChanged,
      pinned: pinnedRef.current,
      appended,
    });
    if (anchor === 'jump-to-latest' || anchor === 'follow-latest') {
      el.scrollTop = el.scrollHeight;
      pinnedRef.current = true;
    }
    lastExecutionRef.current = thread.executionId;
    lastFingerprintRef.current = activityFingerprint;
  }, [thread.executionId, activityFingerprint]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    pinnedRef.current = isNearBottom({
      scrollTop: el.scrollTop,
      clientHeight: el.clientHeight,
      scrollHeight: el.scrollHeight,
    });
  };

  // Split messages so the latest turn renders in canonical order:
  // User prompt -> Thinking -> Grouped Reads / Tools / Plan -> Coalesced Agent Message.
  let lastUserIdx = -1;
  for (let i = thread.messages.length - 1; i >= 0; i -= 1) {
    if (thread.messages[i]?.role === 'user') {
      lastUserIdx = i;
      break;
    }
  }
  const earlierMessages = lastUserIdx > 0 ? thread.messages.slice(0, lastUserIdx) : [];
  const latestUserMessage = lastUserIdx >= 0 ? thread.messages[lastUserIdx] : null;
  const currentTurnMessages = lastUserIdx >= 0
    ? thread.messages.slice(lastUserIdx + 1)
    : thread.messages;

  const currentThoughts = currentTurnMessages.filter((msg) => msg.role === 'thought');
  const currentAgentMessages = currentTurnMessages.filter((msg) => msg.role === 'agent');

  const toolGroups = groupTimelineTools(thread.tools);
  const diffStatsByPath = new Map<string, GitChangedFile>();
  for (const file of thread.gitSnapshot?.changedFiles ?? []) {
    diffStatsByPath.set(file.path, file);
  }

  const settledPermissions = thread.permissions.filter((item) => item.decision !== 'pending');

  const toolShownEditPaths = new Set(
    thread.tools
      .filter((tool) => tool.target)
      .map((tool) => tool.target),
  );
  const extraEditedFiles = (thread.editedFiles ?? thread.files.filter((file) => file.status !== 'opened'))
    .filter((file) => !toolShownEditPaths.has(file.path));

  return (
    <div
      ref={scrollRef}
      role="log"
      aria-live="polite"
      aria-label="Agent timeline"
      onScroll={handleScroll}
      className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3"
    >
      {thread.historical ? (
        <p role="status" className="rounded-[var(--radius)] border border-border bg-card px-3 py-2 text-[12px] text-muted-foreground">
          {HISTORY_RESUME_NOTE}
        </p>
      ) : null}

      {earlierMessages.map((message, index) =>
        renderMessageRow(message, `earlier-${message.role}-${index}`),
      )}

      {latestUserMessage
        ? renderMessageRow(latestUserMessage, `turn-user-${lastUserIdx}`)
        : null}

      {currentThoughts.map((thought, index) => {
        const isLastThought = index === currentThoughts.length - 1;
        return renderMessageRow(
          thought,
          `turn-thought-${thought.messageId ?? index}`,
          {
            active: isLastThought && thread.thinkingActive === true,
            startedAt: isLastThought ? thread.thinkingStartedAt : undefined,
            durationMs: isLastThought ? (thread.thinkingMs ?? 0) : 0,
          },
        );
      })}

      {toolGroups.length > 0 ? (
        <div aria-label="Tool calls" className="space-y-2">
          {toolGroups.map((group) =>
            group.kind === 'read_group' ? (
              <AgentReadGroupCard key={group.id} tools={group.tools} />
            ) : (
              <AgentToolCard
                key={group.id}
                tool={group.tool}
                diffStat={group.tool.target ? diffStatsByPath.get(group.tool.target) : undefined}
                onOpenDiff={onOpenDiff}
              />
            ),
          )}
        </div>
      ) : null}

      {thread.plan.length > 0 ? <AgentPlanCard entries={thread.plan} /> : null}

      {settledPermissions.length > 0 ? (
        <ul aria-label="Permissions" className="space-y-1">
          {settledPermissions.map((item, index) => {
            const allowed = item.decision === 'allowed';
            return (
              <li
                key={`${item.title}-${index}`}
                data-permission-decision={item.decision}
                className="flex items-center gap-2 rounded-[var(--radius)] border border-border bg-card/50 px-2.5 py-1 text-[11px]"
              >
                {allowed ? (
                  <ShieldCheck aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                ) : (
                  <ShieldX aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-amber-500" />
                )}
                <span
                  className={allowed
                    ? 'font-mono text-[10px] uppercase text-emerald-700 dark:text-emerald-300'
                    : 'font-mono text-[10px] uppercase text-amber-700 dark:text-amber-300'}
                >
                  {item.decision}
                </span>
                <span className="min-w-0 flex-1 truncate text-foreground">{item.title}</span>
              </li>
            );
          })}
        </ul>
      ) : null}

      {currentAgentMessages.map((message, index) =>
        renderMessageRow(message, `turn-agent-${message.messageId ?? index}`),
      )}

      {extraEditedFiles.length > 0 ? (
        <div aria-label="File edits" className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] text-muted-foreground">Edited:</span>
          {extraEditedFiles.map((file) => {
            const stat = diffStatsByPath.get(file.path);
            return onOpenDiff ? (
              <button
                key={file.path}
                type="button"
                onClick={() => onOpenDiff(file.path)}
                className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-2 py-0.5 font-mono text-[11px] text-foreground hover:bg-accent"
              >
                <span>{file.path}</span>
                {stat ? (
                  <span className="flex items-center gap-1 text-[10px]">
                    <span className="text-emerald-600 dark:text-emerald-400">+{stat.additions}</span>
                    <span className="text-destructive">-{stat.deletions}</span>
                  </span>
                ) : null}
              </button>
            ) : (
              <span
                key={file.path}
                className="rounded-md border border-border bg-card px-2 py-0.5 font-mono text-[11px] text-foreground"
              >
                {file.path}
              </span>
            );
          })}
        </div>
      ) : null}

      <div className="border-t border-border/70 pt-3">
        <h2 className="text-[11px] uppercase tracking-wide text-muted-foreground">
          Recorded in Nous
        </h2>
        {evidence.length === 0 ? (
          <p className="mt-1 text-[12px] text-muted-foreground">
            Nothing recorded for this thread yet.
          </p>
        ) : (
          <ul className="mt-1 space-y-1">
            {evidence.map((entry) => (
              <li key={entry.id} className="text-[12px] text-foreground">
                {entry.label}
                {entry.status ? (
                  <span className="ml-2 text-[10px] uppercase text-muted-foreground">
                    {entry.status}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
