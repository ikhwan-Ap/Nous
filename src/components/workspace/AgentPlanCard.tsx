// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

import React from 'react';
import {
  Check,
  CheckCircle2,
  Circle,
  Copy,
  ListChecks,
  Loader2,
  XCircle,
} from 'lucide-react';
import type { AgentPlanStep } from '@/lib/acp-desk';

const COLLAPSE_THRESHOLD = 8;

function normalizePlanStepStatus(status: string): 'completed' | 'in_progress' | 'failed' | 'pending' {
  const lower = status.trim().toLowerCase();
  if (lower === 'completed' || lower === 'done') return 'completed';
  if (lower === 'in_progress' || lower === 'inprogress' || lower === 'running' || lower === 'active') {
    return 'in_progress';
  }
  if (lower === 'failed' || lower === 'cancelled' || lower === 'canceled') return 'failed';
  return 'pending';
}

/** Format a proposed plan checklist as GitHub-flavored Markdown. */
export function formatPlanAsMarkdown(entries: readonly AgentPlanStep[]): string {
  return entries
    .map((entry) => {
      const state = normalizePlanStepStatus(entry.status);
      if (state === 'completed') return `- [x] ${entry.title}`;
      if (state === 'in_progress') return `- [ ] ${entry.title} *(in progress)*`;
      if (state === 'failed') return `- [ ] ${entry.title} *(stopped)*`;
      return `- [ ] ${entry.title}`;
    })
    .join('\n');
}

export interface AgentPlanCardProps {
  readonly entries: readonly AgentPlanStep[];
}

/**
 * Proposed Plan checklist card with progress bar, per-step status badges,
 * auto-collapse when > 8 steps, and one-click Markdown copy.
 */
export function AgentPlanCard({ entries }: AgentPlanCardProps) {
  const [userExpanded, setUserExpanded] = React.useState<boolean | null>(null);
  const [copied, setCopied] = React.useState(false);
  const listId = React.useId();

  if (entries.length === 0) return null;

  const total = entries.length;
  const completed = entries.filter(
    (entry) => normalizePlanStepStatus(entry.status) === 'completed',
  ).length;
  const percent = Math.round((completed / total) * 100);
  const collapsible = total > COLLAPSE_THRESHOLD;
  const expanded = userExpanded !== null ? userExpanded : !collapsible;
  const visibleEntries = collapsible && !expanded
    ? entries.slice(0, COLLAPSE_THRESHOLD)
    : entries;

  const copyMarkdown = () => {
    const md = formatPlanAsMarkdown(entries);
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(md).then(() => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1800);
      }).catch(() => undefined);
    }
  };

  return (
    <section
      aria-label="Proposed Plan"
      className="rounded-[var(--radius)] border border-border bg-card px-3 py-2.5 text-[12px]"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ListChecks aria-hidden="true" className="h-3.5 w-3.5 text-primary" />
          <span className="font-medium text-foreground">Proposed Plan</span>
          <span className="rounded-full border border-border bg-background px-2 py-px font-mono text-[10px] text-muted-foreground">
            {completed}/{total}
          </span>
        </div>
        <button
          type="button"
          onClick={copyMarkdown}
          className="inline-flex h-6 items-center gap-1 rounded-[var(--radius)] border border-border px-2 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {copied ? (
            <>
              <Check aria-hidden="true" className="h-3 w-3 text-emerald-500" />
              Copied
            </>
          ) : (
            <>
              <Copy aria-hidden="true" className="h-3 w-3" />
              Copy plan as Markdown
            </>
          )}
        </button>
      </div>
      <div
        role="progressbar"
        aria-label="Plan progress"
        aria-valuenow={completed}
        aria-valuemin={0}
        aria-valuemax={total}
        className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-muted"
      >
        <div
          className="h-full rounded-full bg-primary transition-all"
          style={{ width: `${percent}%` }}
        />
      </div>
      <ol id={listId} aria-label="Plan" className="mt-2 space-y-1.5">
        {visibleEntries.map((step, index) => {
          const state = normalizePlanStepStatus(step.status);
          return (
            <li key={`${step.title}-${index}`} className="flex items-start gap-2 text-[12px]">
              {state === 'completed' ? (
                <CheckCircle2 aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-500" />
              ) : state === 'in_progress' ? (
                <Loader2 aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-sky-500" />
              ) : state === 'failed' ? (
                <XCircle aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0 text-destructive" />
              ) : (
                <Circle aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground/60" />
              )}
              <span className={state === 'completed' ? 'min-w-0 flex-1 text-muted-foreground line-through' : 'min-w-0 flex-1 text-foreground'}>
                {step.title}
              </span>
              <span className="shrink-0 rounded border border-border px-1.5 py-px text-[10px] uppercase tracking-wide text-muted-foreground">
                {step.status}
              </span>
            </li>
          );
        })}
      </ol>
      {collapsible ? (
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={listId}
          onClick={() => setUserExpanded(!expanded)}
          className="mt-2 text-[11px] font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {expanded ? 'Show fewer steps' : `Show all ${total} steps (+${total - COLLAPSE_THRESHOLD} more)`}
        </button>
      ) : null}
    </section>
  );
}
