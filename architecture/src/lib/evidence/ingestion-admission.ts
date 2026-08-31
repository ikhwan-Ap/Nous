/**
 * E4 — ingestion admission and sanitizer derivation (pure logic, no I/O).
 *
 * `docs/architecture/NOUS_EVIDENCE_SPEC.md` §5 closes ingestion into four
 * *behaviors*. They are not `artifactClass` values: `artifactClass` is a
 * `[a-z_]{1,40}` DB string naming what an artifact *is* (see
 * artifact-lifecycle.ts), while these grade what ingestion may *do* — admit a
 * body, admit only a receipt, or admit nothing. One candidate carries both.
 *
 *   metadata_only   → bounded typed receipt, no artifact file at all.
 *   durable_bounded → immutable sanitized bytes under the contained project
 *                     evidence area; the store keeps pointer/digest/size only.
 *   ephemeral_input → transient raw input, destroyed per the operation
 *                     contract, never canonical evidence.
 *   prohibited      → rejected outright. Never admits, never yields a path.
 *
 * Unknown classes fail closed (§5). Denial codes are closed and never echo a
 * detected value, so a reason record cannot become a second copy of the secret
 * it rejected.
 *
 * The destruction verdict is the sharp edge here. `requestable: true` is only
 * ever produced for a path the caller proved contained *and* that is lexically
 * a Nous-owned staging child. Foreign projects, host paths, repo source,
 * `.env`/credential paths, canonical evidence, traversal, UNC, and
 * symlink/reparse points all fall through to `false`. The predicate is written
 * as an allowlist for that reason: a new path shape is non-deletable by
 * default rather than deletable by omission. The verdict returns the single
 * normalized path that was actually validated — never a re-read of the
 * caller's property, which a getter could swap between check and use.
 *
 * The forbidden-key scan runs over the whole candidate before any
 * class-specific admission, so prohibited material nested in `body`,
 * `body.path`, or `staging` cannot ride through on a class whose own shape
 * checks ignore extra properties.
 *
 * ponytail: this pure decision module does not persist receipts or delete
 * bytes. A future ingestion owner must enforce containment (this module grades
 * a caller-supplied `InspectedPath`; it cannot stat anything) and perform
 * crash-safe cleanup. `requestable` is a request, never a completed deletion.
 */

import { createHash } from 'node:crypto';
import { ID_RE, findForbiddenPayloadKey } from '../lifecycle/contracts.js';
import { looksLikeSecretPath } from '../security/redaction.js';

/** The four closed ingestion behaviors, in the spec's own order. */
export const INGESTION_CLASSES = [
  'metadata_only', 'durable_bounded', 'ephemeral_input', 'prohibited',
] as const;
export type IngestionClass = (typeof INGESTION_CLASSES)[number];

/**
 * A path the caller already inspected. Containment and reparse-point status
 * are *inputs*: this module performs no filesystem access, so it grades the
 * caller's proof rather than re-deriving it, and treats anything short of an
 * explicit `true`/`false` pair as unproven.
 */
export type InspectedPath = {
  path: string;
  containmentVerified: boolean;
  symlinkOrReparse: boolean;
};

export type IngestionBody = {
  digest: string;
  sizeBytes: number;
  path: InspectedPath;
};

export type IngestionCandidate = {
  /** Lifecycle authority identity, normally projects.id UUID. */
  projectId: string;
  /** Filesystem project identity. Falls back to projectId for legacy same-id layouts. */
  projectSlug?: string;
  ingestionId: string;
  declaredClass: IngestionClass;
  /** metadata_only only: bounded scalar receipt fields. */
  metadata?: Record<string, unknown>;
  /** durable_bounded only: contained immutable evidence body metadata. */
  body?: IngestionBody;
  /** ephemeral_input only: the transient input's staging location. */
  staging?: InspectedPath;
};

/**
 * Whether the ingestion owner may destroy the raw input. `ownedPath` exists
 * only on the `true` branch, so a caller cannot read a path to delete out of a
 * refusal — the type makes the unsafe read a compile error.
 */
export type DestructionVerdict =
  | { requestable: true; ownedPath: string }
  | { requestable: false; reason: string };

export type IngestionAdmission =
  | {
      ok: true;
      ingestionClass: Exclude<IngestionClass, 'prohibited'>;
      /** Whether durable bytes may be stored. Only durable_bounded admits a body. */
      admitsBody: boolean;
      destruction: DestructionVerdict;
    }
  | { ok: false; ingestionClass: IngestionClass | null; error: string };

const DIGEST_RE = /^[0-9a-f]{64}$/;
/** §5 keeps durable evidence bounded; oversize bodies are a modelling error. */
export const MAX_DURABLE_BODY_BYTES = 8 * 1024 * 1024;
export const MAX_METADATA_FIELDS = 32;
const MAX_METADATA_VALUE_CHARS = 512;
const MAX_PATH_CHARS = 1024;

/**
 * Nous-owned runtime subtrees, relative to the repo root. `evidence` is
 * deliberately absent: canonical evidence is immutable, so it is contained but
 * never a destruction target.
 */
const OWNED_STAGING_SEGMENTS = ['staging', 'quarantine', 'cache'] as const;

const denyClass = (ingestionClass: IngestionClass | null, error: string): IngestionAdmission =>
  ({ ok: false, ingestionClass, error });

const notDeletable = (reason: string): DestructionVerdict => ({ requestable: false, reason });

/**
 * Normalize to forward slashes and reject anything that is not a plain
 * relative POSIX-ish path. Absolute host paths (`/etc`, `C:\`), UNC shares,
 * traversal, and NUL bytes are all refused here rather than deeper in, so no
 * later branch has to re-reason about them.
 */
function normalizedRelativePath(raw: string): string | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_PATH_CHARS) return null;
  if (raw.includes('\0')) return null;
  const path = raw.replace(/\\/g, '/');
  // Absolute POSIX, UNC (`//server/share`), and drive-letter paths are all host paths.
  if (path.startsWith('/') || /^[A-Za-z]:/.test(path)) return null;
  const segments = path.split('/');
  if (segments.some((segment) => segment === '..' || segment === '.' || segment === '')) return null;
  return segments.join('/');
}

/**
 * Is this path a contained child of one Nous-owned area of *this* project?
 *
 * Allowlist by construction: `projects/<projectSlug>/runtime/<area>/<child…>`.
 * The project segment must equal the candidate's filesystem project identity, which is what
 * refuses a sibling project's staging directory. A bare area root is not a
 * child, so the area itself can never be handed over for deletion.
 */
function ownedProjectPath(
  projectId: string,
  raw: string,
  areas: readonly string[],
): string | null {
  const path = normalizedRelativePath(raw);
  if (path === null) return null;
  const segments = path.split('/');
  // projects / <slug> / runtime / <area> / <at least one child segment>
  if (segments.length < 5) return null;
  if (segments[0] !== 'projects' || segments[2] !== 'runtime') return null;
  if (segments[1] !== projectId) return null;
  if (!areas.includes(segments[3])) return null;
  return path;
}

/**
 * Grade a caller's inspected path for destruction. Every refusal is a closed
 * code; none of them repeat the path, which may itself be sensitive.
 *
 * `staging.path` is read exactly once, into a local. A second read is the
 * whole vulnerability class here: a caller can supply an object whose `path`
 * is a getter that returns a benign value while it is being validated and a
 * hostile one when it is handed back for deletion. The verdict therefore
 * carries the *normalized* string this function actually graded, never a
 * re-read of the caller's property.
 */
function gradeDestruction(projectId: string, staging: InspectedPath | undefined): DestructionVerdict {
  if (staging === undefined || staging === null) return notDeletable('no_staging_path');
  if (typeof staging !== 'object') return notDeletable('staging_invalid');
  // Unproven containment and reparse points are refused before the path shape
  // is even considered: a symlink's own spelling can look perfectly owned.
  if (staging.containmentVerified !== true) return notDeletable('containment_unverified');
  if (staging.symlinkOrReparse !== false) return notDeletable('symlink_or_reparse');

  const rawPath = staging.path;
  const owned = ownedProjectPath(projectId, rawPath, OWNED_STAGING_SEGMENTS);
  if (owned === null) return notDeletable('not_nous_owned');
  // A secret-bearing name is never deleted by this lane even when contained:
  // destruction of credentials is the security lane's decision, not ingestion's.
  if (looksLikeSecretPath(owned)) return notDeletable('secret_path');
  return { requestable: true, ownedPath: owned };
}

/**
 * Bounded scalar metadata only: no nesting, no unbounded strings.
 *
 * Codes are class-neutral because this same bound is enforced for every
 * admitting class — a `metadata_only:` prefix on a durable_bounded refusal
 * would name the wrong class. Forbidden raw keys are graded separately and
 * earlier, over the whole candidate.
 */
function gradeMetadata(metadata: Record<string, unknown>): string | null {
  const entries = Object.entries(metadata);
  if (entries.length > MAX_METADATA_FIELDS) {
    return `metadata:too_many_fields:${MAX_METADATA_FIELDS}`;
  }
  for (const [key, value] of entries) {
    if (!ID_RE.test(key)) return 'metadata:invalid_field_name';
    if (value === null) continue;
    if (typeof value === 'object') return 'metadata:non_scalar_field';
    if (typeof value === 'string' && value.length > MAX_METADATA_VALUE_CHARS) {
      return 'metadata:field_too_large';
    }
    if (typeof value === 'number' && !Number.isFinite(value)) return 'metadata:invalid_field_value';
  }
  return null;
}

/**
 * Deterministic ingestion admission for one candidate.
 *
 * Denial order is fixed so a caller gets one stable code: identity, then the
 * prohibited short-circuit, then the declared class's own obligations.
 * Prohibited outranks every well-formedness check below it — a perfectly
 * shaped prohibited candidate is still rejected.
 */
export function admitIngestion(candidate: IngestionCandidate): IngestionAdmission {
  if (candidate === null || typeof candidate !== 'object') {
    return denyClass(null, 'unknown_ingestion_class');
  }
  const declaredClass = candidate.declaredClass;
  if (!(INGESTION_CLASSES as readonly unknown[]).includes(declaredClass)) {
    return denyClass(null, 'unknown_ingestion_class');
  }

  // Prohibited never admits and never reaches a destruction verdict, so it
  // cannot leak an owned path through a rejection.
  if (declaredClass === 'prohibited') return denyClass('prohibited', 'prohibited:rejected');

  // Materialize the untrusted input exactly once, before anything reads it
  // twice. Each spread copies own enumerable properties by value, so a
  // caller-supplied getter fires a single time and every later check — the
  // forbidden-key scan included — grades inert data. Without this, validating
  // a benign `path` and then re-reading it for deletion is a check/use gap the
  // caller controls. All keys are preserved so the scan still sees forbidden
  // properties nested in `body`, `body.path`, or `staging`.
  const safe: IngestionCandidate = { ...candidate };
  if (safe.body !== null && typeof safe.body === 'object') {
    safe.body = { ...safe.body };
    if (safe.body.path !== null && typeof safe.body.path === 'object') {
      safe.body.path = { ...safe.body.path };
    }
  }
  if (safe.staging !== null && typeof safe.staging === 'object') {
    safe.staging = { ...safe.staging };
  }

  if (!ID_RE.test(safe.projectId ?? '')) return denyClass(declaredClass, 'invalid_project_id');
  const filesystemProjectId = safe.projectSlug ?? safe.projectId;
  if (!ID_RE.test(filesystemProjectId)) return denyClass(declaredClass, 'invalid_project_slug');
  if (!ID_RE.test(safe.ingestionId ?? '')) return denyClass(declaredClass, 'invalid_ingestion_id');

  // Raw payload keys are prohibited material wherever they appear (§5), so the
  // verdict is `prohibited` rather than a shape complaint about the declared
  // class: the candidate misdescribed itself, and the stricter class wins.
  //
  // The scan covers the WHOLE candidate, not just `metadata`. A forbidden key
  // nested in `body`, `body.path`, `staging`, or sitting at the top level is
  // the same prohibited material and must not ride through on a class whose
  // own shape checks never look at extra properties. The traversal is bounded
  // and cycle-safe, so a hostile candidate fails closed instead of hanging.
  if (findForbiddenPayloadKey(safe) !== null) {
    return denyClass('prohibited', 'prohibited:raw_payload_key');
  }

  // Metadata stays optional for every class, but when present it is bounded
  // for all of them: an unbounded blob is no safer on a durable or ephemeral
  // candidate than on a metadata_only one. Graded once, here, before any
  // class-specific admission.
  const metadata = safe.metadata;
  if (metadata !== undefined && metadata !== null) {
    if (typeof metadata !== 'object' || Array.isArray(metadata)) {
      return denyClass(declaredClass, 'metadata:invalid');
    }
    const invalid = gradeMetadata(metadata);
    if (invalid !== null) return denyClass(declaredClass, invalid);
  }

  if (declaredClass === 'metadata_only') {
    if (safe.body !== undefined && safe.body !== null) {
      return denyClass(declaredClass, 'metadata_only:body_present');
    }
    if (metadata === undefined || metadata === null) {
      return denyClass(declaredClass, 'metadata_only:metadata_required');
    }
    return {
      ok: true,
      ingestionClass: 'metadata_only',
      admitsBody: false,
      destruction: notDeletable('metadata_only_has_no_body'),
    };
  }

  if (declaredClass === 'durable_bounded') {
    const body = safe.body;
    if (body === undefined || body === null || typeof body !== 'object') {
      return denyClass(declaredClass, 'durable_bounded:body_required');
    }
    if (!DIGEST_RE.test(body.digest ?? '')) return denyClass(declaredClass, 'durable_bounded:invalid_digest');
    if (!Number.isSafeInteger(body.sizeBytes) || body.sizeBytes < 0 || body.sizeBytes > MAX_DURABLE_BODY_BYTES) {
      return denyClass(declaredClass, 'durable_bounded:invalid_byte_count');
    }
    const path = body.path;
    if (path === null || typeof path !== 'object') return denyClass(declaredClass, 'durable_bounded:path_invalid');
    if (path.containmentVerified !== true) return denyClass(declaredClass, 'durable_bounded:containment_unverified');
    if (path.symlinkOrReparse !== false) return denyClass(declaredClass, 'durable_bounded:symlink_or_reparse');
    // Durable bytes live under the project's own contained evidence area only.
    if (ownedProjectPath(filesystemProjectId, path.path, ['evidence']) === null) {
      return denyClass(declaredClass, 'durable_bounded:path_not_contained');
    }
    return {
      ok: true,
      ingestionClass: 'durable_bounded',
      admitsBody: true,
      // Immutable canonical evidence is never a destruction target.
      destruction: notDeletable('durable_evidence_is_immutable'),
    };
  }

  // ephemeral_input: transient by definition, so it admits no durable body and
  // its only durable trace is a bounded receipt the caller derives separately.
  if (safe.body !== undefined && safe.body !== null) {
    return denyClass(declaredClass, 'ephemeral_input:body_present');
  }
  return {
    ok: true,
    ingestionClass: 'ephemeral_input',
    admitsBody: false,
    destruction: gradeDestruction(filesystemProjectId, safe.staging),
  };
}

// --- sanitizer derivation receipt ------------------------------------------------

export const SANITIZER_DERIVATION_CONTRACT = 'sanitizer_derivation/v1' as const;

/** Ceiling on a derivation's declared byte counts, matching the durable bound. */
const MAX_DERIVATION_BYTES = MAX_DURABLE_BODY_BYTES;

/**
 * Bounded scalar derivation inputs. Every field is an identity, a digest, or a
 * byte count — there is deliberately no field that could carry raw source,
 * body, prompt, stdout, stderr, or tool payload.
 */
export type SanitizerDerivation = {
  projectId: string;
  ingestionId: string;
  sanitizerId: string;
  sanitizerVersion: string;
  inputDigest: string;
  inputSizeBytes: number;
  outputDigest: string;
  outputSizeBytes: number;
};

export type SanitizerReceipt = {
  contract: typeof SANITIZER_DERIVATION_CONTRACT;
  receiptId: string;
  projectId: string;
  ingestionId: string;
  sanitizerId: string;
  sanitizerVersion: string;
  inputDigest: string;
  inputSizeBytes: number;
  outputDigest: string;
  outputSizeBytes: number;
  derivationDigest: string;
};

export type SanitizerReceiptResult =
  | { ok: true; receipt: SanitizerReceipt }
  | { ok: false; error: string };

/** The exact accepted field set. An extra key is how a raw body rides along. */
const DERIVATION_FIELDS = [
  'projectId', 'ingestionId', 'sanitizerId', 'sanitizerVersion',
  'inputDigest', 'inputSizeBytes', 'outputDigest', 'outputSizeBytes',
] as const;

const VERSION_RE = /^[A-Za-z0-9_.-]{1,40}$/;

/**
 * Length-prefixed join so distinct field sequences cannot collide — the same
 * construction claim-anchor.ts uses, for the same reason (`ab|1` must not
 * equal `a|b1`).
 */
const digestOfParts = (parts: string[]): string =>
  createHash('sha256')
    .update(parts.map((part) => `${Buffer.byteLength(part, 'utf8')}:${part}`).join('|'))
    .digest('hex');

/**
 * Derive the deterministic safe receipt for one sanitization (§5).
 *
 * Same inputs always yield the same receipt, and a sanitizer version bump
 * yields a *new* identity rather than rewriting the old one — which is what
 * makes supersession visible instead of silent. Inputs are validated before
 * any digest is computed so a malformed count cannot reach the receipt.
 */
export function deriveSanitizerReceipt(input: SanitizerDerivation): SanitizerReceiptResult {
  const fail = (error: string): SanitizerReceiptResult => ({ ok: false, error });
  if (input === null || typeof input !== 'object') return fail('derivation_invalid');

  // Closed field set: an unexpected key is refused rather than dropped, so a
  // smuggled `stdout` fails loudly instead of being quietly truncated away.
  for (const key of Object.keys(input)) {
    if (!(DERIVATION_FIELDS as readonly string[]).includes(key)) return fail('unexpected_field');
  }

  if (!ID_RE.test(input.projectId ?? '')) return fail('invalid_project_id');
  if (!ID_RE.test(input.ingestionId ?? '')) return fail('invalid_ingestion_id');
  if (!ID_RE.test(input.sanitizerId ?? '')) return fail('invalid_sanitizer_id');
  if (typeof input.sanitizerVersion !== 'string' || !VERSION_RE.test(input.sanitizerVersion)) {
    return fail('invalid_sanitizer_version');
  }
  if (!DIGEST_RE.test(input.inputDigest ?? '')) return fail('invalid_input_digest');
  if (!DIGEST_RE.test(input.outputDigest ?? '')) return fail('invalid_output_digest');
  for (const size of [input.inputSizeBytes, input.outputSizeBytes]) {
    if (!Number.isSafeInteger(size) || size < 0 || size > MAX_DERIVATION_BYTES) {
      return fail('invalid_byte_count');
    }
  }

  const derivationDigest = digestOfParts([
    SANITIZER_DERIVATION_CONTRACT,
    input.projectId,
    input.ingestionId,
    input.sanitizerId,
    input.sanitizerVersion,
    input.inputDigest,
    String(input.inputSizeBytes),
    input.outputDigest,
    String(input.outputSizeBytes),
  ]);

  return {
    ok: true,
    receipt: {
      contract: SANITIZER_DERIVATION_CONTRACT,
      receiptId: `sdr_${derivationDigest.slice(0, 32)}`,
      projectId: input.projectId,
      ingestionId: input.ingestionId,
      sanitizerId: input.sanitizerId,
      sanitizerVersion: input.sanitizerVersion,
      inputDigest: input.inputDigest,
      inputSizeBytes: input.inputSizeBytes,
      outputDigest: input.outputDigest,
      outputSizeBytes: input.outputSizeBytes,
      derivationDigest,
    },
  };
}
