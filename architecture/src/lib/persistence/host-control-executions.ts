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
import { ID_RE } from '../lifecycle/contracts.js';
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
const RESOLVE_SQL = `
  SELECT e.project_id, e.task_id, e.execution_id, e.parent_execution_id, e.state
    FROM orchestration_executions e
    JOIN orchestration_submissions s
      ON s.project_id = e.project_id
     AND s.plan_id = e.plan_id
     AND s.run_id = e.run_id
     AND s.generation = e.generation
   WHERE e.execution_id = $1
     AND s.status = 'active'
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

    const result = await withNousEventClient(
      async (client) => (await client.query(RESOLVE_SQL, [executionId])).rows?.[0] ?? null,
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
    };
    // The persistence validator is the single authority on what a stored
    // identity row may look like; a row failing it is corrupt, not admitted.
    if (!validateStoredExecutionIdentity(identity).ok) return unknown;

    const storedProjectId = typeof row.project_id === 'string' ? row.project_id : '';
    const taskId = typeof row.task_id === 'string' ? row.task_id : '';
    if (!ID_RE.test(storedProjectId) || !ID_RE.test(taskId)) return unknown;
    if (storedProjectId !== projectId) return { found: false, reason: 'cross_project' };

    return {
      found: true,
      execution: {
        projectId: storedProjectId,
        sessionId,
        executionId: identity.executionId,
        taskId,
        // `dispatched` is the only persisted state, and it means the host has
        // admitted the work. Live running/terminal state belongs to the host
        // adapter, which reports it through control results and typed events.
        state: 'admitted',
      },
    };
  };
}
