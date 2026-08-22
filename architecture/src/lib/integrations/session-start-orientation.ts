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

function sha256Prefix(buf: Buffer): string {
  return 'sha256:' + createHash('sha256').update(buf).digest('hex');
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
