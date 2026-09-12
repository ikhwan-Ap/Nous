/**
 * Getting the operator their first admitted execution.
 *
 * Measured live: `/api/lifecycle/recent-work` returned 50 entries and every one
 * carried an empty `executionId`, because the live project had no
 * `orchestration_executions` rows at all. The Start pane binds to an admitted
 * execution, so with none in existence it bound to nothing and the operator saw
 * no control anywhere. Nothing reachable from the desktop could create one —
 * only a stdin-fed CLI could.
 *
 * This module is the renderer half of the fix, and it is deliberately thin:
 *
 * - It INVENTS NOTHING. No id is minted here. The service names the execution
 *   it registered, and an answer that names none is not a started session.
 * - It holds no host route. Starting the CLI stays the pane's boundary; this
 *   only obtains the execution identity that makes a Start control bindable.
 *
 * Pure functions: the decision and the parse are testable without a DOM.
 */

import { invoke } from '@tauri-apps/api/core';
import { desktopSessionToken, readDesktopApiReply, type DesktopApiReply } from './desktop-api-transport';
import { NO_HOST } from './host-session';
import { HOST_NOT_CONNECTED } from './work-canvas';

/** Matches the lifecycle `ID_RE` the service validates against. */
const ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;

export interface SessionLauncherInput {
  /** Whether this build has a local host at all. */
  hostPresent: boolean;
  /** The execution the operator already has open, if any. */
  executionId: string | null;
  /**
   * Whether that execution's session has finished — closed by the operator, or
   * exited on its own.
   *
   * An execution id outlives the process it named. Treating a stale id as "work
   * is open" is what left the live window with Start disabled, Close disabled
   * and no launcher: a door that locks behind you.
   */
  ended?: boolean;
  /** Whether a create request is in flight. */
  starting: boolean;
}

export interface SessionLauncherDescription {
  /**
   * Whether to render the control. False once work is open: a second way to
   * start a session beside one the pane already owns is not an affordance, it
   * is an ambiguity.
   */
  offered: boolean;
  enabled: boolean;
  label: string;
  /** Exactly one reason, or none. Never a stack. */
  refusal: string | null;
}

/**
 * Whether to offer the operator a new session, and what the control says.
 *
 * Working is not refusing: an in-flight request disables the control and says
 * so, but names no reason, because nothing has been declined.
 */
export function describeSessionLauncher(input: SessionLauncherInput): SessionLauncherDescription {
  const { hostPresent, executionId, ended = false, starting } = input;
  if (executionId && !ended) return { offered: false, enabled: false, label: 'New session', refusal: null };
  if (!hostPresent) {
    // The frozen vocabulary, unchanged: a build with no host cannot run a CLI,
    // and that is the one thing true here.
    return { offered: true, enabled: false, label: 'New session', refusal: NO_HOST };
  }
  if (starting) return { offered: true, enabled: false, label: 'Starting session', refusal: null };
  return { offered: true, enabled: true, label: 'New session', refusal: null };
}

export type StartedDesktopSession =
  | { ok: true; executionId: string }
  | { ok: false; reason: string | null };

/**
 * Read the service's answer to a create request.
 *
 * Fails CLOSED. A body that does not say `started`, or says it without naming a
 * usable execution, is not a session: binding a control to a half-read answer
 * would offer control over work no authority vouched for.
 */
export function readStartedDesktopSession(body: unknown): StartedDesktopSession {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, reason: null };
  const value = body as Record<string, unknown>;
  const reason = typeof value.reason === 'string' ? value.reason : null;
  if (value.status !== 'started') return { ok: false, reason };
  const executionId = value.executionId;
  if (typeof executionId !== 'string' || !ID_RE.test(executionId)) return { ok: false, reason };
  return { ok: true, executionId };
}

/**
 * Ask the native host to create one lifecycle-authority-backed session.
 *
 * The renderer supplies ONLY the durable session scope it already holds. The
 * Rust command selects one fixed service route and an empty body; the server
 * owns project, run, task and execution identity. A general mutation proxy is
 * deliberately absent.
 */
export async function startDesktopSession(): Promise<StartedDesktopSession> {
  const session = desktopSessionToken();
  if (!session) return { ok: false, reason: HOST_NOT_CONNECTED };
  try {
    const reply = await invoke('host_session_start', { session });
    const decoded = readDesktopApiReply(reply as DesktopApiReply);
    if (!decoded.ok) return { ok: false, reason: HOST_NOT_CONNECTED };
    return readStartedDesktopSession(decoded.data);
  } catch {
    return { ok: false, reason: HOST_NOT_CONNECTED };
  }
}
