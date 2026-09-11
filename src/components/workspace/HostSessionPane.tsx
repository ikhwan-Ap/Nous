import React from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  describeControls, describeSession, emptySession,
  type ControlAvailability, type ControlName, type HostIdentity, type HostSession,
} from '@/lib/host-session';
import { useHostSession } from '@/lib/use-host-session';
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

const CONTROL_ORDER: ControlName[] = ['start', 'input', 'interrupt', 'close'];
const CONTROL_LABEL: Record<ControlName, string> = {
  start: 'Start', input: 'Input', interrupt: 'Interrupt', close: 'Close',
};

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
}

/**
 * The pane owns the host boundary, so the admission read lives here.
 *
 * The lifecycle canvas hands over an execution id and nothing more: it is a
 * read-only projection of what work exists and holds no host route, so a
 * second surface can never acquire a path to an owned process.
 */
export function HostSessionPane({ executionId = null, projectSlug = null }: HostSessionPaneProps = {}) {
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

  // Bind when the admitted identity or the host epoch actually changes. A
  // rebind to the same identity is a no-op in the reducer, but repeating it on
  // every render would still churn; a changed epoch means a restarted host,
  // which is a different process and must not inherit this pane's session.
  React.useEffect(() => {
    if (!admission) return;
    bindAdmittedSession(admission, hostEpoch ?? '', bind);
  }, [admission?.identity?.projectId, admission?.identity?.sessionId,
    admission?.identity?.executionId, admission?.admitted, hostEpoch]);

  return (
    <HostSessionPaneView
      hostPresent={hostPresent}
      session={session}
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
  const controls = describeControls({
    hostPresent, admitted, startCapable, session: session ?? emptySession(UNBOUND, UNBOUND_EPOCH),
  });

  return (
    <section aria-label="Live host output" className="flex min-h-0 flex-col gap-2">
      <p className="text-[11px] text-muted-foreground">
        {session ? describeSession(session) : 'No session is bound.'}
      </p>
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
      <ol
        aria-label="Host output"
        className="min-h-0 max-h-64 overflow-y-auto rounded-[var(--radius)] border border-border bg-muted/30 p-2 font-mono text-[11.5px] leading-relaxed text-foreground scrollbar-thin"
      >
        {!session || session.chunks.length === 0 ? (
          <li className="text-muted-foreground">No output yet.</li>
        ) : (
          session.chunks.map((chunk) => (
            'text' in chunk
              ? <li key={chunk.sequence} className="whitespace-pre-wrap break-words">{chunk.text}</li>
              : <li key={chunk.sequence} aria-label="Output lost" className="italic text-muted-foreground">… output lost …</li>
          ))
        )}
      </ol>
      <div className="flex flex-wrap gap-2">
        {CONTROL_ORDER.map((name) => (
          <button
            key={name}
            type="button"
            disabled={!controls[name].enabled}
            title={controls[name].hint}
            aria-label={CONTROL_LABEL[name]}
            // `input` needs text this pane does not collect yet, so it renders
            // its availability and sends nothing. The rest go to the host
            // through the same availability the button already shows.
            onClick={name === 'input' || !onControl
              ? undefined
              : () => { void sendControl(name, controls, session, onControl); }}
            className="rounded-[var(--radius)] border border-border px-2 py-1 text-[11px] text-muted-foreground disabled:cursor-not-allowed disabled:opacity-60"
          >
            {CONTROL_LABEL[name]}
          </button>
        ))}
      </div>
    </section>
  );
}
