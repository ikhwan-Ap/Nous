/**
 * Knowledge contract barrel.
 *
 * Re-exports the frozen vocabularies (`contracts-vocabulary.ts`), K1 discovery
 * and job-identity validators (`contracts-discovery.ts`), and K2 candidate
 * schemas (`contracts-capsule.ts`) with zero public API changes.
 */
export {
  KNOWLEDGE_SCHEMA_VERSION,
  DISCOVERY_DELTA_CLASSES,
  ASSERTION_CLASSES,
  DOMAIN_KINDS,
  UNKNOWN_DISPOSITIONS,
  DISCOVERY_STATES,
  SOURCE_CLASSES,
  KNOWLEDGE_KINDS,
  ELIGIBLE_SOURCE_CLASSES,
  PRODUCERS,
  CLASS_DISPOSITIONS,
  ITEM_DISPOSITIONS,
  type DiscoveryDeltaClass,
  type AssertionClass,
  type DomainKind,
  type UnknownDisposition,
  type DiscoveryState,
  type SourceClass,
  type KnowledgeKind,
  type EligibleSourceClass,
  type Producer,
  type ClassDisposition,
  type ItemDispositionKind,
  type KnowledgeError,
  type KnowledgeResult,
  type CorrectionLineage,
} from './contracts-vocabulary.js';

export {
  validateDiscoveryCheckpoint,
  deriveKnowledgeJobIdentity,
  constructAcceptedCheckpointReceipt,
  type DiscoveryDelta,
  type DiscoveryCheckpoint,
  type ValidatedDiscoveryDelta,
  type ValidatedDiscoveryCheckpoint,
  type ItemDisposition,
  type AcceptanceDispositions,
  type AcceptedCheckpointReceipt,
  type KnowledgeJobIdentityInput,
  type KnowledgeJobIdentity,
} from './contracts-discovery.js';

export {
  validateKnowledgeCandidateOutput,
  type KnowledgeCandidate,
  type KnowledgeCandidateOutput,
  type KnowledgeCandidateBinding,
  type ValidatedKnowledgeCandidate,
  type ValidatedKnowledgeCandidateOutput,
} from './contracts-capsule.js';
