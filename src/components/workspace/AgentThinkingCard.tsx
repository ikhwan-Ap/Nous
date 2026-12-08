// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

import React from 'react';
import { Brain, ChevronDown, ChevronRight } from 'lucide-react';
import { formatThinkingDuration } from '@/lib/acp-desk';

export interface AgentThinkingCardProps {
  readonly text: string;
  readonly active: boolean;
  readonly startedAt?: number;
  readonly durationMs?: number;
}

/**
 * Channel-1 live thinking block.
 *
 * Streams with a live elapsed timer and 2-line preview while active, then
 * collapses cleanly into an expandable `Thought for <duration>` chip once
 * output or tool calls begin. Raw thought prose stays in window memory only.
 */
export function AgentThinkingCard({
  text,
  active,
  startedAt,
  durationMs = 0,
}: AgentThinkingCardProps) {
  const [expanded, setExpanded] = React.useState(false);
  const [nowMs, setNowMs] = React.useState(() => Date.now());
  const contentId = React.useId();

  React.useEffect(() => {
    if (!active) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 200);
    return () => window.clearInterval(timer);
  }, [active]);

  const elapsedMs = active && startedAt !== undefined
    ? Math.max(0, durationMs + Math.max(0, nowMs - startedAt))
    : Math.max(0, durationMs);
  const formattedDuration = formatThinkingDuration(elapsedMs);
  const label = active
    ? `Thinking · ${formattedDuration}`
    : elapsedMs > 0
      ? `Thought for ${formattedDuration}`
      : 'Thought';

  return (
    <div
      data-thinking-active={active ? 'true' : 'false'}
      className="rounded-[var(--radius)] border border-border bg-card/70 px-3 py-2 text-[12px]"
    >
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={contentId}
        onClick={() => setExpanded((prev) => !prev)}
        className="flex w-full items-center gap-2 text-left text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {expanded ? (
          <ChevronDown aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
        ) : (
          <ChevronRight aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
        )}
        <Brain aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-primary" />
        {active ? (
          <span
            aria-hidden="true"
            className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-primary"
          />
        ) : null}
        <span className="font-medium text-foreground">{label}</span>
      </button>
      <div id={contentId} className={expanded ? 'mt-2' : active && text ? 'mt-1.5' : 'hidden'}>
        {expanded ? (
          <p className="whitespace-pre-wrap break-words text-[12px] italic leading-relaxed text-muted-foreground">
            {text}
          </p>
        ) : active && text ? (
          <p className="line-clamp-2 whitespace-pre-wrap break-words text-[12px] italic leading-relaxed text-muted-foreground">
            {text}
          </p>
        ) : null}
      </div>
    </div>
  );
}
