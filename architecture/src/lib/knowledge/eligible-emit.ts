/**
 * The promoter-side emit hook for the K1 eligible event.
 *
 * This is the thin, dependency-injected seam the artifact promoter calls after
 * an evidence binding has been admitted as `current` and BEFORE the transaction
 * commits. Keeping it in the knowledge lane rather than inline in the promoter
 * is deliberate: the promoter owns artifact/binding identity and must not grow
 * knowledge of K1 source classes, and this module owns no schema and no
 * transaction of its own.
 *
 * ATOMICITY. The `append` dependency is invoked on the promoter's OPEN
 * transaction client, so the event and the binding admission commit together or
 * not at all. That is the whole point of hooking here rather than after commit:
 *
 *   - emitted after commit, a crash between the two leaves eligible evidence
 *     that no consumer will ever hear about — silently, with nothing to detect;
 *   - emitted before the binding is written, the event could announce evidence
 *     that never became current.
 *
 * So an append failure is propagated rather than swallowed: the caller rolls the
 * admission back, and the retry re-derives the identical event identity.
 *
 * SKIPPING IS NORMAL, NOT AN ERROR. Most promotions are not K1 sources. An
 * ineligible artifact class, an absent binding, or an oversize/malformed source
 * returns `skipped` with no event appended and no failure — a promotion must
 * never be blocked because it happens not to be knowledge-eligible. This is the
 * "ineligible evidence emits none" requirement, enforced before an envelope
 * exists rather than by filtering afterwards.
 *
 * The artifact class is passed through UNMAPPED: `buildKnowledgeEligibleEvent`
 * admits it only if it is already one of the closed `ELIGIBLE_SOURCE_CLASSES`.
 * There is deliberately no translation table from artifact classes to source
 * classes — inventing one here would let this hook widen K1 eligibility without
 * the gate's consent, and `recheckCurrentEvidence` compares the stored
 * `artifactClass` to the accepted `sourceClass` by exact equality anyway.
 */

import type { EventPersistResult } from '../events/types.js';
import type { LifecycleEventEnvelope } from '../lifecycle/contracts.js';
import { buildKnowledgeEligibleEvent } from './eligible-event.js';
import { ELIGIBLE_SOURCE_CLASSES, type EligibleSourceClass } from './contracts.js';

/** Bounded facts the promoter already holds at binding admission. Anything not
 *  on this list (pointer, path, body, run detail) is not accepted, not
 *  redacted — it is simply never a parameter. */
export type KnowledgeEligibleAdmission = {
  projectId: string;
  evidenceBindingId: string;
  contentDigest: string;
  sizeBytes: number;
  /** The promoted artifact's declared class, compared unmapped. */
  artifactClass: string;
  occurredAt: string;
};

export type KnowledgeEligibleEmitDeps = {
  /** Appends on the caller's OPEN transaction client. */
  append: (envelope: LifecycleEventEnvelope) => Promise<EventPersistResult>;
};

export type KnowledgeEligibleEmitResult =
  | { ok: true; status: 'emitted' | 'deduped'; eventId: string }
  | { ok: true; status: 'skipped'; eventId: null }
  | { ok: false; error: string };

const skipped = { ok: true, status: 'skipped', eventId: null } as const;

/**
 * Emit the eligible event for one admitted binding, or skip it.
 *
 * Returns `skipped` for every non-K1 promotion, `emitted`/`deduped` for an
 * eligible one, and only fails when a genuinely eligible event could not be
 * appended — the one case where the caller must roll back.
 */
export async function emitKnowledgeEligibleEvent(
  admission: KnowledgeEligibleAdmission,
  deps: KnowledgeEligibleEmitDeps,
): Promise<KnowledgeEligibleEmitResult> {
  if (!admission || typeof admission !== 'object') return skipped;
  const { artifactClass } = admission;
  // Cheapest closed check first: most promotions leave here.
  if (
    typeof artifactClass !== 'string'
    || !(ELIGIBLE_SOURCE_CLASSES as readonly string[]).includes(artifactClass)
  ) return skipped;
  // No binding means no admission happened, so nothing became current.
  if (typeof admission.evidenceBindingId !== 'string' || admission.evidenceBindingId === '') {
    return skipped;
  }

  const built = buildKnowledgeEligibleEvent({
    projectId: admission.projectId,
    evidenceBindingId: admission.evidenceBindingId,
    contentDigest: admission.contentDigest,
    sizeBytes: admission.sizeBytes,
    sourceClass: artifactClass as EligibleSourceClass,
    occurredAt: admission.occurredAt,
  });
  // A malformed or oversize source is not an eligible announcement. It is
  // skipped rather than failed: the promotion itself is still valid, and K1
  // simply has nothing to say about it.
  if (!built.ok) return skipped;

  const appended = await deps.append(built.envelope);
  if (!appended.ok) {
    // Propagated so the caller rolls back. The retry rebuilds the same identity.
    return { ok: false, error: 'knowledge_eligible_emit_failed' };
  }
  return {
    ok: true,
    status: appended.status === 'success' ? 'emitted' : 'deduped',
    eventId: appended.eventId,
  };
}
