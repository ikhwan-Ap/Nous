import { describeControls, describeSession, emptySession, type ControlName } from '@/lib/host-session';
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
 * Ceiling: this does not answer terminal device-status queries (cursor
 * position etc — see NOUS_TAURI_HOST_ADAPTER_V1.md "Renderer obligation").
 * A CLI that waits on such a query will look blank here; that gap is out of
 * this slice.
 */
const CONTROL_ORDER: ControlName[] = ['start', 'input', 'interrupt', 'close'];
const CONTROL_LABEL: Record<ControlName, string> = {
  start: 'Start', input: 'Input', interrupt: 'Interrupt', close: 'Close',
};

export function HostSessionPane() {
  const { hostPresent, session } = useHostSession();
  const described = describeControls({ hostPresent, admitted: false, startCapable: false,
    session: session ?? emptySession({ projectId: 'none', sessionId: 'none', executionId: 'none' }, 'none') });
  // Display-only ceiling: this slice wires no click handler, so no control may
  // ever render enabled here — an enabled button that does nothing would be a
  // fake control. Where describeControls would have enabled a control, its
  // action-describing hint would lie on a forced-disabled button, so the
  // not-wired explanation replaces it; genuine refusal hints stay.
  const controls = Object.fromEntries(CONTROL_ORDER.map((name) => [
    name, {
      enabled: false,
      hint: described[name].enabled || described[name].hint === undefined
        ? 'Controls are not wired in this build.'
        : described[name].hint,
    },
  ])) as Record<ControlName, { enabled: boolean; hint: string }>;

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
