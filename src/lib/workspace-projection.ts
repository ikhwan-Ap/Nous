/**
 * The canonical workspace acceptance read.
 *
 * `/api/lifecycle/workspace-projection` has been mounted and reading from
 * PostgreSQL for some time with NO frontend caller at all, while the Checks
 * page projected smoke files instead. Smoke files are diagnostics and
 * hand-edited operator claims; this projection is the lifecycle read model.
 *
 * The one rule that governs everything here: **this read never claims
 * acceptance.** Its own `closure` field tops out at `candidate`, because no
 * durable read model proves an evidence body still exists — the projection
 * says so itself through `capabilities.evidenceExistence`. So `candidate` is
 * rendered as "evidence recorded, not verified", never as passed, green, or
 * done. Collapsing that distinction would turn a bounded read into an
 * acceptance verdict it explicitly refuses to be.
 *
 * Parsing fails CLOSED, like `readLifecycleWork`: a malformed row invalidates
 * the whole snapshot rather than being dropped, because a partial checklist
 * presented as complete is a false account of what is accepted.
 */

/** How far a criterion can honestly be said to have got. */
export type WorkspaceClosure = 'open' | 'candidate';

/** Who is allowed to satisfy a criterion. Never inferred from status. */
export type WorkspaceVerificationOwner = 'agent_verifiable' | 'operator_required';

export interface WorkspaceCriterion {
  planId: string;
  acceptanceId: string;
  requirementId: string;
  required: boolean;
  verificationOwner: WorkspaceVerificationOwner;
  status: string;
  closure: WorkspaceClosure;
  closureReason: string | null;
  /** Pointers only. Their existence is not proof and is never rendered as such. */
  candidateEvidenceRefs: readonly string[];
}

export interface WorkspaceProjectionRead {
  state: 'ready' | 'unavailable';
  /** Present only when unavailable, and always the service's own reason. */
  unavailableReason?: string;
  criteria: WorkspaceCriterion[];
  /** True when the service bounded the checklist it returned. */
  truncated: boolean;
}

/** Bound on rendered criteria. The service bounds its own read; this bounds ours. */
export const WORKSPACE_CRITERIA_MAX = 100;

const OWNERS: ReadonlySet<string> = new Set(['agent_verifiable', 'operator_required']);
const CLOSURES: ReadonlySet<string> = new Set(['open', 'candidate']);

function str(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max) return null;
  return trimmed;
}

function unavailable(reason: string): WorkspaceProjectionRead {
  return { state: 'unavailable', unavailableReason: reason, criteria: [], truncated: false };
}

/**
 * Reads the projection response.
 *
 * Every identity is required and every enum is checked against its own closed
 * set. An unrecognised `closure` or `verificationOwner` is NOT coerced to a
 * safe default: a value this UI does not understand could mean something it
 * would render wrongly, and the honest answer is that the snapshot is
 * unreadable.
 */
export function readWorkspaceProjection(response: unknown): WorkspaceProjectionRead {
  if (!response || typeof response !== 'object' || Array.isArray(response)) {
    return unavailable('unreadable_response');
  }

  const body = response as { state?: unknown; reason?: unknown; workspace?: unknown };
  if (body.state === 'unavailable') {
    return unavailable(str(body.reason, 80) ?? 'unavailable');
  }
  if (body.state !== 'ready') return unavailable('unreadable_response');

  const workspace = body.workspace;
  if (!workspace || typeof workspace !== 'object' || Array.isArray(workspace)) {
    return unavailable('unreadable_response');
  }

  const { checklist, truncation } = workspace as { checklist?: unknown; truncation?: unknown };
  if (!Array.isArray(checklist)) return unavailable('unreadable_response');

  const criteria: WorkspaceCriterion[] = [];
  for (const row of checklist) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return unavailable('unreadable_response');
    const item = row as Record<string, unknown>;

    const planId = str(item.planId, 160);
    const acceptanceId = str(item.acceptanceId, 160);
    const requirementId = str(item.requirementId, 160);
    const status = str(item.status, 80);
    if (!planId || !acceptanceId || !requirementId || !status) return unavailable('unreadable_response');

    if (typeof item.required !== 'boolean') return unavailable('unreadable_response');
    if (typeof item.verificationOwner !== 'string' || !OWNERS.has(item.verificationOwner)) {
      return unavailable('unreadable_response');
    }
    if (typeof item.closure !== 'string' || !CLOSURES.has(item.closure)) {
      return unavailable('unreadable_response');
    }

    const refs = item.candidateEvidenceRefs;
    if (refs !== undefined && !Array.isArray(refs)) return unavailable('unreadable_response');
    const evidenceRefs: string[] = [];
    for (const ref of refs ?? []) {
      const value = str(ref, 400);
      if (!value) return unavailable('unreadable_response');
      evidenceRefs.push(value);
    }

    criteria.push({
      planId,
      acceptanceId,
      requirementId,
      required: item.required,
      verificationOwner: item.verificationOwner as WorkspaceVerificationOwner,
      status,
      closure: item.closure as WorkspaceClosure,
      closureReason: str(item.closureReason, 200),
      candidateEvidenceRefs: evidenceRefs,
    });
  }

  const serviceTruncated = Boolean(
    truncation && typeof truncation === 'object' && !Array.isArray(truncation)
      && (truncation as { checklist?: { truncated?: unknown } }).checklist?.truncated === true,
  );

  return {
    state: 'ready',
    criteria: criteria.slice(0, WORKSPACE_CRITERIA_MAX),
    truncated: serviceTruncated || criteria.length > WORKSPACE_CRITERIA_MAX,
  };
}

export interface CriterionDescription {
  /** What the operator reads as the state. Never "passed" and never "accepted". */
  line: string;
  /** Who must satisfy it, in words rather than the enum. */
  owner: string;
  /** Non-empty only when the projection gave a reason. */
  reason: string;
  /** How many pointers were recorded. Existence, never proof. */
  evidenceCount: number;
}

/**
 * One criterion as copy.
 *
 * `candidate` deliberately does NOT read as success. The projection's ceiling
 * is that evidence was recorded, not that it was verified or that the plan is
 * achieved, so the sentence says exactly that much and stops.
 */
export function describeCriterion(criterion: WorkspaceCriterion): CriterionDescription {
  return {
    line: criterion.closure === 'candidate'
      ? 'Evidence recorded · not verified'
      : 'Open',
    owner: criterion.verificationOwner === 'operator_required'
      ? 'You'
      : 'Agent',
    reason: criterion.closureReason ?? '',
    evidenceCount: criterion.candidateEvidenceRefs.length,
  };
}

/** Counts for the section header. Candidates are counted, never called passed. */
export function summariseCriteria(criteria: readonly WorkspaceCriterion[]): {
  total: number;
  candidate: number;
  open: number;
  operatorRequired: number;
} {
  return {
    total: criteria.length,
    candidate: criteria.filter((item) => item.closure === 'candidate').length,
    open: criteria.filter((item) => item.closure === 'open').length,
    operatorRequired: criteria.filter((item) => item.verificationOwner === 'operator_required').length,
  };
}
