/**
 * The production caller that supplies a `MissionKnowledgeAdvisory` to mission
 * classification.
 *
 * THE SEAM THIS CLOSES. `classifyMission` has always accepted an optional
 * `knowledge` advisory, and its one-way ratchet is proven — but no caller in
 * production ever supplied one. Both live consumers (`authorize_action` mission
 * mode and `route_request` detect mode) therefore classified every request with
 * `knowledgeAdvisory.effect === 'absent'`, so the advisory path existed only in
 * its own test suite. This module is the missing caller, and it is the whole of
 * the change: no contract moves, no schema is added, no verdict is re-derived.
 *
 * IT HOLDS NO AUTHORITY OF ITS OWN. It opens no database, resolves no knowledge,
 * builds no overview, and calls no model. It reads the bounded orientation
 * manifest that the projection worker already published — through that module's
 * own loader, with that module's own validation — and PROJECTS one already-
 * computed attention word onto the classifier's closed risk vocabulary. Every
 * count, every digest, and every guard belongs to the producer. This module
 * cannot report a project as worse or better than orientation already did.
 *
 * IT IS A NARROWING, NOT A TRANSLATION. The manifest summary carries counts, a
 * digest, and one attention word. Only the attention word survives, and only as
 * a direction: `none` means "nothing to say", every degraded word means
 * "elevated". No count, digest, slug, or project identity is ever copied into
 * the advisory, because the advisory travels into a verdict surface where
 * identity has no business being.
 *
 * KNOWLEDGE CAN ONLY TIGHTEN, AND ONLY BY ONE STEP. `elevated` is the only risk
 * direction the closed vocabulary has — there is deliberately no value meaning
 * "safer". The ratchet in `mission-classifier.ts` then bounds the effect to
 * raising the floor to NEEDS_PM_ACTIVATION. This module cannot lower a verdict,
 * clear an activation, change a category, or reach BLOCKED, and it does not
 * re-implement any part of that law.
 *
 * IT FAILS SOFT, AND FAILING SOFT MEANS "NOT CURRENT". A missing, stale,
 * skewed, corrupt, digest-mismatched, oversized, foreign, or malformed manifest
 * yields an advisory whose state is not `current`, which the classifier already
 * ignores through its existing `ignored_not_current` path — leaving the
 * deterministic verdict exactly as it was. That is deliberately NOT `undefined`:
 * both answers leave the verdict identical, but `unavailable` records in-band
 * that knowledge was sought and could not be had, while `undefined` records that
 * it was never sought at all. Only the disabled path is the latter.
 *
 * IT IS DEFAULT-ON FOR THE ACTIVE TRIAL. An absent flag reads the bounded
 * manifest; an explicit false or malformed value returns `undefined`, preserving
 * the historical disabled behavior.
 */

import {
  loadOrientationManifest,
  type OrientationKnowledgeAttention,
} from '../integrations/session-start-orientation.js';
import type { MissionKnowledgeAdvisory } from '../tools/mission-classifier.js';

/** The env flag. Absent means on; only a closed true value enables when supplied. */
export const MISSION_KNOWLEDGE_ADVISORY_FLAG = 'NOUS_MISSION_KNOWLEDGE_ADVISORY_ENABLED' as const;

export type MissionKnowledgeAdvisoryInput = {
  nousRoot: string;
  projectSlug: string;
  /** Optional durable binding; the loader refuses a foreign manifest when set. */
  projectId?: string;
};

export type MissionKnowledgeAdvisoryDeps = {
  env?: NodeJS.ProcessEnv;
  /** Injected only by tests that need to pin freshness; production reads the clock. */
  now?: number;
};

/**
 * Whether the bounded mission knowledge advisory is explicitly enabled.
 *
 * Mirrors the accepted truth-value law used by the surrounding K4 controls
 * rather than inventing a looser one: a flag that admitted more spellings than
 * its neighbours would be the one that silently switched a verdict surface on.
 */
export function isMissionKnowledgeAdvisoryEnabled(envValue?: string): boolean {
  if (envValue === undefined) return true;
  const raw = envValue.trim().toLowerCase();
  return raw === 'true' || raw === '1' || raw === 'yes';
}

/**
 * The advisory returned whenever validated knowledge could not be obtained.
 *
 * `unavailable` is never `current`, so the classifier's existing
 * `ignored_not_current` branch leaves the deterministic verdict untouched. The
 * risk signal is `unspecified` because an unreadable manifest is an absence of
 * evidence, and absence is not a reason to raise anyone's floor.
 */
const UNAVAILABLE: MissionKnowledgeAdvisory = Object.freeze({
  state: 'unavailable',
  riskSignal: 'unspecified',
});

/**
 * Project one already-computed attention word onto the closed risk vocabulary.
 *
 * `none` is the ONLY calm word: it is the producer's statement that every record
 * resolved as a current published answer. The three degraded words — `review`,
 * `reconcile`, `blocked` — all mean a human has something to do, and the mission
 * advisory has exactly one word for that. Compressing them is intentional: this
 * module must not build a second severity ladder beside K4's, because a second
 * ladder is a second authority, and it would drift.
 *
 * Anything outside the closed vocabulary is treated as degraded rather than
 * calm. The loader already rejects such a manifest, so this is unreachable
 * defence in depth — but the safe direction for an unrecognized word is "there
 * may be something here", never "all clear".
 */
function riskSignalForAttention(
  attention: OrientationKnowledgeAttention,
): MissionKnowledgeAdvisory['riskSignal'] {
  return attention === 'none' ? 'unspecified' : 'elevated';
}

/**
 * Derive the mission knowledge advisory from the published orientation manifest.
 *
 * Returns `undefined` when the feature is off — the exact value both live
 * consumers pass today. Otherwise returns a two-field advisory whose state is
 * `current` only when a fresh, self-consistent manifest actually carried a
 * bounded knowledge overview.
 *
 * Total: it never throws. A verdict surface that could be crashed by a file on
 * disk would be a worse failure than any advisory it might have carried.
 */
export function resolveMissionKnowledgeAdvisory(
  input: MissionKnowledgeAdvisoryInput,
  deps: MissionKnowledgeAdvisoryDeps = {},
): MissionKnowledgeAdvisory | undefined {
  const env = deps.env ?? process.env;
  if (!isMissionKnowledgeAdvisoryEnabled(env[MISSION_KNOWLEDGE_ADVISORY_FLAG])) return undefined;
  if (!input || typeof input !== 'object') return UNAVAILABLE;
  if (typeof input.nousRoot !== 'string' || !input.nousRoot) return UNAVAILABLE;
  if (typeof input.projectSlug !== 'string' || !input.projectSlug) return UNAVAILABLE;

  let loaded;
  try {
    // The producer's own loader and validator. Slug normalization, containment,
    // byte ceilings, freshness, skew, digest agreement, and the summary contract
    // are all enforced there; re-checking any of them here would fork that law.
    loaded = loadOrientationManifest({
      nousRoot: input.nousRoot,
      projectSlug: input.projectSlug,
      projectId: input.projectId,
      now: deps.now,
    });
  } catch {
    // A manifest that cannot be read safely is not knowledge.
    return UNAVAILABLE;
  }

  if (!loaded.ok) return UNAVAILABLE;

  const summary = loaded.manifest.knowledgeOverview;
  // `null` is a legal manifest value meaning "no overview was projected". That is
  // an absence of knowledge, never evidence that the project is calm, so it is
  // reported as unavailable rather than as a current/unspecified all-clear.
  if (!summary) return UNAVAILABLE;

  return {
    state: 'current',
    riskSignal: riskSignalForAttention(summary.attention),
  };
}
