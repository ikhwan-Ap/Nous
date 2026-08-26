import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, statSync, lstatSync, existsSync } from 'node:fs';
import { join, resolve, isAbsolute, relative } from 'node:path';
import { normalizeProjectSlug } from '../persistence/project-ensure.js';
import { containsBareSecret, redactSecrets } from '../security/redaction.js';
import { ID_RE } from '../lifecycle/contracts.js';

export const ORIENTATION_SCHEMA_VERSION = 'nous-orientation/v1' as const;
export const ORIENTATION_OWNER = 'nous:orientation-projection-worker' as const;

export const MAX_JSON_BYTES = 64 * 1024; // 64 KiB
export const MAX_MD_BYTES = 10_000; // 10,000 bytes
export const MAX_OUTPUT_CHARS = 10_000;
export const MAX_AGE_MS = 24 * 60 * 60 * 1000; // 24h
export const MAX_FUTURE_SKEW_MS = 5 * 60 * 1000; // 5m

export const MAX_BLOCKER_CODES = 32;
export const MAX_EVIDENCE_POINTERS = 32;
export const MAX_NEXT_SAFE_ACTION_CHARS = 500;

export type OrientationState = 'active' | 'blocked' | 'unknown';

/**
 * K4 — the bounded knowledge overview summary this hook is allowed to deliver.
 *
 * `NOUS_DEFINITION_OF_DONE.md` K4 requires adapter startup delivery to inject
 * "only a precomputed bounded orientation projection" that performs "no evidence
 * scan, Graphify build, distillation, or model call". This hook therefore reads
 * two already-published files and validates them. It resolves nothing, opens no
 * database, builds no overview, and calls no model — the summary below was
 * computed by the orientation projection worker long before this process
 * started, and the bytes actually delivered are the worker's own markdown.
 *
 * THE VOCABULARIES ARE DUPLICATED ON PURPOSE
 *
 * Importing the producer would drag the knowledge resolution graph into a hook
 * that runs on every session start, to validate four closed words. The copies
 * are only safe while something proves they are equal, and the suite does
 * exactly that: it imports the producer in the TEST, where cost is irrelevant,
 * and asserts list equality both ways. A drift fails a test before it ships.
 */
export const ORIENTATION_KNOWLEDGE_CONTRACT = 'knowledge_overview/v2' as const;
/** Delivery-only compatibility for already-published manifests during v2 republish. */
export const ORIENTATION_LEGACY_KNOWLEDGE_CONTRACT = 'knowledge_overview/v1' as const;

export const ORIENTATION_KNOWLEDGE_ATTENTION_STATES = ['none', 'review', 'reconcile', 'blocked'] as const;
export type OrientationKnowledgeAttention = (typeof ORIENTATION_KNOWLEDGE_ATTENTION_STATES)[number];

export const ORIENTATION_KNOWLEDGE_TRUNCATION_REASONS = ['item_cap', 'byte_cap'] as const;
export type OrientationKnowledgeTruncationReason = (typeof ORIENTATION_KNOWLEDGE_TRUNCATION_REASONS)[number];

/**
 * The EXACT accepted surface, frozen. Asserted both ways by the suite.
 *
 * No `projectId`. The overview body is bound to the durable knowledge UUID and
 * this manifest to the lifecycle TEXT id — different identifier spaces that are
 * never equal in production. That binding is proven by the projection worker
 * BEFORE publication; this hook is deliberately DB-free and cannot re-derive it,
 * so the delivered summary carries no raw project identity at all.
 */
export const ORIENTATION_KNOWLEDGE_SUMMARY_KEYS = [
  'contractVersion', 'attention',
  'consideredCount', 'authoritativeCount', 'degradedCount',
  'truncated', 'truncationReason', 'listingTruncated', 'overviewDigest',
] as const;
export type OrientationKnowledgeSummaryKey = (typeof ORIENTATION_KNOWLEDGE_SUMMARY_KEYS)[number];

/**
 * Counts, one attention word, bounded disclosure, and a digest. No record
 * identity, no statement, no label, no local key, no path, no project id — a
 * startup surface carries how much and how bad, never what the project says.
 */
export type OrientationKnowledgeSummary = {
  contractVersion: typeof ORIENTATION_KNOWLEDGE_CONTRACT | typeof ORIENTATION_LEGACY_KNOWLEDGE_CONTRACT;
  attention: OrientationKnowledgeAttention;
  consideredCount: number;
  authoritativeCount: number;
  degradedCount: number;
  truncated: boolean;
  truncationReason: OrientationKnowledgeTruncationReason | null;
  /** The candidate listing was bounded: more records exist than were considered. */
  listingTruncated: boolean;
  overviewDigest: string;
};

export type OrientationManifest = {
  schemaVersion: 'nous-orientation/v1';
  owner: 'nous:orientation-projection-worker';
  projectId: string;
  projectSlug: string;
  authorityGeneration: number;
  checkpointSha: string | null;
  state: OrientationState;
  activeLane: string | null;
  blockerCodes: string[];
  nextSafeAction: string;
  mutationAllowed: boolean;
  evidencePointers: string[];
  /** Null when no overview was projected. Required to be PRESENT either way. */
  knowledgeOverview: OrientationKnowledgeSummary | null;
  inputDigest: string;
  markdownDigest: string;
  generatedAt: string;
};

export type OrientationFailureReason =
  | 'missing'
  | 'stale'
  | 'future_skew'
  | 'corrupt'
  | 'digest_mismatch'
  | 'project_mismatch'
  | 'oversize'
  | 'symlink_escape'
  | 'invalid_schema'
  | 'secret_detected';

export type OrientationLoadResult =
  | { ok: true; manifest: OrientationManifest; markdown: string }
  | { ok: false; reason: OrientationFailureReason };

export type HookOutput = {
  hookSpecificOutput?: {
    hookEventName: 'SessionStart';
    additionalContext: string;
  };
};

export type LoadOrientationOptions = {
  nousRoot: string;
  projectSlug: string;
  projectId?: string;
  now?: number;
};

const SHA256_HEX_RE = /^sha256:[0-9a-f]{64}$/;
const CHECKPOINT_SHA_RE = /^[0-9a-f]{40}$/;
const NOUS_POINTER_RE = /^nous:\/\/[a-zA-Z0-9_./:-]{1,200}$/;

const KNOWLEDGE_ATTENTION_SET = new Set<string>(ORIENTATION_KNOWLEDGE_ATTENTION_STATES);
const KNOWLEDGE_TRUNCATION_SET = new Set<string>(ORIENTATION_KNOWLEDGE_TRUNCATION_REASONS);

/**
 * The producer's own answer ceiling, mirrored for the same reason the
 * vocabularies are: a hook must not import the knowledge graph to bound three
 * integers. The suite proves the copies agree.
 */
const KNOWLEDGE_COUNT_MAX = 4_096;

function sha256Prefix(buf: Buffer): string {
  return 'sha256:' + createHash('sha256').update(buf).digest('hex');
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isBoundedCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= KNOWLEDGE_COUNT_MAX;
}

/**
 * Validate the manifest's bounded knowledge overview summary.
 *
 * Returns false rather than throwing; the caller turns that into
 * `invalid_schema`, which the hook renders as the safe fallback — the WHOLE
 * projection is replaced, never patched around the bad part. Delivering the
 * markdown while silently dropping a malformed summary would inject a
 * projection whose published numbers no consumer could trust.
 *
 * The cross-project binding is NOT re-checked here, because this hook cannot:
 * it opens no database, so it cannot resolve the registered slug to the durable
 * `projects.id` the overview body was built under. That proof belongs to the
 * projection worker, which holds the trusted binding and refuses to publish an
 * unproven or foreign body at all. What this validator enforces is that the
 * delivered summary is well-formed, internally consistent, bounded, and carries
 * no raw project identity of either identifier space.
 */
function validKnowledgeOverviewSummary(value: unknown): boolean {
  if (!isPlainRecord(value)) return false;

  // Exactly the accepted keys, both ways: an unexpected key is either a contract
  // this hook has not been taught or an injected one, and neither is trimmed.
  const ownKeys = Object.keys(value);
  if (ownKeys.length !== ORIENTATION_KNOWLEDGE_SUMMARY_KEYS.length) return false;
  for (const key of ORIENTATION_KNOWLEDGE_SUMMARY_KEYS) {
    if (!Object.hasOwn(value, key)) return false;
  }

  // SessionStart may consume a still-fresh v1 summary until the scheduled worker
  // republishes it. This does not make v1 valid mapper input: the mapper consumes
  // full overview bodies elsewhere and remains exact-v2-only. Both summary
  // versions carry the same bounded counts/digest surface used for delivery.
  if (value.contractVersion !== ORIENTATION_KNOWLEDGE_CONTRACT
    && value.contractVersion !== ORIENTATION_LEGACY_KNOWLEDGE_CONTRACT) return false;

  if (typeof value.attention !== 'string' || !KNOWLEDGE_ATTENTION_SET.has(value.attention)) return false;
  // Bounded-scan disclosure. A non-boolean here is a malformed contract, and an
  // absent one is caught by the exact-key check above.
  if (typeof value.listingTruncated !== 'boolean') return false;

  if (
    !isBoundedCount(value.consideredCount)
    || !isBoundedCount(value.authoritativeCount)
    || !isBoundedCount(value.degradedCount)
  ) return false;
  // The counts must describe one real scan: a summary whose parts do not sum to
  // its whole is not a smaller truth, it is a wrong one.
  if (value.authoritativeCount + value.degradedCount !== value.consideredCount) return false;

  if (typeof value.truncated !== 'boolean') return false;
  if (value.truncated) {
    if (typeof value.truncationReason !== 'string' || !KNOWLEDGE_TRUNCATION_SET.has(value.truncationReason)) {
      return false;
    }
  } else if (value.truncationReason !== null) {
    return false;
  }

  // A digest is a fixed-width fingerprint. Anything that is not one is not a
  // digest, and an unbounded string here would be a body wearing its name.
  if (typeof value.overviewDigest !== 'string' || !SHA256_HEX_RE.test(value.overviewDigest)) return false;

  return true;
}

/**
 * Validates that canonicalNousRoot and targetPath ancestors are contained within canonical nousRoot,
 * rejecting symlinks/reparse points. Returns 'missing' if absent, 'symlink_escape' on escape.
 */
export function checkPathContainment(
  canonicalNousRoot: string,
  targetPath: string,
): { ok: true } | { ok: false; reason: OrientationFailureReason } {
  try {
    if (!existsSync(canonicalNousRoot)) {
      return { ok: false, reason: 'missing' };
    }
    const realRoot = realpathSync(canonicalNousRoot);

    const resolvedTarget = resolve(targetPath);
    const resolvedRoot = resolve(canonicalNousRoot);

    // Lexical check first: resolvedTarget must be under resolvedRoot
    const lexicalRel = relative(resolvedRoot, resolvedTarget);
    if (lexicalRel !== '' && (lexicalRel.startsWith('..') || isAbsolute(lexicalRel))) {
      return { ok: false, reason: 'symlink_escape' };
    }

    // Realpath check for all existing components from targetPath up to canonicalNousRoot
    let current = resolvedTarget;
    while (current.length >= resolvedRoot.length) {
      if (existsSync(current)) {
        const lst = lstatSync(current);
        if (lst.isSymbolicLink()) {
          return { ok: false, reason: 'symlink_escape' };
        }
        const realCurrent = realpathSync(current);
        const rel = relative(realRoot, realCurrent);
        if (rel !== '' && (rel.startsWith('..') || isAbsolute(rel))) {
          return { ok: false, reason: 'symlink_escape' };
        }
      }
      if (current === resolvedRoot) break;
      const parent = resolve(current, '..');
      if (parent === current) break;
      current = parent;
    }

    if (!existsSync(resolvedTarget)) {
      return { ok: false, reason: 'missing' };
    }

    const realTarget = realpathSync(resolvedTarget);
    const rel = relative(realRoot, realTarget);
    if (rel !== '' && (rel.startsWith('..') || isAbsolute(rel))) {
      return { ok: false, reason: 'symlink_escape' };
    }

    return { ok: true };
  } catch (err: any) {
    if (err?.code === 'ENOENT') {
      return { ok: false, reason: 'missing' };
    }
    return { ok: false, reason: 'corrupt' };
  }
}

function readBoundedFileSafe(
  canonicalNousRoot: string,
  filePath: string,
  maxBytes: number,
): { ok: true; buffer: Buffer } | { ok: false; reason: OrientationFailureReason } {
  const check = checkPathContainment(canonicalNousRoot, filePath);
  if (!check.ok) {
    return check;
  }

  try {
    const stat = statSync(filePath);
    if (!stat.isFile()) {
      return { ok: false, reason: 'corrupt' };
    }
    if (stat.size > maxBytes) {
      return { ok: false, reason: 'oversize' };
    }
    const buffer = readFileSync(filePath);
    if (buffer.byteLength > maxBytes) {
      return { ok: false, reason: 'oversize' };
    }
    return { ok: true, buffer };
  } catch (err: any) {
    if (err?.code === 'ENOENT') {
      return { ok: false, reason: 'missing' };
    }
    return { ok: false, reason: 'corrupt' };
  }
}

export function validateOrientationManifest(
  obj: unknown,
  expectedSlug: string,
  expectedProjectId?: string,
  now = Date.now(),
): { ok: true; manifest: OrientationManifest } | { ok: false; reason: OrientationFailureReason } {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return { ok: false, reason: 'invalid_schema' };
  }
  const m = obj as Record<string, unknown>;

  if (m.schemaVersion !== ORIENTATION_SCHEMA_VERSION || m.owner !== ORIENTATION_OWNER) {
    return { ok: false, reason: 'invalid_schema' };
  }

  if (typeof m.projectSlug !== 'string' || m.projectSlug !== expectedSlug) {
    return { ok: false, reason: 'project_mismatch' };
  }

  if (typeof m.projectId !== 'string' || !ID_RE.test(m.projectId)) {
    return { ok: false, reason: 'invalid_schema' };
  }
  if (expectedProjectId && m.projectId !== expectedProjectId) {
    return { ok: false, reason: 'project_mismatch' };
  }

  if (
    typeof m.authorityGeneration !== 'number' ||
    !Number.isSafeInteger(m.authorityGeneration) ||
    m.authorityGeneration < 0
  ) {
    return { ok: false, reason: 'invalid_schema' };
  }

  if (m.checkpointSha !== null) {
    if (typeof m.checkpointSha !== 'string' || !CHECKPOINT_SHA_RE.test(m.checkpointSha)) {
      return { ok: false, reason: 'invalid_schema' };
    }
  }

  if (m.state !== 'active' && m.state !== 'blocked' && m.state !== 'unknown') {
    return { ok: false, reason: 'invalid_schema' };
  }

  if (m.activeLane !== null && (typeof m.activeLane !== 'string' || !ID_RE.test(m.activeLane))) {
    return { ok: false, reason: 'invalid_schema' };
  }

  if (
    !Array.isArray(m.blockerCodes) ||
    m.blockerCodes.length > MAX_BLOCKER_CODES ||
    !m.blockerCodes.every((b) => typeof b === 'string' && ID_RE.test(b))
  ) {
    return { ok: false, reason: 'invalid_schema' };
  }

  if (
    typeof m.nextSafeAction !== 'string' ||
    !m.nextSafeAction.trim() ||
    m.nextSafeAction.length > MAX_NEXT_SAFE_ACTION_CHARS
  ) {
    return { ok: false, reason: 'invalid_schema' };
  }

  if (typeof m.mutationAllowed !== 'boolean') {
    return { ok: false, reason: 'invalid_schema' };
  }

  if (
    !Array.isArray(m.evidencePointers) ||
    m.evidencePointers.length > MAX_EVIDENCE_POINTERS ||
    !m.evidencePointers.every((p) => typeof p === 'string' && NOUS_POINTER_RE.test(p))
  ) {
    return { ok: false, reason: 'invalid_schema' };
  }

  // The bounded knowledge overview summary.
  //
  // Presence is REQUIRED even when there is no overview: `null` means "none was
  // projected", and an absent field means the projection did not carry the
  // contract at all. A consumer that read the second as the first would be told
  // the calmer of two different facts, so absence fails closed.
  if (!Object.hasOwn(m, 'knowledgeOverview')) {
    return { ok: false, reason: 'invalid_schema' };
  }
  if (m.knowledgeOverview !== null) {
    // A summary carrying ANY project identity is refused on shape: the accepted
    // contract has no such field, the worker strips it after proving the durable
    // binding, and a value appearing here is either a stale producer or an
    // injected one. The exact-key check inside also catches it; failing here
    // keeps the intent legible.
    if (!validKnowledgeOverviewSummary(m.knowledgeOverview)) {
      return { ok: false, reason: 'invalid_schema' };
    }
  }

  if (typeof m.inputDigest !== 'string' || !SHA256_HEX_RE.test(m.inputDigest)) {
    return { ok: false, reason: 'invalid_schema' };
  }

  if (typeof m.markdownDigest !== 'string' || !SHA256_HEX_RE.test(m.markdownDigest)) {
    return { ok: false, reason: 'invalid_schema' };
  }

  if (typeof m.generatedAt !== 'string') {
    return { ok: false, reason: 'invalid_schema' };
  }
  const genTime = Date.parse(m.generatedAt);
  if (Number.isNaN(genTime)) {
    return { ok: false, reason: 'invalid_schema' };
  }

  // Freshness & skew
  if (genTime > now + MAX_FUTURE_SKEW_MS) {
    return { ok: false, reason: 'future_skew' };
  }
  if (now - genTime > MAX_AGE_MS) {
    return { ok: false, reason: 'stale' };
  }

  return { ok: true, manifest: m as unknown as OrientationManifest };
}

export function loadOrientationManifest(opts: LoadOrientationOptions): OrientationLoadResult {
  let slug: string;
  try {
    slug = normalizeProjectSlug(opts.projectSlug);
  } catch {
    return { ok: false, reason: 'project_mismatch' };
  }

  const projectBase = join(opts.nousRoot, 'projects', slug);
  const viewsDir = join(projectBase, 'views', 'orientation');
  const jsonPath = join(viewsDir, 'current.json');
  const mdPath = join(viewsDir, 'current.md');

  // Read JSON anchored under canonical nousRoot
  const jsonRes = readBoundedFileSafe(opts.nousRoot, jsonPath, MAX_JSON_BYTES);
  if (!jsonRes.ok) {
    return jsonRes;
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(jsonRes.buffer.toString('utf8'));
  } catch {
    return { ok: false, reason: 'corrupt' };
  }

  const valRes = validateOrientationManifest(parsedJson, slug, opts.projectId, opts.now);
  if (!valRes.ok) {
    return valRes;
  }

  // Read Markdown anchored under canonical nousRoot
  const mdRes = readBoundedFileSafe(opts.nousRoot, mdPath, MAX_MD_BYTES);
  if (!mdRes.ok) {
    return mdRes;
  }

  const actualMdDigest = sha256Prefix(mdRes.buffer);
  if (actualMdDigest !== valRes.manifest.markdownDigest) {
    return { ok: false, reason: 'digest_mismatch' };
  }

  const rawMd = mdRes.buffer.toString('utf8');
  if (rawMd.length > MAX_OUTPUT_CHARS) {
    return { ok: false, reason: 'oversize' };
  }

  if (containsBareSecret(rawMd)) {
    return { ok: false, reason: 'secret_detected' };
  }
  const { redacted } = redactSecrets(rawMd);

  return {
    ok: true,
    manifest: valRes.manifest,
    markdown: redacted,
  };
}

export function makeSafeFallbackContext(reason: string): string {
  return `orientation_${reason}: mutation authority not established, inspect live repository/lifecycle authority before mutation;`;
}

export function formatOrientationContext(result: OrientationLoadResult): HookOutput {
  if (!result.ok) {
    return {
      hookSpecificOutput: {
        hookEventName: 'SessionStart',
        additionalContext: makeSafeFallbackContext(result.reason),
      },
    };
  }

  return {
    hookSpecificOutput: {
      hookEventName: 'SessionStart',
      additionalContext: result.markdown,
    },
  };
}

export type CliBindingOptions = {
  nousRoot?: string;
  projectSlug?: string;
  projectId?: string;
};

export function parseOrientationCliArgs(
  argv: string[],
  env: Record<string, string | undefined> = process.env,
): { ok: true; options: CliBindingOptions } | { ok: false; reason: string } {
  let argNousRoot: string | undefined;
  let argProjectSlug: string | undefined;
  let argProjectId: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--nous-root') {
      if (i + 1 >= argv.length) return { ok: false, reason: 'missing_flag_value' };
      argNousRoot = argv[++i];
    } else if (arg === '--project-slug') {
      if (i + 1 >= argv.length) return { ok: false, reason: 'missing_flag_value' };
      argProjectSlug = argv[++i];
    } else if (arg === '--project-id') {
      if (i + 1 >= argv.length) return { ok: false, reason: 'missing_flag_value' };
      argProjectId = argv[++i];
    } else {
      return { ok: false, reason: 'unknown_argument' };
    }
  }

  const nousRoot = argNousRoot || env.NOUS_ROOT;
  const projectSlug = argProjectSlug || env.NOUS_PROJECT_SLUG;
  const projectId = argProjectId || env.NOUS_PROJECT_ID;

  if (!nousRoot) return { ok: false, reason: 'missing_nous_root' };
  if (!projectSlug) return { ok: false, reason: 'missing_project_slug' };

  return {
    ok: true,
    options: {
      nousRoot: resolve(nousRoot),
      projectSlug,
      projectId,
    },
  };
}

export function runSessionStartOrientationCli(
  rawStdin: string,
  argv: string[] = [],
  env: Record<string, string | undefined> = process.env,
  now?: number,
): { exitCode: number; stdout: string; stderr: string } {
  // Parse stdin first
  let input: any;
  try {
    input = JSON.parse(rawStdin);
  } catch {
    return {
      exitCode: 0,
      stdout: JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'SessionStart',
          additionalContext: makeSafeFallbackContext('invalid_stdin'),
        },
      }),
      stderr: '',
    };
  }

  if (!input || typeof input !== 'object' || input.hook_event_name !== 'SessionStart') {
    // Non-SessionStart emits nothing
    return { exitCode: 0, stdout: '', stderr: '' };
  }

  const parsedArgs = parseOrientationCliArgs(argv, env);
  if (!parsedArgs.ok) {
    return {
      exitCode: 0,
      stdout: JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'SessionStart',
          additionalContext: makeSafeFallbackContext(parsedArgs.reason),
        },
      }),
      stderr: '',
    };
  }

  const loadRes = loadOrientationManifest({
    nousRoot: parsedArgs.options.nousRoot!,
    projectSlug: parsedArgs.options.projectSlug!,
    projectId: parsedArgs.options.projectId,
    now,
  });

  const formatted = formatOrientationContext(loadRes);
  return {
    exitCode: 0,
    stdout: JSON.stringify(formatted),
    stderr: '',
  };
}
