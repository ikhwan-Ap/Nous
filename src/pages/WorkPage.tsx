// The orchestration canvas.
//
// Wires the trusted, project-scoped lifecycle read contract:
//   GET /api/lifecycle/recent-work?projectSlug=<slug>&limit=<n>
//
// That route is lifecycle authority. Unlike the browser adapter queue — an
// optional trusted adapter that is deliberately NOT rendered here — it resolves
// its project from the query string, so the slug is sent explicitly and the
// service still proves the identity against its own registration authority.
//
// Starting, continuing and cancelling work all require the trusted host seam,
// which is not wired. The composer states that instead of offering a control.

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useOutletContext } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Globe, Maximize2, MessagesSquare, PanelRight } from 'lucide-react';
import { isTauri } from '@tauri-apps/api/core';
import { useAuthStore } from '@/stores/authStore';
import { useLayoutStore } from '@/stores/layoutStore';
import { fetchWithAuth, withProjectSlug } from '@/lib/api';
import { lifecycleWorkSelection } from '@/lib/inspector-selection';
import { SHELL_SESSIONS_WIDTH, describeWorkspaceRoot, type PanelDescription } from '@/lib/shell-design';
import { SessionPanel } from '@/components/workspace/SessionPanel';
import { BrowserSurface } from '@/components/workspace/BrowserSurface';
import { DesktopHostStatus } from '@/components/workspace/DesktopHostStatus';
import { HostSessionPane } from '@/components/workspace/HostSessionPane';
import { describeBrowserSurface, readBrowserStatus, readBrowserTextCapture } from '@/lib/browser-capture';
import {
  LIFECYCLE_WORK_MAX_ENTRIES,
  describeComposer,
  describeLifecycleWorkDetail,
  describeLifecycleWorkStatus,
  describeLifecycleWorkStep,
  describeLogAnchor,
  groupLifecycleWork,
  isHostChatter,
  isNearBottom,
  orderLifecycleWorkForLog,
  readLifecycleWork,
  type LifecycleWorkEntry,
} from '@/lib/work-canvas';

/**
 * Why the Details and Focus stage actions are refused.
 *
 * Both belong to the shell layout, not to this canvas: it receives the work
 * panel and its toggle through the outlet context and is handed no inspector
 * or focus control. Rendering them enabled would offer a press that answers
 * nothing, so they refuse and say why instead.
 */
const STAGE_ACTION_UNAVAILABLE = 'Details and focus are owned by the workspace shell, which has not wired them to this canvas.';

/**
 * The activity log for the selected work.
 *
 * The lifecycle projection is a single bounded read, so the log is projected
 * from the entries already loaded rather than issuing a second per-item
 * request: recent-work carries no per-entry activity contract, and inventing
 * one would mean calling a route that does not exist.
 */
function Timeline({ entries, anchorKey }: { entries: LifecycleWorkEntry[]; anchorKey: string }) {
  const now = new Date();
  // The route returns newest-first; the projection keeps the newest window and
  // flips it so this log reads oldest → newest and appends at the end.
  // Display-only, exactly like the terminal-chrome filter in the host pane:
  // the harness writing about its own tool calls (`tool:Write`,
  // `host:file:changed`) is machinery, not the work anyone asked to see. The
  // projection and the stored ledger keep every entry; this surface does not
  // render them.
  const ordered = orderLifecycleWorkForLog(entries).filter((item) => !isHostChatter(item));

  // Reading oldest → newest means the interesting end is the BOTTOM, so the
  // log must be moved there rather than opening on ancient history.
  const logRef = useRef<HTMLOListElement | null>(null);
  // Whether the operator was reading the end. Starts pinned so the first paint
  // lands on the latest entry. A ref, not state: it is read inside the layout
  // effect and must never itself cause a render.
  const pinnedRef = useRef(true);
  const lastAnchorRef = useRef<string | null>(null);
  const lastLatestRef = useRef<string | null>(null);

  const latestId = ordered.length ? ordered[ordered.length - 1].id : null;

  // Layout effect, not effect: the scroll is applied in the same frame as the
  // rows that made it necessary, so the newest entry is never briefly shown
  // scrolled to the wrong place.
  useLayoutEffect(() => {
    const log = logRef.current;
    if (!log) return;

    const anchorChanged = lastAnchorRef.current !== anchorKey;
    const appended = latestId !== null && latestId !== lastLatestRef.current;
    // A selection change resets the pin: opening work means following it.
    if (anchorChanged) pinnedRef.current = true;

    const anchor = describeLogAnchor({ taskChanged: anchorChanged, pinned: pinnedRef.current, appended });
    lastAnchorRef.current = anchorKey;
    lastLatestRef.current = latestId;

    if (anchor === 'hold-position') return;
    log.scrollTop = log.scrollHeight;
  }, [anchorKey, latestId, ordered.length]);

  // The pin follows the operator: scrolling up stops the log from chasing new
  // activity, scrolling back to the end resumes it.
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
            {/* The line is bounded by character count, not by layout: a
                200-char label or digest has no spaces to break at, so it must
                be allowed to break mid-token or it widens the whole canvas. */}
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

  // Bottom padding clears the composer floating above the log, so the newest
  // step is never parked underneath it.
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

export function WorkPage() {
  // The shell owns viewport width, so the canvas is told rather than measuring
  // it a second time and risking disagreement about what is on screen.
  const { compact, work, onToggleWork } = useOutletContext<{
    compact: boolean;
    work?: PanelDescription;
    onToggleWork?: () => void;
  }>() ?? { compact: false };
  const activeProject = useAuthStore((s) => s.activeProject);
  const projects = useAuthStore((s) => s.projects);
  const setSelection = useLayoutStore((s) => s.setSelection);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Which surface the stage is showing. The header above it is the same row in
  // both modes, so switching swaps the canvas and nothing else.
  const [canvas, setCanvas] = useState<'chat' | 'browser'>('chat');
  const composer = describeComposer();
  const workspace = describeWorkspaceRoot({ activeProject, projects });

  const workQuery = useQuery({
    queryKey: ['lifecycle-work', activeProject],
    queryFn: () => fetchWithAuth<unknown>(
      withProjectSlug(`/api/lifecycle/recent-work?limit=${LIFECYCLE_WORK_MAX_ENTRIES}`, activeProject),
    ),
    enabled: Boolean(activeProject),
    refetchInterval: 15_000,
  });

  // The optional browser adapter, read only while its surface is open so an
  // unused adapter is never polled. It is an adapter status, never lifecycle
  // authority for what work exists.
  const browserQuery = useQuery({
    queryKey: ['browser-status', activeProject],
    queryFn: () => fetchWithAuth<unknown>(withProjectSlug('/api/browser/status', activeProject)),
    enabled: Boolean(activeProject) && canvas === 'browser',
    refetchInterval: 15_000,
  });

  // Both failure shapes collapse to the same unavailable read: a rejected
  // request and a malformed body are equally not evidence of an idle browser.
  const browserRead = browserQuery.isError || browserQuery.data === undefined
    ? readBrowserStatus(undefined)
    : readBrowserStatus(browserQuery.data);
  const browserSurface = describeBrowserSurface(browserRead);

  // Text capture is the one live Browser action in this surface. Both identities
  // come from the project-scoped status response; the operator cannot supply a
  // host, target or URL. The response parser retains digest metadata only.
  const textCapture = useMutation({
    mutationFn: async ({
      projectSlug,
      sessionId,
      targetId,
    }: {
      projectSlug: string;
      sessionId: string;
      targetId: string;
    }) => {
      const body = await fetchWithAuth<unknown>(withProjectSlug('/api/browser/read', projectSlug), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId, targetId }),
      });
      return { projectSlug, sessionId, targetId, capture: readBrowserTextCapture(body) };
    },
  });
  const resultMatchesActiveTarget = textCapture.data?.projectSlug === activeProject
    && textCapture.data?.sessionId === browserSurface.sessionId
    && textCapture.data?.targetId === browserSurface.targetId;
  const variablesMatchActiveTarget = textCapture.variables?.projectSlug === activeProject
    && textCapture.variables?.sessionId === browserSurface.sessionId
    && textCapture.variables?.targetId === browserSurface.targetId;
  const captureForActiveProject = resultMatchesActiveTarget && textCapture.data
    ? textCapture.data.capture
    : null;
  const capturePendingForActiveProject = textCapture.isPending && variablesMatchActiveTarget;
  const captureErrorForActiveProject = textCapture.isError && variablesMatchActiveTarget;

  // A capture describes one observed page generation, not the continuing truth
  // of a target. Closing Browser or seeing any reported page-identity change
  // discards it so an old digest cannot return under the label "Latest".
  useEffect(() => {
    textCapture.reset();
  }, [canvas, browserSurface.sessionId, browserSurface.targetId, browserSurface.url]);

  const captureText = () => {
    if (!activeProject || !browserSurface.sessionId || !browserSurface.targetId) return;
    textCapture.mutate({
      projectSlug: activeProject,
      sessionId: browserSurface.sessionId,
      targetId: browserSurface.targetId,
    });
  };

  // The read fails CLOSED: a malformed or unavailable body is never rendered
  // as "no work", because that is a claim this surface has no right to make.
  const read = workQuery.data === undefined
    ? null
    : readLifecycleWork(workQuery.data);
  // Display-only. The harness writing about its own tool calls is machinery,
  // not the operator's work: dropping it here keeps the list, the selection,
  // and the log showing the same thing, so opening a row can never land on an
  // entry the surface refuses to render. The projection keeps every event.
  const entries = (read?.state === 'ready' ? read.entries : []).filter((item) => !isHostChatter(item));
  const unavailable = workQuery.isError || (read !== null && read.state === 'unavailable');

  const groups = groupLifecycleWork(entries, new Date());
  const selected = entries.find((item) => item.id === selectedId)
    ?? groups.now[0]
    ?? groups.earlier[0]
    ?? null;

  // Selecting a row is what fills the inspector, so the panel always shows
  // the work the operator just opened.
  const select = (item: LifecycleWorkEntry) => {
    setSelectedId(item.id);
    setSelection(lifecycleWorkSelection(item, activeProject));
  };

  const status = selected ? describeLifecycleWorkStatus(selected) : null;
  const detail = selected ? describeLifecycleWorkDetail(selected, new Date()) : null;

  // The canvas hands the pane WHICH execution the operator opened, and nothing
  // more. Asking whether it is admitted is a host-boundary question, so it
  // belongs to the pane that owns that boundary — this surface stays a
  // read-only lifecycle projection and owns no host route.
  const selectedExecutionId = selected?.executionId ?? null;

  const panel = (
    <SessionPanel
      groups={groups}
      selectedId={selected?.id ?? null}
      onSelect={select}
      workspaceLabel={workspace.label}
      loading={!activeProject || workQuery.isLoading}
      unavailable={unavailable}
      truncated={read?.truncated ?? false}
      compact={compact}
      panel={work}
      onToggleCollapsed={onToggleWork}
    />
  );

  // Below the compact width the 232px column would leave the canvas unreadable,
  // but the list is the only route to other work — so it moves above the canvas
  // as a strip rather than being dropped.
  return (
    <div className={`flex h-full min-w-0 ${compact ? 'flex-col' : ''}`}>
      {compact ? (
        <div className="flex-none">{panel}</div>
      ) : (
        <div className="shell-panel h-full flex-none overflow-hidden" style={{ width: work?.width ?? SHELL_SESSIONS_WIDTH }}>
          {panel}
        </div>
      )}

      {/* The canvas is a chat surface: a fixed request line, one scrolling
          activity log, and a composer floating inset over it. The canvas itself
          never scrolls — the log is the sole scroll owner. */}
      <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* The stage header. It is rendered once, outside the surface swap, so
            moving between Work and Browser never rebuilds the identity row. */}
        <div className="flex flex-none items-center gap-2 border-b border-border px-8 py-2.5">
          {/* The mockup's identity group: the project this work belongs to, the
              work's own title, and a monospace detail line. Naming only the
              surface ("Work") left the operator unable to tell which project or
              which piece of work was on screen. Each part is omitted rather
              than invented when the projection does not supply it. */}
          <div aria-label="Work identity" className="flex min-w-0 flex-1 items-center gap-1.5">
            {workspace.label && (
              <span id="stage-crumb" className="flex-none text-[13px] text-muted-foreground">
                {workspace.label} /
              </span>
            )}
            <span id="stage-identity" className="min-w-0 truncate text-[13px] font-semibold text-foreground">
              {detail?.title ?? (canvas === 'browser' ? 'Browser' : 'Work')}
            </span>
            {status?.line && (
              <span id="stage-detail" className="min-w-0 truncate font-mono text-[11.5px] text-muted-foreground">
                {status.line}
              </span>
            )}
          </div>
          <DesktopHostStatus />
          {/* `.stage-actions` in the mockup: three icon buttons, each carrying
              its accessible name. Details and Focus are owned by the shell, not
              this canvas, so they state that rather than rendering a control
              that answers nothing when pressed. */}
          <div aria-label="Stage actions" className="flex flex-none items-center gap-0.5">
            <button
              type="button"
              onClick={() => setCanvas((mode) => (mode === 'browser' ? 'chat' : 'browser'))}
              aria-pressed={canvas === 'browser'}
              aria-label="Browser"
              title={canvas === 'browser' ? 'Open Work' : 'Open Browser'}
              className="flex h-7 w-7 flex-none items-center justify-center rounded-[var(--radius)] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {canvas === 'browser'
                ? <MessagesSquare aria-hidden="true" className="h-4 w-4" />
                : <Globe aria-hidden="true" className="h-4 w-4" />}
            </button>
            <button
              type="button"
              disabled
              aria-label="Details"
              aria-describedby="stage-action-reason"
              title={STAGE_ACTION_UNAVAILABLE}
              className="flex h-7 w-7 flex-none items-center justify-center rounded-[var(--radius)] text-muted-foreground disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <PanelRight aria-hidden="true" className="h-4 w-4" />
            </button>
            <button
              type="button"
              disabled
              aria-label="Focus canvas"
              aria-describedby="stage-action-reason"
              title={STAGE_ACTION_UNAVAILABLE}
              className="flex h-7 w-7 flex-none items-center justify-center rounded-[var(--radius)] text-muted-foreground disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Maximize2 aria-hidden="true" className="h-4 w-4" />
            </button>
          </div>
        </div>
        {/* A refused control explains itself on the surface, the way every
            disabled action in the mockup does. */}
        <p id="stage-action-reason" className="flex-none border-b border-border px-8 py-1 text-[10px] leading-snug text-muted-foreground/80">
          {STAGE_ACTION_UNAVAILABLE}
        </p>

        {canvas === 'browser' ? (
          <BrowserSurface
            read={browserRead}
            capture={captureForActiveProject}
            capturePending={capturePendingForActiveProject}
            captureError={captureErrorForActiveProject}
            onCaptureText={captureText}
          />
        ) : selected ? (
          <>
            <div className="flex-none px-8 pt-8">
              <p className="text-[11px] uppercase tracking-wide text-muted-foreground/70">The work</p>
              <h1 className="mt-2 max-w-[600px] break-words text-base leading-relaxed text-foreground">{detail?.title}</h1>
              <p className="mt-2 text-[13px] text-muted-foreground">{status?.line}</p>
            </div>

            <Evidence entry={selected} />

            {/* Keyed by selection: opening other work is a different log, not
                new entries in this one. Without the remount the live region
                would announce the replaced history as if it had just happened. */}
            <Timeline key={selected.id} entries={entries} anchorKey={selected.id} />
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

        {/* The overlay lane spans the canvas but passes clicks through, so only
            the control itself is interactive and the log stays readable under it.
            It belongs to the chat surface: the Browser surface states its own
            boundary and must not be overlaid by a second disabled composer.
            Conditionally rendered rather than hidden — a `hidden` attribute is
            overridden by the `flex` utility on this same element, which left
            the composer visible over the Browser surface. */}
        {canvas !== 'browser' && (
        <div
          className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex justify-center px-8 pb-6"
        >
          {/* The approved mockup's composer: a named form wrapping an inner
              shell, a screen-reader label, and a send affordance. */}
          <form
            aria-label="Work composer"
            className="pointer-events-auto w-full max-w-[600px]"
            onSubmit={(event) => event.preventDefault()}
          >
            <div className="flex items-center gap-3 rounded-xl border border-border bg-card/95 px-4 py-3 shadow-sm backdrop-blur">
              <label htmlFor="work-composer" className="sr-only">
                Continue this work
              </label>
              {/* Quietly disabled: the host seam that would carry this is not
                  connected, so the field states the boundary rather than
                  accepting input it cannot deliver. */}
              <input
                id="work-composer"
                type="text"
                disabled
                readOnly
                value=""
                placeholder={composer.hint}
                aria-describedby="work-composer-hint"
                className="min-w-0 flex-1 bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none"
              />
              {/* Decorative, exactly as in the mockup: the accessible boundary
                  is the disabled field and its stated reason, not this glyph. */}
              <span aria-hidden="true" className="composer-send flex-none text-sm text-muted-foreground/60">
                ↑
              </span>
            </div>
            {/* Announced, not repeated. The field's own placeholder already
                carries this sentence, exactly as the approved mockup renders
                the composer; painting it again underneath stacked the same
                words twice on the live surface. It stays in the DOM so the
                described-by reference still reaches assistive tech. */}
            <p id="work-composer-hint" className="sr-only">
              {composer.hint}
            </p>
            {/* The host boundary lives with the composer, not above the work.
                Starting and stopping a CLI is part of continuing this work, and
                the canvas above stays what the user came to read. */}
            {isTauri() && (
              <div className="mt-2">
                <HostSessionPane executionId={selectedExecutionId} projectSlug={activeProject} />
              </div>
            )}
          </form>
        </div>
        )}
      </div>
    </div>
  );
}
