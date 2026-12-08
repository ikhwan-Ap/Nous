// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

import * as React from 'react';
import { AlertTriangle, X } from 'lucide-react';
import type { ThreadFallbackNotice } from '@/lib/acp-desk-types';
import {
  formatCredentialSourceLabel,
  harnessDisplayLabel,
  type FallbackReplayPromptModel,
} from '@/lib/settings-logic';

export interface AgentFallbackNoticeBannerProps {
  readonly notice: ThreadFallbackNotice | null | undefined;
  readonly onDismiss: () => void;
}

export function AgentFallbackNoticeBanner({
  notice,
  onDismiss,
}: AgentFallbackNoticeBannerProps): React.ReactElement | null {
  if (!notice) return null;

  return (
    <div
      role="status"
      data-fallback-banner={notice.kind}
      className={
        notice.kind === 'confirmed'
          ? 'flex flex-none items-center justify-between gap-2 border-b border-amber-500/40 bg-amber-500/10 px-4 py-2 text-[12px] text-foreground'
          : 'flex flex-none items-center justify-between gap-2 border-b border-border bg-muted/60 px-4 py-2 text-[12px] text-muted-foreground'
      }
    >
      <span>
        {notice.kind === 'confirmed'
          ? `Fallback confirmed & switched ${harnessDisplayLabel(notice.fromHarness)} → ${harnessDisplayLabel(notice.toHarness)} (${notice.reasonCode}, ${formatCredentialSourceLabel(notice.activeSource)}). Recorded in Nous.`
          : `Replay declined or expired — zero bytes sent to ${harnessDisplayLabel(notice.toHarness)}.`}
      </span>
      <button
        type="button"
        aria-label="Dismiss fallback notice"
        onClick={onDismiss}
        className="flex h-6 w-6 shrink-0 items-center justify-center rounded border border-border text-muted-foreground hover:bg-accent hover:text-foreground"
      >
        <X aria-hidden="true" className="h-3 w-3" />
      </button>
    </div>
  );
}

export interface AgentFallbackReplayBarProps {
  readonly replayPrompt: FallbackReplayPromptModel | null;
  readonly respondingReplayId: string | null;
  readonly onRespond: (requestId: string, confirmed: boolean) => void;
}

export function AgentFallbackReplayBar({
  replayPrompt,
  respondingReplayId,
  onRespond,
}: AgentFallbackReplayBarProps): React.ReactElement | null {
  if (!replayPrompt) return null;

  return (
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
              onRespond(replayPrompt.requestId, true);
            }}
            className="h-7 rounded-[var(--radius)] border border-emerald-600/50 bg-emerald-600 px-2.5 text-[12px] font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
          >
            Confirm replay
          </button>
          <button
            type="button"
            disabled={respondingReplayId === replayPrompt.requestId}
            onClick={() => {
              onRespond(replayPrompt.requestId, false);
            }}
            className="h-7 rounded-[var(--radius)] border border-destructive/50 bg-background px-2.5 text-[12px] text-destructive hover:bg-destructive/10 disabled:opacity-50"
          >
            Do not replay
          </button>
        </div>
      </div>
    </section>
  );
}
