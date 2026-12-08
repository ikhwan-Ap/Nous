// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

import React from 'react';
import { ShieldCheck, ShieldX } from 'lucide-react';
import { AgentMarkdown } from '@/components/workspace/AgentMarkdown';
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
  type AgentPermission,
  type AgentThread,
  type AgentTool,
  type GitChangedFile,
  type RecordedActivity,
} from '@/lib/acp-desk';
import { describeLogAnchor, isNearBottom } from '@/lib/work-canvas';

export const PERMISSION_TIMEOUT_LABEL = 'Permission timed out (60s) — cancelled';

export function formatSettledPermissionLabel(item: AgentPermission): string {
  const decision = item.decision.trim().toLowerCase();
  const reason = item.reasonCode?.trim().toLowerCase() ?? '';
  if (
    reason === 'permission_timeout'
    || decision === 'cancelled'
    || decision === 'canceled'
  ) {
    return PERMISSION_TIMEOUT_LABEL;
  }
  return item.decision;
}

export interface TimelineTurn {
  readonly key: string;
  readonly turnIndex?: number;
  readonly users: AgentMessage[];
  readonly thoughts: AgentMessage[];
  readonly tools: AgentTool[];
  readonly agents: AgentMessage[];
}

/**
 * Partition thread messages and tools into ordered turns so multi-turn threads
 * keep Turn N tools directly under Turn N (even if `session/load` replays
 * earlier turns out of order). Untagged legacy messages/tools stay compatible
 * with single-turn canonical ordering.
 */
export function buildTimelineTurns(
  messages: readonly AgentMessage[],
  tools: readonly AgentTool[],
): TimelineTurn[] {
  const turns: TimelineTurn[] = [];
  const byTurnIndex = new Map<number, TimelineTurn>();
  let untaggedSeq = 0;

  const getOrCreateTagged = (turnIndex: number): TimelineTurn => {
    const existing = byTurnIndex.get(turnIndex);
    if (existing) return existing;
    const created: TimelineTurn = {
      key: `turn-${turnIndex}`,
      turnIndex,
      users: [],
      thoughts: [],
      tools: [],
      agents: [],
    };
    byTurnIndex.set(turnIndex, created);
    turns.push(created);
    return created;
  };

  const createUntagged = (): TimelineTurn => {
    const created: TimelineTurn = {
      key: `untagged-${untaggedSeq++}`,
      users: [],
      thoughts: [],
      tools: [],
      agents: [],
    };
    turns.push(created);
    return created;
  };

  for (const message of messages) {
    const hasTag = typeof message.turnIndex === 'number'
      && Number.isInteger(message.turnIndex)
      && message.turnIndex > 0;
    let bucket: TimelineTurn;
    if (hasTag) {
      bucket = getOrCreateTagged(message.turnIndex!);
    } else {
      const current = turns[turns.length - 1];
      if (!current || message.role === 'user' || current.turnIndex !== undefined) {
        bucket = createUntagged();
      } else {
        bucket = current;
      }
    }
    if (message.role === 'user') bucket.users.push(message);
    else if (message.role === 'thought') bucket.thoughts.push(message);
    else bucket.agents.push(message);
  }

  for (const tool of tools) {
    const hasTag = typeof tool.turnIndex === 'number'
      && Number.isInteger(tool.turnIndex)
      && tool.turnIndex > 0;
    if (hasTag) {
      getOrCreateTagged(tool.turnIndex!).tools.push(tool);
    } else {
      const target = turns[turns.length - 1] ?? createUntagged();
      target.tools.push(tool);
    }
  }

  // When every bucket carries an explicit `turnIndex`, sort ascending so
  // replayed earlier turns always render above newer turns (dogfood #4).
  if (turns.length > 1 && turns.every((turn) => turn.turnIndex !== undefined)) {
    turns.sort((a, b) => (a.turnIndex ?? 0) - (b.turnIndex ?? 0));
  }

  return turns;
}

export interface AgentTimelineProps {
  readonly thread: AgentThread;
  readonly evidence?: readonly RecordedActivity[];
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
      className="space-y-1 text-[13px] leading-relaxed text-foreground"
    >
      <span className="block text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
        Agent
      </span>
      <AgentMarkdown text={message.text} />
    </div>
  );
}

/**
 * Auto-scroll-pinned Channel-1 live timeline for one ACP thread.
 *
 * Per-turn order: User prompt -> Thinking card -> Grouped Reads / Tool Cards ->
 * (Plan / Resolved Permissions on latest turn) -> Markdown Assistant Message.
 */
export function AgentTimeline({ thread, onOpenDiff }: AgentTimelineProps) {
  const scrollRef = React.useRef<HTMLDivElement | null>(null);
  const pinnedRef = React.useRef(true);
  const lastExecutionRef = React.useRef<string | null>(null);
  const lastFingerprintRef = React.useRef('');

  const activityFingerprint = [
    thread.messages.length,
    thread.messages.reduce((sum, msg) => sum + msg.text.length, 0),
    thread.tools
      .map((tool) => `${tool.id}:${tool.status}:${tool.turnIndex ?? ''}:${tool.diff?.length ?? 0}:${tool.sha ?? ''}`)
      .join('|'),
    thread.plan.map((step) => `${step.title}:${step.status}`).join('|'),
    thread.permissions.map((perm) => `${perm.decision}:${perm.reasonCode ?? ''}:${perm.title}`).join('|'),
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

  const turns = buildTimelineTurns(thread.messages, thread.tools);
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

  const renderPlanAndPermissions = () => (
    <>
      {thread.plan.length > 0 ? <AgentPlanCard entries={thread.plan} /> : null}

      {settledPermissions.length > 0 ? (
        <ul aria-label="Permissions" className="space-y-1">
          {settledPermissions.map((item, index) => {
            const allowed = item.decision === 'allowed';
            const decisionLabel = formatSettledPermissionLabel(item);
            const isTimeout = decisionLabel === PERMISSION_TIMEOUT_LABEL;
            return (
              <li
                key={`${item.title}-${index}`}
                data-permission-decision={item.decision}
                data-permission-timeout={isTimeout ? 'true' : undefined}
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
                    : isTimeout
                      ? 'text-[11px] font-medium text-amber-700 dark:text-amber-300'
                      : 'font-mono text-[10px] uppercase text-amber-700 dark:text-amber-300'}
                >
                  {decisionLabel}
                </span>
                <span className="min-w-0 flex-1 truncate text-foreground">{item.title}</span>
              </li>
            );
          })}
        </ul>
      ) : null}
    </>
  );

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

      {turns.map((turn, turnIdx) => {
        const isLastTurn = turnIdx === turns.length - 1;
        const toolGroups = groupTimelineTools(turn.tools);
        return (
          <div
            key={turn.key}
            data-timeline-turn={turn.turnIndex ?? turnIdx + 1}
            className="space-y-3"
          >
            {turn.users.map((message, idx) =>
              renderMessageRow(message, `${turn.key}-user-${message.messageId ?? idx}`),
            )}

            {turn.thoughts.map((thought, idx) => {
              const isLastThought = isLastTurn && idx === turn.thoughts.length - 1;
              return renderMessageRow(
                thought,
                `${turn.key}-thought-${thought.messageId ?? idx}`,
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

            {isLastTurn ? renderPlanAndPermissions() : null}

            {turn.agents.map((message, idx) =>
              renderMessageRow(message, `${turn.key}-agent-${message.messageId ?? idx}`),
            )}
          </div>
        );
      })}

      {turns.length === 0 ? renderPlanAndPermissions() : null}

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
    </div>
  );
}
