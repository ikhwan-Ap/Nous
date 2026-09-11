import type { IncomingMessage, ServerResponse } from 'node:http';
import { ID_RE } from '../lib/lifecycle/contracts.js';
import type { StartReadiness } from '../lib/integrations/native-start-readiness.js';

const VERSION = 'nous_local_host/v1';

export const NATIVE_START_READINESS_PATH = '/api/host-control/start-readiness';

export interface NativeStartReadinessContext {
  readiness: StartReadiness;
}

/**
 * Report whether an owned launch was observed reaching its CLI.
 *
 * The reader is the Rust host, which holds the loopback handoff credential.
 * It polls this while a process it started is still `starting`, and promotes
 * that process to `ready` — emitting exactly one `startup_ready` — on the first
 * `ready` answer. Before that, the only reachable outcome of any launch was the
 * thirty-second `startup_timeout`, which made a healthy CLI indistinguishable
 * from a hung one.
 *
 * Deliberately one bit for one execution. It reports what was observed and
 * never what it means: `not_observed` is a silence, not a failure, and nothing
 * here escalates it into one. No context, capsule, credential, or terminal byte
 * appears in the answer.
 *
 * A GET, because reading readiness must not be able to change lifecycle state.
 * Consuming the signal is bookkeeping inside this process — the observation is
 * a transition, and an answer that stayed `ready` would have the host re-emit
 * `startup_ready` on every later poll.
 */
export function routeNativeStartReadiness(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: NativeStartReadinessContext,
): boolean {
  const [route, query = ''] = (req.url ?? '').split('?', 2);
  if (route !== NATIVE_START_READINESS_PATH || req.method !== 'GET') return false;
  const respond = (status: 'ready' | 'not_observed') => {
    const text = JSON.stringify({ contractVersion: VERSION, status });
    // The Rust reader requires Content-Length; never stream a chunked reply.
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Content-Length': String(Buffer.byteLength(text)),
      'Cache-Control': 'no-store',
    });
    res.end(text);
    return true;
  };

  // Exactly one executionId, same rule as the pickup: a repeated parameter is
  // ambiguous, and resolving it either way would let a caller pair one identity
  // with another's answer. A malformed id consumes nothing, so a bad read can
  // never destroy a real signal a good one was about to collect.
  const values = new URLSearchParams(query).getAll('executionId');
  if (values.length !== 1 || !ID_RE.test(values[0])) return respond('not_observed');
  return respond(ctx.readiness.take(values[0]) ? 'ready' : 'not_observed');
}
