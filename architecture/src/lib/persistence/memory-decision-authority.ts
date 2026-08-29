/**
 * Nous memory decision-authority annotation and gating.
 *
 * This file owns the bounded, redacted supersession annotation for a single
 * decision ID plus the recall/status row gate built on top of it. Moved out
 * of memory-records.ts as a genuinely separable concern: it consumes
 * classification + extraction helpers from memory-records.js but nothing
 * here participates in the retain/checkpoint write transactions, so the
 * split carries no atomicity risk.
 */

import { redactSecrets } from '../security/redaction.js';
import {
  resolveAuthorityChain,
  type StoredDecisionAuthority,
} from '../lifecycle/invalidation.js';
import {
  extractDecisionAuthorityIds,
  resolveRecordClassification,
  type MemoryQueryClient,
} from './memory-records.js';

/** Bounds for the explicit historical decision-authority annotation. */
export const DECISION_ANNOTATION_ACTIVE_RATIONALE_MAX = 400;
export const DECISION_ANNOTATION_CHAIN_MAX = 8;
export const DECISION_ANNOTATION_CHAIN_RATIONALE_MAX = 200;

/** Auditable supersession metadata for an explicitly-recalled decision hit. */
export type DecisionAuthorityAnnotation = {
  requestedId: string;
  isActive: boolean;
  supersededByDecisionId: string | null;
  activeAuthorityId: string;
  activeRationale: string;
  predecessorChain: Array<{
    decisionId: string;
    state: 'active' | 'superseded';
    rationale: string;
    supersedesDecisionId: string | null;
    supersededByDecisionId: string | null;
  }>;
};

/** Bound + redact a rationale string for annotation output. */
export function boundedRationale(text: string, max: number): string {
  return redactSecrets(String(text || '').slice(0, max)).redacted;
}

/** Convert a raw decision_authority_store row into the invalidation-core row shape. */
export function storedAuthorityFromRow(row: Record<string, unknown>): StoredDecisionAuthority {
  return {
    decisionId: String(row.decision_id),
    eventId: String(row.event_id),
    supersedesDecisionId: row.supersedes_decision_id ? String(row.supersedes_decision_id) : null,
    supersededByDecisionId: row.superseded_by_decision_id ? String(row.superseded_by_decision_id) : null,
    state: row.state === 'superseded' ? 'superseded' : 'active',
    rationale: String(row.rationale ?? ''),
  };
}

/**
 * Read ALL decision_authority_store rows for one project (active + superseded).
 * Callers must issue this exactly once per recall/status and pass the single
 * snapshot into every page gate — never per-hit and never per-page. Fails
 * closed on any error.
 */
export async function readProjectDecisionAuthorities(opts: {
  projectId: string;
  client: MemoryQueryClient;
}): Promise<
  | { ok: true; authorities: StoredDecisionAuthority[] }
  | { ok: false; error: string }
> {
  if (!opts.projectId) return { ok: false, error: 'missing_project_id' };
  try {
    const result = await opts.client.query(
      'SELECT * FROM decision_authority_store WHERE project_id = $1',
      [opts.projectId],
    );
    const authorities = (result.rows ?? []).map(storedAuthorityFromRow);
    return { ok: true, authorities };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Resolve one decision ID to its bounded, redacted supersession annotation (null = unresolvable). */
export function decisionAnnotationFor(
  authorities: StoredDecisionAuthority[],
  requestedId: string,
): DecisionAuthorityAnnotation | null {
  // Reuse the ratified invalidation core for forward-walk / cycle / broken-chain
  // semantics; never keep a private duplicate of authority chain resolution.
  const resolved = resolveAuthorityChain(authorities, requestedId);
  if (!resolved.ok) return null;

  const predecessorChain: DecisionAuthorityAnnotation['predecessorChain'] = resolved.predecessorChain
    .slice(0, DECISION_ANNOTATION_CHAIN_MAX)
    .map((entry) => ({
      decisionId: entry.decisionId,
      state: entry.state,
      rationale: boundedRationale(entry.rationale, DECISION_ANNOTATION_CHAIN_RATIONALE_MAX),
      supersedesDecisionId: entry.supersedesDecisionId,
      supersededByDecisionId: entry.supersededByDecisionId,
    }));

  return {
    requestedId: resolved.decision.decisionId,
    isActive: resolved.isActive,
    supersededByDecisionId: resolved.decision.supersededByDecisionId,
    activeAuthorityId: resolved.activeAuthority.decisionId,
    activeRationale: boundedRationale(
      resolved.activeAuthority.rationale,
      DECISION_ANNOTATION_ACTIVE_RATIONALE_MAX,
    ),
    predecessorChain,
  };
}

type DecisionGateResult = {
  rows: any[];
  excluded: number;
  annotations: Map<string, DecisionAuthorityAnnotation> | null;
};

/**
 * Default generic recall/status gate: decision-class rows are kept only when every
 * extracted DEC-N/C-N authority ID resolves to an active row (fail-closed).
 * Explicit includeSupersededDecisionAuthority may keep superseded decision rows
 * with a bounded annotation. Unknown IDs stay excluded in both modes.
 *
 * Returns only the number of excluded decision rows (and annotations); the
 * caller aggregates counts across pages so each recall/status emits exactly
 * one warning, not one per page.
 */
export async function gateDecisionRows(opts: {
  rows: any[];
  authorities: StoredDecisionAuthority[] | null;
  includeSupersededDecisionAuthority: boolean;
}): Promise<DecisionGateResult> {
  const decisionRows = opts.rows.filter((row) => {
    const meta = row.metadata && typeof row.metadata === 'object' ? row.metadata : {};
    const resolved = resolveRecordClassification(String(row.content ?? ''), meta);
    return resolved.recordClass === 'decision';
  });
  if (decisionRows.length === 0) {
    return { rows: opts.rows, excluded: 0, annotations: null };
  }

  if (!opts.authorities) {
    return {
      rows: opts.rows.filter((row) => !decisionRows.includes(row)),
      excluded: decisionRows.length,
      annotations: null,
    };
  }

  const byId = new Map(opts.authorities.map((a) => [a.decisionId, a]));
  const annotations = opts.includeSupersededDecisionAuthority
    ? new Map<string, DecisionAuthorityAnnotation>()
    : null;
  const kept: any[] = [];
  let excluded = 0;

  for (const row of opts.rows) {
    const meta = row.metadata && typeof row.metadata === 'object' ? row.metadata : {};
    const resolved = resolveRecordClassification(String(row.content ?? ''), meta);
    if (resolved.recordClass !== 'decision') {
      kept.push(row);
      continue;
    }

    const ids = extractDecisionAuthorityIds(String(row.content ?? ''));
    const rowAnnotations: DecisionAuthorityAnnotation[] = [];
    for (const id of ids) {
      const annotation = decisionAnnotationFor(opts.authorities, id);
      if (annotation) rowAnnotations.push(annotation);
    }
    const allResolved = ids.length > 0 && rowAnnotations.length === ids.length;
    if (!allResolved) {
      // Unknown ID (or broken/cyclic chain) stays excluded in both modes.
      excluded++;
      continue;
    }

    const allActive = ids.every((id) => {
      const authority = byId.get(id);
      return authority !== undefined
        && authority.state === 'active'
        && !authority.supersededByDecisionId;
    });
    if (!opts.includeSupersededDecisionAuthority && !allActive) {
      excluded++;
      continue;
    }

    kept.push(row);
    if (annotations) annotations.set(String(row.id), rowAnnotations[0]);
  }

  return { rows: kept, excluded, annotations };
}
