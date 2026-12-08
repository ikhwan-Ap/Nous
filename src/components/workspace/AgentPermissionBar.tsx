// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

import { invoke } from '@tauri-apps/api/core';
import { ShieldAlert } from 'lucide-react';
import {
  PERMISSION_THREAD_GRANT_MAX_USES,
  PERMISSION_THREAD_GRANT_TTL_MINUTES,
  pickPermissionOptionId,
  type AgentPendingPermission,
} from '@/lib/acp-desk';

export interface PermissionRespondOutcome {
  readonly ok: boolean;
  readonly reason: string | null;
}

/**
 * Dispatch an operator decision to Rust `acp_respond_permission`.
 *
 * Rust answers the waiting ACP CLI immediately (preventing the 60s AskUser
 * timeout) and records only the bounded Channel-2 `permission_decided` fact.
 */
export async function respondPermissionViaHost(input: {
  requestId: string;
  optionId: string;
  allowInThread: boolean;
}): Promise<PermissionRespondOutcome> {
  try {
    const raw = await invoke('acp_respond_permission', {
      requestId: input.requestId,
      optionId: input.optionId,
      allowInThread: input.allowInThread,
    });
    const reply = raw && typeof raw === 'object'
      ? (raw as { ok?: unknown; reason?: unknown })
      : {};
    return {
      ok: reply.ok === true,
      reason: typeof reply.reason === 'string' ? reply.reason : null,
    };
  } catch {
    return { ok: false, reason: 'host_unavailable' };
  }
}

export interface AgentPermissionBarProps {
  readonly pending: readonly AgentPendingPermission[];
  readonly respondingId?: string | null;
  readonly onRespond: (requestId: string, optionId: string, allowInThread: boolean) => void;
}

/**
 * Non-blocking Channel-1 interactive approval banner mounted above the composer.
 *
 * Surfaces pathless shell commands and in-workspace sensitive file prompts so
 * operators can approve, decline, or grant a bounded `30m / 25 uses` thread
 * allow instead of hitting the 60s AskUser timeout.
 */
export function AgentPermissionBar({
  pending,
  respondingId = null,
  onRespond,
}: AgentPermissionBarProps) {
  const active = pending[0];
  if (!active) return null;

  const isBusy = respondingId === active.requestId;
  const approveOptionId = pickPermissionOptionId(active.options, 'allow');
  const declineOptionId = pickPermissionOptionId(active.options, 'decline');
  const isSensitive = active.reasonCode === 'sensitive_file' || !active.allowThreadOption;

  const reasonNote = isSensitive
    ? 'Sensitive workspace file — AskUser (60s timeout); thread-wide grant disabled'
    : active.reasonCode === 'unresolved_target' || active.category === 'command'
      ? 'Pathless command — decide here before the 60s AskUser timeout'
      : 'Approval required — 60s AskUser timeout';

  return (
    <section
      role="region"
      aria-label="Pending permission approval"
      data-permission-request-id={active.requestId}
      className="flex-none border-t border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-[12px]"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <ShieldAlert
              aria-hidden="true"
              className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400"
            />
            <span className="font-medium text-foreground">{active.title}</span>
            <span className="rounded-full border border-amber-500/40 bg-background/80 px-1.5 py-px font-mono text-[10px] uppercase text-amber-700 dark:text-amber-300">
              {active.category}
            </span>
            {pending.length > 1 ? (
              <span className="rounded-full border border-border bg-background/80 px-1.5 py-px text-[10px] text-muted-foreground">
                1 of {pending.length} pending
              </span>
            ) : null}
          </div>
          {active.target ? (
            <p className="truncate font-mono text-[11px] text-foreground" title={active.target}>
              {active.target}
            </p>
          ) : null}
          <p className="text-[11px] text-muted-foreground">{reasonNote}</p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={isBusy}
            onClick={() => onRespond(active.requestId, approveOptionId, false)}
            className="h-7 rounded-[var(--radius)] border border-emerald-600/50 bg-emerald-600 px-2.5 text-[12px] font-medium text-white hover:bg-emerald-700 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Approve
          </button>
          {active.allowThreadOption ? (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => onRespond(active.requestId, approveOptionId, true)}
              className="h-7 rounded-[var(--radius)] border border-amber-600/50 bg-background px-2.5 text-[12px] text-foreground hover:bg-accent disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Always allow in thread ({PERMISSION_THREAD_GRANT_TTL_MINUTES}m / {PERMISSION_THREAD_GRANT_MAX_USES} uses)
            </button>
          ) : null}
          <button
            type="button"
            disabled={isBusy}
            onClick={() => onRespond(active.requestId, declineOptionId, false)}
            className="h-7 rounded-[var(--radius)] border border-destructive/50 bg-background px-2.5 text-[12px] text-destructive hover:bg-destructive/10 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Decline
          </button>
        </div>
      </div>
    </section>
  );
}
