/**
 * K3-A — canonical knowledge identity and immutable versions.
 *
 * Pure deterministic identity/normalization lives in
 * `canonical-identity-core.ts`; PostgreSQL transactional admission persistence
 * lives in `canonical-identity-store.ts`. This module is a thin acyclic barrel
 * re-exporting both with zero public API changes.
 */

export {
  KNOWLEDGE_CANONICAL_IDENTITY_CONTRACT,
  KNOWLEDGE_RECORD_COLUMNS,
  KNOWLEDGE_RECORD_VERSION_COLUMNS,
  LOCAL_KEY_MAX_BYTES,
  CASE_FOLDED_KNOWLEDGE_KINDS,
  hasForbiddenLookupText,
  hasForbiddenStatementText,
  normalizeLookupKey,
  deriveStatementDigest,
  deriveCanonicalKnowledgeIdentity,
  type CanonicalKnowledgeIdentityInput,
  type CanonicalKnowledgeIdentity,
} from './canonical-identity-core.js';

export {
  STATEMENT_MAX_BYTES,
  DISPLAY_LABEL_MAX_BYTES,
  VERSION_MAX,
  ATTEMPT_MAX,
  FENCE_COUNTER_MAX,
  ADMIT_KNOWLEDGE_VERSION_SQL,
  admitKnowledgeVersion,
  type KnowledgeAdmissionError,
  type StoredKnowledgeVersion,
  type KnowledgeAdmissionOutcome,
  type KnowledgeVersionCandidate,
} from './canonical-identity-store.js';
