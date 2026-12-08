/**
 * K3-B scoped neighborhood validation, relation validation, and lookup-key
 * normalization/matching helpers (pure logic, no I/O).
 *
 * Extracted from architecture/src/lib/knowledge/admission-classification.ts (US-12a).
 */
import { normalizeLookupKey } from './canonical-identity.js';
import { KNOWLEDGE_KINDS, type KnowledgeError, type KnowledgeKind } from './contracts.js';
import {
  ADMISSION_CLASSES,
  ALIAS_MAX_PER_RECORD,
  MACHINE_PATH_RE,
  NEIGHBORHOOD_MAX_RECORDS,
  PROPOSABLE_ADMISSION_CLASSES,
  RECORD_KEYS,
  RELATION_KEYS,
  RELATION_TARGET_MAX,
  TERM_MAX_BYTES,
  checkId,
  error,
  isPlainArray,
  isPlainRecord,
  unknownKeys,
  type NeighborhoodRecord,
  type ProposableAdmissionClass,
  type RelationSnapshot,
} from './admission-types.js';

/**
 * The frozen narrow normalization §2 permits: trim, canonical internal
 * whitespace, NFC, and case folding only where the kind's contract allows it.
 * Nothing fuzzy — no stemming, no punctuation stripping, no edit distance.
 */
export function normalizeTerm(value: string, kind: KnowledgeKind): string {
  return normalizeLookupKey(kind, value);
}

/**
 * A stable external/schema identity belongs to its issuing system, so it is
 * compared BYTE-EXACTLY. Trimming or collapsing its whitespace would silently
 * match a different identifier, so a padded or internally-spaced value is
 * refused rather than repaired.
 */
export function checkStableIdentity(value: unknown, field: string, errors: KnowledgeError[]): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !value || Buffer.byteLength(value, 'utf8') > TERM_MAX_BYTES
    || value !== value.trim() || /\s{2,}/u.test(value) || value.normalize('NFC') !== value) {
    errors.push(error('K3_STABLE_IDENTITY_INVALID', field, 'a stable identity must be an exact, NFC-normalized, unpadded bounded string'));
    return undefined;
  }
  return value;
}

/** A term must be a non-empty bounded string. Absent is legal; malformed is not. */
export function checkTerm(value: unknown, field: string, errors: KnowledgeError[]): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') {
    errors.push(error('K3_TERM_INVALID', field, 'term must be a string'));
    return undefined;
  }
  const trimmed = value.normalize('NFC').trim().replace(/\s+/gu, ' ');
  if (!trimmed || Buffer.byteLength(trimmed, 'utf8') > TERM_MAX_BYTES) {
    errors.push(error('K3_TERM_INVALID', field, 'term must be a non-empty string within its byte bound'));
    return undefined;
  }
  return trimmed;
}

/** Context identity is a bounded exact identifier, not prose. No paths, no whitespace repair. */
export function checkContextId(value: unknown, field: string, errors: KnowledgeError[]): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') {
    errors.push(error('K3_CONTEXT_INVALID', field, 'contextId must be a string'));
    return undefined;
  }
  const normalized = value.normalize('NFC');
  if (!normalized || normalized !== value || value !== value.trim() || /\s/u.test(value) || MACHINE_PATH_RE.test(value)
    || Buffer.byteLength(value, 'utf8') > TERM_MAX_BYTES) {
    errors.push(error('K3_CONTEXT_INVALID', field, 'contextId must be an exact bounded identifier'));
    return undefined;
  }
  return value;
}

export function checkNeighborhood(
  value: unknown,
  projectId: string,
  errors: KnowledgeError[],
): NeighborhoodRecord[] | null {
  if (!isPlainArray(value)) {
    errors.push(error('K3_NEIGHBORHOOD_INVALID', 'neighborhood', 'neighborhood must be a plain array'));
    return null;
  }
  // Snapshot the array's own non-configurable `length` descriptor instead of
  // trusting an ordinary property read. A Proxy may lie through its `get` trap,
  // but it cannot forge a different descriptor for an Array's non-configurable
  // length without violating Proxy invariants (which throws). Cross-check the
  // accessor too and fail closed on disagreement.
  const lengthDescriptor = Object.getOwnPropertyDescriptor(value, 'length');
  const declaredLength = lengthDescriptor?.value;
  if (typeof declaredLength !== 'number' || !Number.isInteger(declaredLength) || declaredLength < 0
    || value.length !== declaredLength) {
    errors.push(error('K3_NEIGHBORHOOD_INVALID', 'neighborhood', 'neighborhood length must be a stable non-negative integer'));
    return null;
  }
  if (declaredLength > NEIGHBORHOOD_MAX_RECORDS) {
    errors.push(error('K3_NEIGHBORHOOD_TOO_LARGE', 'neighborhood', 'neighborhood exceeds its bound'));
    return null;
  }

  const records: NeighborhoodRecord[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < declaredLength; index += 1) {
    const raw = value[index];
    const field = `neighborhood[${index}]`;
    if (!isPlainRecord(raw)) {
      errors.push(error('K3_NEIGHBORHOOD_RECORD_INVALID', field, 'neighborhood record must be a plain object'));
      continue;
    }
    unknownKeys(raw, RECORD_KEYS, field, errors);

    // Snapshot every field exactly once before validation. The returned record
    // below is a detached value object, so later getters/proxy mutations cannot
    // alter matching, aliases, kind compatibility, or project containment.
    const rawKnowledgeId = raw.knowledgeId;
    const rawProjectId = raw.projectId;
    const rawContextId = raw.contextId;
    const rawKnowledgeKind = raw.knowledgeKind;
    const rawStableIdentity = raw.stableIdentity;
    const rawLocalKey = raw.localKey;
    const rawAliases = raw.aliases;

    const knowledgeId = checkId(rawKnowledgeId, `${field}.knowledgeId`, 'K3_RECORD_ID_INVALID', errors);
    if (knowledgeId !== undefined) {
      if (seen.has(knowledgeId)) {
        errors.push(error('K3_NEIGHBORHOOD_DUPLICATE_RECORD', `${field}.knowledgeId`, 'neighborhood contains a duplicate record identity'));
      } else {
        seen.add(knowledgeId);
      }
    }
    // Cross-project leakage is a containment failure, not an ordinary mismatch:
    // a foreign record must never even be COMPARED against the candidate.
    if (rawProjectId !== projectId) {
      errors.push(error('K3_PROJECT_BINDING_MISMATCH', `${field}.projectId`, 'neighborhood record belongs to a different project'));
    }
    const contextId = checkContextId(rawContextId, `${field}.contextId`, errors);
    const kindKnown = typeof rawKnowledgeKind === 'string' && (KNOWLEDGE_KINDS as readonly string[]).includes(rawKnowledgeKind);
    if (!kindKnown) {
      errors.push(error('K3_RECORD_KIND_UNKNOWN', `${field}.knowledgeKind`, 'unknown knowledge kind'));
    }
    const stableIdentity = checkStableIdentity(rawStableIdentity, `${field}.stableIdentity`, errors);
    const localKey = checkTerm(rawLocalKey, `${field}.localKey`, errors);

    let aliases: string[] | undefined;
    if (rawAliases !== undefined) {
      if (!isPlainArray(rawAliases)) {
        errors.push(error('K3_ALIASES_INVALID', `${field}.aliases`, 'aliases must be a plain array'));
      } else {
        // Snapshot the own non-configurable `length` descriptor once, exactly as
        // the neighborhood does. A Proxy may lie through `get`, but it cannot
        // forge a descriptor for an Array's non-configurable length without
        // violating Proxy invariants. Reading `.length` twice — once to check
        // the cap and again as a loop bound — would let a growing length admit
        // aliases past the cap, so the snapshot is the only bound used below.
        const aliasDescriptor = Object.getOwnPropertyDescriptor(rawAliases, 'length');
        const aliasLength = aliasDescriptor?.value;
        if (typeof aliasLength !== 'number' || !Number.isInteger(aliasLength) || aliasLength < 0
          || rawAliases.length !== aliasLength) {
          errors.push(error('K3_ALIASES_INVALID', `${field}.aliases`, 'aliases length must be a stable non-negative integer'));
        } else if (aliasLength > ALIAS_MAX_PER_RECORD) {
          errors.push(error('K3_ALIAS_COUNT_EXCEEDED', `${field}.aliases`, 'aliases exceed their bound'));
        } else {
          // Index-bounded copy avoids custom iterators and preserves the single
          // aliases getter snapshot. A plain array may still contain getters,
          // but each element is read exactly once here.
          aliases = [];
          for (let aliasIndex = 0; aliasIndex < aliasLength; aliasIndex += 1) {
            const alias = checkTerm(rawAliases[aliasIndex], `${field}.aliases[${aliasIndex}]`, errors);
            if (alias !== undefined) aliases.push(alias);
          }
          // Fail closed if more aliases were collected than the cap allows.
          if (aliases.length > ALIAS_MAX_PER_RECORD) {
            errors.push(error('K3_ALIAS_COUNT_EXCEEDED', `${field}.aliases`, 'aliases exceed their bound'));
          }
        }
      }
    }

    if (knowledgeId !== undefined && contextId !== undefined && kindKnown) {
      records.push({
        knowledgeId,
        projectId,
        contextId,
        knowledgeKind: rawKnowledgeKind as KnowledgeKind,
        ...(stableIdentity !== undefined ? { stableIdentity } : {}),
        ...(localKey !== undefined ? { localKey } : {}),
        ...(aliases !== undefined ? { aliases } : {}),
      });
    }
  }
  // Fail closed if we processed more records than the cap. A Proxy that lies
  // about `.length` will still expose all records via index access; counting
  // what we actually collected catches it.
  if (records.length > NEIGHBORHOOD_MAX_RECORDS) {
    errors.push(error('K3_NEIGHBORHOOD_TOO_LARGE', 'neighborhood', 'neighborhood exceeds its bound'));
    return null;
  }

  return records;
}

export function checkRelation(
  value: unknown,
  known: ReadonlyMap<string, NeighborhoodRecord>,
  errors: KnowledgeError[],
): RelationSnapshot | null {
  if (!isPlainRecord(value)) {
    errors.push(error('K3_RELATION_INVALID', 'proposedRelation', 'proposed relation must be a plain object'));
    return null;
  }
  unknownKeys(value, RELATION_KEYS, 'proposedRelation', errors);

  // Snapshot every field EXACTLY ONCE. A hostile getter cannot downgrade a
  // validated conflict to alias/exact_duplicate by returning a different value
  // on a later read.
  const rawRelation = value.relation;
  const rawTargets = value.targets;
  const rawConfidence = value.confidence;

  const proposable = (PROPOSABLE_ADMISSION_CLASSES as readonly string[]).includes(rawRelation as string);
  if (!proposable) {
    // A proposer claiming `exact_duplicate` or `new_concept` is claiming a
    // deterministic outcome it cannot establish.
    errors.push(error(
      (ADMISSION_CLASSES as readonly string[]).includes(rawRelation as string)
        ? 'K3_RELATION_NOT_PROPOSABLE'
        : 'K3_RELATION_UNKNOWN',
      'proposedRelation.relation',
      'relation is not proposable by a semantic proposer',
    ));
  }

  if (!isPlainArray(rawTargets)) {
    errors.push(error('K3_RELATION_TARGETS_INVALID', 'proposedRelation.targets', 'targets must be a plain array'));
    return null;
  }
  // Snapshot the own non-configurable `length` descriptor once. Reading
  // `.length` separately for the cap check and the loop bound would let a Proxy
  // report a small length while the bound is enforced and a large one while
  // targets are collected, admitting an unbounded relation claim.
  const targetsDescriptor = Object.getOwnPropertyDescriptor(rawTargets, 'length');
  const targetsLength = targetsDescriptor?.value;
  if (typeof targetsLength !== 'number' || !Number.isInteger(targetsLength) || targetsLength < 0
    || rawTargets.length !== targetsLength) {
    errors.push(error('K3_RELATION_TARGETS_INVALID', 'proposedRelation.targets', 'targets length must be a stable non-negative integer'));
    return null;
  }
  if (targetsLength === 0) {
    errors.push(error('K3_RELATION_TARGETS_EMPTY', 'proposedRelation.targets', 'a proposed relation must name at least one target'));
  }
  if (targetsLength > RELATION_TARGET_MAX) {
    errors.push(error('K3_RELATION_TARGET_COUNT_EXCEEDED', 'proposedRelation.targets', 'targets exceed their bound'));
    return null;
  }

  const targets: string[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < targetsLength; index += 1) {
    const field = `proposedRelation.targets[${index}]`;
    const target = checkId(rawTargets[index], field, 'K3_RELATION_TARGET_INVALID', errors);
    if (target === undefined) continue;
    if (seen.has(target)) {
      errors.push(error('K3_RELATION_TARGET_DUPLICATE', field, 'targets contain a duplicate identity'));
      continue;
    }
    // A target outside the supplied neighborhood was never compared, so a
    // relation to it would be an unbounded claim.
    if (!known.has(target)) {
      errors.push(error('K3_RELATION_TARGET_UNKNOWN', field, 'target does not resolve inside the bounded neighborhood'));
      continue;
    }
    seen.add(target);
    targets.push(target);
  }
  // Fail closed if more targets were collected than the cap allows.
  if (targets.length > RELATION_TARGET_MAX) {
    errors.push(error('K3_RELATION_TARGET_COUNT_EXCEEDED', 'proposedRelation.targets', 'targets exceed their bound'));
    return null;
  }

  let confidence: number | undefined;
  if (rawConfidence !== undefined) {
    if (typeof rawConfidence !== 'number' || !Number.isFinite(rawConfidence) || rawConfidence < 0 || rawConfidence > 1) {
      errors.push(error('K3_CONFIDENCE_INVALID', 'proposedRelation.confidence', 'confidence must be a finite number in [0, 1]'));
    } else {
      confidence = rawConfidence;
    }
  }

  if (!proposable || errors.length) return null;
  return { relation: rawRelation as ProposableAdmissionClass, targets, ...(confidence !== undefined ? { confidence } : {}) };
}
