import { createHash } from 'node:crypto';
import {
  CAPSULE_MAX_BYTES,
  K2_SEMANTIC_CAPSULE_CONTRACT_VERSION,
  canonicalizeSemanticCapsule,
  type SemanticCapsule,
} from './semantic-capsule.js';

export const K2_PREFILTER_CONTRACT_VERSION = 'k2_prefilter/v1' as const;
export const K2_PREFILTER_MIN_SIGNAL_BYTES = 16 as const;
export const EMPTY_CONTENT_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855' as const;

export const K2_PREFILTER_NOOP_REASONS = [
  'capsule_invalid',
  'untrusted_or_stale_evidence',
  'empty_content',
  'duplicate_content_digest',
  'low_signal_size',
] as const;
export type K2PrefilterNoopReason = (typeof K2_PREFILTER_NOOP_REASONS)[number];

export type K2PrefilterOptions = {
  trustVerified?: boolean;
  freshness?: 'current' | 'stale' | 'unknown';
  seenContentDigests?: ReadonlySet<string> | readonly string[];
  minSignalBytes?: number;
};

export type K2PrefilterNoopReceipt = {
  contractVersion: typeof K2_PREFILTER_CONTRACT_VERSION;
  eligible: false;
  noopReason: K2PrefilterNoopReason;
  capsuleId?: string;
  capsuleDigest?: string;
  jobId?: string;
  evidenceId?: string;
  contentDigest?: string;
  modelCalls: 0;
  proposals: [];
};

export type K2PrefilterDecision =
  | { eligible: true; contractVersion: typeof K2_PREFILTER_CONTRACT_VERSION }
  | {
      eligible: false;
      contractVersion: typeof K2_PREFILTER_CONTRACT_VERSION;
      noopReason: K2PrefilterNoopReason;
      noopReceipt: K2PrefilterNoopReceipt;
    };

const SHA256_RE = /^[0-9a-f]{64}$/;
const CAPSULE_ID_RE = /^kcap_[0-9a-f]{32}$/;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function isCompleteSemanticCapsule(capsule: unknown): capsule is SemanticCapsule {
  if (!isPlainRecord(capsule)) return false;
  if (capsule.capsuleContractVersion !== K2_SEMANTIC_CAPSULE_CONTRACT_VERSION) return false;
  if (typeof capsule.capsuleId !== 'string' || !CAPSULE_ID_RE.test(capsule.capsuleId)) return false;
  if (typeof capsule.capsuleDigest !== 'string' || !SHA256_RE.test(capsule.capsuleDigest)) return false;
  if (!isPlainRecord(capsule.source) || !isPlainRecord(capsule.binding) || !isPlainRecord(capsule.requestedProposalSchema)) {
    return false;
  }

  const { capsuleId, capsuleDigest, ...body } = capsule as Record<string, unknown>;
  const canonicalBody = canonicalizeSemanticCapsule(body as unknown as SemanticCapsule);
  if (Buffer.byteLength(canonicalBody, 'utf8') > CAPSULE_MAX_BYTES) return false;
  const recomputed = createHash('sha256').update(canonicalBody, 'utf8').digest('hex');
  return recomputed === capsuleDigest && capsuleId === `kcap_${recomputed.slice(0, 32)}`;
}

function rejectNoop(
  noopReason: K2PrefilterNoopReason,
  capsule?: Partial<SemanticCapsule>,
): K2PrefilterDecision {
  const source = isPlainRecord(capsule?.source) ? capsule.source : undefined;
  return {
    eligible: false,
    contractVersion: K2_PREFILTER_CONTRACT_VERSION,
    noopReason,
    noopReceipt: {
      contractVersion: K2_PREFILTER_CONTRACT_VERSION,
      eligible: false,
      noopReason,
      ...(typeof capsule?.capsuleId === 'string' ? { capsuleId: capsule.capsuleId } : {}),
      ...(typeof capsule?.capsuleDigest === 'string' ? { capsuleDigest: capsule.capsuleDigest } : {}),
      ...(typeof source?.jobId === 'string' ? { jobId: source.jobId } : {}),
      ...(typeof source?.evidenceId === 'string' ? { evidenceId: source.evidenceId } : {}),
      ...(typeof source?.contentDigest === 'string' ? { contentDigest: source.contentDigest } : {}),
      modelCalls: 0,
      proposals: [],
    },
  };
}

/**
 * Deterministic prefilter run before any model call or outbound request.
 * Settles invalid, untrusted/stale, empty, duplicate-digest, or low-signal
 * capsules locally with a zero-model-call noop receipt.
 */
export function prefilterSemanticCapsule(
  capsule: unknown,
  options: K2PrefilterOptions = {},
): K2PrefilterDecision {
  if (!isCompleteSemanticCapsule(capsule)) {
    return rejectNoop('capsule_invalid', isPlainRecord(capsule) ? (capsule as Partial<SemanticCapsule>) : undefined);
  }

  if (options.trustVerified === false || (options.freshness !== undefined && options.freshness !== 'current')) {
    return rejectNoop('untrusted_or_stale_evidence', capsule);
  }

  const { contentDigest, sizeBytes } = capsule.source;
  if (
    typeof sizeBytes !== 'number'
    || !Number.isSafeInteger(sizeBytes)
    || sizeBytes <= 0
    || !SHA256_RE.test(contentDigest)
    || contentDigest === EMPTY_CONTENT_SHA256
  ) {
    return rejectNoop('empty_content', capsule);
  }

  const seenDigests = options.seenContentDigests;
  if (seenDigests) {
    const isDuplicate = seenDigests instanceof Set
      ? seenDigests.has(contentDigest)
      : Array.from(seenDigests).includes(contentDigest);
    if (isDuplicate) {
      return rejectNoop('duplicate_content_digest', capsule);
    }
  }

  const minSignalBytes = typeof options.minSignalBytes === 'number'
    && Number.isSafeInteger(options.minSignalBytes)
    && options.minSignalBytes >= 1
    ? options.minSignalBytes
    : K2_PREFILTER_MIN_SIGNAL_BYTES;

  if (sizeBytes < minSignalBytes) {
    return rejectNoop('low_signal_size', capsule);
  }

  return {
    eligible: true,
    contractVersion: K2_PREFILTER_CONTRACT_VERSION,
  };
}
