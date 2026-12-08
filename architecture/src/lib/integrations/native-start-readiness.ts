/**
 * The correlated native-session startup signal.
 *
 * # Why this exists
 *
 * `startup_ready` was in the frozen event vocabulary with no producer. Every
 * `set_state(…, TransportState::Ready)` in the Rust host lived behind
 * `#[cfg(test)]`, and `ownership.rs` starts every process `Starting`, so the
 * supervisor's startup deadline was the only reachable outcome of a launch: a
 * genuinely healthy CLI and a hung one both reported `startup_timeout` after
 * thirty seconds.
 *
 * The honest local evidence is the start-context pickup. Only a CLI this host
 * spawned reaches `/api/host-control/start-context`: it carries
 * `NOUS_START_EXECUTION_ID` and reads the loopback credential out of the
 * endpoint handoff file. So a successful delivery proves that the process
 * launched, found the project's hooks, ran its SessionStart hook, and took its
 * mandatory floor — all four, and not by inferring anything from terminal text.
 *
 * # What it deliberately is not
 *
 * It is not lifecycle state, not evidence, and not durable. It holds an
 * execution id and the bare fact that delivery happened, for exactly as long as
 * it takes the host to read it once. No compiled context, no capsule digest, no
 * credential, no transcript passes through here, and nothing is persisted.
 */

/**
 * How many undelivered signals are retained.
 *
 * The feed is an authenticated loopback route, so this is not a flood defence;
 * it bounds a process-lifetime structure. A host that dies between a launch and
 * its poll leaves its entry behind, and without a ceiling those accumulate for
 * as long as the service runs.
 */
export const START_READINESS_MAX = 64;

export interface StartReadiness {
  /** Note that a pickup delivered for this execution. */
  record(executionId: string): void;
  /**
   * Consume the signal for one execution.
   *
   * Consuming, not peeking: readiness is a transition, and a signal that stayed
   * readable would let the host emit `startup_ready` on every poll.
   */
  take(executionId: string): boolean;
}

export function createStartReadiness(): StartReadiness {
  // Insertion-ordered, which is what makes "evict the oldest" a single step.
  const delivered = new Set<string>();
  return {
    record(executionId: string): void {
      if (!executionId) return;
      // Re-recording an id already pending must not queue a second signal, and
      // must not move it to the front: one launch, one readiness event.
      if (delivered.has(executionId)) return;
      if (delivered.size >= START_READINESS_MAX) {
        const oldest = delivered.values().next();
        if (!oldest.done) delivered.delete(oldest.value);
      }
      delivered.add(executionId);
    },
    take(executionId: string): boolean {
      if (!executionId) return false;
      return delivered.delete(executionId);
    },
  };
}
