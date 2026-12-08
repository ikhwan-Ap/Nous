// Reads the server's admission answer for ONE execution.
//
// The desktop pane cannot invent an identity: project and session belong to the
// server's own scope, and whether an execution is admitted is the lifecycle
// authority's answer. This module only decides whether the answer is readable —
// it never repairs a partial one, because a half-read identity would let the
// pane offer controls over work nothing vouched for.
import type { HostIdentity } from './host-session';

export interface AdmissionStatus {
  admitted: boolean;
  /** Non-null only when the server both admitted the work and named it. */
  identity: HostIdentity | null;
  reason: string | null;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readIdentity(value: unknown): HostIdentity | null {
  if (!record(value)) return null;
  const { projectId, sessionId, executionId } = value;
  if (typeof projectId !== 'string' || !projectId) return null;
  if (typeof sessionId !== 'string' || !sessionId) return null;
  if (typeof executionId !== 'string' || !executionId) return null;
  return { projectId, sessionId, executionId };
}

export function readAdmissionStatus(body: unknown): AdmissionStatus {
  if (!record(body) || typeof body.admitted !== 'boolean') {
    return { admitted: false, identity: null, reason: 'unreadable_response' };
  }
  const reason = typeof body.reason === 'string' ? body.reason : null;
  // A negative admission binds nothing, whatever else the body carried.
  if (!body.admitted) return { admitted: false, identity: null, reason };
  const identity = readIdentity(body.identity);
  // Admitted without a usable identity is not something to act on: report it
  // as unreadable rather than as an admission the pane cannot address.
  if (!identity) return { admitted: false, identity: null, reason: 'unreadable_response' };
  return { admitted: true, identity, reason };
}
