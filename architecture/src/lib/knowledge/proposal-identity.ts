/**
 * Derive the K3 admission scope for one validated K2 proposal.
 *
 * WHY THIS EXISTS. `admitKnowledgeVersion` derives `knowledgeId` from
 * `contextId` + `knowledgeKind` + a normalized `localKey`. None of those reach
 * it from a proposal: `ValidatedSemanticProposal` carries neither, and
 * `PROPOSAL_KEYS` refuses unknown fields, so a host cannot add them. That gap —
 * not a forgotten caller — is why `knowledge_records` has no rows. The chain
 * stops here, one step before the writer.
 *
 * WHO DECIDES. `AdmissionScope` already settled that: the scope is a caller
 * argument supplied by the lane that read the capsule, never a field the model
 * fills in. A model that named its own `contextId` could file a claim into any
 * context it liked, and a model that minted its own key would mint a different
 * one on the next run. This module is that caller's derivation, and it is pure
 * — no database, no host, no clock, no randomness.
 *
 * WHY THE KEY COMES FROM THE STATEMENT. The obvious alternative is to derive
 * from the source (`evidenceBindingId`, `sourceDigest`). That is wrong in a way
 * that only shows up later: revising a source document produces a NEW binding,
 * so the same standing fact would derive a new key and land as a second record
 * instead of a second version of the first — exactly the supersession the whole
 * K3 lineage exists to express. Identity belongs to what is asserted, so the
 * key is the statement under K3's own normalization law.
 *
 * WHAT THIS DELIBERATELY DOES NOT DO. Two differently-worded sentences meaning
 * the same thing derive two keys. That is intended: reconciling them is
 * `admission-classification`'s job (`exact_duplicate`, `alias_candidate`,
 * `related_distinct`) under a reviewer, and guessing a merge here would be
 * precisely the unratified semantic authority the contracts forbid. Nothing in
 * this module publishes, ratifies, or writes.
 */

import {
  LOCAL_KEY_MAX_BYTES,
  hasForbiddenStatementText,
  normalizeLookupKey,
} from './canonical-identity.js';
import { ELIGIBLE_SOURCE_CLASSES, type EligibleSourceClass } from './contracts.js';
import type { ValidatedSemanticProposal } from './result-validation.js';
import type { AdmissionScope } from './admission-classification.js';

/**
 * Context identities, one per accepted K1 source class.
 *
 * A frozen table rather than a computed string: `contextId` is an identity
 * other records are addressed against, so its spelling is a contract. Deriving
 * it by transforming the class name would let a future rename of that class
 * silently re-home every record already published under the old context.
 */
const CONTEXT_BY_SOURCE_CLASS: Readonly<Record<EligibleSourceClass, string>> = Object.freeze({
  accepted_discovery_checkpoint: 'ctx:discovery',
  prd_requirement: 'ctx:requirements',
  architecture: 'ctx:architecture',
  schema_api_contract: 'ctx:contracts',
  ratified_decision: 'ctx:decisions',
});

const ACCEPTED_SOURCE_CLASSES: ReadonlySet<string> = new Set(ELIGIBLE_SOURCE_CLASSES);

export type AdmissionScopeDerivation =
  | { ok: true; scope: AdmissionScope }
  | { ok: false; error: 'source_class_invalid' | 'local_key_invalid' | 'forbidden_lookup_text' };

/**
 * Derive `{ contextId, localKey }` for one proposal.
 *
 * Every failure is a refusal, never a repair. Truncating an oversized statement
 * would collapse two distinct long claims onto one identity, and stripping a
 * forbidden fragment would carry a mangled key forward while losing the refusal
 * core rule 7 depends on.
 */
export function deriveAdmissionScope(
  proposal: ValidatedSemanticProposal,
  sourceClass: EligibleSourceClass,
): AdmissionScopeDerivation {
  if (typeof sourceClass !== 'string' || !ACCEPTED_SOURCE_CLASSES.has(sourceClass)) {
    return { ok: false, error: 'source_class_invalid' };
  }

  const statement = proposal?.statement;
  if (typeof statement !== 'string') return { ok: false, error: 'local_key_invalid' };

  // Checked before normalization: normalization collapses whitespace, which
  // could otherwise join two fragments into a path the raw text did not have.
  if (hasForbiddenStatementText(statement)) return { ok: false, error: 'forbidden_lookup_text' };

  const localKey = normalizeLookupKey(proposal.knowledgeKind, statement);
  if (!localKey || Buffer.byteLength(localKey, 'utf8') > LOCAL_KEY_MAX_BYTES) {
    return { ok: false, error: 'local_key_invalid' };
  }

  return { ok: true, scope: { contextId: CONTEXT_BY_SOURCE_CLASS[sourceClass], localKey } };
}
