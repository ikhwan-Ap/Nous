// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

import * as React from 'react';
import { Check, Copy, Settings } from 'lucide-react';
import { WorkspaceFolderChip } from '@/components/workspace/WorkspaceFolderChip';
import { ClaudeLoginNotice } from '@/integrations/claude/ClaudeLoginNotice';
import type { HarnessCard } from '@/lib/acp-desk-actions';
import { describeHarnessReadinessBadge } from '@/lib/acp-desk-options';
import type { WorkspaceCwdDto } from '@/lib/settings-types';

export interface AgentDeskHeaderProps {
  readonly harness: string;
  readonly activeHarness: string;
  readonly harnesses: readonly HarnessCard[];
  readonly topBarHarnesses: readonly HarnessCard[];
  readonly catalogLoaded: boolean;
  readonly selectedHarnessCard: HarnessCard | null;
  readonly threadTitle?: string | null;
  readonly workspaceCwd?: WorkspaceCwdDto | null;
  readonly isDesktop?: boolean;
  readonly controlBusy: boolean;
  readonly notice: string | null;
  readonly refusalReason: string | null;
  readonly showLoginHint: boolean;
  readonly loginHint: string | null;
  readonly copiedLoginHint: boolean;
  readonly onSelectHarness: (kind: string) => void;
  readonly onOpenSettings: () => void;
  readonly onCopyLoginHint: () => void;
  readonly onWorkspaceCwdChanged?: (next: WorkspaceCwdDto) => void;
}

export function AgentDeskHeader({
  harness,
  activeHarness,
  topBarHarnesses,
  catalogLoaded,
  selectedHarnessCard,
  threadTitle = null,
  workspaceCwd = null,
  isDesktop,
  controlBusy,
  notice,
  refusalReason,
  showLoginHint,
  loginHint,
  copiedLoginHint,
  onSelectHarness,
  onOpenSettings,
  onCopyLoginHint,
  onWorkspaceCwdChanged,
}: AgentDeskHeaderProps): React.ReactElement {
  return (
    <>
      <div className="flex flex-none items-center justify-between gap-3 border-b border-border px-4 py-2">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <WorkspaceFolderChip
            cwd={workspaceCwd?.cwd ?? null}
            source={workspaceCwd?.source ?? null}
            isDesktop={isDesktop}
            disabled={controlBusy}
            onWorkspaceChanged={onWorkspaceCwdChanged}
          />
          <span aria-hidden="true" className="flex-none text-[13px] text-muted-foreground">/</span>
          <h1 className="min-w-0 truncate text-[13px] font-medium text-foreground">
            {threadTitle || 'Agent'}
          </h1>
        </div>
        <div className="flex items-center gap-1" role="group" aria-label="Harness">
          {topBarHarnesses.map((card) => {
            const badge = describeHarnessReadinessBadge(card);
            const badgeClass = badge.tone === 'unverified'
              ? 'ml-1 text-[10px] uppercase text-amber-700 dark:text-amber-300'
              : badge.tone === 'signed_out'
                ? 'ml-1 text-[10px] uppercase text-destructive'
                : 'ml-1 text-[10px] uppercase text-muted-foreground';
            return (
              <button
                key={card.kind}
                type="button"
                aria-pressed={harness === card.kind}
                disabled={controlBusy}
                data-harness-kind={card.kind}
                title={[card.installed ? 'installed' : 'not installed', card.signedIn === true ? 'signed in' : card.signedIn === false ? 'signed out' : 'sign-in not checked', card.version].filter(Boolean).join(', ')}
                onClick={() => {
                  onSelectHarness(card.kind);
                }}
                className={harness === card.kind
                  ? 'h-7 rounded-[var(--radius)] border border-border bg-accent px-2 text-[12px] text-foreground disabled:opacity-60'
                  : 'h-7 rounded-[var(--radius)] border border-border px-2 text-[12px] text-muted-foreground hover:bg-accent/50 disabled:opacity-60'}
              >
                {card.label}
                <span data-harness-status={badge.tone} className={badgeClass}>
                  {badge.label}
                </span>
              </button>
            );
          })}
          <button
            type="button"
            aria-label="Open settings"
            title="Settings"
            onClick={onOpenSettings}
            className="ml-1 flex h-7 w-7 items-center justify-center rounded-[var(--radius)] border border-border text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Settings aria-hidden="true" className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
      {notice && (
        <p role="alert" className="border-b border-destructive/30 bg-destructive/5 px-4 py-2 text-[12px] text-foreground">
          {notice}
        </p>
      )}
      <ClaudeLoginNotice
        harness={harness === 'claude-code' || activeHarness === 'claude-code' ? 'claude-code' : harness}
      />
      {showLoginHint && loginHint ? (
        <div data-login-hint="true" className="border-b border-border px-4 py-2">
          <p className="text-[12px] text-muted-foreground">
            {refusalReason === 'auth_required'
              ? 'Authentication required.'
              : !catalogLoaded
                ? 'Checking the harness.'
                : selectedHarnessCard?.signedIn === false
                  ? `${selectedHarnessCard.label} is signed out.`
                  : selectedHarnessCard?.signedIn === null
                    ? `${selectedHarnessCard.label} sign-in not checked.`
                    : 'No thread yet.'}
          </p>
          <div className="mt-1 flex items-center gap-2">
            <input
              readOnly
              value={loginHint}
              aria-label="Sign-in hint"
              className="min-w-0 flex-1 bg-transparent font-mono text-[12px] text-foreground focus-visible:outline-none"
            />
            <button
              type="button"
              onClick={onCopyLoginHint}
              aria-label="Copy sign-in command"
              className="inline-flex h-6 shrink-0 items-center gap-1 rounded-[var(--radius)] border border-border bg-background px-2 text-[11px] text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {copiedLoginHint ? (
                <>
                  <Check aria-hidden="true" className="h-3 w-3 text-emerald-500" />
                  Copied
                </>
              ) : (
                <>
                  <Copy aria-hidden="true" className="h-3 w-3 text-muted-foreground" />
                  Copy
                </>
              )}
            </button>
          </div>
        </div>
      ) : null}
    </>
  );
}
