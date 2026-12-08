// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

import React from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileCode2,
  FileText,
  Loader2,
  ShieldOff,
  Square,
  Terminal,
  Wrench,
  XCircle,
} from 'lucide-react';
import {
  classifyToolCategory,
  normalizeToolStatus,
  type AgentTool,
  type AgentToolLifecycleState,
  type GitChangedFile,
} from '@/lib/acp-desk';

export interface ToolStatusPresentation {
  readonly label: string;
  readonly badgeClass: string;
}

export const TOOL_STATUS_PRESENTATION: Readonly<Record<AgentToolLifecycleState, ToolStatusPresentation>> = {
  inProgress: {
    label: 'Running',
    badgeClass: 'border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300',
  },
  completed: {
    label: 'Completed',
    badgeClass: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  },
  failed: {
    label: 'Failed',
    badgeClass: 'border-destructive/40 bg-destructive/10 text-destructive',
  },
  declined: {
    label: 'Declined',
    badgeClass: 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300',
  },
  stopped: {
    label: 'Stopped',
    badgeClass: 'border-border bg-muted text-muted-foreground',
  },
};

export type TimelineToolGroup =
  | { readonly kind: 'read_group'; readonly id: string; readonly tools: readonly AgentTool[] }
  | { readonly kind: 'single'; readonly id: string; readonly tool: AgentTool };

/** Group consecutive read/view/grep/glob/search/list calls into opened-file clusters. */
export function groupTimelineTools(tools: readonly AgentTool[]): TimelineToolGroup[] {
  const groups: TimelineToolGroup[] = [];
  let readBucket: AgentTool[] = [];

  const flushReads = () => {
    if (readBucket.length === 0) return;
    groups.push({
      kind: 'read_group',
      id: `reads-${readBucket[0]?.id ?? groups.length}`,
      tools: readBucket,
    });
    readBucket = [];
  };

  for (const tool of tools) {
    if (classifyToolCategory(tool.name, tool.category) === 'read') {
      readBucket.push(tool);
    } else {
      flushReads();
      groups.push({ kind: 'single', id: tool.id, tool });
    }
  }
  flushReads();
  return groups;
}

/** Aggregate 5-state lifecycle status across a grouped read cluster. */
export function aggregateToolGroupStatus(tools: readonly AgentTool[]): AgentToolLifecycleState {
  const states = tools.map((tool) => normalizeToolStatus(tool.status));
  if (states.includes('inProgress')) return 'inProgress';
  if (states.includes('failed')) return 'failed';
  if (states.includes('declined')) return 'declined';
  if (states.includes('stopped')) return 'stopped';
  return 'completed';
}

function ToolStatusIcon({ state }: { readonly state: AgentToolLifecycleState }) {
  switch (state) {
    case 'inProgress':
      return <Loader2 aria-hidden="true" className="h-3.5 w-3.5 shrink-0 animate-spin text-sky-500" />;
    case 'completed':
      return <CheckCircle2 aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-emerald-500" />;
    case 'failed':
      return <XCircle aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-destructive" />;
    case 'declined':
      return <ShieldOff aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-amber-500" />;
    case 'stopped':
      return <Square aria-hidden="true" className="h-3 w-3 shrink-0 text-muted-foreground" />;
  }
}

function ToolStatusBadge({ state }: { readonly state: AgentToolLifecycleState }) {
  const meta = TOOL_STATUS_PRESENTATION[state];
  return (
    <span
      data-tool-status={state}
      className={`inline-flex shrink-0 items-center rounded-full border px-1.5 py-px text-[10px] font-medium uppercase tracking-wide ${meta.badgeClass}`}
    >
      {meta.label}
    </span>
  );
}

function shortBasename(path: string): string {
  const trimmed = path.trim();
  if (!trimmed) return '';
  const parts = trimmed.split('/');
  return parts[parts.length - 1] || trimmed;
}

export interface AgentReadGroupCardProps {
  readonly tools: readonly AgentTool[];
}

/** Collapsible cluster for consecutive read/view/grep/glob/search/list tool calls. */
export function AgentReadGroupCard({ tools }: AgentReadGroupCardProps) {
  const [expanded, setExpanded] = React.useState(false);
  const contentId = React.useId();
  const groupStatus = aggregateToolGroupStatus(tools);

  const uniqueTargets: string[] = [];
  for (const tool of tools) {
    const label = tool.target || tool.title;
    if (label && !uniqueTargets.includes(label)) uniqueTargets.push(label);
  }
  const previewNames = uniqueTargets.slice(0, 3).map(shortBasename);
  const extraCount = Math.max(0, uniqueTargets.length - previewNames.length);
  const count = uniqueTargets.length > 0 ? uniqueTargets.length : tools.length;
  const heading = count === 1 ? 'Opened 1 file' : `Opened ${count} files`;
  const previewSuffix = previewNames.length > 0
    ? ` · ${previewNames.join(', ')}${extraCount > 0 ? `, +${extraCount}` : ''}`
    : '';

  return (
    <div
      data-tool-category="read"
      data-tool-status={groupStatus}
      className="rounded-[var(--radius)] border border-border bg-card/60 px-3 py-2 text-[12px]"
    >
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={contentId}
        onClick={() => setExpanded((prev) => !prev)}
        className="flex w-full items-center gap-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {expanded ? (
          <ChevronDown aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        ) : (
          <ChevronRight aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        )}
        <FileText aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate text-foreground">
          <span className="font-medium">{heading}</span>
          {previewSuffix ? (
            <span className="font-mono text-[11px] text-muted-foreground">{previewSuffix}</span>
          ) : null}
        </span>
        <ToolStatusBadge state={groupStatus} />
      </button>
      <ul
        id={contentId}
        aria-label="Files opened"
        className={expanded ? 'mt-2 space-y-1 border-t border-border/70 pt-2' : 'hidden'}
      >
        {tools.map((tool) => {
          const state = normalizeToolStatus(tool.status);
          return (
            <li
              key={tool.id}
              className="flex items-center justify-between gap-2 text-[11px]"
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <ToolStatusIcon state={state} />
                <span className="truncate font-mono text-foreground">
                  {tool.target || tool.title}
                </span>
              </span>
              <ToolStatusBadge state={state} />
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export interface AgentToolCardProps {
  readonly tool: AgentTool;
  readonly diffStat?: GitChangedFile;
  readonly onOpenDiff?: (path: string, inlineDiff?: string) => void;
}

/**
 * 5-state tool call card for edited files, shell commands, and general tools.
 *
 * States: `inProgress`, `completed`, `failed`, `declined`, `stopped`.
 */
export function AgentToolCard({ tool, diffStat, onOpenDiff }: AgentToolCardProps) {
  const [expanded, setExpanded] = React.useState(false);
  const detailsId = React.useId();
  const state = normalizeToolStatus(tool.status);
  const category = classifyToolCategory(tool.name, tool.category);
  const hasInlineDetails = Boolean(tool.diff || (tool.target && tool.target !== tool.title));

  if (category === 'write') {
    const filePath = tool.target;
    const canOpenDiff = Boolean(filePath && onOpenDiff);
    return (
      <div
        data-tool-category="write"
        data-tool-status={state}
        className="rounded-[var(--radius)] border border-border bg-card/70 px-3 py-2 text-[12px]"
      >
        <div className="flex flex-wrap items-center gap-2">
          <ToolStatusIcon state={state} />
          <FileCode2 aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-primary" />
          <span className="font-medium text-foreground">{tool.title}</span>
          {filePath ? (
            canOpenDiff ? (
              <button
                type="button"
                onClick={() => onOpenDiff?.(filePath, tool.diff)}
                title={`Inspect local diff for ${filePath}`}
                className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-border bg-background px-2 py-0.5 font-mono text-[11px] text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="truncate">{filePath}</span>
                {diffStat ? (
                  <span className="flex shrink-0 items-center gap-1 text-[10px]">
                    <span className="text-emerald-600 dark:text-emerald-400">+{diffStat.additions}</span>
                    <span className="text-destructive">-{diffStat.deletions}</span>
                  </span>
                ) : null}
              </button>
            ) : (
              <span className="truncate rounded-md border border-border bg-background px-2 py-0.5 font-mono text-[11px] text-foreground">
                {filePath}
              </span>
            )
          ) : null}
          {tool.sha ? (
            <span
              title={tool.sha}
              className="rounded border border-border bg-muted px-1.5 py-px font-mono text-[10px] text-muted-foreground"
            >
              {tool.sha.slice(0, 7)}
            </span>
          ) : null}
          <span className="ml-auto flex items-center gap-1.5">
            {canOpenDiff ? (
              <button
                type="button"
                onClick={() => onOpenDiff?.(filePath, tool.diff)}
                className="rounded border border-border px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                Diff
              </button>
            ) : null}
            <ToolStatusBadge state={state} />
          </span>
        </div>
        {tool.diff ? (
          <div className="mt-1.5">
            <button
              type="button"
              aria-expanded={expanded}
              aria-controls={detailsId}
              onClick={() => setExpanded((prev) => !prev)}
              className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
            >
              {expanded ? (
                <ChevronDown aria-hidden="true" className="h-3 w-3" />
              ) : (
                <ChevronRight aria-hidden="true" className="h-3 w-3" />
              )}
              {expanded ? 'Hide inline patch' : 'Preview inline patch'}
            </button>
            <pre
              id={detailsId}
              className={expanded
                ? 'mt-1.5 overflow-x-auto whitespace-pre-wrap rounded border border-border bg-background p-2 font-mono text-[11px] text-foreground'
                : 'hidden'}
            >
              {tool.diff}
            </pre>
          </div>
        ) : null}
      </div>
    );
  }

  const isCommand = category === 'command';
  return (
    <div
      data-tool-category={category}
      data-tool-status={state}
      className="rounded-[var(--radius)] border border-border bg-card/60 px-3 py-2 text-[12px]"
    >
      <div className="flex flex-wrap items-center gap-2">
        <ToolStatusIcon state={state} />
        {isCommand ? (
          <Terminal aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        ) : (
          <Wrench aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        )}
        <span className={isCommand ? 'min-w-0 flex-1 truncate font-mono text-[11px] text-foreground' : 'min-w-0 flex-1 truncate text-foreground'}>
          {tool.title}
        </span>
        {tool.target && tool.target !== tool.title ? (
          <span className="truncate font-mono text-[11px] text-muted-foreground">
            {tool.target}
          </span>
        ) : null}
        {tool.sha ? (
          <span
            title={tool.sha}
            className="rounded border border-border bg-muted px-1.5 py-px font-mono text-[10px] text-muted-foreground"
          >
            {tool.sha.slice(0, 7)}
          </span>
        ) : null}
        <ToolStatusBadge state={state} />
      </div>
      {hasInlineDetails && tool.diff ? (
        <div className="mt-1.5">
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={detailsId}
            onClick={() => setExpanded((prev) => !prev)}
            className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
          >
            {expanded ? (
              <ChevronDown aria-hidden="true" className="h-3 w-3" />
            ) : (
              <ChevronRight aria-hidden="true" className="h-3 w-3" />
            )}
            {expanded ? 'Hide details' : 'Show details'}
          </button>
          <pre
            id={detailsId}
            className={expanded
              ? 'mt-1.5 overflow-x-auto whitespace-pre-wrap rounded border border-border bg-background p-2 font-mono text-[11px] text-foreground'
              : 'hidden'}
          >
            {tool.diff}
          </pre>
        </div>
      ) : null}
    </div>
  );
}
