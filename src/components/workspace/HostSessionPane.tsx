import React from 'react';
import {
  describeControls, describeSession, emptySession,
  type ControlName, type HostIdentity, type HostSession,
} from '@/lib/host-session';
import { useHostSession } from '@/lib/use-host-session';

/**
 * Minimal live host output pane.
 *
 * Renders whatever session exists on the bridge's output/event stream as
 * plain, monospace text — never HTML, never terminal-escape interpretation.
 * There is no admitted execution yet, so `session` is null until something
 * calls the hook's exposed `bind`, which nothing in production does today:
 * this pane's honest resting state is "no session", not an invented one.
 *
 * Terminal device-status queries ARE answered now: `useHostSession` wires
 * `@/lib/device-status` to the bridge's `input` operation, so a CLI that opens
 * with a cursor-position query is unblocked rather than left silent. See
 * NOUS_TAURI_HOST_ADAPTER_V1.md, "Renderer obligation: terminal queries".
 *
 * Ceiling: that path is unreachable in production today. Answering needs a
 * bound admitted identity, and start is still refused, so no session exists to
 * answer for — the same admission gap the controls below are waiting on.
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

export function HostSessionPane() {
  const { hostPresent, session } = useHostSession();
  return <HostSessionPaneView hostPresent={hostPresent} session={session} />;
}

export interface HostSessionPaneViewProps {
  hostPresent: boolean;
  session: HostSession | null;
  /** Whether Nous has admitted this work. No admission, no start. */
  admitted?: boolean;
  /** Whether the desktop admission bridge is connected. */
  startCapable?: boolean;
}

export function HostSessionPaneView({
  hostPresent, session, admitted = false, startCapable = false,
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
            className="rounded-[var(--radius)] border border-border px-2 py-1 text-[11px] text-muted-foreground disabled:cursor-not-allowed disabled:opacity-60"
          >
            {CONTROL_LABEL[name]}
          </button>
        ))}
      </div>
    </section>
  );
}
