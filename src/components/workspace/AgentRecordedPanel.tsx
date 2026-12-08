// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

import React from 'react';
import { ChevronDown, ChevronRight, Database, GitCommitHorizontal, Shield } from 'lucide-react';
import type { AgentThread, RecordedActivity, ThreadRecordedFactCategory } from '@/lib/acp-desk';
import {
  describeContinuedFromBadge,
  formatContinueFromLabel,
  formatCredentialSourceLabel,
  harnessDisplayLabel,
} from '@/lib/settings-logic';

export interface ContextCapsuleChipDescriptor {
  readonly label: string;
  readonly title: string;
  readonly carried: boolean;
  readonly statusAttr: 'carried' | 'attached' | 'none';
}

/**
 * Plain-language description of whether prior/task context was carried into
 * this thread, driven strictly by host-emitted `handoffContext` and K5 status.
 * Keeps `k5CapsuleId` available in `title` (tooltip) without leaking jargon
 * into the visible chip label.
 */
export function describeContextCapsuleChip(
  thread: Pick<AgentThread, 'k5Attached' | 'k5CapsuleId' | 'handoffContext'>,
): ContextCapsuleChipDescriptor {
  const k5Attached = thread.k5Attached === true && Boolean(thread.k5CapsuleId);
  const capsuleId = thread.k5CapsuleId ?? null;
  const handoff = thread.handoffContext ?? null;

  if (handoff) {
    const parts: string[] = [];
    if (handoff.includesTask) parts.push('task');
    if (handoff.turnCount > 0) {
      parts.push(`${handoff.turnCount} ${handoff.turnCount === 1 ? 'turn' : 'turns'}`);
    }
    if (handoff.activeDecisionCount > 0 && handoff.supersededDecisionCount > 0) {
      parts.push(
        `${handoff.activeDecisionCount} ${handoff.activeDecisionCount === 1 ? 'decision' : 'decisions'}, ${handoff.supersededDecisionCount} stale`,
      );
    } else if (handoff.activeDecisionCount > 0) {
      parts.push(
        `${handoff.activeDecisionCount} ${handoff.activeDecisionCount === 1 ? 'decision' : 'decisions'}`,
      );
    } else if (handoff.supersededDecisionCount > 0) {
      parts.push(
        `${handoff.supersededDecisionCount} stale ${handoff.supersededDecisionCount === 1 ? 'decision' : 'decisions'}`,
      );
    }
    if (handoff.includesOpenItems) parts.push('open items');
    if (handoff.touchedPathCount > 0) {
      parts.push(`${handoff.touchedPathCount} ${handoff.touchedPathCount === 1 ? 'file' : 'files'}`);
    }

    const fromLabel = handoff.fromHarness ? harnessDisplayLabel(handoff.fromHarness) : '';
    if (parts.length > 0) {
      const label = fromLabel
        ? `Context carried from ${fromLabel} (${parts.join(', ')})`
        : `Context carried (${parts.join(', ')})`;
      const baseTitle = fromLabel
        ? `Context carried from ${fromLabel}`
        : 'Context carried from prior thread';
      return {
        label,
        title: capsuleId ? `${baseTitle} · Capsule: ${capsuleId}` : baseTitle,
        carried: true,
        statusAttr: 'carried',
      };
    }

    if (k5Attached && capsuleId) {
      return {
        label: 'Task context attached (no prior turns carried)',
        title: `Task context capsule: ${capsuleId}`,
        carried: true,
        statusAttr: 'attached',
      };
    }

    return {
      label: 'No prior context carried',
      title: fromLabel
        ? `Continued from ${fromLabel}; no prior turns, decisions, or files recorded`
        : 'No prior context carried',
      carried: false,
      statusAttr: 'none',
    };
  }

  if (k5Attached && capsuleId) {
    return {
      label: 'Task context attached',
      title: `Task context capsule: ${capsuleId}`,
      carried: true,
      statusAttr: 'attached',
    };
  }

  return {
    label: 'No prior context carried',
    title: 'No prior context carried',
    carried: false,
    statusAttr: 'none',
  };
}

export const TWO_CHANNEL_EXPLAINER =
  'Live messages, thinking & diffs stay in this local window; Nous persists bounded SHAs, paths & digests for resumable proof.' as const;

const CATEGORY_CLASS: Readonly<Record<ThreadRecordedFactCategory, string>> = Object.freeze({
  read: 'border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300',
  write: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  command: 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300',
  plan: 'border-violet-500/40 bg-violet-500/10 text-violet-700 dark:text-violet-300',
  permission: 'border-orange-500/40 bg-orange-500/10 text-orange-700 dark:text-orange-300',
  fallback: 'border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300',
  session: 'border-primary/40 bg-primary/10 text-primary',
  other: 'border-border bg-muted text-muted-foreground',
});

/**
 * True once Turn 1 has completed or Turn 2+ has started, so the recorded-facts
 * drawer collapses by default to keep the live timeline uncluttered.
 */
export function shouldCollapseRecordedPanel(
  thread: Pick<AgentThread, 'messages' | 'status'>,
): boolean {
  let userCount = 0;
  let agentCount = 0;
  let maxTurn = 0;
  for (const msg of thread.messages) {
    if (msg.role === 'user') userCount += 1;
    else if (msg.role === 'agent' && msg.text.trim().length > 0) agentCount += 1;
    if (typeof msg.turnIndex === 'number' && msg.turnIndex > maxTurn) {
      maxTurn = msg.turnIndex;
    }
  }
  if (userCount >= 2 || maxTurn >= 2) return true;
  if (userCount >= 1 && agentCount >= 1 && thread.status !== 'running') return true;
  return false;
}

export interface AgentRecordedPanelProps {
  readonly thread: AgentThread;
  readonly evidence: readonly RecordedActivity[];
  readonly priorHarness?: string | null;
  readonly defaultExpanded?: boolean;
}

/**
 * Upgraded Channel-2 "Recorded in Nous" panel for the selected ACP thread.
 *
 * Renders only real metadata from `AcpRuntime` events, `acp_list_resumable`,
 * and `/api/lifecycle/recent-work`. Never fabricates absent `activeSource`,
 * `headSha`, `path`, or digest values, and renders all text strictly via safe
 * React text nodes.
 */
export function AgentRecordedPanel({
  thread,
  evidence,
  priorHarness = null,
  defaultExpanded,
}: AgentRecordedPanelProps) {
  const autoCollapsed = shouldCollapseRecordedPanel(thread);
  const initialExpanded = defaultExpanded ?? !autoCollapsed;
  const [expanded, setExpanded] = React.useState(initialExpanded);
  const manualOverrideRef = React.useRef<{ executionId: string; expanded: boolean } | null>(null);
  const lastExecutionRef = React.useRef(thread.executionId);
  const bodyId = React.useId();

  React.useEffect(() => {
    if (lastExecutionRef.current !== thread.executionId) {
      lastExecutionRef.current = thread.executionId;
      manualOverrideRef.current = null;
      setExpanded(defaultExpanded ?? !autoCollapsed);
      return;
    }
    if (defaultExpanded !== undefined) return;
    if (manualOverrideRef.current?.executionId === thread.executionId) return;
    if (autoCollapsed) {
      setExpanded(false);
    }
  }, [thread.executionId, autoCollapsed, defaultExpanded]);

  const capsuleChip = describeContextCapsuleChip(thread);
  const activeHeadSha = thread.gitSnapshot?.headSha ?? thread.headSha ?? null;
  const activeBaseSha = thread.gitSnapshot?.baseSha ?? thread.baseSha ?? null;
  const liveFacts = thread.recordedFacts ?? [];
  const totalCount = liveFacts.length + evidence.length;
  const resolvedPriorHarness = thread.handoffContext?.fromHarness ?? priorHarness;

  return (
    <section
      aria-label="Recorded in Nous"
      data-recorded-panel="true"
      className="flex-none border-t border-border bg-card/60 px-4 py-2 text-[12px]"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={bodyId}
            onClick={() => {
              setExpanded((prev) => {
                const next = !prev;
                manualOverrideRef.current = { executionId: thread.executionId, expanded: next };
                return next;
              });
            }}
            className="inline-flex items-center gap-1 font-medium text-foreground hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {expanded ? (
              <ChevronDown aria-hidden="true" className="h-3.5 w-3.5 text-muted-foreground" />
            ) : (
              <ChevronRight aria-hidden="true" className="h-3.5 w-3.5 text-muted-foreground" />
            )}
            <Database aria-hidden="true" className="h-3.5 w-3.5 text-primary" />
            <h2 className="text-[11px] font-semibold uppercase tracking-wide text-foreground">
              Recorded in Nous
            </h2>
            <span className="rounded-full border border-border bg-background px-1.5 py-px font-mono text-[10px] text-muted-foreground">
              {totalCount}
            </span>
          </button>

          <span
            data-k5-status={capsuleChip.statusAttr}
            className={
              capsuleChip.carried
                ? 'rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-px font-mono text-[10px] text-emerald-700 dark:text-emerald-300'
                : 'rounded-full border border-border bg-background px-2 py-px font-mono text-[10px] text-muted-foreground'
            }
            title={capsuleChip.title}
          >
            {capsuleChip.label}
          </span>

          {thread.activeSource ? (
            <span
              data-recorded-active-source={thread.activeSource}
              title={formatCredentialSourceLabel(thread.activeSource)}
              className="inline-flex items-center gap-1 rounded-full border border-border bg-background px-2 py-px font-mono text-[10px] text-foreground"
            >
              <Shield aria-hidden="true" className="h-2.5 w-2.5 text-muted-foreground" />
              {formatCredentialSourceLabel(thread.activeSource)}
            </span>
          ) : null}

          {activeHeadSha ? (
            <span
              data-recorded-sha={activeHeadSha}
              title={activeHeadSha}
              className="inline-flex items-center gap-1 rounded-full border border-border bg-background px-2 py-px font-mono text-[10px] text-muted-foreground"
            >
              <GitCommitHorizontal aria-hidden="true" className="h-3 w-3" />
              {activeBaseSha && activeBaseSha !== activeHeadSha
                ? `${activeBaseSha.slice(0, 7)}→${activeHeadSha.slice(0, 7)}`
                : activeHeadSha.slice(0, 7)}
            </span>
          ) : null}

          {thread.priorExecutionId ? (
            <span
              data-continued-from={thread.priorExecutionId}
              title={thread.priorExecutionId}
              className="rounded-full border border-primary/40 bg-primary/10 px-2 py-px font-mono text-[10px] text-primary"
            >
              {describeContinuedFromBadge(resolvedPriorHarness)}
            </span>
          ) : null}
        </div>
      </div>

      <div
        id={bodyId}
        className={expanded ? 'mt-2 space-y-2' : 'hidden'}
      >
        <p className="text-[11px] text-muted-foreground">{TWO_CHANNEL_EXPLAINER}</p>

        {totalCount === 0 ? (
          <p className="text-[11px] text-muted-foreground">
            No bounded facts recorded for this thread yet.
          </p>
        ) : (
          <ul aria-label="Recorded facts" className="max-h-32 space-y-1 overflow-y-auto pr-1 scrollbar-thin">
            {liveFacts.map((fact) => (
              <li
                key={fact.id}
                data-recorded-category={fact.category}
                className="flex flex-wrap items-center gap-1.5 rounded border border-border/80 bg-background/80 px-2 py-1 text-[11px]"
              >
                <span
                  className={`rounded-full border px-1.5 py-px font-mono text-[9px] uppercase ${CATEGORY_CLASS[fact.category]}`}
                >
                  {fact.category}
                </span>
                <span className="min-w-0 flex-1 truncate text-foreground">{fact.label}</span>
                {fact.path ? (
                  <span className="max-w-[14rem] truncate rounded border border-border bg-card px-1.5 py-px font-mono text-[10px] text-muted-foreground">
                    {fact.path}
                  </span>
                ) : null}
                {fact.headSha ? (
                  <span
                    title={fact.headSha}
                    className="rounded border border-border bg-muted px-1.5 py-px font-mono text-[10px] text-muted-foreground"
                  >
                    {fact.headSha.slice(0, 7)}
                  </span>
                ) : null}
                {fact.digest ? (
                  <span
                    title={fact.digest}
                    className="rounded border border-border bg-muted px-1.5 py-px font-mono text-[10px] text-muted-foreground"
                  >
                    sha256:{fact.digest.slice(0, 10)}
                  </span>
                ) : null}
                {fact.activeSource ? (
                  <span
                    data-active-source={fact.activeSource}
                    className="rounded border border-border px-1.5 py-px font-mono text-[10px] text-muted-foreground"
                  >
                    {formatCredentialSourceLabel(fact.activeSource)}
                  </span>
                ) : null}
                {fact.status ? (
                  <span className="font-mono text-[10px] uppercase text-muted-foreground">
                    {fact.status}
                  </span>
                ) : null}
              </li>
            ))}

            {evidence.map((entry) => (
              <li
                key={entry.id}
                data-recorded-entry={entry.id}
                className="flex flex-wrap items-center gap-1.5 rounded border border-border/80 bg-background/80 px-2 py-1 text-[11px]"
              >
                <span className="rounded-full border border-border bg-muted px-1.5 py-px font-mono text-[9px] uppercase text-muted-foreground">
                  ledger
                </span>
                <span className="min-w-0 flex-1 truncate text-foreground">
                  {formatContinueFromLabel(entry.label, resolvedPriorHarness)}
                </span>
                {entry.status ? (
                  <span className="font-mono text-[10px] uppercase text-muted-foreground">
                    {entry.status}
                  </span>
                ) : null}
                {entry.outcome ? (
                  <span className="font-mono text-[10px] text-muted-foreground">
                    · {entry.outcome}
                  </span>
                ) : null}
                {entry.time ? (
                  <span className="font-mono text-[10px] text-muted-foreground">
                    {entry.time}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
