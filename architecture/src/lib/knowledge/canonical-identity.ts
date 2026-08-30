/**
 * K3-A — canonical knowledge identity and immutable versions.
 *
 * KNOWLEDGE_AND_DECISIONS_SPEC S2 opens with the rule this module exists to
 * make structural: "Published project knowledge uses stable immutable record
 * identity independent of display labels. A rename, preferred-term change, or
 * alias addition does not change `knowledgeId` or rewrite evidence, decisions,
 * checkpoints, Graphify mappings, or historical references."
 *
 * So identity is derived from scope alone — project, bounded context, knowledge
 * kind, normalized local key — and takes NO display label as input. The label
 * lives on the version, where a rename produces new terminology metadata
 * without touching the id anything else points at. That is not a convention
 * here; `deriveCanonicalKnowledgeIdentity` has no parameter for it.
 *
 * The label DOES participate in the statement digest, which is a different
 * question: not "which record is this" but "has this record already said
 * exactly this, under exactly this name". A label-only rename therefore appends
 * a version — S4's "versioned terminology metadata" — while `knowledgeId` and
 * every reference to it stay put.
 *
 * DERIVED, NOT SEQUENTIAL. `know_<32 hex>` over a canonical length-prefixed
 * serialization, the same `length:value` + `|` scheme as
 * `deriveKnowledgeJobIdentity` and artifact content identity, so no two field
 * splits can collide (`ab|c` vs `a|bc`). Two callers deriving from the same
 * facts reach the same id without coordinating, which is what lets the exact
 * scoped duplicate close deterministically.
 *
 * NORMALIZATION IS DELIBERATELY NARROW. S2 caps it at "trim/canonical
 * whitespace, a frozen Unicode normalization form, and case-folded lookup where
 * the knowledge-kind contract permits it", then forbids the rest outright:
 * "Edit distance, fuzzy hashes, embeddings, LLM confidence, similar table
 * names, and similar descriptions cannot deduplicate, alias, merge, or
 * establish authority." None of those appear below. When normalization is
 * unsure it does LESS, because failing to match yields a separate record for
 * review, whereas over-matching silently conflates two concepts.
 *
 * VERSIONS ARE APPEND-ONLY. A meaning change appends; it never rewrites. S4:
 * "No in-place statement rewrite turns an old value into a new rule." The
 * adapter issues no UPDATE or DELETE against a version at all, and the
 * migration's trigger refuses both regardless of who asks.
 *
 * PROVENANCE IS A JOIN, NOT A CLAIM. Every version names the K2 capsule
 * operation it came back from, and `capsule_id`/`source_digest` are PROJECTED
 * from that capsule row inside the admission statement rather than accepted
 * from the caller. A caller cannot assert provenance for work that was never
 * dispatched, and the composite foreign key keeps the reference inside one
 * project.
 *
 * PROVENANCE MUST ALSO BE CURRENT. K2 supersedes a capsule row in place, so
 * "a row exists" only proves the operation was dispatched at some point — not
 * that this fence is the live one. The admission statement therefore matches
 * the capsule's ENTIRE lease fence — `lease_id`, `attempt`, `lease_epoch`,
 * `generation` — which is what stops a straggler from a fenced-out attempt
 * admitting a statement its lease no longer authorises.
 *
 * The attempt alone would not do it. An evicted worker does not know it was
 * evicted, so it will happily declare the attempt number it believes is
 * current; bound to the caller's own claim, that lie matches. The other three
 * columns are the ones it cannot fabricate — a takeover moved `lease_id` to
 * another holder, K1 bumps `lease_epoch` on every acquisition including
 * takeover of an expired lease, and `generation` is the job's incarnation. The
 * candidate supplies what it believes; the DATABASE decides, against the row
 * K2 actually wrote.
 *
 * A RETRY THAT APPENDS NOTHING CHANGES NOTHING. `updated_at` on the identity is
 * a watermark for "when did this record last say something new", so it moves
 * only when a version is genuinely appended. An exact retry, an exact scoped
 * duplicate, and a refused conflict are all entirely inert: no tuple is
 * rewritten and no timestamp moves, because the conflict UPDATE is guarded on
 * the same decision the version insert reads.
 *
 * ponytail: identity and immutable versions only. This module does not alias,
 * relate, merge, split, compute freshness, resolve truth, wire E5
 * invalidation, dispatch to a host, or render anything. Those are later K3
 * slices; the remaining ceiling here is that a version's ADMISSION is
 * structural, while the semantic review that ratifies its meaning is not yet
 * built.
 */

import { createHash } from 'node:crypto';
import { containsBareSecret } from '../security/redaction.js';
import {
  ASSERTION_CLASSES,
  KNOWLEDGE_KINDS,
  KNOWLEDGE_SCHEMA_VERSION,
  type AssertionClass,
  type KnowledgeError,
  type KnowledgeKind,
  type KnowledgeResult,
} from './contracts.js';

export const KNOWLEDGE_CANONICAL_IDENTITY_CONTRACT = 'knowledge_canonical_identity/v1' as const;

/**
 * The EXACT durable columns of each table, frozen. The acceptance suite asserts
 * the APPLIED tables against these lists, so a new column cannot appear in
 * PostgreSQL without failing here first — which is what keeps "no raw sink" a
 * structural property rather than a review convention.
 */
export const KNOWLEDGE_RECORD_COLUMNS = [
  'knowledge_id', 'project_id', 'context_id', 'knowledge_kind',
  'normalized_local_key', 'schema_version', 'identity_contract_version',
  'created_at', 'updated_at',
] as const;

export const KNOWLEDGE_RECORD_VERSION_COLUMNS = [
  'knowledge_id', 'version_no', 'project_id',
  'normalized_statement', 'display_label', 'assertion_class', 'statement_digest',
  'job_id', 'operation_id', 'capsule_id', 'source_digest',
  'recorded_at',
] as const;

/** MASTER_PLAN S9.2: 1,000 UTF-8 bytes per normalized statement. */
export const STATEMENT_MAX_BYTES = 1_000;
/** The lookup key shares the statement ceiling; both are bounded text. */
export const LOCAL_KEY_MAX_BYTES = 1_000;
/** A display label is a label, not a paragraph. Narrower on purpose. */
export const DISPLAY_LABEL_MAX_BYTES = 200;
/** Dense per-record version ceiling. An unbounded counter is a rewrite loop. */
export const VERSION_MAX = 10_000;
/**
 * The K2 attempt ceiling, mirroring `knowledge_capsule_identity`'s own CHECK
 * (`attempt >= 1 AND attempt <= 1000`). Kept in step deliberately: a candidate
 * whose attempt could never exist in the capsule table is refused before it
 * reaches a statement rather than silently matching nothing.
 */
export const ATTEMPT_MAX = 1_000;
/**
 * `lease_epoch` and `generation` are `INTEGER` in `knowledge_capsule_identity`
 * with a lower CHECK of 1 and no upper bound, so the column's own ceiling is
 * int4. Bounding here at exactly that value refuses only what the column could
 * never hold: an out-of-range value would otherwise reach the server and fail
 * as a cast error, which this lane would report as the much vaguer
 * `admission_failed` rather than as the malformed candidate it is.
 */
export const FENCE_COUNTER_MAX = 2_147_483_647;

/**
 * Kinds whose contract permits case-folded lookup.
 *
 * S2 allows folding only "where the knowledge-kind contract permits it", and
 * the split is about whether the local key may be a STABLE EXTERNAL IDENTITY.
 * A glossary term, entity, workflow, or capability is named in prose, where
 * "Purchase Order" and "purchase order" are the same term. A `requirement`,
 * `constraint`, `acceptance_obligation`, or `relation` may carry a schema/API
 * identifier — `REQ-001`, a column name, a predicate — where case is meaning
 * and folding would conflate two distinct records.
 *
 * The asymmetry is intentional: not folding produces a SEPARATE record that a
 * reviewer can still merge later, whereas folding wrongly silently merges two
 * concepts into one identity that nothing can pull back apart.
 */
export const CASE_FOLDED_KNOWLEDGE_KINDS = [
  'glossary_term', 'entity', 'workflow', 'workflow_rule', 'capability',
  'architecture_driver', 'risk', 'open_question', 'assumption',
] as const satisfies readonly KnowledgeKind[];

const CASE_FOLDED = new Set<string>(CASE_FOLDED_KNOWLEDGE_KINDS);

const KNOWLEDGE_ID_RE = /^know_[0-9a-f]{32}$/;
const CONTEXT_ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
const OPERATION_ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
/** K1's `lease_holder_id` charset, which `knowledge_capsule_identity.lease_id`
 *  CHECKs identically. Same identity under two names; one bound. */
const LEASE_ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
const JOB_ID_RE = /^job_[0-9a-f]{32}$/;
const CAPSULE_ID_RE = /^kcap_[0-9a-f]{32}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA256_RE = /^[0-9a-f]{64}$/;

/**
 * Raw-sink value guards. Mirrors the frozen posture of `contracts.ts` and
 * `semantic-capsule.ts`: forbidden content is REFUSED rather than stripped, so
 * a caller can never believe it published text that was silently dropped.
 */
const RAW_VALUE_RE = /(?:raw\s*(?:prompt|transcript|source)|(?:prompt|transcript)\s*(?:text|body|content)|source\s*(?:body|quote|text|content)|model\s*(?:request|response|output)|stdout|stderr|(?:api[_ -]?key|secret|credential|password)\s*[:=]|\b(?:bearer|sk-[a-z0-9_-]{8,})\b)/i;
/**
 * The path shapes themselves, authored once.
 *
 * Two regexes are built from this single source because the two callers ask
 * different questions. A LOOKUP KEY is checked anchored: a key that is a path
 * starts with one, and anchoring keeps an ordinary term containing `/var/` in
 * prose from being refused as a key it was never going to be. A free-text
 * STATEMENT is checked unanchored, because a sentence can carry a path
 * anywhere in it and that path would become part of a permanent identity.
 *
 * Sharing the source is the point. The header note above says two copies of a
 * refusal rule drift and the looser copy is the one that admits a secret; that
 * applies just as much to a second copy written for a second caller.
 */
const MACHINE_PATH_BODY = String.raw`[A-Za-z]:[\\/]|\\\\|\/(?:Users|home|var|tmp|private|workspace)(?:\/|$)`;
const MACHINE_PATH_RE = new RegExp(`^(?:${MACHINE_PATH_BODY})`);
const MACHINE_PATH_ANYWHERE_RE = new RegExp(`(?:${MACHINE_PATH_BODY})`);

function fail(errors: KnowledgeError[]): KnowledgeResult<never> {
  return { ok: false, errors };
}

function error(code: string, field: string | undefined, message: string): KnowledgeError {
  return field ? { code, field, message } : { code, message };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * The forbidden-content law for any bounded knowledge lookup text.
 *
 * Exported so the alias lane applies THIS law rather than a second copy of it.
 * An alias term is the same class of value as a local key — a normalized string
 * a caller supplies and the database stores — so a machine path, raw payload, or
 * bare secret must be refused in exactly the same cases. Two copies of a refusal
 * rule drift, and the copy that drifts looser is the one that admits a secret.
 */
export function hasForbiddenLookupText(value: string): boolean {
  return RAW_VALUE_RE.test(value) || MACHINE_PATH_RE.test(value) || containsBareSecret(value);
}

/**
 * The same refusal, widened for free text.
 *
 * A caller deriving an identity from a whole sentence cannot use the anchored
 * check: `Config lives at C:\Users\...` carries a machine path that the
 * anchored form does not see, and that path would then be normalized into a
 * `localKey` and stored as a permanent identity — the exact durable leak core
 * rule 7 forbids. Raw-value and bare-secret checks are unchanged; only the path
 * shape needs to match anywhere.
 */
export function hasForbiddenStatementText(value: string): boolean {
  return RAW_VALUE_RE.test(value) || MACHINE_PATH_ANYWHERE_RE.test(value) || containsBareSecret(value);
}

function hasForbiddenText(value: string): boolean {
  return hasForbiddenLookupText(value);
}

/**
 * The complete normalization law, and nothing more.
 *
 * NFC first so composed and decomposed forms of the same grapheme agree, then
 * trim, then collapse internal whitespace runs, then fold case only for kinds
 * whose contract permits it. `toLowerCase` is used rather than a locale-aware
 * fold because the result must be byte-stable across machines — a locale-
 * sensitive fold would derive different identities for the same term depending
 * on the host's locale, which would break the "same facts derive the same id"
 * property the whole scheme rests on.
 */
export function normalizeLookupKey(knowledgeKind: string, value: string): string {
  const collapsed = value.normalize('NFC').trim().replace(/\s+/gu, ' ');
  return CASE_FOLDED.has(knowledgeKind) ? collapsed.toLowerCase() : collapsed;
}

/** Normalize a bounded text field. Statements are never case-folded. */
function normalizeText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.normalize('NFC').trim().replace(/\s+/gu, ' ');
  return normalized || null;
}

function withinBytes(value: string, max: number): boolean {
  return Buffer.byteLength(value, 'utf8') <= max;
}

/**
 * The digest of what a version ASSERTS.
 *
 * Three things are inside the hash rather than compared beside it:
 *
 *   assertionClass  the same sentence offered as `explicit_fact` and as
 *                   `inference` are different claims, and S3 forbids flattening
 *                   uncertainty into a current fact.
 *   statement       the claim itself.
 *   displayLabel    the VERSIONED terminology metadata. S4 requires a
 *                   "label-only rename with stable concept identity" to produce
 *                   "versioned terminology metadata", so a changed label is a
 *                   new version of what this record says it is called. Leaving
 *                   the label out would make a rename collide with the
 *                   exact-duplicate probe and be silently discarded — the
 *                   record would keep asserting the OLD name with no history
 *                   that a rename was ever requested.
 *
 * Length-prefixed so no field boundary can be forged by moving the split
 * (`ab|c` vs `a|bc`).
 *
 * The label is NOT an identity input — `deriveCanonicalKnowledgeIdentity` still
 * takes no label at all, so `knowledgeId` is unchanged by a rename. The label
 * only decides whether this is a new VERSION under that stable identity.
 */
export function deriveStatementDigest(
  assertionClass: string,
  statement: string,
  displayLabel: string,
): string {
  const key = [
    `${assertionClass.length}:${assertionClass}`,
    `${statement.length}:${statement}`,
    `${displayLabel.length}:${displayLabel}`,
  ].join('|');
  return createHash('sha256').update(key, 'utf8').digest('hex');
}

export type CanonicalKnowledgeIdentityInput = {
  projectId: string;
  contextId: string;
  knowledgeKind: KnowledgeKind;
  localKey: string;
};

export type CanonicalKnowledgeIdentity = {
  knowledgeId: string;
  projectId: string;
  contextId: string;
  knowledgeKind: KnowledgeKind;
  normalizedLocalKey: string;
  schemaVersion: typeof KNOWLEDGE_SCHEMA_VERSION;
  identityContractVersion: typeof KNOWLEDGE_CANONICAL_IDENTITY_CONTRACT;
};

/**
 * Derive the stable project/context/kind/local-key identity of one record.
 *
 * Pure and total: no I/O, no clock, no randomness. Takes no display label by
 * construction, which is what makes "a rename does not change knowledgeId" a
 * property of the signature rather than a promise in a comment.
 */
export function deriveCanonicalKnowledgeIdentity(
  input: CanonicalKnowledgeIdentityInput,
): KnowledgeResult<CanonicalKnowledgeIdentity> {
  if (!isPlainRecord(input)) {
    return fail([error('K3_IDENTITY_INPUT_INVALID', undefined, 'identity input must be a plain object')]);
  }
  const errors: KnowledgeError[] = [];

  if (typeof input.projectId !== 'string' || !UUID_RE.test(input.projectId)) {
    errors.push(error('K3_PROJECT_ID_INVALID', 'projectId', 'projectId must be a lifecycle UUID'));
  }
  if (typeof input.contextId !== 'string' || !CONTEXT_ID_RE.test(input.contextId)) {
    errors.push(error('K3_CONTEXT_ID_INVALID', 'contextId', 'contextId must be a bounded accepted context identity'));
  }
  if (!(KNOWLEDGE_KINDS as readonly string[]).includes(input.knowledgeKind as string)) {
    errors.push(error('K3_KNOWLEDGE_KIND_UNKNOWN', 'knowledgeKind', 'knowledgeKind is not a closed universal knowledge kind'));
  }

  // Forbidden content is checked on the RAW value before normalization: a
  // machine path or bare secret must be refused, not quietly reshaped into one
  // that passes.
  if (typeof input.localKey === 'string' && hasForbiddenText(input.localKey)) {
    errors.push(error('K3_FORBIDDEN_CONTENT', 'localKey', 'raw, secret, or path content is forbidden in a lookup key'));
  }
  const normalizedLocalKey = typeof input.knowledgeKind === 'string' && typeof input.localKey === 'string'
    ? normalizeLookupKey(input.knowledgeKind, input.localKey)
    : null;
  if (!normalizedLocalKey || !withinBytes(normalizedLocalKey, LOCAL_KEY_MAX_BYTES)) {
    errors.push(error('K3_LOCAL_KEY_INVALID', 'localKey', 'localKey must normalize to non-empty text of at most 1,000 bytes'));
  }

  if (errors.length || !normalizedLocalKey) return fail(errors);

  // Length-prefixed segments: no two distinct field splits can produce the same
  // key, so `context|kind` boundaries cannot be forged by moving the split.
  const part = (value: string): string => `${value.length}:${value}`;
  const key = [
    part(input.projectId),
    part(input.contextId),
    part(input.knowledgeKind),
    part(normalizedLocalKey),
    part(String(KNOWLEDGE_SCHEMA_VERSION)),
    part(KNOWLEDGE_CANONICAL_IDENTITY_CONTRACT),
  ].join('|');

  return {
    ok: true,
    value: {
      knowledgeId: `know_${createHash('sha256').update(key, 'utf8').digest('hex').slice(0, 32)}`,
      projectId: input.projectId,
      contextId: input.contextId,
      knowledgeKind: input.knowledgeKind,
      normalizedLocalKey,
      schemaVersion: KNOWLEDGE_SCHEMA_VERSION,
      identityContractVersion: KNOWLEDGE_CANONICAL_IDENTITY_CONTRACT,
    },
  };
}

// ============================================================
// Durable admission
// ============================================================

/** Closed rejection vocabulary. A caller branches on these; it never parses text. */
export type KnowledgeAdmissionError =
  | 'invalid_knowledge_identity'
  | 'capsule_not_dispatched'
  | 'operation_conflict'
  | 'admission_failed';

export type StoredKnowledgeVersion = {
  knowledgeId: string;
  versionNo: number;
  statementDigest: string;
  jobId: string;
  operationId: string;
  capsuleId: string;
  sourceDigest: string;
};

/**
 * Four distinct durable facts, reported apart because a caller must act on them
 * differently:
 *
 *   recorded          a new identity and its first version
 *   version_appended  a new statement under an existing identity
 *   exact_duplicate   the same claim already current under this identity, from
 *                     a DIFFERENT operation — S2's `exact_duplicate` class,
 *                     which "closes the duplicate candidate without changing
 *                     canonical authority"
 *   duplicate         an exact retry of the SAME operation — inert
 */
export type KnowledgeAdmissionOutcome =
  | {
      ok: true;
      status: 'recorded' | 'version_appended' | 'exact_duplicate' | 'duplicate';
      identity: CanonicalKnowledgeIdentity;
      stored: StoredKnowledgeVersion;
    }
  | { ok: false; error: KnowledgeAdmissionError };

export type KnowledgeVersionCandidate = CanonicalKnowledgeIdentityInput & {
  displayLabel: string;
  statement: string;
  assertionClass: AssertionClass;
  jobId: string;
  operationId: string;
  capsuleId: string;
  /**
   * The COMPLETE K2 lease fence this statement came back under.
   *
   * All four are carried so they can be COMPARED against the current capsule
   * row, never so a caller can certify its own currency: the admission
   * statement matches every one against `knowledge_capsule_identity`, and a
   * candidate that is not the live fence selects no capsule and therefore
   * writes nothing.
   *
   * The attempt ALONE is not the fence, and binding to it alone is the defect
   * this shape closes. K2 supersedes a capsule row in place and moves all four
   * columns together, so a straggler that simply DECLARES the current attempt
   * number would match an attempt-only comparison while still holding a dead
   * lease. The other three are what it cannot fabricate:
   *
   *   leaseId      K1's `lease_holder_id`. A takeover changes WHO owns the job,
   *                and an evicted holder cannot name the new one.
   *   leaseEpoch   bumped by K1 on EVERY acquisition, including takeover of an
   *                expired lease — which is exactly the straggler's case, so
   *                its epoch is permanently behind.
   *   generation   the job's incarnation. A new generation is a new lease scope
   *                entirely.
   *
   * A caller declaring higher numbers does not become current — it stops
   * matching. The DATABASE decides, from the row K2 actually wrote.
   */
  leaseId: string;
  attempt: number;
  leaseEpoch: number;
  generation: number;
};

type QueryClient = {
  query(sql: string, params?: unknown[]): Promise<{ rows: any[]; rowCount?: number }>;
};

const VERSION_READ_COLUMNS =
  'v.knowledge_id, v.project_id, v.version_no, v.statement_digest, v.job_id, v.operation_id, v.capsule_id, v.source_digest';

/**
 * The whole admission, as ONE atomic statement.
 *
 * Chained CTEs rather than a hand-rolled transaction, for the same reason the
 * K2 fenced write is a single statement: the injected client may be a pooled
 * `pg.Pool`, where each `query()` checks out a DIFFERENT connection, so a
 * BEGIN/COMMIT issued from application code would silently span connections and
 * guarantee nothing. Atomicity as a property of the statement holds for a pool,
 * a dedicated client, and a transaction client alike.
 *
 *   capsule    the provenance gate, and it comes FIRST because everything else
 *              is gated on it. No row means the operation was never dispatched
 *              under this fence in this project, so nothing downstream writes —
 *              not even the identity. Ordering it after the identity upsert
 *              would leave a dangling `knowledge_records` row behind every
 *              refused version, which is exactly the "no dangling record/edge"
 *              rule §3 states. `capsule_id` and `source_digest` are PROJECTED
 *              from here, never taken from the caller.
 *
 *              It matches the WHOLE K2 LEASE FENCE — lease_id, attempt,
 *              lease_epoch, generation — not identity and not attempt alone.
 *              K2 supersedes a capsule row IN PLACE: `capsule-persistence`
 *              moves all four columns together under the same (project, job,
 *              operation) primary key when a newer attempt takes over. So the
 *              row's mere existence proves only that the operation was
 *              dispatched at SOME point.
 *
 *              Matching `attempt` alone is not enough, and that is the sharp
 *              edge here. A straggler evicted from attempt 1 does not know it
 *              was evicted; it can simply DECLARE attempt 2, and an
 *              attempt-only comparison bound to the caller's own claim would
 *              match. The other three columns are what it cannot fabricate:
 *              `lease_id` names WHO holds the job and a takeover moved it,
 *              `lease_epoch` is bumped by K1 on every acquisition INCLUDING
 *              takeover of an expired lease, and `generation` is the job's
 *              incarnation. A stale worker cannot reproduce them, so its
 *              statement is gated off and reported as `capsule_not_dispatched`:
 *              under this fence, it was not.
 *
 *              This is a DATABASE comparison, not a caller assertion. The
 *              candidate carries the fence it believes it ran under; the row K2
 *              actually wrote decides. Declaring higher numbers cannot launder
 *              currency — it simply fails to match.
 *   current    the latest version's statement digest. This is the
 *              exact-duplicate probe, and it must live INSIDE the statement: a
 *              duplicate claim arriving under a DIFFERENT operation does not
 *              collide with the operation unique constraint, so without this
 *              gate it would append a redundant version instead of closing.
 *   priorop    whether THIS operation already wrote a version. An exact retry
 *              collides on the operation unique constraint, so it could never
 *              append — but it must also not be allowed to TOUCH the identity
 *              row, which is why the probe is hoisted here rather than left to
 *              `ON CONFLICT DO NOTHING`.
 *   appendable the SINGLE decision: a version will be appended only if the
 *              capsule gate passed, this exact claim is not already current,
 *              and this operation has not already been answered. Both the
 *              identity's watermark update and the version insert read this one
 *              CTE, so the two can never disagree about whether an append
 *              happened.
 *   ident      upserts the IDENTITY, but only `FROM capsule`. The conflict
 *              action is GUARDED by `appendable`, which is what makes an exact
 *              retry or duplicate ENTIRELY INERT: with the guard false the
 *              UPDATE does not fire at all, so `updated_at` keeps the value it
 *              had and no tuple is rewritten. `updated_at` is a watermark for
 *              "when did this record last say something new", and moving it for
 *              a retry that appended nothing would make every reader's staleness
 *              check a lie. The migration's trigger refuses any real identity
 *              change regardless.
 *   existing   the identity row for the inert case. A guarded `DO UPDATE`
 *              returns NOTHING when its WHERE is false, so without this the
 *              statement could not tell "nothing to append" from "never
 *              dispatched" and an exact retry would be misreported as
 *              `capsule_not_dispatched`. It is joined `FROM capsule` for
 *              precisely that reason: an undispatched operation must still
 *              yield no row at all, even when the identity already exists.
 *   resolved   `ident` when it wrote, `existing` otherwise — never both, since
 *              `existing` is guarded on `NOT EXISTS (SELECT 1 FROM ident)`.
 *   nextver    the dense version number, computed under the identity row's
 *              lock. COALESCE(MAX)+1 is safe because in the appendable case the
 *              conflict UPDATE did fire and has locked the parent row, so two
 *              concurrent admissions for the same record serialize rather than
 *              racing to one version_no — and if they did tie, the primary key
 *              refuses the second. In the inert case no lock is taken and none
 *              is needed: nothing is inserted.
 *   ins        appends, and only when `appendable` says so. The `ON CONFLICT
 *              DO NOTHING` on the operation unique constraint is kept as
 *              defence in depth behind that decision, not as the decision.
 *
 * `identity_created` distinguishes a first dispatch from an existing record
 * without a second round trip: `xmax = 0` is true only for a freshly inserted
 * tuple.
 *
 * All CTEs read ONE snapshot, so `current`, `priorop`, and `nextver` cannot see
 * `ins`. That is the intent: they describe the state the append is decided
 * against.
 *
 * EVERY parameter carries an explicit cast. Placeholders inside a CTE's SELECT
 * list are not type-inferred from the target columns the way a plain INSERT's
 * VALUES row would be, so an uncast `$1` compared against a `uuid` column would
 * leave resolution to the server. Naming the types makes the plan deterministic
 * and turns a malformed id into an immediate cast error rather than a silently
 * non-matching comparison — which, in a statement whose job is to match a live
 * capsule row, would read as "never dispatched".
 */
export const ADMIT_KNOWLEDGE_VERSION_SQL = `
  WITH capsule AS (
    SELECT kci.capsule_id, kci.source_digest
      FROM knowledge_capsule_identity kci
     WHERE kci.project_id = $2::uuid
       AND kci.job_id = $7::text
       AND kci.operation_id = $8::text
       AND kci.capsule_id = $9::text
       AND kci.lease_id = $14::text
       AND kci.attempt = $15::int
       AND kci.lease_epoch = $16::int
       AND kci.generation = $17::int
  ),
  current AS (
    SELECT v.statement_digest
      FROM knowledge_record_versions v
     WHERE v.knowledge_id = $1::text AND v.project_id = $2::uuid
     ORDER BY v.version_no DESC
     LIMIT 1
  ),
  priorop AS (
    SELECT 1 AS answered
      FROM knowledge_record_versions v
     WHERE v.knowledge_id = $1::text AND v.project_id = $2::uuid
       AND v.operation_id = $8::text
  ),
  appendable AS (
    SELECT 1 AS go
      FROM capsule
     WHERE NOT EXISTS (SELECT 1 FROM current WHERE current.statement_digest = $13::text)
       AND NOT EXISTS (SELECT 1 FROM priorop)
  ),
  ident AS (
    INSERT INTO knowledge_records (
      knowledge_id, project_id, context_id, knowledge_kind,
      normalized_local_key, schema_version, identity_contract_version,
      created_at, updated_at
    )
    SELECT $1::text, $2::uuid, $3::text, $4::text, $5::text, 1, $6::text,
           clock_timestamp(), clock_timestamp()
      FROM capsule
    ON CONFLICT (knowledge_id) DO UPDATE SET updated_at = clock_timestamp()
      WHERE EXISTS (SELECT 1 FROM appendable)
    RETURNING knowledge_id, project_id, (xmax = 0) AS identity_created
  ),
  existing AS (
    SELECT r.knowledge_id, r.project_id, false AS identity_created
      FROM knowledge_records r, capsule
     WHERE r.knowledge_id = $1::text AND r.project_id = $2::uuid
       AND NOT EXISTS (SELECT 1 FROM ident)
  ),
  resolved AS (
    SELECT knowledge_id, project_id, identity_created FROM ident
    UNION ALL
    SELECT knowledge_id, project_id, identity_created FROM existing
  ),
  nextver AS (
    SELECT COALESCE(MAX(v.version_no), 0) + 1 AS version_no
      FROM knowledge_record_versions v
      JOIN resolved ON resolved.knowledge_id = v.knowledge_id
  ),
  ins AS (
    INSERT INTO knowledge_record_versions (
      knowledge_id, version_no, project_id,
      normalized_statement, display_label, assertion_class, statement_digest,
      job_id, operation_id, capsule_id, source_digest, recorded_at
    )
    SELECT resolved.knowledge_id, nextver.version_no, resolved.project_id,
           $10::text, $11::text, $12::text, $13::text,
           $7::text, $8::text, capsule.capsule_id, capsule.source_digest,
           clock_timestamp()
      FROM resolved, nextver, capsule
     WHERE nextver.version_no <= ${VERSION_MAX}
       AND EXISTS (SELECT 1 FROM appendable)
    ON CONFLICT (knowledge_id, operation_id) DO NOTHING
    RETURNING knowledge_id, version_no, statement_digest,
              job_id, operation_id, capsule_id, source_digest
  )
  SELECT resolved.knowledge_id, resolved.identity_created,
         ins.version_no, ins.statement_digest,
         ins.job_id, ins.operation_id, ins.capsule_id, ins.source_digest
    FROM resolved LEFT JOIN ins ON ins.knowledge_id = resolved.knowledge_id
`;

function toCount(value: unknown): number | null {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value >= 0 ? value : null;
  if (typeof value === 'string' && /^\d{1,15}$/.test(value)) return Number(value);
  return null;
}

/**
 * Map a durable row to the read shape.
 *
 * A row that fails this gate is reported as ABSENT rather than repaired: a
 * partially readable version would let a caller believe a statement is current
 * when nothing can confirm what was actually written.
 */
function toStored(row: unknown): StoredKnowledgeVersion | null {
  if (!isPlainRecord(row)) return null;
  const versionNo = toCount(row.version_no);
  if (
    versionNo === null || versionNo < 1
    || typeof row.knowledge_id !== 'string' || !KNOWLEDGE_ID_RE.test(row.knowledge_id)
    || typeof row.statement_digest !== 'string' || !SHA256_RE.test(row.statement_digest)
    || typeof row.job_id !== 'string' || !JOB_ID_RE.test(row.job_id)
    || typeof row.operation_id !== 'string' || !OPERATION_ID_RE.test(row.operation_id)
    || typeof row.capsule_id !== 'string' || !CAPSULE_ID_RE.test(row.capsule_id)
    || typeof row.source_digest !== 'string' || !SHA256_RE.test(row.source_digest)
  ) return null;
  return {
    knowledgeId: row.knowledge_id,
    versionNo,
    statementDigest: row.statement_digest,
    jobId: row.job_id,
    operationId: row.operation_id,
    capsuleId: row.capsule_id,
    sourceDigest: row.source_digest,
  };
}

/**
 * Explain an admission that appended nothing.
 *
 * Purely diagnostic: the write already did or did not happen atomically above,
 * and nothing here changes durable state. It exists because a single statement
 * cannot report WHICH gate refused it, and the answers demand different caller
 * behaviour — a conflict is a bug in the caller's derivation, a duplicate is
 * success, and an undispatched capsule means the operation never happened.
 *
 * Read in the order the gates apply, so a row failing two is reported as the
 * more specific failure. These reads are NOT part of the admission's snapshot,
 * which is acceptable precisely because the outcome is already decided: this
 * call cannot write, cannot retry, and cannot turn a refusal into a success.
 */
async function classifyNoAppend(
  client: QueryClient,
  identity: CanonicalKnowledgeIdentity,
  statementDigest: string,
  candidate: KnowledgeVersionCandidate,
): Promise<KnowledgeAdmissionOutcome> {
  // 1. Did THIS operation already write a version under this identity?
  const sameOperation = await client.query(
    `SELECT ${VERSION_READ_COLUMNS}
       FROM knowledge_record_versions v
      WHERE v.knowledge_id = $1::text AND v.project_id = $2::uuid AND v.operation_id = $3::text`,
    [identity.knowledgeId, identity.projectId, candidate.operationId],
  );
  const existing = toStored(sameOperation.rows?.[0]);
  if (sameOperation.rows?.[0]) {
    // A row that exists but does not read back cleanly is refused rather than
    // overwritten: overwriting would destroy the record of what was asserted.
    if (!existing) return { ok: false, error: 'operation_conflict' };
    // Same operation, same claim: an exact retry. Inert by design.
    if (existing.statementDigest === statementDigest) {
      return { ok: true, status: 'duplicate', identity, stored: existing };
    }
    // Same operation, DIFFERENT claim. Refused at any version: the operation
    // was already answered by other bytes, and admitting this would let a
    // retry silently substitute the statement a record asserts.
    return { ok: false, error: 'operation_conflict' };
  }

  // 2. Is this exact claim already current under this identity, from another
  //    operation? S2's `exact_duplicate`: it closes without changing canonical
  //    authority, so the CURRENT version is returned unchanged.
  const current = await client.query(
    `SELECT ${VERSION_READ_COLUMNS}
       FROM knowledge_record_versions v
      WHERE v.knowledge_id = $1::text AND v.project_id = $2::uuid
      ORDER BY v.version_no DESC
      LIMIT 1`,
    [identity.knowledgeId, identity.projectId],
  );
  const latest = toStored(current.rows?.[0]);
  if (latest && latest.statementDigest === statementDigest) {
    return { ok: true, status: 'exact_duplicate', identity, stored: latest };
  }

  // 3. The identity exists (the capsule gate passed, or nothing would have been
  //    returned at all) and neither the operation nor the claim explains the
  //    refusal. The remaining possibility is the version ceiling. Fail closed:
  //    an unexplained non-append must never read as success.
  return { ok: false, error: 'admission_failed' };
}

/** Structural gate over the candidate. A shape that fails never reaches a statement. */
function validCandidate(value: unknown): value is KnowledgeVersionCandidate {
  if (!isPlainRecord(value)) return false;
  const label = normalizeText(value.displayLabel);
  const statement = normalizeText(value.statement);
  return (
    typeof value.jobId === 'string' && JOB_ID_RE.test(value.jobId)
    && typeof value.operationId === 'string' && OPERATION_ID_RE.test(value.operationId)
    && typeof value.capsuleId === 'string' && CAPSULE_ID_RE.test(value.capsuleId)
    // The whole K2 fence, each bounded to the capsule column's own CHECK. A
    // value that could never match a real row is refused here rather than
    // spending a statement to match nothing — and, for the integers, rather
    // than reaching the server as a cast error this lane would have to report
    // as the much vaguer `admission_failed`.
    //
    // `leaseId` shares the capsule table's `lease_id` charset, which is K1's
    // `lease_holder_id` charset. Same identity, same bound.
    && typeof value.leaseId === 'string' && LEASE_ID_RE.test(value.leaseId)
    && typeof value.attempt === 'number' && Number.isSafeInteger(value.attempt)
    && value.attempt >= 1 && value.attempt <= ATTEMPT_MAX
    && typeof value.leaseEpoch === 'number' && Number.isSafeInteger(value.leaseEpoch)
    && value.leaseEpoch >= 1 && value.leaseEpoch <= FENCE_COUNTER_MAX
    && typeof value.generation === 'number' && Number.isSafeInteger(value.generation)
    && value.generation >= 1 && value.generation <= FENCE_COUNTER_MAX
    && (ASSERTION_CLASSES as readonly string[]).includes(value.assertionClass as string)
    && label !== null && withinBytes(label, DISPLAY_LABEL_MAX_BYTES) && !hasForbiddenText(label)
    && statement !== null && withinBytes(statement, STATEMENT_MAX_BYTES) && !hasForbiddenText(statement)
  );
}

/**
 * Admit one immutable version under a canonical identity.
 *
 * Idempotent on the CLAIM, not on a timestamp. An exact retry of the same
 * operation writes nothing and reports `duplicate`; the same claim arriving
 * under a different operation closes as `exact_duplicate` and leaves canonical
 * authority untouched; a different claim under the same operation is refused
 * and never overwrites. Nothing is published, ratified, or resolved here — a
 * durable version is a recorded assertion, not accepted meaning.
 */
export async function admitKnowledgeVersion(
  client: QueryClient,
  candidate: KnowledgeVersionCandidate,
): Promise<KnowledgeAdmissionOutcome> {
  if (!validCandidate(candidate)) return { ok: false, error: 'invalid_knowledge_identity' };
  const derived = deriveCanonicalKnowledgeIdentity(candidate);
  if (!derived.ok) return { ok: false, error: 'invalid_knowledge_identity' };
  const identity = derived.value;

  const statement = normalizeText(candidate.statement)!;
  const displayLabel = normalizeText(candidate.displayLabel)!;
  const statementDigest = deriveStatementDigest(candidate.assertionClass, statement, displayLabel);

  try {
    const result = await client.query(ADMIT_KNOWLEDGE_VERSION_SQL, [
      identity.knowledgeId, identity.projectId, identity.contextId,
      identity.knowledgeKind, identity.normalizedLocalKey,
      identity.identityContractVersion,
      candidate.jobId, candidate.operationId, candidate.capsuleId,
      statement, displayLabel, candidate.assertionClass, statementDigest,
      // $14..$17 — the whole K2 fence, compared against the live capsule row.
      candidate.leaseId, candidate.attempt, candidate.leaseEpoch, candidate.generation,
    ]);
    const row = result.rows?.[0];
    // No identity row at all means the `capsule` CTE was empty, so the whole
    // statement was gated off: this operation was never dispatched in this
    // project. Nothing was written — not even an identity — which is the
    // property the CTE order exists to guarantee.
    if (!row) return { ok: false, error: 'capsule_not_dispatched' };

    const stored = toStored(row);
    if (!stored) return await classifyNoAppend(client, identity, statementDigest, candidate);
    return {
      ok: true,
      status: row.identity_created === true ? 'recorded' : 'version_appended',
      identity,
      stored,
    };
  } catch {
    // The driver error is discarded on purpose: it can carry a connection
    // string or host detail, and this lane must not become a raw sink.
    return { ok: false, error: 'admission_failed' };
  }
}
