/**
 * The K1 production seam: one bounded typed event announcing that a finalized,
 * current evidence binding is eligible for bounded semantic work.
 *
 * WHY THIS EXISTS. `evidence-recheck.ts` produces the trusted receipt,
 * `eligibility.ts` grades it, and `worker.ts` durably enqueues — but until now
 * nothing in production *called* `enqueueKnowledgeJob`. The lane was complete
 * and unreachable. This module is the missing announcement, and
 * `eligible-worker.ts` is the missing consumer.
 *
 * AUTHORITY. The append-only authority is `nous_events` via `appendNousEvent`
 * — the same ledger the promotion, achievement, and main-resume lanes already
 * write to, and the only one with envelope validation, payload redaction, a
 * payload cap, and an idempotency index. `artifact_events` is deliberately NOT
 * used: it has no idempotency key and no watermark consumer.
 *
 * NAMING IS LOad-BEARING. The type is `knowledge:evidence:eligible`, with NO
 * `lifecycle:` prefix. `host-event-projector.ts` refuses any unknown
 * `lifecycle:`-prefixed type with `unsupported_lifecycle_event`, and that error
 * rolls back the whole projection batch — a new `lifecycle:knowledge:*` type
 * would permanently stall the projection lane. An unprefixed type falls through
 * the projector as inert, which is exactly the intended relationship: the
 * projector does not own this event, the knowledge lane does.
 *
 * WHAT IT CARRIES. Trusted scope (`projectId`) at the envelope level, plus
 * exactly six payload keys: the binding id, content digest, byte size, accepted
 * evidence class, the K1 schema version, and this event's own version. No raw
 * source, prompt, transcript, body, or filesystem path — not because they are
 * redacted, but because they are never read (core rule 7).
 *
 * IDENTITY. The idempotency key is a digest over the SOURCE IDENTITY only
 * (project + binding + digest + size + class), never a timestamp or random
 * value. Three requirements fall out of that single choice:
 *   - an exact retry derives the same key and is inert at the unique index;
 *   - a correction or new §7 binding version has a different binding id and so
 *     derives a DISTINCT event, which is what makes re-work reachable;
 *   - a changed digest/size derives a distinct event for the same reason.
 * This mirrors `deriveKnowledgeJobIdentity`, so one source identity maps to one
 * event and one job — the event cannot announce work the job layer would
 * consider a different unit.
 */

import { createHash } from 'node:crypto';
import {
  LIFECYCLE_CONTRACT_VERSION,
  validateEventEnvelope,
  type LifecycleEventEnvelope,
} from '../lifecycle/contracts.js';
import { ELIGIBLE_SOURCE_CLASSES, KNOWLEDGE_SCHEMA_VERSION, type EligibleSourceClass } from './contracts.js';
import type { AcceptedEvidenceMetadata } from './eligibility.js';

/** Unprefixed by design — see the header note on the projection lane. */
export const KNOWLEDGE_ELIGIBLE_EVENT_TYPE = 'knowledge:evidence:eligible' as const;
/** Required event identity, carried in-payload so a consumer can refuse a
 *  future shape instead of silently misreading it. */
export const KNOWLEDGE_ELIGIBLE_EVENT_VERSION = 'k1_eligible_event/v1' as const;

const ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
const CANONICAL_DIGEST_RE = /^[0-9a-f]{64}$/;
/** Mirrors the K1 eligibility ceiling; this lane never announces an unbounded source. */
const MAX_SIZE_BYTES = 256 * 1024;

export type KnowledgeEligibleEventInput = {
  /** Trusted active-project scope, never a caller-supplied selector. */
  projectId: string;
  /** The `evidence_bindings.id` that just became `current`. */
  evidenceBindingId: string;
  contentDigest: string;
  sizeBytes: number;
  sourceClass: EligibleSourceClass;
  occurredAt: string;
};

export type KnowledgeEligibleEventPayload = {
  eventVersion: typeof KNOWLEDGE_ELIGIBLE_EVENT_VERSION;
  evidenceBindingId: string;
  contentDigest: string;
  sizeBytes: number;
  sourceClass: EligibleSourceClass;
  schemaVersion: typeof KNOWLEDGE_SCHEMA_VERSION;
};

export type KnowledgeEligibleEventBuild =
  | { ok: true; envelope: LifecycleEventEnvelope }
  | { ok: false; error: 'input_invalid' | 'envelope_invalid' };

function validSize(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value)
    && value >= 0 && value <= MAX_SIZE_BYTES;
}

/**
 * Deterministic event identity over source identity only.
 *
 * Length-prefixing each part is the same anti-ambiguity discipline
 * `deriveKnowledgeJobIdentity` uses: without it, two different tuples could
 * concatenate to one string and collapse into a single event.
 */
function deriveEligibleEventIdentity(input: KnowledgeEligibleEventInput): string {
  const part = (value: string): string => `${value.length}:${value}`;
  const key = [
    part(KNOWLEDGE_ELIGIBLE_EVENT_VERSION),
    part(input.projectId),
    part(input.evidenceBindingId),
    part(input.contentDigest),
    part(String(input.sizeBytes)),
    part(input.sourceClass),
    part(String(KNOWLEDGE_SCHEMA_VERSION)),
  ].join('|');
  return `k1e_${createHash('sha256').update(key).digest('hex').slice(0, 32)}`;
}

/**
 * Build the bounded event for one admitted binding.
 *
 * Fails closed on every malformed or ineligible input BEFORE an envelope
 * exists, so an ineligible source cannot produce an event at all — the
 * event-level analogue of "ineligible creates no row".
 */
export function buildKnowledgeEligibleEvent(
  input: KnowledgeEligibleEventInput,
): KnowledgeEligibleEventBuild {
  if (!input || typeof input !== 'object') return { ok: false, error: 'input_invalid' };
  if (
    typeof input.projectId !== 'string' || !ID_RE.test(input.projectId)
    || typeof input.evidenceBindingId !== 'string' || !ID_RE.test(input.evidenceBindingId)
    || typeof input.contentDigest !== 'string' || !CANONICAL_DIGEST_RE.test(input.contentDigest)
    || !validSize(input.sizeBytes)
    || typeof input.sourceClass !== 'string'
    || !(ELIGIBLE_SOURCE_CLASSES as readonly string[]).includes(input.sourceClass)
    || typeof input.occurredAt !== 'string' || !Number.isFinite(Date.parse(input.occurredAt))
  ) return { ok: false, error: 'input_invalid' };

  const idempotencyKey = deriveEligibleEventIdentity(input);
  const payload: KnowledgeEligibleEventPayload = {
    eventVersion: KNOWLEDGE_ELIGIBLE_EVENT_VERSION,
    evidenceBindingId: input.evidenceBindingId,
    contentDigest: input.contentDigest,
    sizeBytes: input.sizeBytes,
    sourceClass: input.sourceClass,
    schemaVersion: KNOWLEDGE_SCHEMA_VERSION,
  };
  const envelope: LifecycleEventEnvelope = {
    schemaVersion: LIFECYCLE_CONTRACT_VERSION,
    idempotencyKey,
    projectId: input.projectId,
    // Derived from the event identity: this lane is worker-emitted and has no
    // host session, but the envelope requires a bounded session id.
    sessionId: `knowledge-eligible:${idempotencyKey}`,
    taskId: null,
    runId: null,
    hostEventId: idempotencyKey,
    // An observation that a source became eligible — not a decision to run it.
    // K1 decides eligibility; WHO executes is the host's call (AGENTS.md).
    eventClass: 'INSIGHT_EVENT',
    source: 'nous-worker',
    type: KNOWLEDGE_ELIGIBLE_EVENT_TYPE,
    subject: { type: 'evidence_binding', id: input.evidenceBindingId },
    generation: 0,
    trustLevel: 'canonical',
    causationId: null,
    correlationId: idempotencyKey,
    occurredAt: input.occurredAt,
    receivedAt: input.occurredAt,
    payload: payload as unknown as Record<string, unknown>,
  };
  if (!validateEventEnvelope(envelope).ok) return { ok: false, error: 'envelope_invalid' };
  return { ok: true, envelope };
}

/** The stored-row shape a consumer reads. `projectId` is the TRUSTED column. */
export type StoredEligibleEvent = {
  projectId: string;
  eventType: string;
  payload: unknown;
};

const PAYLOAD_KEYS = [
  'eventVersion', 'evidenceBindingId', 'contentDigest',
  'sizeBytes', 'sourceClass', 'schemaVersion',
] as const;

/**
 * Re-validate a stored event into exactly the metadata the K1 gate consumes,
 * or `null`.
 *
 * A stored row is untrusted input: it may predate this version, may have been
 * written by an older build, or may be poison. Every field is re-checked and
 * the key set is CLOSED — an unexpected key is refused wholesale rather than
 * ignored, because an extra key is the shape a raw sink or a smuggled
 * authority field would take. That is also why `projectId` is read from the
 * trusted envelope column and refused if it appears in the payload: a payload
 * that names its own project is trying to select scope.
 *
 * Returning `null` rather than throwing is what lets the consumer quarantine a
 * poison event and keep going instead of stalling the lane.
 */
export function readKnowledgeEligibleEvent(
  event: StoredEligibleEvent,
): AcceptedEvidenceMetadata | null {
  if (!event || typeof event !== 'object') return null;
  if (event.eventType !== KNOWLEDGE_ELIGIBLE_EVENT_TYPE) return null;
  const projectId = event.projectId;
  if (typeof projectId !== 'string' || !ID_RE.test(projectId)) return null;

  let payload = event.payload;
  if (typeof payload === 'string') {
    try { payload = JSON.parse(payload); } catch { return null; }
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const record = payload as Record<string, unknown>;

  const keys = Object.keys(record);
  if (keys.length !== PAYLOAD_KEYS.length) return null;
  if (!PAYLOAD_KEYS.every((key) => Object.prototype.hasOwnProperty.call(record, key))) return null;
  if (record.eventVersion !== KNOWLEDGE_ELIGIBLE_EVENT_VERSION) return null;

  const evidenceId = record.evidenceBindingId;
  const contentDigest = record.contentDigest;
  const sizeBytes = record.sizeBytes;
  const sourceClass = record.sourceClass;
  if (
    typeof evidenceId !== 'string' || !ID_RE.test(evidenceId)
    || typeof contentDigest !== 'string' || !CANONICAL_DIGEST_RE.test(contentDigest)
    || !validSize(sizeBytes)
    || typeof sourceClass !== 'string'
    || !(ELIGIBLE_SOURCE_CLASSES as readonly string[]).includes(sourceClass)
    || record.schemaVersion !== KNOWLEDGE_SCHEMA_VERSION
  ) return null;

  return {
    projectId,
    evidenceId,
    contentDigest,
    sizeBytes,
    sourceClass: sourceClass as EligibleSourceClass,
    schemaVersion: KNOWLEDGE_SCHEMA_VERSION,
  };
}
