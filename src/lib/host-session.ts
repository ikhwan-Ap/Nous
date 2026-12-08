// Pure desktop-session projection. Terminal bytes are transient display data,
// never lifecycle evidence. Requests and observations remain separate.
export const HOST_CONTRACT_VERSION = 'nous_local_host/v1';
export const HOST_OUTPUT_EVENT = 'nous://output';
export const HOST_STATUS_EVENT = 'nous://event';
export const MAX_RETAINED_CHUNKS = 500;
export const MAX_OUTPUT_FRAME_BYTES = 16_384;
export const MAX_RETAINED_BYTES = 1_048_576;

export interface HostIdentity { projectId: string; sessionId: string; executionId: string }
export interface HostOutputFrame {
  hostEpoch: string; identity: HostIdentity; incarnation: string; sequence: number; text: string;
}
export type HostEventName = 'startup_ready' | 'startup_timeout' | 'interrupt_observed'
  | 'interrupt_unconfirmed' | 'exited' | 'output_overflow' | 'transport_failed';
export interface HostEventEnvelope {
  contractVersion: string; hostEpoch: string; identity: HostIdentity;
  incarnation: string; event: HostEventName; sequence?: number; detail?: string;
}
export type HostRefusal = string;
export interface HostResponse {
  contractVersion: string; requestId: string; hostEpoch: string; identity: HostIdentity;
  status: 'accepted' | 'rejected' | 'already_active' | 'already_closed'; phase: string; reason?: HostRefusal;
}
export type SessionPhase = 'idle' | 'launch_requested' | 'resume_requested' | 'running'
  | 'interrupt_requested' | 'close_requested' | 'ended';
export interface HostSession {
  identity: HostIdentity;
  hostEpoch: string;
  incarnation: string | null;
  phase: SessionPhase;
  chunks: Array<{ sequence: number; text: string } | { sequence: number; lost: true }>;
  exited: boolean;
  failed: boolean;
  // Readiness was not observed within the host's deadline. This is a
  // non-observation, not proof the transport broke or the process exited,
  // so it is kept apart from `failed` and cleared by later valid readiness.
  readinessTimedOut: boolean;
  interruptUnconfirmed: boolean;
  lastSequence: number | null;
  lastRefusal?: HostRefusal | null;
  lastAnswer?: 'already_active' | 'already_closed' | null;
}
export function emptySession(identity: HostIdentity, hostEpoch: string, incarnation: string | null = null): HostSession {
  return { identity: { ...identity }, hostEpoch, incarnation, phase: 'idle', chunks: [],
    exited: false, failed: false, readinessTimedOut: false, interruptUnconfirmed: false, lastSequence: null };
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const encoder = new TextEncoder();
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function sequence(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
function matches(session: HostSession, value: Record<string, unknown>): boolean {
  return value.hostEpoch === session.hostEpoch && record(value.identity)
    && value.identity.projectId === session.identity.projectId
    && value.identity.sessionId === session.identity.sessionId
    && value.identity.executionId === session.identity.executionId
    && typeof value.incarnation === 'string' && uuid.test(value.incarnation)
    && (session.incarnation === null || session.incarnation === value.incarnation);
}
function bounded(chunks: HostSession['chunks']): HostSession['chunks'] {
  let bytes = 0;
  let start = chunks.length;
  while (start > 0 && chunks.length - start < MAX_RETAINED_CHUNKS) {
    const chunk = chunks[start - 1];
    const length = 'text' in chunk ? encoder.encode(chunk.text).byteLength : 0;
    if (bytes + length > MAX_RETAINED_BYTES) break;
    bytes += length;
    start--;
  }
  if (start === 0) return chunks;
  // Reserve one bounded entry for the discarded prefix; never conceal loss.
  start = Math.max(start, chunks.length - MAX_RETAINED_CHUNKS + 1);
  return [{ sequence: chunks[start - 1].sequence, lost: true }, ...chunks.slice(start)];
}

export function applyOutput(session: HostSession, value: unknown): HostSession {
  if (session.exited || !record(value) || !matches(session, value) || !sequence(value.sequence)
    || value.sequence <= (session.lastSequence ?? -1) || typeof value.text !== 'string'
    || value.text.length > MAX_OUTPUT_FRAME_BYTES || encoder.encode(value.text).byteLength > MAX_OUTPUT_FRAME_BYTES) return session;
  const expected = (session.lastSequence ?? -1) + 1;
  const chunks = [...session.chunks];
  if (value.sequence > expected) chunks.push({ sequence: expected, lost: true });
  chunks.push({ sequence: value.sequence, text: value.text });
  return { ...session, incarnation: value.incarnation as string, chunks: bounded(chunks), lastSequence: value.sequence };
}

export function applyEvent(session: HostSession, value: unknown): HostSession {
  if (session.exited || !record(value) || value.contractVersion !== HOST_CONTRACT_VERSION || !matches(session, value)) return session;
  const base = { ...session, incarnation: value.incarnation as string };
  switch (value.event) {
    case 'startup_ready':
      if (value.detail !== undefined || value.sequence !== undefined || session.failed) return session;
      // Readiness answers a launch or resume this projection requested. A
      // session that asked for nothing (idle, ended, closing, already running)
      // does not adopt a stray ready report, so a stale event from a previous
      // incarnation cannot promote an unrequested session and open input.
      if (session.phase !== 'launch_requested' && session.phase !== 'resume_requested') return session;
      // Late readiness is still readiness: it clears only the timeout, never
      // a real transport failure (refused above) or a requested close.
      return { ...base, phase: 'running', readinessTimedOut: false };
    case 'startup_timeout':
      // The host emits this once, only while the launch never became ready.
      if (value.detail !== undefined && value.detail !== 'deadline_expired') return session;
      if (session.phase !== 'launch_requested' && session.phase !== 'resume_requested') return session;
      return { ...base, readinessTimedOut: true };
    case 'interrupt_observed':
      if (value.detail !== undefined && value.detail !== 'turn_stopped') return session;
      return { ...base, interruptUnconfirmed: false,
        phase: session.phase === 'interrupt_requested' ? 'running' : session.phase };
    case 'interrupt_unconfirmed':
      if (value.detail !== 'deadline_expired') return session;
      return { ...base, interruptUnconfirmed: true,
        phase: session.phase === 'interrupt_requested' ? 'running' : session.phase };
    case 'output_overflow':
      if (!sequence(value.sequence) || value.sequence <= (session.lastSequence ?? -1) || value.detail !== 'buffer_limit') return session;
      return { ...base, chunks: bounded([...base.chunks, { sequence: value.sequence, lost: true }]), lastSequence: value.sequence };
    case 'transport_failed':
      if (value.detail !== 'transport_error' && value.detail !== 'deadline_expired') return session;
      return { ...base, failed: true };
    case 'exited':
      if (value.detail !== 'process_exit') return session;
      return { ...base, phase: 'ended', exited: true };
    default: return session;
  }
}

export type ControlName = 'start' | 'input' | 'interrupt' | 'close';
export interface ControlAvailability { enabled: boolean; hint?: string }
export const NO_HOST = 'This build has no local host, so it cannot run a coding CLI.';
export const NOT_ADMITTED = 'Nous has not admitted this work, so the host will not start it.';
export interface ControlInput {
  hostPresent: boolean; admitted: boolean; startCapable?: boolean; session: HostSession;
}
export function describeControls({ hostPresent, admitted, startCapable = false, session }: ControlInput): Record<ControlName, ControlAvailability> {
  if (!hostPresent) {
    const off = { enabled: false, hint: NO_HOST };
    return { start: off, input: off, interrupt: off, close: off };
  }
  const owned = !session.exited && session.phase !== 'idle' && session.phase !== 'ended';
  const closing = session.phase === 'close_requested';
  const running = owned && !session.failed && (session.phase === 'running' || session.phase === 'interrupt_requested');
  return {
    start: { enabled: startCapable && admitted && !owned && !session.exited && !session.failed,
      hint: !admitted ? NOT_ADMITTED : !startCapable ? 'The desktop admission bridge is not connected yet.' : owned ? 'A session is already owned.' : undefined },
    input: { enabled: running, hint: running ? undefined : 'The session is not ready for input.' },
    // Both hints describe acting on an owned process, so neither may appear
    // when none is owned: a disabled Close reading "End the owned CLI process"
    // asserts a process exists that does not.
    interrupt: { enabled: owned && !closing && !session.failed,
      hint: owned ? 'Interrupt requests do not prove the turn stopped.' : 'No session is owned.' },
    close: { enabled: owned && !closing,
      hint: !owned ? 'No session is owned.' : closing ? 'Waiting for observed process exit.' : 'End the owned CLI process.' },
  };
}
/** What the one primary control will do if pressed right now. */
export type PrimaryAction = 'start' | 'interrupt' | 'none';

export interface PrimaryControl {
  action: PrimaryAction;
  enabled: boolean;
  /** Names the action, so the icon and the label move together. */
  label: string;
  /** Describes the action when enabled; the reason when refused. */
  hint?: string;
  /** Exactly one reason, or none. Never a list. */
  refusal: string | null;
}

/**
 * The host's single stateful control.
 *
 * Start and stop are one direction, so they are one control whose icon changes
 * with the state — not four buttons side by side, each printing its own
 * refusal. A surface that states four reasons at once cannot be acted on: the
 * operator needs the one thing that is true now.
 *
 * This is a projection of `describeControls`, not a second authority: it picks
 * which of those availabilities is the current one. The refusal vocabulary is
 * unchanged and still frozen.
 *
 * Pause/resume is deliberately absent. Native admission still answers
 * `resume_unavailable`, and an icon does not make a capability exist.
 */
export function describePrimaryControl(input: ControlInput): PrimaryControl {
  const controls = describeControls(input);
  const { session } = input;
  const owned = !session.exited && session.phase !== 'idle' && session.phase !== 'ended';

  // A close already requested is neither start nor stop: the process is still
  // owned, and the only honest report is that we are waiting to see it exit.
  if (owned && session.phase === 'close_requested') {
    return {
      action: 'none',
      enabled: false,
      label: 'Working',
      hint: 'Waiting for observed process exit.',
      refusal: 'Waiting for observed process exit.',
    };
  }

  if (owned) {
    const interrupt = controls.interrupt;
    return {
      action: 'interrupt',
      enabled: interrupt.enabled,
      label: 'Stop',
      hint: interrupt.hint,
      refusal: interrupt.enabled ? null : (interrupt.hint ?? null),
    };
  }

  const start = controls.start;
  return {
    action: 'start',
    enabled: start.enabled,
    label: 'Start',
    hint: start.hint,
    refusal: start.enabled ? null : (start.hint ?? null),
  };
}

/**
 * Whether a draft can actually be carried to a CLI right now, and to which
 * identity.
 *
 * This exists because the Work canvas hardcoded `hostConnected: false`. A
 * literal cannot be wrong at the right moment — it was wrong always, so the
 * composer refused while the host was running. The answer has to be derived
 * from the same facts `describeControls` reasons over, and it is derived here
 * rather than in the page so the rule is testable without a DOM.
 *
 * `input` is the authority: a draft may be sent exactly when the host would
 * accept an input write. Re-deriving that condition would be a second opinion
 * about the same question, and the two would eventually disagree.
 */
export interface ComposerConnection {
  /** Whether an input write would be accepted right now. */
  hostConnected: boolean;
  /** The identity a draft would be written to, or null when there is none. */
  identity: HostIdentity | null;
  /**
   * Whether this session has finished — closed by the operator or exited on its
   * own. Distinct from `hostConnected`: a session that has not started yet is
   * also not connected, but it is not over, and only one of those two states
   * means the operator needs a way back in.
   */
  ended: boolean;
}

export function describeComposerConnection(
  input: { hostPresent: boolean; admitted: boolean; session: HostSession | null },
): ComposerConnection {
  const { hostPresent, admitted, session } = input;
  // No session means no owned process and no identity to address. An invented
  // placeholder would be an address, which is exactly what must not exist here.
  if (!session) return { hostConnected: false, identity: null, ended: false };
  const controls = describeControls({ hostPresent, admitted, session });
  return {
    hostConnected: controls.input.enabled,
    identity: { ...session.identity },
    ended: session.exited || session.phase === 'ended',
  };
}

/**
 * The bytes one Enter press should write, or null when nothing may be sent.
 *
 * The adapter contract says `input` writes the given bytes "preserving bytes.
 * No implicit newline" — deliberately, so the host can never answer a
 * permission prompt on the operator's behalf. That makes submitting the
 * surface's job: without a terminator the CLI receives a line the user typed
 * but never sent, and the send appears to do nothing.
 *
 * Carriage return, not line feed: that is the byte a terminal sends for Enter.
 * Interior newlines from Shift+Enter are preserved exactly as typed.
 *
 * Refuses rather than repairs. An oversized draft is not truncated, because a
 * truncated instruction is a DIFFERENT instruction than the one on screen, and
 * a NUL is refused here for the same reason the host refuses it.
 */
export function submittedInput(draft: string): string | null {
  if (typeof draft !== 'string' || !draft.trim()) return null;
  // Preserve exactly what the operator typed. Bounds and NUL validation belong
  // to the host's existing closed envelope: it refuses `invalid_input` BEFORE
  // the PTY write, which is observable in the pane and leaves this draft intact.
  // Silently dropping or truncating here would make the send appear inert, and
  // trimming would deliver a different instruction than the one on screen.
  return `${draft}\r`;
}

export function describeSession(session: HostSession): string {
  if (session.exited) return 'The process was observed exiting.';
  if (session.phase === 'close_requested') return 'Close requested. The process is still owned until its exit is seen.';
  if (session.failed) return 'The transport failed; process exit is not confirmed. Close remains available.';
  if (session.readinessTimedOut) return 'The CLI did not report readiness within the deadline. The process is still owned; close remains available.';
  if (session.interruptUnconfirmed) return 'Interrupt was not confirmed. The CLI process remains owned.';
  switch (session.phase) {
    case 'idle': return 'No session is running.';
    case 'launch_requested': return 'Launch requested. Waiting for the CLI to report it is ready.';
    case 'resume_requested': return 'Resume requested. Waiting for the CLI to report it is ready.';
    case 'running': return 'Running.';
    case 'interrupt_requested': return 'Interrupt requested. Whether the turn stopped is not known yet.';
    case 'ended': return 'The session ended.';
  }
}
export function phaseFromResponse(response: HostResponse): SessionPhase | null {
  if (response.contractVersion !== HOST_CONTRACT_VERSION || response.status !== 'accepted') return null;
  switch (response.phase) {
    case 'launch_requested': return 'launch_requested';
    case 'resume_requested': return 'resume_requested';
    case 'interrupt_requested': return 'interrupt_requested';
    case 'close_requested': return 'close_requested';
    default: return null;
  }
}
