// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

import * as React from 'react';
import {
  ArrowRightLeft,
  Check,
  Copy,
  FileDiff,
  GitBranch,
  RotateCcw,
  Square,
} from 'lucide-react';
import { AgentConfigOptionsPicker } from '@/components/workspace/AgentConfigOptionsPicker';
import { isThirdPartyAgyModelOption } from '@/integrations/antigravity/model-policy';
import { DEFAULT_HARNESS, shouldShowResumeAction } from '@/lib/acp-desk-actions';
import type { AgentThread, ContextUsageSummary, GitSnapshot } from '@/lib/acp-desk-types';
import type { AcpConfigOption, AcpHarnessKind } from '@/lib/acp-types';
import {
  harnessDisplayLabel,
  type ContinueTargetOption,
} from '@/lib/settings-logic';
import { THIRD_PARTY_AGY_BADGE } from '@/lib/settings-types';

export interface AgentThreadToolbarProps {
  readonly selected: AgentThread | null;
  readonly activeHarness: string;
  readonly usageSummary: ContextUsageSummary | null;
  readonly gitSnapshot: GitSnapshot | null;
  readonly activeHeadSha: string | null;
  readonly activeBaseSha: string | null;
  readonly copiedSha: boolean;
  readonly commitsOpen: boolean;
  readonly changedCount: number;
  readonly threadConfigOptions: readonly AcpConfigOption[];
  readonly hideThirdPartyAgyModels: boolean;
  readonly selectedExplicitPicks: Readonly<Record<string, string>>;
  readonly legacySelectedModel: string;
  readonly legacyVisibleModels: readonly { readonly id: string; readonly label: string }[];
  readonly legacyModelIsThirdPartyAgy: boolean;
  readonly controlBusy: boolean;
  readonly interruptingId: string | null;
  readonly continueTargets: readonly ContinueTargetOption[];
  readonly continuingHarness: string | null;
  readonly onCopyActiveSha: () => void;
  readonly onToggleCommits: () => void;
  readonly onOpenDiff: () => void;
  readonly onSelectConfigOption: (configId: string, value: string) => void;
  readonly onSelectLegacyModel: (modelId: string) => void;
  readonly onInterrupt: () => void;
  readonly onResume: (executionId: string, harness: string) => void;
  readonly onContinueInHarness: (executionId: string, targetHarness: AcpHarnessKind) => void;
}

export function AgentThreadToolbar({
  selected,
  activeHarness,
  usageSummary,
  gitSnapshot,
  activeHeadSha,
  activeBaseSha,
  copiedSha,
  commitsOpen,
  changedCount,
  threadConfigOptions,
  hideThirdPartyAgyModels,
  selectedExplicitPicks,
  legacySelectedModel,
  legacyVisibleModels,
  legacyModelIsThirdPartyAgy,
  controlBusy,
  interruptingId,
  continueTargets,
  continuingHarness,
  onCopyActiveSha,
  onToggleCommits,
  onOpenDiff,
  onSelectConfigOption,
  onSelectLegacyModel,
  onInterrupt,
  onResume,
  onContinueInHarness,
}: AgentThreadToolbarProps): React.ReactElement | null {
  if (!selected) return null;

  return (
    <>
      <div className="flex flex-none flex-wrap items-center gap-2 border-b border-border px-4 py-2">
        <span className="rounded-full border border-border px-2 py-0.5 text-[10px] uppercase tracking-wide text-muted-foreground">
          {selected.historical ? 'history' : selected.status}
        </span>
        {selected.step ? (
          <span className="min-w-0 truncate text-[12px] text-foreground">Now: {selected.step}</span>
        ) : null}
        {usageSummary ? (
          <span
            aria-label="Context used"
            title={`${usageSummary.used.toLocaleString()} / ${usageSummary.size.toLocaleString()} tokens`}
            data-usage-tone={usageSummary.tone}
            className={
              usageSummary.tone === 'critical'
                ? 'rounded-full border border-destructive/40 bg-destructive/10 px-2 py-0.5 font-mono text-[11px] font-medium text-destructive'
                : usageSummary.tone === 'warn'
                  ? 'rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 font-mono text-[11px] font-medium text-amber-700 dark:text-amber-300'
                  : 'rounded-full border border-border bg-muted/60 px-2 py-0.5 font-mono text-[11px] text-muted-foreground'
            }
          >
            Context {usageSummary.label}
          </span>
        ) : selected.usage ? (
          <span className="text-[11px] text-muted-foreground" aria-label="Context used">{selected.usage}</span>
        ) : null}

        {!selected.historical && (gitSnapshot?.branch || activeHeadSha) ? (
          <div className="relative inline-flex items-center gap-1.5">
            <button
              type="button"
              onClick={onCopyActiveSha}
              title={activeHeadSha ? `Copy commit SHA ${activeHeadSha}` : 'Git branch'}
              className="inline-flex h-6 items-center gap-1 rounded-full border border-border bg-card px-2 font-mono text-[11px] text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <GitBranch aria-hidden="true" className="h-3 w-3 text-muted-foreground" />
              <span>{gitSnapshot?.branch || 'HEAD'}</span>
              {activeHeadSha ? (
                <>
                  <span className="text-muted-foreground">@</span>
                  <span>
                    {activeBaseSha && activeBaseSha !== activeHeadSha
                      ? `${activeBaseSha.slice(0, 7)}→${activeHeadSha.slice(0, 7)}`
                      : activeHeadSha.slice(0, 7)}
                  </span>
                  {copiedSha ? (
                    <Check aria-hidden="true" className="h-3 w-3 text-emerald-500" />
                  ) : (
                    <Copy aria-hidden="true" className="h-3 w-3 text-muted-foreground" />
                  )}
                </>
              ) : null}
            </button>
            {copiedSha ? (
              <span role="status" className="text-[10px] text-emerald-600 dark:text-emerald-400">
                Copied
              </span>
            ) : null}
            {gitSnapshot && gitSnapshot.aheadCommits.length > 0 ? (
              <div className="relative">
                <button
                  type="button"
                  aria-expanded={commitsOpen}
                  onClick={onToggleCommits}
                  className="h-6 rounded-full border border-border bg-background px-2 font-mono text-[10px] text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  +{gitSnapshot.aheadCommits.length} {gitSnapshot.aheadCommits.length === 1 ? 'commit' : 'commits'}
                </button>
                {commitsOpen ? (
                  <div
                    role="region"
                    aria-label="Ahead commits"
                    className="absolute left-0 top-7 z-20 w-72 rounded-[var(--radius)] border border-border bg-popover p-2 shadow-md"
                  >
                    <ul className="space-y-1 text-[11px]">
                      {gitSnapshot.aheadCommits.map((commit) => (
                        <li key={commit.sha} className="flex items-baseline gap-1.5">
                          <span className="shrink-0 font-mono text-[10px] text-primary">
                            {commit.shortSha}
                          </span>
                          <span className="truncate text-foreground">{commit.subject || '(no subject)'}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}

        {!selected.historical ? (
          <button
            type="button"
            onClick={onOpenDiff}
            className="inline-flex h-6 items-center gap-1 rounded-[var(--radius)] border border-border px-2 text-[11px] text-foreground hover:bg-accent"
          >
            <FileDiff aria-hidden="true" className="h-3 w-3 text-muted-foreground" />
            Changes ({changedCount})
          </button>
        ) : null}

        {!selected.historical && threadConfigOptions.length > 0 ? (
          <AgentConfigOptionsPicker
            harness={activeHarness}
            configOptions={threadConfigOptions}
            hideThirdPartyAgyModels={hideThirdPartyAgyModels}
            explicitSelections={selectedExplicitPicks}
            disabled={controlBusy || selected.status === 'running'}
            onSelectOption={onSelectConfigOption}
          />
        ) : !selected.historical && (activeHarness === DEFAULT_HARNESS || activeHarness === 'agy' || activeHarness === 'claude-code') ? (
          <div className="inline-flex items-center gap-1.5">
            <label className="text-[11px] text-muted-foreground">
              Model
              <select
                aria-label={
                  activeHarness === 'agy'
                    ? 'Agy model'
                    : activeHarness === 'claude-code'
                      ? 'Claude model'
                      : 'Cursor model'
                }
                value={legacySelectedModel}
                onChange={(event) => {
                  const next = event.target.value;
                  if (!next) return;
                  onSelectLegacyModel(next);
                }}
                className="ml-1 rounded-[var(--radius)] border border-border bg-background px-1.5 py-0.5 text-[12px] text-foreground"
              >
                {!legacySelectedModel ? (
                  <option value="" disabled>Select model…</option>
                ) : null}
                {legacyVisibleModels.map((option) => {
                  const thirdParty = isThirdPartyAgyModelOption(activeHarness, option);
                  const label = thirdParty && !option.label.includes(THIRD_PARTY_AGY_BADGE)
                    ? `${option.label} — ${THIRD_PARTY_AGY_BADGE}`
                    : option.label;
                  return (
                    <option key={option.id} value={option.id}>{label}</option>
                  );
                })}
              </select>
            </label>
            {legacyModelIsThirdPartyAgy ? (
              <span
                data-badge="third-party-via-agy"
                className="rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-px text-[10px] font-medium text-amber-700 dark:text-amber-300"
              >
                {THIRD_PARTY_AGY_BADGE}
              </span>
            ) : null}
          </div>
        ) : null}

        {!(selected.resumable && selected.historical) ? (
          <div className="ml-auto flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              data-toolbar-action="interrupt"
              onClick={onInterrupt}
              disabled={interruptingId === selected.executionId || selected.historical || selected.status !== 'running'}
              className="flex h-7 items-center gap-1 rounded-[var(--radius)] border border-border px-2 text-[12px] hover:bg-accent disabled:opacity-50"
            >
              <Square aria-hidden="true" className="h-3 w-3" />
              {interruptingId === selected.executionId ? 'Stopping…' : 'Interrupt'}
            </button>
            {shouldShowResumeAction(selected) ? (
              <button
                type="button"
                onClick={() => { onResume(selected.executionId, selected.harness); }}
                disabled={controlBusy || selected.historical}
                className="inline-flex h-7 items-center gap-1 rounded-[var(--radius)] border border-border px-2 text-[12px] hover:bg-accent disabled:opacity-50"
              >
                <RotateCcw aria-hidden="true" className="h-3 w-3" />
                Resume
              </button>
            ) : null}
            {continueTargets.map((target) => (
              <button
                key={target.harness}
                type="button"
                disabled={controlBusy || (!selected.historical && selected.status === 'running')}
                onClick={() => { onContinueInHarness(selected.executionId, target.harness); }}
                className="inline-flex h-7 items-center gap-1 rounded-[var(--radius)] border border-border bg-card px-2 text-[12px] text-foreground hover:bg-accent disabled:opacity-50"
              >
                <ArrowRightLeft aria-hidden="true" className="h-3 w-3 text-muted-foreground" />
                {continuingHarness === target.harness ? 'Continuing…' : target.buttonLabel}
              </button>
            ))}
          </div>
        ) : null}
      </div>

      {selected.resumable && selected.historical ? (
        <section
          role="region"
          aria-label="Resumable post-restart session"
          className="flex flex-none flex-wrap items-center justify-between gap-2 border-b border-sky-500/30 bg-sky-500/10 px-4 py-2 text-[12px]"
        >
          <div className="min-w-0 space-y-0.5">
            <p className="font-medium text-foreground">
              Resumable session from prior run ({harnessDisplayLabel(selected.harness)})
            </p>
            <p className="text-[11px] text-muted-foreground">
              Resume re-attaches via session/load on {harnessDisplayLabel(selected.harness)}, or continue on another harness with a bounded continuity handoff.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={controlBusy}
              onClick={() => { onResume(selected.executionId, selected.harness); }}
              className="inline-flex h-7 items-center gap-1 rounded-[var(--radius)] border border-primary/50 bg-primary px-2.5 text-[12px] font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
            >
              <RotateCcw aria-hidden="true" className="h-3 w-3" />
              Resume
            </button>
            {continueTargets.map((target) => (
              <button
                key={`banner-${target.harness}`}
                type="button"
                disabled={controlBusy}
                onClick={() => { onContinueInHarness(selected.executionId, target.harness); }}
                className="inline-flex h-7 items-center gap-1 rounded-[var(--radius)] border border-border bg-background px-2.5 text-[12px] text-foreground hover:bg-accent disabled:opacity-50"
              >
                <ArrowRightLeft aria-hidden="true" className="h-3 w-3 text-muted-foreground" />
                {continuingHarness === target.harness ? 'Continuing…' : target.buttonLabel}
              </button>
            ))}
          </div>
        </section>
      ) : null}
    </>
  );
}
