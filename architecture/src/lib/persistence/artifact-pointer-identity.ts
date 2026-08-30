/**
 * Artifact pointer types, validation, canonical path derivation, and promotion envelope constructors.
 * Pure logic and contracts separated from transactional lifecycle persistence.
 */

import { createHash } from 'crypto';
import { isAbsolute, relative, resolve } from 'path';
import {
  existsSync,
  lstatSync,
  readFileSync,
} from 'fs';
import {
  verifyArtifactContent,
} from './artifact-content-identity.js';
import {
  LIFECYCLE_CONTRACT_VERSION,
  type LifecycleEventEnvelope,
} from '../lifecycle/contracts.js';
import { containsBareSecret } from '../security/redaction.js';
import type { EvidenceBindingInput } from './artifact-evidence-binding.js';

export type ArtifactQueryClient = { query(sql: string, params?: unknown[]): Promise<{ rows: any[]; rowCount?: number }>; release?(): void };
export type ArtifactPool = { connect(): Promise<ArtifactQueryClient> };

export type ArtifactIdentityInput = {
  projectSlug: string;
  jobId: string;
  jobType: string;
  artifactType: string;
  path: string;
  digest: string | null;
  role: string;
};

/**
 * Bounded canonical identity key. Length-prefixed parts prevent ambiguity
 * between concatenated segments, and hashing bounds the key length regardless
 * of caller-supplied path/job strings. A null digest is encoded as the
 * literal 'null' so missing files hash deterministically.
 */
export function canonicalArtifactIdentityKey(input: ArtifactIdentityInput): string {
  const part = (value: string): string => `${value.length}:${value}`;
  return [
    part(input.projectSlug),
    part(input.jobId),
    part(input.jobType),
    part(input.artifactType),
    part(input.role),
    part(input.path),
    part(input.digest ?? 'null'),
  ].join('|');
}

/** Stable artifact registry id derived solely from bounded canonical inputs. */
export function artifactIdentityId(input: ArtifactIdentityInput): string {
  const key = canonicalArtifactIdentityKey(input);
  return `art_${createHash('sha256').update(key).digest('hex').slice(0, 32)}`;
}

/** Stable generated-event id derived from the artifact id (not randomness). */
export function generatedEventId(artifactId: string): string {
  return `artevt_${createHash('sha256').update(`generated:${artifactId}`).digest('hex').slice(0, 32)}`;
}

/** Count of newly inserted rows, tolerant of both pg (rowCount) and fake clients (rows). */
export function insertedCountOf(result: any): number {
  return Number(result?.rowCount ?? result?.rows?.length ?? 0);
}

export function readRawArtifactBytes(filePath: string): Buffer | null {
  try {
    if (!existsSync(filePath)) return null;
    return readFileSync(filePath);
  } catch {
    return null;
  }
}

// ── Artifact lifecycle ──────────────────────────────────────────

export type ArtifactPointerInput = {
  projectSlug: string;
  pointer: string;
  digest: string;
  byteSize: number;
  artifactClass: string;
  freshness: 'current' | 'stale_risk';
};

export function isCanonicalProjectPointer(pointer: string, projectSlug: string): boolean {
  if (typeof pointer !== 'string' || typeof projectSlug !== 'string') return false;
  if (pointer.length > 2048 || /[\x00-\x1f\x7f]/.test(pointer)) return false;
  const prefix = `nous://project/${projectSlug}/`;
  if (!pointer.startsWith(prefix)) return false;
  const match = /^(runtime|nous-workspace)\/([^?#]+)$/.exec(pointer.slice(prefix.length));
  if (!match) return false;
  try {
    const relativePath = decodeURIComponent(match[2]);
    if (
      !relativePath
      || relativePath.startsWith('/')
      || relativePath.startsWith('\\')
      || /[\x00-\x1f\x7f]/.test(relativePath)
      || relativePath.split(/[\\/]/).some((segment) => !segment || segment === '.' || segment === '..')
    ) return false;
    return encodeURIComponent(relativePath) === match[2];
  } catch {
    return false;
  }
}

export function pointerMetadata(input: ArtifactPointerInput): Record<string, unknown> {
  return {
    artifactClass: input.artifactClass,
    freshness: input.freshness,
    boundedSummary: `${input.artifactClass}; freshness=${input.freshness}; bytes=${input.byteSize}`,
    trustLabel: 'inspected_pointer',
  };
}

/**
 * A correction is a supersession that additionally declares the retired
 * predecessor DEFECTIVE. It is admitted through the same pointer path but
 * carries an explicit `corrects` edge and a bounded reason. `correctsArtifactId`
 * is the exact predecessor identity the caller intends to fix — the admission
 * fails closed unless that id is precisely the version this registration
 * retires, so a correction can never point at the wrong or a stale predecessor.
 */
export const CORRECTION_REASONS = [
  'wrong_binding',
  'defective_content',
  'wrong_project_scope',
  'superseded_defect',
] as const;
export type CorrectionReason = (typeof CORRECTION_REASONS)[number];

export type CorrectionInput = {
  correctsArtifactId: string;
  correctionReason: CorrectionReason;
};

export type InternalArtifactPointerInput = ArtifactPointerInput & {
  artifactId?: string;
  correction?: CorrectionInput;
};

export function validArtifactPointerInput(input: ArtifactPointerInput): boolean {
  return (
    /^[A-Za-z0-9_-]{1,80}$/.test(input.projectSlug)
    && isCanonicalProjectPointer(input.pointer, input.projectSlug)
    && !containsBareSecret(decodeURIComponent(input.pointer))
    && /^[0-9a-f]{64}$/.test(input.digest)
    && Number.isSafeInteger(input.byteSize)
    && input.byteSize >= 0
    && input.byteSize <= 256 * 1024
    && /^[a-z_]{1,40}$/.test(input.artifactClass)
    && (input.freshness === 'current' || input.freshness === 'stale_risk')
  );
}

export type PromotionInput = ArtifactPointerInput & {
  nousRoot: string;
  projectId: string;
  artifactId: string;
  eventId: string;
  /** Optional explicit correction handoff through the only promotion transaction. */
  correction?: CorrectionInput;
  /** Optional durable proof binding and its authority/admission inputs. */
  evidenceBinding?: EvidenceBindingInput;
  /** Optional trusted run identity for the run receipt. When absent, the
   *  receipt records run_id=NULL and generation=0. */
  runId?: string | null;
  /** Optional capsule/generation identity for the run receipt. */
  generation?: number;
};

export type PromotionDeps = {
  now?: () => Date | string;
  afterPreflight?: () => void | Promise<void>;
};

/**
 * Map a canonical `nous://project/<slug>/(runtime|nous-workspace)/<encoded>`
 * pointer to its contained absolute filesystem path, or null if the pointer is
 * malformed, belongs to another project, or escapes the project root.
 *
 * Exported because artifact_registry.path stores this URI verbatim for
 * canonical_pointer rows, so any consumer that needs the BYTES (the payload
 * janitor) must decode it through exactly this function. A second decoder
 * would be a second containment policy, and the two would drift.
 */
export function canonicalArtifactPath(nousRoot: string, projectSlug: string, pointer: string): string | null {
  if (!isCanonicalProjectPointer(pointer, projectSlug)) return null;
  const prefix = `nous://project/${projectSlug}/`;
  const match = /^(runtime|nous-workspace)\/([^?#]+)$/.exec(pointer.slice(prefix.length));
  if (!match) return null;
  let relativePath: string;
  try {
    relativePath = decodeURIComponent(match[2]);
  } catch {
    return null;
  }
  const root = resolve(nousRoot, 'projects', projectSlug, match[1]);
  const absolute = resolve(root, ...relativePath.split(/[\\/]/));
  const rel = relative(root, absolute);
  const projectRel = relative(resolve(nousRoot, 'projects', projectSlug), absolute);
  if (!rel || rel.startsWith('..') || isAbsolute(rel) || !projectRel || projectRel.startsWith('..') || isAbsolute(projectRel)) return null;
  return absolute;
}

export function readVerifiedArtifact(nousRoot: string, input: PromotionInput): Buffer | null {
  const absolute = canonicalArtifactPath(nousRoot, input.projectSlug, input.pointer);
  if (!absolute) return null;
  const prefix = `nous://project/${input.projectSlug}/`;
  const kind = /^(runtime|nous-workspace)\//.exec(input.pointer.slice(prefix.length))?.[1];
  if (!kind) return null;
  const root = resolve(nousRoot, 'projects', input.projectSlug, kind);
  const rel = relative(root, absolute);
  try {
    let current = resolve(nousRoot);
    for (const segment of relative(resolve(nousRoot), absolute).split(/[\\/]/)) {
      current = resolve(current, segment);
      if (lstatSync(current).isSymbolicLink()) return null;
    }
    const stat = lstatSync(absolute);
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
    const bytes = readFileSync(absolute);
    if (bytes.length > 256 * 1024) return null;
    return verifyArtifactContent(bytes, { digest: input.digest, sizeBytes: input.byteSize }) ? bytes : null;
  } catch {
    return null;
  }
}

export function promotionEnvelope(input: PromotionInput, occurredAt: string): LifecycleEventEnvelope {
  const sessionDigest = createHash('sha256').update(input.eventId).digest('hex').slice(0, 32);
  return {
    schemaVersion: LIFECYCLE_CONTRACT_VERSION,
    idempotencyKey: input.eventId,
    projectId: input.projectId,
    sessionId: `artifact-promotion:${sessionDigest}`,
    taskId: null,
    runId: null,
    hostEventId: input.eventId,
    eventClass: 'ACTION_EVENT',
    source: 'nous-worker',
    type: 'lifecycle:artifact:promoted',
    subject: { type: 'artifact', id: input.artifactId },
    generation: 0,
    trustLevel: 'canonical',
    causationId: null,
    correlationId: input.eventId,
    occurredAt,
    receivedAt: occurredAt,
    payload: {
      artifactId: input.artifactId,
      projectSlug: input.projectSlug,
      pointer: input.pointer,
      digest: input.digest,
      byteSize: input.byteSize,
      artifactClass: input.artifactClass,
      freshness: input.freshness,
    },
  };
}

export function exactPromotionPayload(payload: unknown, expected: Record<string, unknown>): boolean {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false;
  const actual = payload as Record<string, unknown>;
  const expectedKeys = Object.keys(expected);
  return Object.keys(actual).length === expectedKeys.length
    && expectedKeys.every((key) => Object.hasOwn(actual, key) && actual[key] === expected[key]);
}
