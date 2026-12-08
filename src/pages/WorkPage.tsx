// The orchestration canvas.
//
// Reads the trusted, project-scoped lifecycle contract through the shell's
// single `useLifecycleWork` read:
//   GET /api/lifecycle/recent-work?projectSlug=<slug>&limit=<n>
//
// That route is lifecycle authority. Unlike the browser adapter queue — an
// optional trusted adapter that is deliberately NOT rendered here — it resolves
// its project from the query string, so the slug is sent explicitly and the
// service still proves the identity against its own registration authority.
//
// The work column that lists those entries is shell chrome, not part of this
// page: the approved mockup keeps it beside every section. This canvas renders
// the activity of whichever row that column has open.
//
// Starting, continuing and cancelling work all require the trusted host seam,
// which is not wired. The composer states that instead of offering a control.

import React, { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useLocation, useOutletContext } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ArrowUp, Globe, Loader, Maximize2, MessagesSquare, Minimize2, PanelRight, PanelRightClose, Play } from 'lucide-react';
import { isTauri } from '@tauri-apps/api/core';
import { useAuthStore } from '@/stores/authStore';
import { fetchWithAuth, withProjectSlug } from '@/lib/api';
import { SHELL_STAGE_HEADER_HEIGHT } from '@/lib/shell-design';
import { useLifecycleWork } from '@/lib/use-lifecycle-work';
import { BrowserSurface } from '@/components/workspace/BrowserSurface';
import { DesktopHostStatus } from '@/components/workspace/DesktopHostStatus';
import { AgentDesk } from '@/components/workspace/AgentDesk';
import { HostSessionPane } from '@/components/workspace/HostSessionPane';
import { describeBrowserSurface, readBrowserStatus, readBrowserTextCapture } from '@/lib/browser-capture';
import {
  describeComposer,
  describeLifecycleWorkDetail,
  describeLifecycleWorkStatus,
  describeLifecycleWorkStep,
  describeLogAnchor,
  HOST_NOT_CONNECTED,
  isHostChatter,
  isNearBottom,
  orderLifecycleWorkForLog,
  selectWorkActivity,
  type LifecycleWorkEntry,
} from '@/lib/work-canvas';
import { NOT_ADMITTED, submittedInput, type ComposerConnection, type HostIdentity } from '@/lib/host-session';
import {
  describeSessionLauncher,
  startDesktopSession,
} from '@/lib/desktop-session-start';
import { resolveWorkSurfaceMode } from '@/lib/host-control-surface';
import type { SendableControl } from '@/components/workspace/HostSessionPane';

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

export function WorkPage(): React.JSX.Element {
  const location = useLocation();
  // Details and Focus are shell state, so the shell hands this canvas both the
  // state and the way to change it. The work column it affects is the shell's
  // own chrome now, which is why no panel geometry is read here.
  const {
    details,
    onToggleDetails,
    focus,
    onToggleFocus,
  } = useOutletContext<{
    details?: { open: boolean; available: boolean };
    onToggleDetails?: () => void;
    focus?: { active: boolean; toggleLabel: string };
    onToggleFocus?: () => void;
  }>() ?? {};
  const activeProject = useAuthStore((s) => s.activeProject);
  // The SAME read the shell's work column uses, by cache key — one request,
  // one selection. The column is chrome now, so this page renders only the
  // canvas for whichever row that column has open.
  const { entries, selected, unavailable, workspaceLabel } = useLifecycleWork(location.pathname);
  // Which surface the stage is showing. The header above it is the same row in
  // both modes, so switching swaps the canvas and nothing else.
  const [canvas, setCanvas] = useState<'chat' | 'browser'>('chat');
  const [diagnosticsOpen, setDiagnosticsOpen] = React.useState(false);
  // The draft is the operator's, so it lives here and survives a refused send.
  // Clearing it on a refusal would look like the message went somewhere.
  const [draft, setDraft] = useState('');
  const [sendRefusal, setSendRefusal] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [createdExecutionId, setCreatedExecutionId] = useState<string | null>(null);
  const [startingSession, setStartingSession] = useState(false);
  const [sessionRefusal, setSessionRefusal] = useState<string | null>(null);
  const [composerConnection, setComposerConnection] = useState<(ComposerConnection & {
    hostPresent: boolean;
    send: ((operation: SendableControl | 'input', identity: HostIdentity, body?: { text: string }) => Promise<boolean>) | null;
  }) | null>(null);
  const composingRef = useRef(false);

  // The pane owns host/admission/session state. It reports the same input
  // availability its controls use, so the composer never hardcodes either
  // direction and never grows a second opinion about whether the PTY can take a
  // write.
  const composer = describeComposer({
    draft,
    hostConnected: composerConnection?.hostConnected ?? false,
    sending,
  });

  const submitDraft = async (event?: { preventDefault: () => void }) => {
    event?.preventDefault();
    const text = submittedInput(draft);
    if (!text) return;
    const identity = composerConnection?.identity;
    const send = composerConnection?.send;
    if (!composer.canSend || !identity || !send) {
      setSendRefusal(composer.refusal);
      return;
    }
    setSendRefusal(null);
    setSending(true);
    const accepted = await send('input', identity, { text });
    setSending(false);
    // A cleared field asserts delivery. Keep the operator's draft unless the
    // host said the write itself was accepted; a refusal updates the pane with
    // its frozen reason and this field remains exactly as typed.
    if (accepted) setDraft('');
  };

  const startSession = async () => {
    if (startingSession) return;
    setSessionRefusal(null);
    setStartingSession(true);
    const result = await startDesktopSession();
    setStartingSession(false);
    if (!result.ok) {
      // Keep the frozen refusal vocabulary. Transport absence has its existing
      // composer sentence; every answered non-admission keeps the existing
      // admission sentence. Service reason tokens are not user-facing copy.
      setSessionRefusal(result.reason === HOST_NOT_CONNECTED ? HOST_NOT_CONNECTED : NOT_ADMITTED);
      return;
    }
    // The service named this identity after registering it. Selecting it now
    // makes Start reachable immediately; the 15-second recent-work refresh is
    // confirmation/history, not a delay in the control path.
    setCreatedExecutionId(result.executionId);
  };

  // A new draft clears the previous refusal: the reason described the attempt
  // that just failed, not the sentence being typed now.
  useEffect(() => {
    setSendRefusal(null);
  }, [draft]);

  // The pane can unmount when the operator opens Browser. Clear the observed
  // connection then rather than leaving the hidden host surface capable of
  // sending through a stale function if the chat composer later reappears.
  const receiveComposerConnection = useCallback((connection: ComposerConnection & {
    hostPresent: boolean;
    send: ((operation: SendableControl | 'input', identity: HostIdentity, body?: { text: string }) => Promise<boolean>) | null;
  }) => {
    setComposerConnection(connection);
  }, []);
  useEffect(() => {
    if (canvas === 'browser') setComposerConnection(null);
  }, [canvas]);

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

  const status = selected ? describeLifecycleWorkStatus(selected) : null;
  const detail = selected ? describeLifecycleWorkDetail(selected, new Date()) : null;

  // The canvas hands the pane WHICH execution the operator opened, and nothing
  // more. Asking whether it is admitted is a host-boundary question, so it
  // belongs to the pane that owns that boundary — this surface stays a
  // read-only lifecycle projection and owns no host route.
  const selectedExecutionId = createdExecutionId ?? selected?.executionId ?? null;
  const launcher = describeSessionLauncher({
    hostPresent: composerConnection?.hostPresent ?? false,
    executionId: selectedExecutionId,
    // An execution id outlives its process. Measured on the live window:
    // pressing Close left Start disabled, Close disabled, the composer back to
    // its refusal and NO launcher — the stale id read as "work is open". The
    // pane owns the session, so the pane says when it is over.
    ended: composerConnection?.ended ?? false,
    starting: startingSession,
  });
  const surface = resolveWorkSurfaceMode({
    isTauri: isTauri(),
    canvas,
    showDiagnostics: diagnosticsOpen,
  });

  // The work column is the shell's chrome now, so this page is the canvas
  // alone. Focus still lives in the stage header here because it belongs to
  // the canvas being read, but the column it removes is rendered by the shell.
  return (
    <div className="flex h-full min-w-0">
      {/* The canvas is a chat surface: a fixed request line, one scrolling
          activity log, and a composer floating inset over it. The canvas itself
          never scrolls — the log is the sole scroll owner. */}
      <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* The stage header. It is rendered once, outside the surface swap, so
            moving between Work and Browser never rebuilds the identity row. */}
        {/* The mockup's `.stage-head{height:44px}`. The Details overlay
            anchors to this same constant, so the two cannot drift into a
            visible seam. */}
        <div
          className="flex flex-none items-center gap-2 border-b border-border px-8"
          style={{ height: SHELL_STAGE_HEADER_HEIGHT }}
        >
          {/* The mockup's identity group: the project this work belongs to, the
              work's own title, and a monospace detail line. Naming only the
              surface ("Work") left the operator unable to tell which project or
              which piece of work was on screen. Each part is omitted rather
              than invented when the projection does not supply it. */}
          <div aria-label="Work identity" className="flex min-w-0 flex-1 items-center gap-1.5">
            {workspaceLabel && (
              <span id="stage-crumb" className="flex-none text-[13px] text-muted-foreground">
                {workspaceLabel} /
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
              its accessible name. Details and Focus are shell state, and the
              shell now hands this canvas both the state and the way to change
              it, so they are controls rather than explanations. */}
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
            {/* The icon names the state it will move to, so the control is
                readable without reading its tooltip. */}
            <button
              type="button"
              onClick={onToggleDetails}
              disabled={!onToggleDetails || !details?.available}
              aria-pressed={Boolean(details?.open)}
              aria-label={details?.open ? 'Close Details' : 'Open Details'}
              title={details?.open ? 'Close Details' : 'Open Details'}
              className="flex h-7 w-7 flex-none items-center justify-center rounded-[var(--radius)] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {details?.open
                ? <PanelRightClose aria-hidden="true" className="h-4 w-4" />
                : <PanelRight aria-hidden="true" className="h-4 w-4" />}
            </button>
            <button
              type="button"
              onClick={onToggleFocus}
              disabled={!onToggleFocus}
              aria-pressed={Boolean(focus?.active)}
              aria-label={focus?.active ? 'Exit focus' : 'Focus canvas'}
              title={focus?.active ? 'Exit focus' : 'Focus canvas'}
              className="flex h-7 w-7 flex-none items-center justify-center rounded-[var(--radius)] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {focus?.active
                ? <Minimize2 aria-hidden="true" className="h-4 w-4" />
                : <Maximize2 aria-hidden="true" className="h-4 w-4" />}
            </button>
          </div>
        </div>

        {/* The overlay lane spans the canvas but passes clicks through, so only
            the control itself is interactive and the log stays readable under it.
            It belongs to the chat surface: the Browser surface states its own
            boundary and must not be overlaid by a second disabled composer.
            Conditionally rendered rather than hidden — a `hidden` attribute is
            overridden by the `flex` utility on this same element, which left
            the composer visible over the Browser surface. On the desktop stage
            the desk owns the only composer, so this overlay is omitted. */}
        {canvas !== 'browser' && (
          surface.hideLegacyComposer ? null : (
        <div
          className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex justify-center px-8 pb-6"
        >
          {/* The approved mockup's composer: a named form wrapping an inner
              shell, a screen-reader label, and a send affordance. */}
          <form
            aria-label="Work composer"
            className="pointer-events-auto w-full max-w-[600px]"
            onSubmit={submitDraft}
          >
            <div className="flex items-end gap-3 rounded-xl border border-border bg-card/95 px-4 py-3 shadow-sm backdrop-blur">
              <label htmlFor="work-composer" className="sr-only">
                Continue this work
              </label>
              {/* A textarea, not an input, because Shift+Enter has to be able
                  to produce a newline. Enter sends; an IME composition never
                  does, since committing a candidate is not sending. */}
              <textarea
                id="work-composer"
                rows={1}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onCompositionStart={() => { composingRef.current = true; }}
                onCompositionEnd={() => { composingRef.current = false; }}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter' || event.shiftKey) return;
                  // `isComposing` where the browser reports it, the ref
                  // everywhere else. Either means the key belongs to the
                  // input method rather than to this form.
                  if (event.nativeEvent.isComposing || composingRef.current) return;
                  event.preventDefault();
                  submitDraft();
                }}
                placeholder={composer.hint}
                aria-describedby="work-composer-hint"
                className="max-h-32 min-w-0 flex-1 resize-none bg-transparent text-sm leading-5 text-foreground placeholder:text-muted-foreground focus-visible:outline-none"
              />
              {/* One action, reached by this control or by Enter. It carries
                  the boundary: the field stays writable, and pressing send
                  when nothing can carry the draft states one reason. */}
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
            {/* The one refusal, shown only after the operator actually tried to
                send. Stating it before then would be the standing paragraph
                the PM rejected, just relocated. */}
            {sendRefusal && (
              <p role="status" className="mt-1.5 px-1 text-[11px] leading-snug text-muted-foreground">
                {sendRefusal}
              </p>
            )}
            {/* Announced, not repeated. The field's own placeholder already
                carries this sentence, exactly as the approved mockup renders
                the composer; painting it again underneath stacked the same
                words twice on the live surface. It stays in the DOM so the
                described-by reference still reaches assistive tech. */}
            <p id="work-composer-hint" className="sr-only">
              {composer.hint}
            </p>
          </form>
        </div>
          )
        )}

        {canvas === 'browser' ? (
          <BrowserSurface
            read={browserRead}
            capture={captureForActiveProject}
            capturePending={capturePendingForActiveProject}
            captureError={captureErrorForActiveProject}
            onCaptureText={captureText}
          />
        ) : surface.primarySurface === 'acp_desk' ? (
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
            <div className="flex-none border-t border-border px-4 py-2">
              <button
                type="button"
                aria-expanded={diagnosticsOpen}
                aria-controls={surface.mountDiagnosticsPane ? 'host-pty-diagnostics' : undefined}
                onClick={() => setDiagnosticsOpen((open) => !open)}
                className="text-[12px] text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                Host PTY Diagnostics
              </button>
              {surface.mountDiagnosticsPane ? (
                <div id="host-pty-diagnostics" className="mt-2">
                  {launcher.offered && (
                    <div className="mb-2 flex items-center gap-2">
                      <button
                        type="button"
                        disabled={!launcher.enabled}
                        aria-label={launcher.label}
                        title={launcher.refusal ?? launcher.label}
                        onClick={() => { void startSession(); }}
                        className="flex h-7 w-7 flex-none items-center justify-center rounded-[var(--radius)] border border-border text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:bg-transparent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        {startingSession
                          ? <Loader aria-hidden="true" className="h-4 w-4 animate-spin" />
                          : <Play aria-hidden="true" className="h-4 w-4" />}
                      </button>
                      {(sessionRefusal ?? launcher.refusal) && (
                        <span className="min-w-0 flex-1 text-[10px] leading-snug text-muted-foreground/80">
                          {sessionRefusal ?? launcher.refusal}
                        </span>
                      )}
                    </div>
                  )}
                  <HostSessionPane
                    executionId={selectedExecutionId}
                    projectSlug={activeProject}
                    onConnectionChange={receiveComposerConnection}
                  />
                </div>
              ) : null}
            </div>
          </div>
        ) : (<>
        {selected ? (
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
            {/* The activity of THIS work, not the project's whole log. */}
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
        </>)}
      </div>
    </div>
  );
}
