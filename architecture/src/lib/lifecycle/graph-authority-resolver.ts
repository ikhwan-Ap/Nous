/** Production authority resolver for Graphify lifecycle annotations.
 *
 * `projectId` is the lifecycle TEXT identity; `registeredProjectSlug` is the
 * project-slug identity used by slug-keyed persistence tables. It reads only
 * current lifecycle authorities using the caller's transaction client. Unknown
 * kinds/refs, malformed projection state, and lookup failures all resolve as
 * unresolvable; annotation reconciliation then stales rather than copies.
 * Decision chains reuse the shared invalidation authority core.
 */
import { resolveAuthorityChain, type StoredDecisionAuthority } from './invalidation.js';
import type { AnnotationAuthorityResolution } from './graph-annotations.js';
import type { AnnotationQueryClient, ResolveAuthority } from './graph-annotation-reconcile-core.js';

const ID_RE = /^[A-Za-z0-9_.:-]{1,240}$/;
const unresolved = (): AnnotationAuthorityResolution => ({ resolvable: false, state: 'unknown' });

function parsed(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function rowsToAuthorities(rows: any[]): StoredDecisionAuthority[] | null {
  const result: StoredDecisionAuthority[] = [];
  for (const row of rows) {
    const state = row.state;
    if ((state !== 'active' && state !== 'superseded') || typeof row.decision_id !== 'string') return null;
    result.push({
      decisionId: row.decision_id,
      eventId: String(row.event_id),
      supersedesDecisionId: row.supersedes_decision_id ? String(row.supersedes_decision_id) : null,
      supersededByDecisionId: row.superseded_by_decision_id ? String(row.superseded_by_decision_id) : null,
      state,
      rationale: typeof row.rationale === 'string' ? row.rationale : '',
    });
  }
  return result;
}

function projectionActive(stateValue: unknown, kind: 'task' | 'acceptance', ref: string): boolean {
  let state: unknown = stateValue;
  if (typeof state === 'string') {
    try { state = JSON.parse(state); } catch { return false; }
  }
  const root = parsed(state);
  if (!root) return false;
  if (kind === 'task') {
    const task = parsed(parsed(root.tasks)?.[ref]);
    const status = task?.status;
    return typeof status === 'string' && !['completed', 'failed', 'cancelled'].includes(status);
  }
  const plans = parsed(root.plans);
  if (!plans) return false;
  for (const value of Object.values(plans)) {
    const plan = parsed(parsed(value)?.plan);
    const criteria = plan?.acceptanceCriteria;
    if (!Array.isArray(criteria)) continue;
    for (const criterion of criteria) {
      const item = parsed(criterion);
      if (item?.acceptanceId === ref && item.status === 'verified') return true;
    }
  }
  return false;
}

export function createGraphAuthorityResolver(input: {
  client: AnnotationQueryClient;
  projectId: string;
  registeredProjectSlug: string;
}): ResolveAuthority {
  return async (authorityRef, authorityKind): Promise<AnnotationAuthorityResolution> => {
    if (!ID_RE.test(authorityRef) || !['plan', 'task', 'acceptance', 'decision', 'checkpoint', 'evidence'].includes(authorityKind)) return unresolved();
    try {
      if (authorityKind === 'decision') {
        const result = await input.client.query(
          'SELECT decision_id, event_id, supersedes_decision_id, superseded_by_decision_id, state, rationale FROM decision_authority_store WHERE project_id = $1',
          [input.projectId],
        );
        const authorities = rowsToAuthorities(result.rows ?? []);
        if (!authorities) return unresolved();
        const chain = resolveAuthorityChain(authorities, authorityRef);
        return chain.ok && chain.isActive ? { resolvable: true, state: 'active' } : unresolved();
      }
      if (authorityKind === 'plan') {
        const result = await input.client.query(
          "SELECT plan_id FROM orchestration_submissions WHERE project_id = $1 AND plan_id = $2 AND status = 'active'",
          [input.projectId, authorityRef],
        );
        return result.rows.length === 1 ? { resolvable: true, state: 'active' } : unresolved();
      }
      if (authorityKind === 'task' || authorityKind === 'acceptance') {
        const result = await input.client.query(
          'SELECT state FROM lifecycle_projection_state WHERE project_id = $1', [input.projectId],
        );
        return result.rows.length === 1 && projectionActive(result.rows[0].state, authorityKind, authorityRef)
          ? { resolvable: true, state: 'active' }
          : unresolved();
      }
      if (authorityKind === 'checkpoint') {
        const result = await input.client.query(
          "SELECT id FROM memory_records WHERE project_slug = $1 AND id = $2 AND kind = 'checkpoint' AND forgotten_at IS NULL",
          [input.registeredProjectSlug, authorityRef],
        );
        return result.rows.length === 1 ? { resolvable: true, state: 'active' } : unresolved();
      }
      const result = await input.client.query(
        "SELECT id FROM artifact_registry WHERE project_slug = $1 AND id = $2 AND lifecycle_state = 'promoted'",
        [input.registeredProjectSlug, authorityRef],
      );
      return result.rows.length === 1 ? { resolvable: true, state: 'active' } : unresolved();
    } catch {
      return unresolved();
    }
  };
}
