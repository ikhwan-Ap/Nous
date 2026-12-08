// The primary Work stage.
//
// In Tauri desktop mode (`acp_desk`), mounts `<AgentDesk />` backed by the
// Rust ACP runtime plus the read-only lifecycle recent-work projection
// (`GET /api/lifecycle/recent-work?projectSlug=<slug>&limit=<n>`).
//
// In browser preview mode (`host_control_preview`), renders the read-only
// lifecycle recent-work canvas and a refusal-only composer stating the host
// boundary.

import React, { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowUp } from 'lucide-react';
import { isTauri } from '@tauri-apps/api/core';
import { SHELL_STAGE_HEADER_HEIGHT } from '@/lib/shell-design';
import { useLifecycleWork } from '@/lib/use-lifecycle-work';
import { AgentDesk } from '@/components/workspace/AgentDesk';
import {
  describeComposer,
  describeLifecycleWorkDetail,
  describeLifecycleWorkStatus,
  describeLifecycleWorkStep,
  describeLogAnchor,
  isHostChatter,
  isNearBottom,
  orderLifecycleWorkForLog,
  selectWorkActivity,
  type LifecycleWorkEntry,
} from '@/lib/work-canvas';
import { resolveWorkSurfaceMode } from '@/lib/host-control-surface';

/**
 * The activity log for the selected work.
 *
 * The lifecycle projection is a single bounded read, so the log is projected
 * from the entries already loaded rather than issuing a second per-item
 * request.
 */
function Timeline({ entries, anchorKey }: { entries: LifecycleWorkEntry[]; anchorKey: string }) {
  const now = new Date();
  const ordered = orderLifecycleWorkForLog(entries).filter((item) => !isHostChatter(item));

  const logRef = useRef<HTMLOListElement | null>(null);
  const pinnedRef = useRef(true);
  const lastAnchorRef = useRef<string | null>(null);
  const lastLatestRef = useRef<string | null>(null);

  const latestId = ordered.length ? ordered[ordered.length - 1].id : null;

  useLayoutEffect(() => {
    const log = logRef.current;
    if (!log) return;

    const anchorChanged = lastAnchorRef.current !== anchorKey;
    const appended = latestId !== null && latestId !== lastLatestRef.current;
    if (anchorChanged) pinnedRef.current = true;

    const anchor = describeLogAnchor({ taskChanged: anchorChanged, pinned: pinnedRef.current, appended });
    lastAnchorRef.current = anchorKey;
    lastLatestRef.current = latestId;

    if (anchor === 'hold-position') return;
    log.scrollTop = log.scrollHeight;
  }, [anchorKey, latestId, ordered.length]);

  const handleScroll = () => {
    const log = logRef.current;
    if (log) pinnedRef.current = isNearBottom(log);
  };

  const body: ReactNode = ordered.length === 0
    ? <li className="text-[13px] text-muted-foreground">Nothing recorded yet.</li>
    : ordered.map((item, i) => {
      const step = describeLifecycleWorkStep(item, now);
      return (
        <li key={item.id} className="flex gap-4">
          <span aria-hidden="true" className="flex flex-none flex-col items-center pt-2">
            <span className="h-1.5 w-1.5 rounded-full bg-muted-foreground/50" />
            {i < ordered.length - 1 && <span className="w-px flex-1 bg-border" />}
          </span>
          <span className="min-w-0 flex-1 pb-5">
            <span className="block break-words text-sm leading-relaxed text-foreground">{step.line}</span>
            {step.detail && (
              <span className="mt-0.5 block break-words font-mono text-[11.5px] text-muted-foreground">
                {step.detail}
              </span>
            )}
          </span>
        </li>
      );
    });

  return (
    <ol
      ref={logRef}
      onScroll={handleScroll}
      role="log"
      aria-label="Work activity"
      aria-live="polite"
      className="min-h-0 flex-1 overflow-y-auto px-8 pb-[124px] pt-6 scrollbar-thin"
    >
      {body}
    </ol>
  );
}

/**
 * The evidence pointers recorded against the selected work.
 *
 * Pointers only: the projection carries no verification, and evidence
 * existence does not close acceptance, so nothing here is labelled proven.
 */
function Evidence({ entry }: { entry: LifecycleWorkEntry }) {
  const detail = describeLifecycleWorkDetail(entry, new Date());
  if (detail.evidence.length === 0) return null;

  return (
    <div className="flex-none px-8 pt-4">
      <p className="text-[11px] uppercase tracking-wide text-muted-foreground/70">Recorded evidence</p>
      <ul className="mt-2 space-y-1.5">
        {detail.evidence.map((pointer) => (
          <li key={pointer.uri} className="flex min-w-0 items-baseline gap-2">
            <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-muted-foreground">{pointer.uri}</span>
            <span className="flex-none text-[11px] text-muted-foreground/70">{pointer.trust} · {pointer.freshness}</span>
          </li>
        ))}
      </ul>
      {detail.evidenceTruncated && (
        <p className="mt-1.5 text-xs text-muted-foreground">Showing the most recent evidence.</p>
      )}
    </div>
  );
}

export function WorkPage(): React.JSX.Element {
  const { entries, selected, unavailable, workspaceLabel } = useLifecycleWork();
  const [draft, setDraft] = useState('');
  const [sendRefusal, setSendRefusal] = useState<string | null>(null);
  const composingRef = useRef(false);

  const composer = describeComposer({ draft });

  const submitDraft = (event?: { preventDefault: () => void }) => {
    event?.preventDefault();
    if (!draft.trim()) return;
    setSendRefusal(composer.refusal);
  };

  useEffect(() => {
    setSendRefusal(null);
  }, [draft]);

  const status = selected ? describeLifecycleWorkStatus(selected) : null;
  const detail = selected ? describeLifecycleWorkDetail(selected, new Date()) : null;

  const surface = resolveWorkSurfaceMode({
    isTauri: isTauri(),
    canvas: 'chat',
  });

  return (
    <div className="flex h-full min-w-0">
      <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
        {surface.primarySurface !== 'acp_desk' && (
          <>
            <div
              className="flex flex-none items-center gap-2 border-b border-border px-8"
              style={{ height: SHELL_STAGE_HEADER_HEIGHT }}
            >
              <div aria-label="Work identity" className="flex min-w-0 flex-1 items-center gap-1.5">
                {workspaceLabel && (
                  <span id="stage-crumb" className="flex-none text-[13px] text-muted-foreground">
                    {workspaceLabel} /
                  </span>
                )}
                <span id="stage-identity" className="min-w-0 truncate text-[13px] font-semibold text-foreground">
                  {detail?.title ?? 'Work'}
                </span>
                {status?.line && (
                  <span id="stage-detail" className="min-w-0 truncate font-mono text-[11.5px] text-muted-foreground">
                    {status.line}
                  </span>
                )}
              </div>
            </div>
            <div
              role="status"
              data-web-preview-banner="true"
              className="flex flex-none items-center gap-2 border-b border-border bg-muted/40 px-8 py-2 text-[12px] text-muted-foreground"
            >
              <span>
                Web preview (read-only). Run{' '}
                <code className="rounded border border-border bg-card px-1.5 py-0.5 font-mono text-[11px] text-foreground">
                  npm run desktop
                </code>{' '}
                to open the local Agent desk.
              </span>
            </div>
          </>
        )}

        {surface.hideLegacyComposer ? null : (
          <div
            className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex justify-center px-8 pb-6"
          >
            <form
              aria-label="Work composer"
              className="pointer-events-auto w-full max-w-[600px]"
              onSubmit={submitDraft}
            >
              <div className="flex items-end gap-3 rounded-xl border border-border bg-card/95 px-4 py-3 shadow-sm backdrop-blur">
                <label htmlFor="work-composer" className="sr-only">
                  Continue this work
                </label>
                <textarea
                  id="work-composer"
                  rows={1}
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  onCompositionStart={() => { composingRef.current = true; }}
                  onCompositionEnd={() => { composingRef.current = false; }}
                  onKeyDown={(event) => {
                    if (event.key !== 'Enter' || event.shiftKey) return;
                    if (event.nativeEvent.isComposing || composingRef.current) return;
                    event.preventDefault();
                    submitDraft();
                  }}
                  placeholder={composer.hint}
                  aria-describedby="work-composer-hint"
                  className="max-h-32 min-w-0 flex-1 resize-none bg-transparent text-sm leading-5 text-foreground placeholder:text-muted-foreground focus-visible:outline-none"
                />
                <button
                  type="submit"
                  disabled={draft.trim().length === 0}
                  aria-label={composer.sendLabel}
                  title={composer.sendLabel}
                  className="flex h-7 w-7 flex-none items-center justify-center rounded-[var(--radius)] bg-muted text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <ArrowUp aria-hidden="true" className="h-4 w-4" />
                </button>
              </div>
              {sendRefusal && (
                <p role="status" className="mt-1.5 px-1 text-[11px] leading-snug text-muted-foreground">
                  {sendRefusal}
                </p>
              )}
              <p id="work-composer-hint" className="sr-only">
                {composer.hint}
              </p>
            </form>
          </div>
        )}

        {surface.primarySurface === 'acp_desk' ? (
          <div className="flex min-h-0 flex-1 flex-col">
            <AgentDesk recorded={entries.map((entry) => ({
              id: entry.id,
              label: entry.label,
              operation: entry.operation,
              status: entry.status,
              outcome: entry.outcome,
              duration: entry.duration,
              time: entry.time,
              runId: entry.runId,
              taskId: entry.taskId,
              sessionId: entry.sessionId,
              executionId: entry.executionId ?? null,
              workerId: entry.workerId,
            }))} />
          </div>
        ) : (
          <>
            {selected ? (
              <>
                <div className="flex-none px-8 pt-8">
                  <p className="text-[11px] uppercase tracking-wide text-muted-foreground/70">The work</p>
                  <h1 className="mt-2 max-w-[600px] break-words text-base leading-relaxed text-foreground">{detail?.title}</h1>
                  <p className="mt-2 text-[13px] text-muted-foreground">{status?.line}</p>
                </div>

                <Evidence entry={selected} />

                <Timeline key={selected.id} entries={selectWorkActivity(entries, selected)} anchorKey={selected.id} />
              </>
            ) : unavailable ? (
              <div className="flex-none px-8 pt-8">
                <h1 className="text-base font-medium text-foreground">Work is unavailable</h1>
                <p className="mt-2 max-w-[520px] text-[13px] leading-relaxed text-muted-foreground">
                  The lifecycle projection could not be read, so what work exists is unknown.
                </p>
              </div>
            ) : (
              <div className="flex-none px-8 pt-8">
                <h1 className="text-base font-medium text-foreground">No work yet</h1>
                <p className="mt-2 max-w-[520px] text-[13px] leading-relaxed text-muted-foreground">
                  Work recorded against this project appears here with its state and evidence.
                </p>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
