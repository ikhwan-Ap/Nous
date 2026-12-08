import React from 'react';
import { useQuery } from '@tanstack/react-query';
import { Loader, Play, Square, X, type LucideIcon } from 'lucide-react';
import {
  describeComposerConnection, describeControls, describePrimaryControl, describeSession, emptySession,
  type ComposerConnection, type ControlAvailability, type ControlName, type HostIdentity, type HostSession,
  type PrimaryAction,
} from '@/lib/host-session';
import { useHostSession } from '@/lib/use-host-session';
import { displayableOutput } from '@/lib/terminal-text';
import { readAdmissionStatus, type AdmissionStatus } from '@/lib/host-admission';
import { fetchWithAuth, withProjectSlug } from '@/lib/api';

/**
 * Minimal live host output pane.
 *
 * Renders whatever session exists on the bridge's output/event stream as
 * plain, monospace text — never HTML, never terminal-escape interpretation.
 * The session is bound from the server's admission answer for the work the
 * operator opened; with no admitted answer the honest resting state is "no
 * session", never an invented one.
 *
 * Terminal device-status queries ARE answered: `useHostSession` wires
 * `@/lib/device-status` to the bounded terminal-reply channel, so a CLI that
 * opens with a cursor-position query is unblocked rather than left silent. See
 * NOUS_TAURI_HOST_ADAPTER_V1.md, "Renderer obligation: terminal queries".
 *
 * Ceiling: pressing Start does reach the host, and its answer — including a
 * refusal and that refusal's reason — is rendered. It does not follow that a
 * CLI runs: the native route still declines a schemaVersion 2 start with
 * `context_incomplete` because no bounded transport delivers that context yet.
 * The pane must keep showing the refusal as a refusal until one does.
 */
/**
 * Placeholder identity for the unbound case.
 *
 * `describeControls` reasons over a session's phase, and with nothing bound
 * there is no session to reason over. An idle placeholder is the honest stand
 * in: every ownership predicate reads false, so the controls refuse for the
 * real reason (no admission, no bridge) rather than for a fabricated one.
 * These values never reach the host — nothing is sent while unbound.
 */
const UNBOUND: HostIdentity = { projectId: '', sessionId: '', executionId: '' };
const UNBOUND_EPOCH = '';

const CONTROL_LABEL: Record<ControlName, string> = {
  start: 'Start', input: 'Input', interrupt: 'Interrupt', close: 'Close',
};
/**
 * The approved mockup renders every stage action as an icon button carrying its
 * accessible name — it contains no "Start"/"Stop"/"Resume" text at all. The
 * accessible name carries the meaning; the glyph is decorative.
 *
 * One icon per state of the single primary control, not one per operation:
 * `start` and `interrupt` are the two directions of the same control, and
 * `none` is the waiting state while a requested close has not been observed.
 */
const PRIMARY_ICON: Record<PrimaryAction, LucideIcon> = {
  start: Play, interrupt: Square, none: Loader,
};
const CloseIcon = X;

/**
 * Binds the pane to the execution the server admitted — and to nothing else.
 *
 * Every precondition is the server's, not the renderer's: an admission it
 * declined, an answer that named no execution, or a host that reported no epoch
 * all bind nothing. Extracted from the component so the rule is testable
 * without a DOM, since it decides which process a control can address.
 */
export function bindAdmittedSession(
  status: AdmissionStatus,
  hostEpoch: string,
  bind: (identity: HostIdentity, hostEpoch: string) => void,
): void {
  if (!status.admitted || !status.identity || !hostEpoch) return;
  bind(status.identity, hostEpoch);
}

/** What the pane may ask the host to do. `input` needs text and is not here. */
export type SendableControl = Exclude<ControlName, 'input'>;

/**
 * Sends ONE control, and only when the projection says it is available.
 *
 * The rendered availability and the sent operation come from the same
 * `describeControls` result, so a control the pane shows as refused cannot
 * reach the host by another path. With no bound session there is no identity to
 * address, and nothing is sent: the unbound placeholder names no process.
 *
 * Extracted from the component so this rule is testable without a DOM — it
 * decides whether a real CLI process is signalled.
 */
export async function sendControl(
  name: SendableControl,
  controls: Record<ControlName, ControlAvailability>,
  session: HostSession | null,
  send: (operation: SendableControl, identity: HostIdentity) => Promise<boolean>,
): Promise<boolean> {
  if (!session || !controls[name].enabled) return false;
  return send(name, session.identity);
}

export interface HostSessionPaneProps {
  /** Which execution the operator opened, from the lifecycle projection. */
  executionId?: string | null;
  /** Project scope for the read. The route proves this identity itself. */
  projectSlug?: string | null;
  /**
   * Reports the live composer boundary upward.
   *
   * The pane owns the host session, and the composer lives in the canvas above
   * it, so the fact "an input write would be accepted, to THIS identity" has to
   * travel between them. It travels as an observation, not as a route: the
   * canvas still cannot reach the host except through the `send` handed here.
   */
  onConnectionChange?: (connection: ComposerConnection & {
    hostPresent: boolean;
    send: ((operation: SendableControl | 'input', identity: HostIdentity, body?: { text: string }) => Promise<boolean>) | null;
  }) => void;
}

/**
 * The pane owns the host boundary, so the admission read lives here.
 *
 * The lifecycle canvas hands over an execution id and nothing more: it is a
 * read-only projection of what work exists and holds no host route, so a
 * second surface can never acquire a path to an owned process.
 */
export function HostSessionPane({
  executionId = null, projectSlug = null, onConnectionChange,
}: HostSessionPaneProps = {}) {
  const { hostPresent, session, hostEpoch, bind, send } = useHostSession();

  const admissionQuery = useQuery({
    queryKey: ['host-admission', projectSlug, executionId],
    queryFn: () => fetchWithAuth<unknown>(withProjectSlug(
      `/api/host-control/admission-status?executionId=${encodeURIComponent(executionId ?? '')}`,
      projectSlug,
    )),
    enabled: Boolean(projectSlug) && Boolean(executionId),
  });
  // A failed request is not a refusal the server gave. Reporting it as one
  // would name a decision no authority made.
  const admission: AdmissionStatus | undefined = admissionQuery.isError
    ? { admitted: false, identity: null, reason: 'unreadable_response' }
    : admissionQuery.data === undefined ? undefined : readAdmissionStatus(admissionQuery.data);
  const admitted = admission?.admitted === true;
  // A previous execution can remain in the shared store until the new
  // admission answer binds. It must not leak input availability or output into
  // the newly-selected pane during that window.
  const activeSession = executionId && session?.identity.executionId === executionId
    ? session
    : null;

  // Bind when the admitted identity or the host epoch actually changes. A
  // rebind to the same identity is a no-op in the reducer, but repeating it on
  // every render would still churn; a changed epoch means a restarted host,
  // which is a different process and must not inherit this pane's session.
  React.useEffect(() => {
    if (!admission) return;
    bindAdmittedSession(admission, hostEpoch ?? '', bind);
  }, [admission?.identity?.projectId, admission?.identity?.sessionId,
    admission?.identity?.executionId, admission?.admitted, hostEpoch]);

  // The composer's boundary, derived from the SAME availability the controls
  // render. Reported upward rather than recomputed there, so the field and the
  // pane can never disagree about whether the host would take a write.
  const connection = describeComposerConnection({ hostPresent, admitted, session: activeSession });
  React.useEffect(() => {
    onConnectionChange?.({ ...connection, hostPresent, send: hostPresent ? send : null });
  }, [connection.hostConnected, connection.ended, connection.identity?.projectId,
    connection.identity?.sessionId, connection.identity?.executionId, hostPresent, send]);

  // With no execution there is nothing for the host-control pane to address.
  // Its hook remains mounted so the New Session affordance above can learn
  // whether a host exists, but no dead Start control is rendered beside it.
  if (!executionId) return null;

  return (
    <HostSessionPaneView
      hostPresent={hostPresent}
      session={activeSession}
      admitted={admitted}
      // Start also needs the admission bridge, which only exists once the host
      // has reported an epoch to this window.
      startCapable={admitted && Boolean(hostEpoch)}
      onControl={send}
    />
  );
}

export interface HostSessionPaneViewProps {
  hostPresent: boolean;
  session: HostSession | null;
  /** Whether Nous has admitted this work. No admission, no start. */
  admitted?: boolean;
  /** Whether the desktop admission bridge is connected. */
  startCapable?: boolean;
  /**
   * Sends one control to the host. Absent, the pane renders availability and
   * presses nothing — which is what a view rendered without a host does.
   */
  onControl?: (operation: SendableControl, identity: HostIdentity) => Promise<boolean>;
}

export function HostSessionPaneView({
  hostPresent, session, admitted = false, startCapable = false, onControl,
}: HostSessionPaneViewProps): React.JSX.Element {
  // Project the real availability rather than one blanket refusal. The pane
  // used to claim "Controls are not wired in this build", which named the
  // wrong cause: describeControls already distinguishes an absent host from
  // unadmitted work from a missing bridge, and only one of those is something
  // the user can act on.
  const resolved = session ?? emptySession(UNBOUND, UNBOUND_EPOCH);
  const controls = describeControls({ hostPresent, admitted, startCapable, session: resolved });
  // The one control the operator can act on right now, and the one reason if
  // they cannot. A projection of the same availabilities above, not a second
  // authority over them.
  const primary = describePrimaryControl({ hostPresent, admitted, startCapable, session: resolved });
  const PrimaryIcon = PRIMARY_ICON[primary.action];
  // `none` is a state, not an operation: while the session is closing there is
  // no next legal action to send. Narrowing here rather than inside the handler
  // is what keeps the send seam typed to operations the host actually accepts,
  // so an unsendable state can never reach it.
  const primaryOperation: SendableControl | null = primary.action === 'none' ? null : primary.action;

  return (
    <section aria-label="Live host output" className="flex min-h-0 flex-col gap-2">
      {/* With nothing bound there is no session status to report, and the
          composer above already states that the host is not connected.
          Printing "No session is bound." here repeated the same fact a third
          time; the controls below still carry their own refusal reasons. */}
      {session && (
        <p className="text-[11px] text-muted-foreground">{describeSession(session)}</p>
      )}
      {session?.lastRefusal && (
        <p role="status" className="text-[11px] text-muted-foreground">
          Control refused: {session.lastRefusal}.
        </p>
      )}
      {session?.lastAnswer && (
        <p role="status" className="text-[11px] text-muted-foreground">
          Host replied: {session.lastAnswer}. No new transition was requested.
        </p>
      )}
      {/* A stream, not a terminal panel. The mockup reads top to bottom in one
          column; a bordered box with its own scrollbar and muted ground is the
          terminal widget this product deliberately does not show. An empty
          stream renders nothing rather than announcing its own emptiness. */}
      <ol
        aria-label="Host output"
        className="min-h-0 font-mono text-[11.5px] leading-relaxed text-foreground"
      >
        {!session || session.chunks.length === 0 ? null : (
          session.chunks.map((chunk) => {
            if (!('text' in chunk)) {
              return <li key={chunk.sequence} aria-label="Output lost" className="italic text-muted-foreground">… output lost …</li>;
            }
            // Display-only: the store keeps exactly what the host sent. What is
            // dropped here is the CLI's own startup chrome and control
            // sequences — the host getting itself running, which is not the
            // output anyone asked for. A chunk that was nothing but chrome
            // renders nothing rather than an empty row.
            const text = displayableOutput(chunk.text);
            if (!text) return null;
            return <li key={chunk.sequence} className="whitespace-pre-wrap break-words">{text}</li>;
          })
        )}
      </ol>
      {/* One stateful control, plus Close.
          Start and stop are one direction, so they share one button whose icon
          and name change with the state. Input is not here at all: input is the
          composer field and the Enter key. Close stays separate because ending
          the process is genuinely not the same act as stopping a turn. */}
      <div aria-label="Host controls" className="flex items-center gap-2">
        <button
          type="button"
          disabled={!primary.enabled}
          title={primary.hint}
          aria-label={primary.label}
          aria-describedby={primary.refusal ? 'host-control-reason' : undefined}
          onClick={!primaryOperation || !onControl
            ? undefined
            : () => { void sendControl(primaryOperation, controls, session, onControl); }}
          className="flex h-7 w-7 flex-none items-center justify-center rounded-[var(--radius)] border border-border text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:bg-transparent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <PrimaryIcon aria-hidden="true" className="h-4 w-4" />
        </button>
        {/* Close carries its meaning in its tooltip only. A second visible
            reason here is what made the pane print four sentences at once. */}
        <button
          type="button"
          disabled={!controls.close.enabled}
          title={controls.close.hint}
          aria-label={CONTROL_LABEL.close}
          onClick={!onControl
            ? undefined
            : () => { void sendControl('close', controls, session, onControl); }}
          className="flex h-7 w-7 flex-none items-center justify-center rounded-[var(--radius)] border border-border text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:bg-transparent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <CloseIcon aria-hidden="true" className="h-4 w-4" />
        </button>
        {/* The one reason, for the one control that is refused. */}
        {primary.refusal && (
          <span
            id="host-control-reason"
            data-host-refusal
            className="min-w-0 flex-1 text-[10px] leading-snug text-muted-foreground/80"
          >
            {primary.refusal}
          </span>
        )}
      </div>
    </section>
  );
}
