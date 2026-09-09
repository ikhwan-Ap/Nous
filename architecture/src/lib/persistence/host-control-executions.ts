/**
 * Production canonical-execution resolver for the H0 host-control seam.
 *
 * Reads the live execution identities persisted by `registerActiveSubmission`
 * (orchestration_executions, added by 2026-08-29_orchestration_execution_identity)
 * and answers the one question the control seam is allowed to ask: does this
 * canonical execution id name already-admitted work in this project?
 *
 * This module is read-only by contract. It creates no schema, admits nothing,
 * and never returns native host state: `orchestration_executions` stores task
 * and execution identity only, so there is no pid, native session id, host
 * address, command, or cwd available to leak even by accident. Starting and
 * stopping remain the host adapter's job; Nous only proves identity.
 */
import { ID_RE, POSTGRES_INTEGER_MAX } from '../lifecycle/contracts.js';
import { validateStoredExecutionIdentity } from './orchestration-submissions.js';
import { withNousEventClient } from '../events/store.js';
import type { CanonicalExecutionResolution } from '../integrations/host-control-adapter.js';

type QueryClient = {
  query(sql: string, params?: unknown[]): Promise<{ rows: any[] }>;
};

export type CanonicalExecutionResolverOptions = {
  /**
   * Server-owned session scope. The caller cannot supply or influence it, so a
   * resolved execution is always stamped with the session the server is
   * already serving rather than one named in a request body.
   */
  sessionId: string;
  databaseUrl?: string;
  client?: QueryClient;
};

/**
 * Only the ACTIVE submission's current generation is controllable.
 *
 * A superseded generation describes work that a later dispatch replaced;
 * allowing it through would let a stale execution id start or stop against a
 * run that is no longer authoritative. The join pins both conditions in SQL
 * rather than filtering in TypeScript, so a stale row is never even returned.
 */
/**
 * `execution_id` is unique only WITHIN a project (composite PK), so the
 * requested project must decide which row wins — but the seam must still be
 * able to say `cross_project` when an execution genuinely belongs elsewhere.
 *
 * A bare `AND e.project_id = $2` filter satisfies the first requirement and
 * breaks the second: the foreign row disappears and a real cross-project
 * request degrades to `unknown_execution`. Ordering on the project match
 * instead keeps both: a row in the requested project always sorts first and is
 * returned under LIMIT 1, so a same-named foreign execution can never be
 * mistaken for it, while a foreign row still surfaces when it is the only one —
 * and the caller-side comparison below turns that into `cross_project`.
 */
/**
 * `e.generation` is the BINDING generation, and the join above is what makes it
 * trustworthy: the row survives only when its generation equals the generation
 * of the submission that is currently `active`. So the number returned here is
 * not merely "a generation stored on the execution" — it is the generation whose
 * binding is live right now.
 *
 * It is selected rather than recomputed because the compiled-context cache keys
 * on it (`compiled-context-cache-inputs.ts:deriveTaskCacheKeyInputs`), and no
 * task compiler emits it. A defaulted or caller-supplied binding would let a
 * pre-rebinding compile and a post-rebinding compile share one key.
 */
const RESOLVE_SQL = `
  SELECT e.project_id, e.task_id, e.execution_id, e.parent_execution_id, e.state,
         e.capsule_id, e.capsule_digest, e.capsule_generation, e.dependency_digest,
         e.generation, e.plan_id, e.run_id
    FROM orchestration_executions e
    JOIN orchestration_submissions s
      ON s.project_id = e.project_id
     AND s.plan_id = e.plan_id
     AND s.run_id = e.run_id
     AND s.generation = e.generation
   WHERE e.execution_id = $1
     AND s.status = 'active'
   ORDER BY (e.project_id = $2) DESC
   LIMIT 1`;

export function createCanonicalExecutionResolver(
  options: CanonicalExecutionResolverOptions,
): (projectId: string, executionId: string) => Promise<CanonicalExecutionResolution> {
  const sessionId = options.sessionId;

  return async (projectId, executionId) => {
    const unknown = { found: false, reason: 'unknown_execution' } as const;
    // Shape-check before any query: caller text never reaches the database, and
    // an unbound server session means the seam has no scope to speak for.
    if (!ID_RE.test(sessionId ?? '')) return unknown;
    if (typeof projectId !== 'string' || !ID_RE.test(projectId)) return unknown;
    if (typeof executionId !== 'string' || !ID_RE.test(executionId)) return unknown;

    // The requested project is bound into the query's ordering so a row in that
    // project always wins a same-named collision; the check below still reports
    // a genuinely foreign execution as cross_project.
    const result = await withNousEventClient(
      async (client) => (await client.query(RESOLVE_SQL, [executionId, projectId])).rows?.[0] ?? null,
      options.databaseUrl ?? '',
      options.client,
    );
    // Bounded typed outcome: a connection failure is indistinguishable from an
    // absent row at this seam on purpose, so database detail never reaches a
    // control response.
    if (!result.ok || !result.value) return unknown;

    const row = result.value as Record<string, unknown>;
    const identity = {
      executionId: typeof row.execution_id === 'string' ? row.execution_id : '',
      parentExecutionId: row.parent_execution_id === null || row.parent_execution_id === undefined
        ? null
        : String(row.parent_execution_id),
      state: row.state,
      // Bounded identifiers and digests only: the capsule fence is part of the
      // stored identity contract, so a row missing it is corrupt, not admitted.
      capsuleId: row.capsule_id,
      capsuleDigest: row.capsule_digest,
      capsuleGeneration: row.capsule_generation,
      dependencyDigest: row.dependency_digest,
    };
    // The persistence validator is the single authority on what a stored
    // identity row may look like; a row failing it is corrupt, not admitted.
    if (!validateStoredExecutionIdentity(identity).ok) return unknown;
    // The binding generation is validated HERE rather than inside that
    // validator: `generation` is a column of the row, not a member of the
    // stored identity blob the validator owns, and its allow-list rejects
    // unknown keys by design. Bounds match the durable column — a NOT NULL
    // `integer` that submissions start at 1 — so anything else is a corrupt
    // row rather than a value to be defaulted into a cache key.
    const bindingGeneration = row.generation;
    if (!Number.isSafeInteger(bindingGeneration)
      || Number(bindingGeneration) < 1
      || Number(bindingGeneration) > POSTGRES_INTEGER_MAX) return unknown;
    // Runtime validation above establishes these exact primitive shapes. Build a
    // typed copy rather than casting the untrusted row through the boundary.
    const validatedIdentity = {
      executionId: identity.executionId,
      capsuleId: identity.capsuleId as string,
      capsuleDigest: identity.capsuleDigest as string,
      capsuleGeneration: identity.capsuleGeneration as number,
      dependencyDigest: identity.dependencyDigest as string,
    };

    const storedProjectId = typeof row.project_id === 'string' ? row.project_id : '';
    const taskId = typeof row.task_id === 'string' ? row.task_id : '';
    const planId = typeof row.plan_id === 'string' ? row.plan_id : '';
    const runId = typeof row.run_id === 'string' ? row.run_id : '';
    if (![storedProjectId, taskId, planId, runId].every((value) => ID_RE.test(value))) return unknown;
    if (storedProjectId !== projectId) return { found: false, reason: 'cross_project' };

    return {
      found: true,
      execution: {
        projectId: storedProjectId,
        sessionId,
        executionId: validatedIdentity.executionId,
        taskId,
        taskContextIdentity: {
          planId,
          runId,
          capsuleId: validatedIdentity.capsuleId,
          capsuleDigest: validatedIdentity.capsuleDigest,
          capsuleGeneration: validatedIdentity.capsuleGeneration,
          dependencyDigest: validatedIdentity.dependencyDigest,
          bindingGeneration: Number(bindingGeneration),
        },
        // `dispatched` is the only persisted state, and it means the host has
        // admitted the work. Live running/terminal state belongs to the host
        // adapter, which reports it through control results and typed events.
        state: 'admitted',
      },
    };
  };
}
