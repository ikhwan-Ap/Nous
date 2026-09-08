/**
 * The missing bridge between execution authority and the K5 mandatory floor.
 *
 * `orchestration_submissions` already carries every part of the floor — the
 * task graph, the review policy, the capability scope, the stop conditions —
 * and `mandatory_context_heads` is what K5 reads. Nothing joined the two, so
 * `resolveMandatoryContextSnapshot` returned zero sources for every project and
 * `buildMandatoryOrientationRecords` refused `context_incomplete` on
 * `active_task` forever. This module is that join and nothing else.
 *
 * PURE AND DETERMINISTIC. It opens no connection, reads no clock, and generates
 * no identity. Timestamps arrive from the caller so the same submission always
 * derives byte-identical attestations — the digest is a source-state identity,
 * and a wall-clock read inside it would make an unchanged submission look like
 * a moved one on every pass.
 *
 * DERIVES, NEVER INVENTS. Each attestation covers exactly one required kind and
 * digests only that kind's own slice of the submission. Nothing is summarized,
 * relabelled, or merged: a caller comparing two digests learns which part of the
 * floor moved, not merely that something did.
 *
 * AN EMPTY PART IS `unavailable`, NOT `current`. This is the decisive rule. K5
 * gates on every required kind being present AND current, so attesting an empty
 * stop-condition list as `current` would launder a truncated contract straight
 * through the gate the ladder exists to hold. An absent part is reported as
 * absent and K5 refuses — which is the correct, visible outcome.
 *
 * ONLY AN ACTIVE SUBMISSION HAS FLOOR AUTHORITY. A superseded or terminal row
 * describes a position no one is oriented from, so it is refused outright rather
 * than attested stale; the ledger already distinguishes those, and writing them
 * would put a dead plan's scope into a live reader's mandatory context.
 */
import { createHash } from 'node:crypto';
import {
  MANDATORY_CONTEXT_DIGEST_SCHEMA_VERSION,
  type MandatoryContextAttestation,
  type MandatoryContextKind,
} from './mandatory-context-authority.js';

export const SUBMISSION_MANDATORY_ATTESTATION_CONTRACT =
  'submission_mandatory_attestations/v1' as const;

/** Matches the ledger's own `ID` grammar; a derived id that fails it is a bug
 *  here, not caller input, so identities are constructed to satisfy it by
 *  construction rather than validated after the fact. */
const ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
/** `mandatory-context-authority` caps version at 100_000; generation feeds it. */
const VERSION_MAX = 100_000;

export type SubmissionAttestationStamps = {
  /** When the submission became the active floor. */
  occurredAt: string;
  /** When this derivation observed it. */
  receivedAt: string;
};

/**
 * What the ledger already holds for these records, keyed by `recordId`.
 *
 * The ingester admits version 1 for an absent head, and after that only
 * `head.version` (when the digest is unchanged) or `head.version + 1` (when it
 * moved). Anything else is `version_conflict`. So the version cannot be derived
 * from the submission alone — the caller must say what it knows, and an omitted
 * record is treated as absent, which is the only safe reading.
 */
export type SubmissionAttestationOptions = {
  priorVersions?: Record<string, { version: number; digest: string }>;
};

export type SubmissionMandatoryAttestationResult =
  | { ok: true; contract: typeof SUBMISSION_MANDATORY_ATTESTATION_CONTRACT; value: MandatoryContextAttestation[] }
  | { ok: false; error: 'submission_invalid' | 'submission_not_active' | 'invalid_timestamps' };

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

/**
 * Length-prefixed join. Plain concatenation lets two different field lists
 * produce one string (`["a","bc"]` and `["ab","c"]`), which would give two
 * distinct floor states the same digest.
 */
function canonical(parts: readonly string[]): string {
  return parts.map((part) => `${Buffer.byteLength(part, 'utf8')}:${part}`).join('|');
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) =>
      `${JSON.stringify(key)}:${stableJson(record[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function isNonEmptyStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0
    && value.every((item) => typeof item === 'string' && item.length > 0);
}

type FloorPart = {
  kind: MandatoryContextKind;
  /** The submission slice this kind covers. */
  content: unknown;
  /** False when the slice is absent or empty; attested `unavailable`. */
  present: boolean;
};

function floorParts(submission: Record<string, unknown>): FloorPart[] {
  const tasks = submission.tasks;
  const reviewPolicy = submission.reviewPolicy;
  const capabilities = submission.capabilityRequirements;
  const stopConditions = submission.stopConditions;
  return [
    {
      kind: 'active_task',
      content: tasks,
      present: Array.isArray(tasks) && tasks.length > 0,
    },
    {
      kind: 'acceptance_criterion',
      content: reviewPolicy,
      // A review policy is an object; an absent or non-object one is no criterion.
      present: !!reviewPolicy && typeof reviewPolicy === 'object' && !Array.isArray(reviewPolicy),
    },
    { kind: 'scope_bound', content: capabilities, present: isNonEmptyStringArray(capabilities) },
    { kind: 'stop_condition', content: stopConditions, present: isNonEmptyStringArray(stopConditions) },
  ];
}

/**
 * Derive one attestation per required mandatory-context kind from one active
 * orchestration submission.
 *
 * The caller writes them through `ingestMandatoryContextAttestation`; this
 * function performs no I/O so a refusal costs nothing and a partial write is
 * impossible.
 */
export function deriveSubmissionMandatoryAttestations(
  submission: unknown,
  stamps: SubmissionAttestationStamps,
  options: SubmissionAttestationOptions = {},
): SubmissionMandatoryAttestationResult {
  if (!submission || typeof submission !== 'object' || Array.isArray(submission)) {
    return { ok: false, error: 'submission_invalid' };
  }
  if (!stamps || typeof stamps !== 'object') return { ok: false, error: 'invalid_timestamps' };
  const { occurredAt, receivedAt } = stamps;
  if (typeof occurredAt !== 'string' || !ISO_RE.test(occurredAt) || !Number.isFinite(Date.parse(occurredAt))
    || typeof receivedAt !== 'string' || !ISO_RE.test(receivedAt) || !Number.isFinite(Date.parse(receivedAt))) {
    return { ok: false, error: 'invalid_timestamps' };
  }

  const row = submission as Record<string, unknown>;
  const projectId = row.projectId;
  const planId = row.planId;
  const runId = row.runId;
  const generation = row.generation;

  if (typeof projectId !== 'string' || !ID_RE.test(projectId)) return { ok: false, error: 'submission_invalid' };
  if (typeof planId !== 'string' || !ID_RE.test(planId)) return { ok: false, error: 'submission_invalid' };
  if (typeof runId !== 'string' || !ID_RE.test(runId)) return { ok: false, error: 'submission_invalid' };
  if (!Number.isSafeInteger(generation) || (generation as number) < 1 || (generation as number) > VERSION_MAX) {
    return { ok: false, error: 'submission_invalid' };
  }
  // Checked AFTER shape so a malformed row reports malformed rather than
  // inactive, and BEFORE the parts so no dead plan's scope is ever derived.
  if (row.status !== 'active') return { ok: false, error: 'submission_not_active' };

  const parts = floorParts(row);
  // `active_task` is the anchor of the whole floor: with no task there is no
  // position to orient from, and attesting the other three would describe the
  // scope of nothing. Refused here rather than emitted as `unavailable`.
  if (!parts.find((part) => part.kind === 'active_task')?.present) {
    return { ok: false, error: 'submission_invalid' };
  }

  // Bound to plan+run so two submissions of the same project never share a
  // record identity, and so a re-registration of the SAME run and generation
  // derives the same key and dedupes in the ledger instead of duplicating.
  const scope = canonical([projectId, planId, runId]);

  const prior = options.priorVersions ?? {};

  const value = parts.map((part) => {
    const kindScope = canonical([scope, part.kind]);
    const recordId = `submission.${part.kind}.${sha256(kindScope).slice(0, 32)}`;
    // Absent content still digests, over a fixed sentinel, so an `unavailable`
    // part has a stable identity rather than a fabricated one. The sentinel is
    // length-prefixed by `canonical`, so it cannot be forged by content.
    const digest = sha256(canonical([kindScope, part.present ? stableJson(part.content) : 'absent']));
    // The ledger's sequencing rule applied exactly: hold at the known version
    // when this kind's content did not move, advance by exactly one when it
    // did, and start at 1 when nothing is known. Own-property only, so a
    // recordId shaped like `toString` cannot inherit from Object.prototype.
    const known = Object.hasOwn(prior, recordId) ? prior[recordId] : undefined;
    const version = known && Number.isSafeInteger(known.version) && known.version >= 1
      ? (known.digest === digest ? known.version : known.version + 1)
      : 1;
    return {
      projectId,
      kind: part.kind,
      recordId,
      version,
      digest,
      digestSchemaVersion: MANDATORY_CONTEXT_DIGEST_SCHEMA_VERSION,
      availability: part.present ? 'current' as const : 'unavailable' as const,
      sourceProvenance: 'orchestration_submission',
      sourceEventId: `submission.${sha256(scope).slice(0, 32)}`,
      // Keyed on the derived version and digest, NOT the submission generation.
      // The ledger dedupes an exact replay by this key, so two registrations
      // that yield the same floor state must produce the same key; a generation
      // moves without the floor moving, which would key them apart and write a
      // second event for identical content.
      idempotencyKey: `mca.${sha256(canonical([kindScope, String(version), digest])).slice(0, 32)}`,
      occurredAt,
      receivedAt,
    };
  });

  return { ok: true, contract: SUBMISSION_MANDATORY_ATTESTATION_CONTRACT, value };
}
