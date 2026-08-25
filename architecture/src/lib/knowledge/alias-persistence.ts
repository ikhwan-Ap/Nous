/**
 * K3-E — project/context-scoped, versioned alias records.
 *
 * KNOWLEDGE_AND_DECISIONS_SPEC S2 is explicit: "Aliases are explicit versioned
 * scoped records, not strings appended globally. Each alias records project,
 * smallest correct domain/capability/workflow scope, term, target knowledgeId,
 * provenance/evidence, review state, and lifecycle version."
 *
 * WHY THIS IS NOT `knowledge_relations.alias_of`. That edge links two RECORDS
 * that both already exist. An alias is a TERM — a normalized string in a scope —
 * that resolves TO a record. It has no source record of its own, it carries a
 * review state and a version the relation table has no column for, and its
 * uniqueness law is per (project, context, kind, normalized term) rather than
 * per record pair. `alias_of` remains what it is: a published statement that two
 * records name the same concept. This module owns the lookup vocabulary.
 *
 * NO SIMILARITY, ANYWHERE. There is no score, distance, embedding, or confidence
 * value in the contract, the table, or the resolution statement. The only
 * matching input is the output of `normalizeLookupKey` — the SAME normalization
 * law canonical identity uses, imported rather than reimplemented, because two
 * copies of a normalization rule drift and the drift silently splits identities.
 * S2: "Edit distance, fuzzy hashes, embeddings, LLM confidence, similar table
 * names, and similar descriptions cannot deduplicate, alias, merge, or establish
 * authority."
 *
 * AMBIGUITY FAILS CLOSED, TWICE. The database admits at most one ACCEPTED alias
 * per scoped term via a partial unique index, and this resolver refuses when it
 * sees more than one anyway. The second check is not redundant: the index cannot
 * express "an accepted alias in this context AND an accepted alias inherited
 * from a broader one", and a resolver that assumed the index had covered every
 * case would return the first row it happened to read.
 *
 * AN LLM MAY PROPOSE, NEVER RATIFY. `proposed` is a legitimate self-raised state
 * — that is what a proposal IS — but `accepted` goes through `evaluateAuthority`
 * and the database's own `ck_knowledge_aliases_no_self_ratify`.
 */

import { createHash } from 'node:crypto';
import type { KnowledgeError, KnowledgeResult } from './contracts.js';
import { KNOWLEDGE_KINDS, type KnowledgeKind } from './contracts.js';
import {
  DISPLAY_LABEL_MAX_BYTES,
  LOCAL_KEY_MAX_BYTES,
  hasForbiddenLookupText,
  normalizeLookupKey,
} from './canonical-identity.js';
import {
  ACTOR_CLEARANCES,
  DECISION_TIERS,
  evaluateAuthority,
  type ActorClearance,
  type DecisionTier,
} from '../lifecycle/decision-authority.js';
import { isCanonicalLineagePointer } from './lineage.js';

export const K3_ALIAS_CONTRACT = 'knowledge_alias/v1' as const;

/** The EXACT durable column surface, frozen and asserted by the logic suite. */
export const KNOWLEDGE_ALIAS_COLUMNS = [
  'alias_id', 'project_id', 'context_id', 'knowledge_kind',
  'normalized_term', 'display_term', 'target_knowledge_id',
  'review_state', 'alias_version',
  'source_pointer', 'source_digest',
  'tier', 'reviewer_id', 'reviewer_clearance', 'proposer_id',
  'operation_id', 'contract_version', 'created_at',
] as const;

/** Closed alias lifecycle. Only `accepted` ever resolves. */
export const ALIAS_REVIEW_STATES = ['proposed', 'accepted', 'rejected', 'superseded'] as const;
export type AliasReviewState = (typeof ALIAS_REVIEW_STATES)[number];

export const ALIAS_VERSION_MAX = 10_000;
const POINTER_MAX_BYTES = 400;

export type ValidatedAlias = {
  contractVersion: typeof K3_ALIAS_CONTRACT;
  aliasId: string;
  projectId: string;
  contextId: string;
  knowledgeKind: KnowledgeKind;
  normalizedTerm: string;
  displayTerm: string;
  targetKnowledgeId: string;
  reviewState: AliasReviewState;
  aliasVersion: number;
  sourcePointer: string;
  sourceDigest: string;
  tier: DecisionTier;
  reviewerId: string;
  reviewerClearance: ActorClearance;
  proposerId: string;
  operationId: string;
};

export type AliasError =
  | 'invalid_alias_candidate'
  | 'alias_target_missing'
  | 'ambiguous_alias'
  | 'not_found'
  | 'alias_persistence_failed';

export type AliasOutcome =
  | { ok: true; status: 'persisted' | 'duplicate'; aliasId: string }
  | { ok: false; error: AliasError };

export type ResolvedAlias = {
  contractVersion: typeof K3_ALIAS_CONTRACT;
  aliasId: string;
  targetKnowledgeId: string;
  aliasVersion: number;
};

export type AliasResolution =
  | { ok: true; resolved: ResolvedAlias }
  | { ok: false; error: AliasError };

type QueryClient = {
  query(sql: string, params?: unknown[]): Promise<{ rows: any[]; rowCount?: number }>;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
const CONTEXT_ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
const KNOWLEDGE_ID_RE = /^know_[0-9a-f]{32}$/;
const ALIAS_ID_RE = /^kali_[0-9a-f]{32}$/;
/**
 * Placeholder target for a retirement, which names a TERM and not a meaning.
 *
 * It satisfies the shared candidate validator's shape check and is then replaced
 * in SQL by the retired row's OWN target. Nothing a caller supplies can reach
 * the durable column through this path, which is what keeps retirement from
 * being a silent repoint.
 */
const RETIREMENT_TARGET_PLACEHOLDER = `know_${'0'.repeat(32)}`;
const SHA256_RE = /^[0-9a-f]{64}$/;

function error(code: string, field: string | undefined, message: string): KnowledgeError {
  return field ? { code, field, message } : { code, message };
}

function fail(errors: KnowledgeError[]): KnowledgeResult<never> {
  return { ok: false, errors };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function member<T extends string>(values: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (values as readonly string[]).includes(value);
}

function withinBytes(value: string, max: number): boolean {
  return Buffer.byteLength(value, 'utf8') <= max;
}

/** Normalize display text without case-folding: original text is retained. */
function normalizeDisplay(value: string): string {
  return value.normalize('NFC').trim().replace(/\s+/gu, ' ');
}

/**
 * Derive one scoped alias identity.
 *
 * The SCOPE is inside the derivation, which is what makes "the same term may
 * resolve differently in another scope or project" structural rather than a
 * convention: `net revenue` in `billing` and in `shipping` are different ids and
 * cannot collide. Length-prefixed segments so a boundary cannot be forged by
 * moving the split, and the version is included so a new alias version is a new
 * record rather than an edit of the old one.
 */
export function deriveAliasId(
  projectId: string,
  contextId: string,
  knowledgeKind: string,
  normalizedTerm: string,
  aliasVersion: number,
): string {
  const part = (value: string): string => `${value.length}:${value}`;
  const key = [
    part(projectId),
    part(contextId),
    part(knowledgeKind),
    part(normalizedTerm),
    part(String(aliasVersion)),
    part(K3_ALIAS_CONTRACT),
  ].join('|');
  return `kali_${createHash('sha256').update(key, 'utf8').digest('hex').slice(0, 32)}`;
}

/**
 * Validate one alias candidate.
 *
 * Pure and total: no I/O, no clock, no randomness.
 *
 * The authority gate applies only to `accepted`. A PROPOSAL is by definition
 * non-authoritative — it is the LLM-assisted output S2 explicitly permits — so
 * requiring a distinct reviewer there would make it impossible to raise one at
 * all. Every other state asserts a review happened and goes through
 * `evaluateAuthority`, the same gate publication and lineage use.
 */
export function validateAliasCandidate(input: unknown): KnowledgeResult<ValidatedAlias> {
  if (!isPlainRecord(input)) {
    return fail([error('K3_ALIAS_INPUT_INVALID', undefined, 'alias candidate must be a plain object')]);
  }
  const errors: KnowledgeError[] = [];

  const {
    projectId, contextId, knowledgeKind, term, targetKnowledgeId,
    reviewState, aliasVersion, sourcePointer, sourceDigest,
    tier, reviewerId, reviewerClearance, proposerId, operationId,
  } = input;

  if (typeof projectId !== 'string' || !UUID_RE.test(projectId)) {
    errors.push(error('K3_ALIAS_PROJECT_ID_INVALID', 'projectId', 'projectId must be a lifecycle UUID'));
  }
  if (typeof contextId !== 'string' || !CONTEXT_ID_RE.test(contextId)) {
    errors.push(error('K3_ALIAS_CONTEXT_ID_INVALID', 'contextId', 'contextId must be a bounded accepted context identity'));
  }
  if (!member(KNOWLEDGE_KINDS, knowledgeKind)) {
    errors.push(error('K3_ALIAS_KIND_UNKNOWN', 'knowledgeKind', 'knowledgeKind is not a closed universal knowledge kind'));
  }
  if (typeof targetKnowledgeId !== 'string' || !KNOWLEDGE_ID_RE.test(targetKnowledgeId)) {
    errors.push(error('K3_ALIAS_TARGET_INVALID', 'targetKnowledgeId', 'target must be a canonical knowledge identity'));
  }
  if (!member(ALIAS_REVIEW_STATES, reviewState)) {
    errors.push(error('K3_ALIAS_REVIEW_STATE_INVALID', 'reviewState', 'review state is outside the closed vocabulary'));
  }
  if (typeof aliasVersion !== 'number' || !Number.isSafeInteger(aliasVersion)
    || aliasVersion < 1 || aliasVersion > ALIAS_VERSION_MAX) {
    errors.push(error('K3_ALIAS_VERSION_INVALID', 'aliasVersion', 'alias version must be a bounded 1-based integer'));
  }
  if (!isCanonicalLineagePointer(sourcePointer) || !withinBytes(sourcePointer as string, POINTER_MAX_BYTES)) {
    errors.push(error('K3_ALIAS_POINTER_INVALID', 'sourcePointer', 'source pointer must be a canonical bounded identity pointer'));
  }
  if (typeof sourceDigest !== 'string' || !SHA256_RE.test(sourceDigest)) {
    errors.push(error('K3_ALIAS_SOURCE_DIGEST_INVALID', 'sourceDigest', 'source digest must be lowercase SHA-256'));
  }
  if (!member(DECISION_TIERS, tier)) {
    errors.push(error('K3_ALIAS_TIER_INVALID', 'tier', 'tier is outside the closed vocabulary'));
  }
  if (!member(ACTOR_CLEARANCES, reviewerClearance)) {
    errors.push(error('K3_ALIAS_CLEARANCE_INVALID', 'reviewerClearance', 'clearance is outside the closed vocabulary'));
  }
  if (typeof reviewerId !== 'string' || !ID_RE.test(reviewerId)) {
    errors.push(error('K3_ALIAS_REVIEWER_INVALID', 'reviewerId', 'reviewer identity is invalid'));
  }
  if (typeof proposerId !== 'string' || !ID_RE.test(proposerId)) {
    errors.push(error('K3_ALIAS_PROPOSER_INVALID', 'proposerId', 'proposer identity is invalid'));
  }
  if (typeof operationId !== 'string' || !ID_RE.test(operationId)) {
    errors.push(error('K3_ALIAS_OPERATION_INVALID', 'operationId', 'operation identity is invalid'));
  }

  // Forbidden content is checked on the RAW value before normalization: a
  // machine path or bare secret must be refused, not quietly reshaped into one
  // that passes. Same law as a canonical local key, imported not copied.
  if (typeof term === 'string' && hasForbiddenLookupText(term)) {
    errors.push(error('K3_ALIAS_FORBIDDEN_CONTENT', 'term', 'raw, secret, or path content is forbidden in an alias term'));
  }
  const normalizedTerm = typeof knowledgeKind === 'string' && typeof term === 'string'
    ? normalizeLookupKey(knowledgeKind, term)
    : null;
  const displayTerm = typeof term === 'string' ? normalizeDisplay(term) : null;
  if (!normalizedTerm || !withinBytes(normalizedTerm, LOCAL_KEY_MAX_BYTES)) {
    errors.push(error('K3_ALIAS_TERM_INVALID', 'term', 'term must normalize to non-empty text of at most 1,000 bytes'));
  }
  if (!displayTerm || !withinBytes(displayTerm, DISPLAY_LABEL_MAX_BYTES)) {
    errors.push(error('K3_ALIAS_DISPLAY_TERM_INVALID', 'term', 'display term must be non-empty and at most 200 bytes'));
  }

  if (errors.length || !normalizedTerm || !displayTerm) return fail(errors);

  // A proposal is non-authoritative by definition and may be self-raised. Any
  // other state asserts a review happened, and goes through the shared gate.
  if (reviewState !== 'proposed') {
    const authorized = evaluateAuthority({
      act: 'ratify',
      tier: tier as DecisionTier,
      actor: {
        actorId: reviewerId as string,
        clearance: reviewerClearance as ActorClearance,
        llmBacked: input.reviewerLlmBacked === true,
        automatic: input.reviewerAutomatic === true,
      },
      producerId: proposerId as string,
    });
    if (!authorized.ok) {
      const code = authorized.error === 'producer_self_authority'
        ? 'K3_ALIAS_SELF_RATIFY'
        : 'K3_ALIAS_AUTHORITY_INSUFFICIENT';
      return fail([error(code, 'reviewerId', authorized.error)]);
    }
  }

  return {
    ok: true,
    value: {
      contractVersion: K3_ALIAS_CONTRACT,
      aliasId: deriveAliasId(
        projectId as string, contextId as string, knowledgeKind as string,
        normalizedTerm, aliasVersion as number,
      ),
      projectId: projectId as string,
      contextId: contextId as string,
      knowledgeKind: knowledgeKind as KnowledgeKind,
      normalizedTerm,
      displayTerm,
      targetKnowledgeId: targetKnowledgeId as string,
      reviewState: reviewState as AliasReviewState,
      aliasVersion: aliasVersion as number,
      sourcePointer: sourcePointer as string,
      sourceDigest: sourceDigest as string,
      tier: tier as DecisionTier,
      reviewerId: reviewerId as string,
      reviewerClearance: reviewerClearance as ActorClearance,
      proposerId: proposerId as string,
      operationId: operationId as string,
    },
  };
}

/**
 * Persist one alias, as ONE atomic statement.
 *
 *   target     the EXISTENCE gate. The alias target must be a record in THIS
 *              project. The FK would refuse a dangling alias anyway, but a FK
 *              violation is an exception rather than an answer; this turns it
 *              into a closed code the caller can branch on.
 *
 *   conflict   the AMBIGUITY gate. An ACCEPTED alias for a scoped term that
 *              already has a different accepted alias is refused. The partial
 *              unique index enforces this too, and again the difference is
 *              between an exception and an answer.
 *
 *   priorop    whether this operation already wrote, so an exact retry is
 *              reported as inert rather than as a refused gate.
 *
 * `ON CONFLICT DO NOTHING` is defence in depth behind the gates, not the
 * decision itself.
 */
export const UPSERT_ALIAS_SQL = `
  WITH target AS (
    SELECT 1 AS present
      FROM knowledge_records r
     WHERE r.knowledge_id = $7::text
       AND r.project_id = $2::uuid
       AND r.context_id = $3::text
  ),
  conflict AS (
    SELECT 1 AS found
      FROM knowledge_aliases a
     WHERE a.project_id = $2::uuid
       AND a.context_id = $3::text
       AND a.knowledge_kind = $4::text
       AND a.normalized_term = $5::text
       AND a.review_state = 'accepted'
       AND $8::text = 'accepted'
       AND a.target_knowledge_id <> $7::text
  ),
  priorop AS (
    SELECT 1 AS answered
      FROM knowledge_aliases a
     WHERE a.project_id = $2::uuid
       AND a.context_id = $3::text
       AND a.knowledge_kind = $4::text
       AND a.normalized_term = $5::text
       AND a.operation_id = $15::text
  ),
  writable AS (
    SELECT 1 AS go
      FROM target
     WHERE NOT EXISTS (SELECT 1 FROM conflict)
       AND NOT EXISTS (SELECT 1 FROM priorop)
  ),
  ins AS (
    INSERT INTO knowledge_aliases (
      alias_id, project_id, context_id, knowledge_kind,
      normalized_term, display_term, target_knowledge_id,
      review_state, alias_version, source_pointer, source_digest,
      tier, reviewer_id, reviewer_clearance, proposer_id,
      operation_id, contract_version, created_at
    )
    SELECT $1::text, $2::uuid, $3::text, $4::text,
           $5::text, $6::text, $7::text,
           $8::text, $9::int, $10::text, $11::text,
           $12::text, $13::text, $14::text, $16::text,
           $15::text, $17::text, clock_timestamp()
      FROM writable
    ON CONFLICT (alias_id) DO NOTHING
    RETURNING alias_id
  )
  SELECT
    (SELECT count(*) FROM ins) AS written,
    (SELECT alias_id FROM ins) AS alias_id,
    (SELECT CASE WHEN EXISTS (SELECT 1 FROM target) THEN 0 ELSE 1 END) AS target_missing,
    (SELECT count(*) FROM conflict) AS conflict,
    (SELECT count(*) FROM priorop) AS prior_operation
`;

/**
 * Resolve one scoped term to its accepted alias target.
 *
 * EXACT, never ranked. The lookup is an equality match on the normalized term
 * within one project, context, and kind. There is no prefix scan, no `LIKE`, no
 * distance function, and no ordering by any score — a term that does not
 * normalize to a stored accepted alias is `not_found`, not the nearest concept.
 *
 * `match_count` is selected alongside so ambiguity is DETECTED rather than
 * assumed impossible. The newest version is chosen only when exactly one target
 * is in play; two distinct targets for one scoped term is a conflict the caller
 * must resolve, and it fails closed.
 */
export const RESOLVE_ALIAS_SQL = `
  WITH matches AS (
    SELECT a.alias_id, a.target_knowledge_id, a.alias_version
      FROM knowledge_aliases a
     WHERE a.project_id = $1::uuid
       AND a.context_id = $2::text
       AND a.knowledge_kind = $3::text
       AND a.normalized_term = $4::text
       AND a.review_state = 'accepted'
  )
  SELECT m.alias_id, m.target_knowledge_id, m.alias_version,
         (SELECT count(DISTINCT target_knowledge_id) FROM matches) AS match_count
    FROM matches m
   ORDER BY m.alias_version DESC, m.alias_id
   LIMIT 1
`;

function toCount(value: unknown): number {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value;
  if (typeof value === 'string' && /^\d{1,15}$/.test(value)) return Number(value);
  return 0;
}

/** Persist one validated alias. Idempotent on the bounded operation. */
export async function proposeAlias(client: QueryClient, candidate: unknown): Promise<AliasOutcome> {
  const validated = validateAliasCandidate(candidate);
  if (!validated.ok) return { ok: false, error: 'invalid_alias_candidate' };
  const value = validated.value;

  try {
    const result = await client.query(UPSERT_ALIAS_SQL, [
      value.aliasId, value.projectId, value.contextId, value.knowledgeKind,
      value.normalizedTerm, value.displayTerm, value.targetKnowledgeId,
      value.reviewState, value.aliasVersion, value.sourcePointer, value.sourceDigest,
      value.tier, value.reviewerId, value.reviewerClearance,
      value.operationId, value.proposerId, K3_ALIAS_CONTRACT,
    ]);
    const row = result.rows?.[0];
    if (!row) return { ok: false, error: 'alias_persistence_failed' };

    if (toCount(row.written) > 0) {
      return { ok: true, status: 'persisted', aliasId: String(row.alias_id ?? value.aliasId) };
    }
    if (toCount(row.target_missing) > 0) return { ok: false, error: 'alias_target_missing' };
    if (toCount(row.conflict) > 0) return { ok: false, error: 'ambiguous_alias' };
    if (toCount(row.prior_operation) > 0) {
      return { ok: true, status: 'duplicate', aliasId: value.aliasId };
    }
    // Fail closed: an unexplained non-write must never read as success.
    return { ok: false, error: 'alias_persistence_failed' };
  } catch {
    return { ok: false, error: 'alias_persistence_failed' };
  }
}

/**
 * Retire the accepted alias for one scoped term, as ONE statement.
 *
 * Two acts. The first is an append; the second IS AN UPDATE, and this table is
 * therefore not append-only. Stating that plainly matters, because the safety
 * argument rests on how narrow the update is, not on its absence:
 *
 *   1. INSERT the retiring act. It records WHO retired the term, at what
 *      version, against what provenance — none of which exists on the row being
 *      retired, whose reviewer is whoever accepted it. Its target is copied from
 *      the retired row, never from the caller.
 *   2. UPDATE the retired row's `review_state` from 'accepted' to 'superseded'.
 *      One column, one direction, and no other field: term, target, version,
 *      provenance, authority, and timestamp are all preserved verbatim, so the
 *      original act still reads exactly as it was reviewed. What changes is
 *      solely whether the term is still CLAIMED, which is what frees the partial
 *      unique index for a separately reviewed re-acceptance.
 *
 * The immutability trigger refuses UPDATE by default. This one transition is
 * admitted by an explicit exception that re-checks every other column for
 * equality, so the exception cannot widen into a general edit path.
 */
export const RETIRE_ALIAS_SQL = `
  WITH accepted AS (
    SELECT a.alias_id, a.target_knowledge_id
      FROM knowledge_aliases a
     WHERE a.project_id = $2::uuid
       AND a.context_id = $3::text
       AND a.knowledge_kind = $4::text
       AND a.normalized_term = $5::text
       AND a.review_state = 'accepted'
  ),
  priorop AS (
    SELECT 1 AS answered
      FROM knowledge_aliases a
     WHERE a.project_id = $2::uuid
       AND a.context_id = $3::text
       AND a.knowledge_kind = $4::text
       AND a.normalized_term = $5::text
       AND a.operation_id = $13::text
  ),
  ins AS (
    INSERT INTO knowledge_aliases (
      alias_id, project_id, context_id, knowledge_kind,
      normalized_term, display_term, target_knowledge_id,
      review_state, alias_version, source_pointer, source_digest,
      tier, reviewer_id, reviewer_clearance, proposer_id,
      operation_id, contract_version, created_at
    )
    -- The target is carried from the row being retired. Retirement names a
    -- TERM; a caller-supplied target here would be a repoint with no review.
    SELECT $1::text, $2::uuid, $3::text, $4::text,
           $5::text, $6::text, accepted.target_knowledge_id,
           'superseded', $7::int, $8::text, $9::text,
           $10::text, $11::text, $12::text, $14::text,
           $13::text, $15::text, clock_timestamp()
      FROM accepted
     WHERE NOT EXISTS (SELECT 1 FROM priorop)
    ON CONFLICT (alias_id) DO NOTHING
    RETURNING alias_id
  ),
  freed AS (
    -- The ONLY mutation, and it is state-only and one-way. Every other column
    -- of the original act is preserved verbatim, so history is unchanged; what
    -- moves is solely whether the term is still CLAIMED.
    UPDATE knowledge_aliases
       SET review_state = 'superseded'
     WHERE alias_id IN (SELECT alias_id FROM accepted)
       AND review_state = 'accepted'
       AND EXISTS (SELECT 1 FROM ins)
    RETURNING alias_id
  )
  SELECT
    (SELECT count(*) FROM ins) AS written,
    (SELECT alias_id FROM ins) AS alias_id,
    (SELECT count(*) FROM accepted) AS retired,
    (SELECT count(*) FROM priorop) AS prior_operation,
    (SELECT count(*) FROM freed) AS freed
`;

/**
 * Retire the accepted alias for one scoped term.
 *
 * The schema names `superseded` and carries `alias_version`, and its own comment
 * promises that "retiring an alias is a new row with review_state 'superseded'
 * ... never an UPDATE of the old one". But a superseding row alone retires
 * nothing: `uq_knowledge_aliases_accepted` keys on `review_state = 'accepted'`,
 * so the original row stays accepted and the scoped term is pinned to its first
 * target permanently. This statement is what makes that promise true.
 *
 * The retiring row copies the retired row's own `target_knowledge_id` forward
 * rather than accepting one from the caller: retirement names a TERM, and
 * letting a caller pass a target here would make it a silent repoint with no
 * separate review. Repointing is a SECOND, separately reviewed acceptance —
 * which the freed term now admits.
 *
 * HOW THE TERM IS FREED, stated exactly: the statement inserts the retiring act
 * and then UPDATEs the previously-accepted row's `review_state` to 'superseded'.
 * That update is a real mutation of a row already written. It is bounded to one
 * column in one direction, and the trigger exception verifies every other column
 * is unchanged before allowing it, so no meaning-bearing field can move through
 * this path — but it is an update, and calling the table append-only would
 * misdescribe what runs.
 *
 * RE-ACCEPTANCE NEEDS A FRESH `alias_version`. `deriveAliasId` hashes project,
 * context, kind, normalized term, and version — deliberately NOT `review_state`,
 * so an act has one identity across its lifecycle. A re-acceptance reusing the
 * retired row's version would therefore derive that row's existing `alias_id`
 * and be swallowed by `ON CONFLICT (alias_id) DO NOTHING`: the caller would see
 * success while the term stayed retired. Callers must supply the next version.
 */
export async function retireAlias(client: QueryClient, request: unknown): Promise<AliasOutcome> {
  // Validated through the SAME candidate law, with a placeholder target: the
  // real target is carried forward in SQL from the row being retired, so no
  // caller-supplied meaning can enter through this path.
  if (!isPlainRecord(request)) return { ok: false, error: 'invalid_alias_candidate' };
  const validated = validateAliasCandidate({
    ...request,
    reviewState: 'superseded',
    targetKnowledgeId: RETIREMENT_TARGET_PLACEHOLDER,
  });
  if (!validated.ok) return { ok: false, error: 'invalid_alias_candidate' };
  const value = validated.value;

  try {
    const result = await client.query(RETIRE_ALIAS_SQL, [
      value.aliasId, value.projectId, value.contextId, value.knowledgeKind,
      value.normalizedTerm, value.displayTerm,
      value.aliasVersion, value.sourcePointer, value.sourceDigest,
      value.tier, value.reviewerId, value.reviewerClearance,
      value.operationId, value.proposerId, K3_ALIAS_CONTRACT,
    ]);
    const row = result.rows?.[0];
    if (!row) return { ok: false, error: 'alias_persistence_failed' };

    if (toCount(row.written) > 0) {
      return { ok: true, status: 'persisted', aliasId: String(row.alias_id ?? value.aliasId) };
    }
    // A replayed retirement is a duplicate, not a failure.
    if (toCount(row.prior_operation) > 0) {
      return { ok: true, status: 'duplicate', aliasId: value.aliasId };
    }
    // Nothing accepted to retire. Reported rather than written silently.
    if (toCount(row.retired) === 0) return { ok: false, error: 'not_found' };
    return { ok: false, error: 'alias_persistence_failed' };
  } catch {
    return { ok: false, error: 'alias_persistence_failed' };
  }
}

/** Resolve one scoped term. Exact, scoped, and fail-closed on ambiguity. */
export async function resolveAlias(client: QueryClient, request: unknown): Promise<AliasResolution> {
  if (!isPlainRecord(request)) return { ok: false, error: 'invalid_alias_candidate' };
  const { projectId, contextId, knowledgeKind, term } = request;

  if (typeof projectId !== 'string' || !UUID_RE.test(projectId)) {
    return { ok: false, error: 'invalid_alias_candidate' };
  }
  if (typeof contextId !== 'string' || !CONTEXT_ID_RE.test(contextId)) {
    return { ok: false, error: 'invalid_alias_candidate' };
  }
  if (!member(KNOWLEDGE_KINDS, knowledgeKind)) return { ok: false, error: 'invalid_alias_candidate' };
  if (typeof term !== 'string' || hasForbiddenLookupText(term)) {
    return { ok: false, error: 'invalid_alias_candidate' };
  }
  const normalizedTerm = normalizeLookupKey(knowledgeKind, term);
  if (!normalizedTerm || !withinBytes(normalizedTerm, LOCAL_KEY_MAX_BYTES)) {
    return { ok: false, error: 'invalid_alias_candidate' };
  }

  try {
    const result = await client.query(RESOLVE_ALIAS_SQL, [projectId, contextId, knowledgeKind, normalizedTerm]);
    const row = result.rows?.[0];
    if (!row) return { ok: false, error: 'not_found' };

    // Two distinct targets for one scoped term cannot be reconciled
    // deterministically. S2 requires discussion, not the nearest concept.
    if (toCount(row.match_count) > 1) return { ok: false, error: 'ambiguous_alias' };

    const aliasId = typeof row.alias_id === 'string' ? row.alias_id : null;
    const targetKnowledgeId = typeof row.target_knowledge_id === 'string' ? row.target_knowledge_id : null;
    const aliasVersion = toCount(row.alias_version);
    // A row that fails these is corrupt durable state, not a resolution.
    if (!aliasId || !ALIAS_ID_RE.test(aliasId)) return { ok: false, error: 'alias_persistence_failed' };
    if (!targetKnowledgeId || !KNOWLEDGE_ID_RE.test(targetKnowledgeId)) {
      return { ok: false, error: 'alias_persistence_failed' };
    }
    if (aliasVersion < 1 || aliasVersion > ALIAS_VERSION_MAX) {
      return { ok: false, error: 'alias_persistence_failed' };
    }

    return {
      ok: true,
      resolved: { contractVersion: K3_ALIAS_CONTRACT, aliasId, targetKnowledgeId, aliasVersion },
    };
  } catch {
    return { ok: false, error: 'alias_persistence_failed' };
  }
}
