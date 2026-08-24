import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { withNousEventClient } from '../events/store.js';
import { validStoredProjection, type LifecycleProjectionState } from '../events/subscribers/host-event-projector.js';
import { normalizeProjectSlug } from '../persistence/project-ensure.js';
import { redactSecrets } from '../security/redaction.js';

export const ORIENTATION_SCHEMA_VERSION = 'nous-orientation/v1' as const;
export const ORIENTATION_OWNER = 'nous:orientation-projection-worker' as const;
export const ORIENTATION_LOCK_PREFIX = 'nous:orientation-projection:v1:' as const;

export const ORIENTATION_RECEIPT_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS orientation_projection_receipts (
  project_id TEXT PRIMARY KEY CHECK (project_id ~ '^[A-Za-z0-9_.:-]{1,160}$'),
  project_slug TEXT NOT NULL CHECK (project_slug ~ '^[A-Za-z0-9_.:-]{1,160}$'),
  authority_generation INTEGER NOT NULL DEFAULT 0 CHECK (authority_generation >= 0),
  input_digest VARCHAR(80) NOT NULL CHECK (input_digest ~ '^sha256:[0-9a-f]{64}$'),
  markdown_digest VARCHAR(80) NOT NULL CHECK (markdown_digest ~ '^sha256:[0-9a-f]{64}$'),
  published_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
`;

export const MAX_MD_BYTES = 10_000; // 10,000 bytes bound
export const MAX_JSON_BYTES = 64 * 1024; // 64 KiB
export const MAX_BLOCKER_CODES = 32;
export const MAX_EVIDENCE_POINTERS = 32;
export const MAX_NEXT_SAFE_ACTION_CHARS = 500;
export const MAX_AGE_MS = 24 * 60 * 60 * 1000; // 24h freshness window

const MAX_ACTIVE_DECISIONS = 3;
const ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
const SHA256_HEX_RE = /^sha256:[0-9a-f]{64}$/;
const CHECKPOINT_SHA_RE = /^[0-9a-f]{40}$/;
const BOUNDED_ID_RE = /^[a-zA-Z0-9_.:-]{1,160}$/;
const NOUS_POINTER_RE = /^nous:\/\/[a-zA-Z0-9_./:-]{1,200}$/;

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

export type OrientationWorkerInput = {
  projectId: string;
  registeredProjectSlug: string;
  nousRoot: string;
  databaseUrl?: string;
  client?: QueryClient;
  now?: () => Date;
};

export type OrientationWorkerResult =
  | {
      ok: true;
      status: 'published' | 'deduped';
      workUnits: number;
      inputDigest: string;
      markdownDigest: string;
    }
  | { ok: false; error: string; workUnits: 0 };

type QueryClient = {
  query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>;
};

function text(value: unknown, max = 500): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function sha256Prefixed(buf: Buffer | string): string {
  return 'sha256:' + createHash('sha256').update(buf).digest('hex');
}

/**
 * Extracts the git checkpoint SHA from a checkpoint memory record's evidence
 * pointer. Fails closed to null for absent, non-git, abbreviated, uppercase, or
 * injected values — the manifest contract only admits a full lowercase 40-hex
 * SHA, and a wrong SHA is worse continuity than no SHA.
 */
export function extractCheckpointSha(checkpoint: Record<string, unknown> | undefined): string | null {
  const ref = checkpoint?.evidence_ref;
  if (!ref || typeof ref !== 'object' || Array.isArray(ref)) return null;
  const revision = (ref as Record<string, unknown>).gitRevision;
  if (typeof revision !== 'string') return null;
  const trimmed = revision.trim();
  return CHECKPOINT_SHA_RE.test(trimmed) ? trimmed : null;
}

/**
 * Pure deterministic derivation of canonical manifest and markdown from authoritative DB state.
 * No LLM, no raw prompt/transcript persistence, bounded output.
 * Dynamic decision rationales are omitted (IDs only) to prevent untrusted prompt injections.
 */
export function deriveOrientationContent(params: {
  projectId: string;
  projectSlug: string;
  projectionState: LifecycleProjectionState;
  decisions: Array<Record<string, unknown>>;
  checkpoints: Array<Record<string, unknown>>;
  generatedAt?: string;
}): {
  manifest: OrientationManifest;
  markdown: string;
  canonicalInputs: Record<string, unknown>;
} {
  const { projectId, projectSlug, projectionState, decisions, checkpoints } = params;

  let state: OrientationState = 'unknown';
  let authorityGeneration = 0;
  let activeLane: string | null = null;
  const rawBlockerCodes: string[] = [];
  let nextSafeAction = 'inspect live repository state before selecting work';
  const mutationAllowed = false;
  const evidencePointers: string[] = [];
  const checkpointId = text(checkpoints[0]?.id, 160);
  const checkpointSha = extractCheckpointSha(checkpoints[0]);

  let activePlanSummary: string | null = null;
  let activeTaskSummary: string | null = null;

  const plans = Object.values(projectionState.plans ?? {})
    .filter((item) => item.plan?.state === 'active')
    .sort((a, b) => (BigInt(a.lastEventId || '0') < BigInt(b.lastEventId || '0') ? -1 : 1));
  const activePlan = plans.at(-1)?.plan;

  const tasks = Object.entries(projectionState.tasks ?? {}).sort(([a], [b]) => a.localeCompare(b));
  const activeTaskEntry = tasks.find(([, item]) => item.status === 'started');
  const blockedTasks = tasks.filter(([, item]) => item.status === 'blocked');

  for (const [taskId] of blockedTasks) {
    if (BOUNDED_ID_RE.test(taskId)) {
      rawBlockerCodes.push(`task_blocked:${taskId}`);
    } else {
      rawBlockerCodes.push('task_blocked');
    }
  }

  // Bound blocker codes strictly to MAX_BLOCKER_CODES (32) with explicit overflow marker if truncated
  let blockerCodes: string[];
  if (rawBlockerCodes.length > MAX_BLOCKER_CODES) {
    blockerCodes = rawBlockerCodes.slice(0, MAX_BLOCKER_CODES - 1);
    blockerCodes.push('blocker_codes_truncated');
  } else {
    blockerCodes = [...rawBlockerCodes];
  }

  if (activeTaskEntry) {
    const [taskId, task] = activeTaskEntry;
    authorityGeneration = Math.max(authorityGeneration, task.lastGeneration ?? 0);
    activeTaskSummary = `Task ${taskId} (plan ${task.planId}@${task.planVersion})`;
    activeLane = 'execution';
    state = blockerCodes.length > 0 ? 'blocked' : 'active';
    nextSafeAction = `continue task ${taskId} after revalidating live repository state`.slice(0, MAX_NEXT_SAFE_ACTION_CHARS);
  } else if (activePlan) {
    const planLastGen = plans.at(-1)?.lastGeneration ?? 0;
    authorityGeneration = Math.max(authorityGeneration, planLastGen);
    activePlanSummary = `Plan ${activePlan.planId}@${activePlan.planVersion}`;
    activeLane = 'planning';
    state = blockerCodes.length > 0 ? 'blocked' : 'active';
    nextSafeAction = `continue plan ${activePlan.planId} after revalidating live repository state`.slice(0, MAX_NEXT_SAFE_ACTION_CHARS);
  } else {
    state = blockerCodes.length > 0 ? 'blocked' : 'active';
  }

  // Canonical inputs structure for inputDigest (excludes generatedAt)
  const canonicalInputs = {
    projectId,
    projectSlug,
    state,
    authorityGeneration,
    activeLane,
    blockerCodes: [...blockerCodes].sort(),
    nextSafeAction,
    mutationAllowed,
    evidencePointers: [...evidencePointers].sort(),
    decisions: decisions.map((d) => ({
      id: text(d.decision_id, 160),
      event_id: text(d.event_id, 40),
    })),
    checkpointSha,
    // Checkpoint identity is part of the input: two different checkpoints that
    // happen to name the same revision are different authority states.
    checkpointId: checkpointId || null,
    lastEventId: projectionState.lastEventId ?? '0',
  };

  const inputDigest = sha256Prefixed(Buffer.from(JSON.stringify(canonicalInputs), 'utf8'));

  // Build markdown body (deterministic except generatedAt header/footer is omitted or static)
  const mdLines: string[] = [
    `<!-- owner: ${ORIENTATION_OWNER} -->`,
    '<!-- WARNING: Memory and orientation are continuity markers only — NOT live PASS or current-state proof. Revalidate with live repository and verification tools. -->',
    '',
    `# Project Orientation: ${projectSlug}`,
    '',
    `* **Project ID**: \`${projectId}\``,
    `* **State**: \`${state}\``,
    `* **Active Lane**: \`${activeLane ?? 'none'}\``,
    `* **Authority Generation**: \`${authorityGeneration}\``,
    `* **Mutation Allowed**: \`${mutationAllowed}\``,
    `* **Next Safe Action**: ${nextSafeAction}`,
    '',
  ];

  if (activePlanSummary) {
    mdLines.push(`## Active Plan\n\n- ${activePlanSummary}\n`);
  }
  if (activeTaskSummary) {
    mdLines.push(`## Active Task\n\n- ${activeTaskSummary}\n`);
  }

  if (blockerCodes.length > 0) {
    mdLines.push('## Blockers\n');
    for (const code of blockerCodes) {
      mdLines.push(`- ${code}`);
    }
    mdLines.push('');
  }

  if (decisions.length > 0) {
    mdLines.push('## Active Decisions\n');
    for (const d of decisions) {
      const dId = text(d.decision_id, 160);
      mdLines.push(`- **Decision ID**: \`${dId}\``);
    }
    mdLines.push('');
  }

  mdLines.push('## Continuity Checkpoint\n');
  if (checkpoints[0]) {
    mdLines.push(`- Latest checkpoint: \`${checkpointId}\``);
    mdLines.push(`- Checkpoint SHA: \`${checkpointSha ?? 'none'}\``);
  } else {
    mdLines.push('- No continuity checkpoint projected');
  }
  mdLines.push('');

  let rawMd = mdLines.join('\n');
  // Redact secrets if any accidentally appeared
  rawMd = redactSecrets(rawMd).redacted;

  const mdBuffer = Buffer.from(rawMd, 'utf8');
  if (mdBuffer.byteLength > MAX_MD_BYTES) {
    throw new Error('orientation_markdown_too_large');
  }

  const markdownDigest = sha256Prefixed(mdBuffer);
  const generatedAt = params.generatedAt ?? new Date().toISOString();

  const manifest: OrientationManifest = {
    schemaVersion: ORIENTATION_SCHEMA_VERSION,
    owner: ORIENTATION_OWNER,
    projectId,
    projectSlug,
    authorityGeneration,
    checkpointSha,
    state,
    activeLane,
    blockerCodes,
    nextSafeAction,
    mutationAllowed,
    evidencePointers,
    inputDigest,
    markdownDigest,
    generatedAt,
  };

  return { manifest, markdown: rawMd, canonicalInputs };
}

/**
 * Anchor under canonical `<nousRoot>/projects/<slug>` and verify all existing path components
 * have no symlinks or reparse escapes.
 */
export function checkPublicationContainment(
  canonicalNousRoot: string,
  targetViewsDir: string,
): { ok: true } | { ok: false; error: string } {
  try {
    if (!existsSync(canonicalNousRoot)) {
      return { ok: false, error: 'orientation_root_missing' };
    }
    const realRoot = realpathSync(canonicalNousRoot);
    const resolvedViews = resolve(targetViewsDir);
    const resolvedRoot = resolve(canonicalNousRoot);

    const lexicalRel = relative(resolvedRoot, resolvedViews);
    if (lexicalRel !== '' && (lexicalRel.startsWith('..') || isAbsolute(lexicalRel))) {
      return { ok: false, error: 'orientation_containment_escape' };
    }

    let current = resolvedViews;
    while (current.length >= resolvedRoot.length) {
      if (existsSync(current)) {
        const lst = lstatSync(current);
        if (lst.isSymbolicLink()) {
          return { ok: false, error: 'orientation_containment_symlink' };
        }
        const realCurrent = realpathSync(current);
        const rel = relative(realRoot, realCurrent);
        if (rel !== '' && (rel.startsWith('..') || isAbsolute(rel))) {
          return { ok: false, error: 'orientation_containment_escape' };
        }
      }
      if (current === resolvedRoot) break;
      const parent = resolve(current, '..');
      if (parent === current) break;
      current = parent;
    }
    return { ok: true };
  } catch {
    return { ok: false, error: 'orientation_containment_failed' };
  }
}

/**
 * Check if a file exists, and if so, verify that it was created by orientation-projection-worker
 * to prevent overwriting foreign/unknown files.
 */
function verifyExistingFileOwnership(filePath: string, kind: 'json' | 'md'): boolean {
  try {
    const stat = lstatSync(filePath);
    if (stat.isSymbolicLink()) {
      return false; // Symlinks are never valid ownership
    }
    if (!stat.isFile()) {
      return false;
    }
    const content = readFileSync(filePath, 'utf8');
    if (kind === 'json') {
      const parsed = JSON.parse(content);
      return (
        parsed &&
        typeof parsed === 'object' &&
        parsed.schemaVersion === ORIENTATION_SCHEMA_VERSION &&
        parsed.owner === ORIENTATION_OWNER
      );
    } else {
      return (
        content.includes(`<!-- owner: ${ORIENTATION_OWNER} -->`) &&
        content.includes('continuity markers only — NOT live PASS')
      );
    }
  } catch (err: any) {
    if (err?.code === 'ENOENT') {
      return true; // Absent file is safe to create
    }
    return false;
  }
}

/**
 * Filesystem identity of one published file: the (device, inode) pair that
 * `rename` carries over from the staged file onto the target path.
 *
 * This is the only evidence that distinguishes "the bytes THIS attempt renamed
 * into place" from "bytes that merely hash the same". Two runs deriving from
 * unchanged authority produce byte-identical markdown, so a digest match proves
 * nothing about which run owns the file currently at the path.
 */
type FileIdentity = { dev: string; ino: string };

type PublishedIdentity = { md: FileIdentity | null; json: FileIdentity | null };

/**
 * Records the identity of a staged file immediately before it is renamed into
 * place. Taken on the staged path rather than the target: reading it after the
 * rename would race with a concurrent publisher replacing the target, which is
 * precisely the interleaving this guards against.
 *
 * Returns null when identity cannot be established (inode 0 on filesystems that
 * do not report one). A null identity is never provable later, so cleanup will
 * decline to unlink rather than guess.
 */
function captureFileIdentity(filePath: string): FileIdentity | null {
  try {
    const st = statSync(filePath, { bigint: true });
    if (st.ino === 0n) return null;
    return { dev: st.dev.toString(), ino: st.ino.toString() };
  } catch {
    return null;
  }
}

/**
 * True only when the file currently at `filePath` is the exact filesystem object
 * this run renamed into place. Fails closed on symlinks, non-files, missing
 * identity, and any stat error.
 */
function isSamePublishedFile(filePath: string, expected: FileIdentity | null): boolean {
  if (!expected) return false;
  try {
    const st = lstatSync(filePath, { bigint: true });
    if (st.isSymbolicLink() || !st.isFile()) return false;
    if (st.ino === 0n) return false;
    return st.dev.toString() === expected.dev && st.ino.toString() === expected.ino;
  } catch {
    return false;
  }
}

/**
 * Stage and atomically publish markdown first, manifest last.
 * Fail closed if symlinks, foreign files, or corrupted staged files are detected.
 */
function publishFilesAtomically(params: {
  nousRoot: string;
  viewsDir: string;
  slug: string;
  projectId: string;
  markdown: string;
  manifest: OrientationManifest;
}): { ok: true; published: PublishedIdentity } | { ok: false; error: string } {
  const { nousRoot, viewsDir, markdown, manifest } = params;

  // Validate containment before creating directory
  const containment = checkPublicationContainment(nousRoot, viewsDir);
  if (!containment.ok) {
    return { ok: false, error: containment.error };
  }

  // Lazily create views/orientation directory
  mkdirSync(viewsDir, { recursive: true });

  // Post-mkdir containment check
  const postContainment = checkPublicationContainment(nousRoot, viewsDir);
  if (!postContainment.ok) {
    return { ok: false, error: postContainment.error };
  }

  const mdPath = join(viewsDir, 'current.md');
  const jsonPath = join(viewsDir, 'current.json');

  // Verify ownership of existing files before touching anything
  if (!verifyExistingFileOwnership(mdPath, 'md')) {
    return { ok: false, error: 'orientation_md_ownership_conflict' };
  }
  if (!verifyExistingFileOwnership(jsonPath, 'json')) {
    return { ok: false, error: 'orientation_json_ownership_conflict' };
  }

  const pid = process.pid;
  const ts = Date.now();
  const stagedMdPath = join(viewsDir, `.current.md.${pid}.${ts}.tmp`);
  const stagedJsonPath = join(viewsDir, `.current.json.${pid}.${ts}.tmp`);

  try {
    // 1. Stage Markdown
    const mdBuf = Buffer.from(markdown, 'utf8');
    if (mdBuf.byteLength > MAX_MD_BYTES) {
      return { ok: false, error: 'orientation_md_oversize' };
    }
    writeFileSync(stagedMdPath, mdBuf);

    // Validate staged markdown
    const stagedMdRead = readFileSync(stagedMdPath);
    if (sha256Prefixed(stagedMdRead) !== manifest.markdownDigest) {
      throw new Error('staged_md_digest_mismatch');
    }

    // 2. Stage JSON
    const jsonBuf = Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    if (jsonBuf.byteLength > MAX_JSON_BYTES) {
      return { ok: false, error: 'orientation_json_oversize' };
    }
    writeFileSync(stagedJsonPath, jsonBuf);

    // Validate staged JSON
    const stagedJsonRead = readFileSync(stagedJsonPath, 'utf8');
    const parsedManifest = JSON.parse(stagedJsonRead) as OrientationManifest;
    if (
      parsedManifest.schemaVersion !== ORIENTATION_SCHEMA_VERSION ||
      parsedManifest.owner !== ORIENTATION_OWNER ||
      parsedManifest.markdownDigest !== manifest.markdownDigest ||
      parsedManifest.inputDigest !== manifest.inputDigest
    ) {
      throw new Error('staged_json_validation_failed');
    }

    // 3. Atomic replace: markdown FIRST, manifest LAST as commit marker.
    // Identity is captured on each staged file before its rename — rename carries
    // the inode onto the target, so this names the exact object this run publishes
    // without racing a concurrent publisher for the target path.
    const mdIdentity = captureFileIdentity(stagedMdPath);
    renameSync(stagedMdPath, mdPath);
    const jsonIdentity = captureFileIdentity(stagedJsonPath);
    renameSync(stagedJsonPath, jsonPath);

    return { ok: true, published: { md: mdIdentity, json: jsonIdentity } };
  } catch (err: any) {
    try { unlinkSync(stagedMdPath); } catch {}
    try { unlinkSync(stagedJsonPath); } catch {}
    return { ok: false, error: 'orientation_atomic_publish_failed' };
  }
}

/**
 * Removes THIS run's own unreceipted publication plus its own staged
 * temporaries.
 *
 * Ownership is proven by filesystem identity — the (device, inode) pair this run
 * renamed into place — never by digest or by generic owner markers. This path
 * only runs after the receipt write failed, typically a dead connection, which
 * also drops the session advisory lock server-side. A concurrent run can
 * therefore acquire the lock and publish while this cleanup executes.
 *
 * Digest equality cannot stand in for ownership: a concurrent run re-deriving
 * from unchanged authority produces byte-identical markdown, and the real
 * publish order renames markdown FIRST and the manifest LAST. That leaves a
 * window where this run's own manifest is still on disk beneath a markdown the
 * other run already replaced. Unlinking on a digest match would delete that live
 * markdown, and the other run would then commit a receipt whose manifest points
 * at a missing current.md. Only an inode match proves the file at the path is
 * still the object this attempt published.
 */
function cleanupUnreceiptedPublication(
  viewsDir: string,
  manifest: OrientationManifest,
  published: PublishedIdentity,
): void {
  // current.json is the commit marker, so it goes FIRST: the reverse order would
  // transiently leave a manifest pointing at an already-deleted markdown.
  const jsonPath = join(viewsDir, 'current.json');
  const mdPath = join(viewsDir, 'current.md');

  // Establish ownership of BOTH files before removing either. Deciding the
  // markdown afterwards would read an inode the json unlink cannot affect, but
  // ordering the checks first keeps the two decisions from drifting apart.
  const ownsJson = isSamePublishedFile(jsonPath, published.json);
  const ownsMd = isSamePublishedFile(mdPath, published.md);

  let removedJson = false;
  if (ownsJson) {
    // Content still has to agree: an identical inode carrying unexpected bytes
    // means something rewrote the file in place, and that is not ours to delete.
    try {
      const parsed = JSON.parse(readFileSync(jsonPath, 'utf8'));
      if (
        parsed?.schemaVersion === ORIENTATION_SCHEMA_VERSION &&
        parsed?.owner === ORIENTATION_OWNER &&
        parsed?.inputDigest === manifest.inputDigest &&
        parsed?.markdownDigest === manifest.markdownDigest &&
        parsed?.generatedAt === manifest.generatedAt
      ) {
        try { unlinkSync(jsonPath); removedJson = true; } catch { /* already gone */ }
      }
    } catch { /* absent, unreadable, or rewritten — leave it */ }
  }

  // Two independent conditions must both hold before the markdown goes.
  //
  // `removedJson` — no manifest may be left referencing it. If the manifest on
  // disk was not ours, it belongs to a concurrent run whose markdown this may be.
  //
  // `ownsMd` — the file at the path must still be the object this run renamed
  // there. The manifest being ours does not imply the markdown still is: markdown
  // is published first, so a concurrent run replaces it strictly earlier, and
  // matching digests cannot distinguish its bytes from ours.
  if (removedJson && ownsMd) {
    try {
      if (sha256Prefixed(readFileSync(mdPath)) === manifest.markdownDigest) {
        try { unlinkSync(mdPath); } catch { /* already gone */ }
      }
    } catch { /* absent, unreadable, or rewritten — leave it */ }
  }

  cleanupOwnTemporaries(viewsDir);
}

/**
 * Removes only this process's staged temporaries: a temp file named for another
 * pid is not ours to remove under any interleaving.
 */
function cleanupOwnTemporaries(viewsDir: string): void {
  const ownTemp = new RegExp(`^\\.current\\.(md|json)\\.${process.pid}\\..*\\.tmp$`);
  try {
    for (const entry of readdirSync(viewsDir)) {
      if (ownTemp.test(entry)) {
        try { unlinkSync(join(viewsDir, entry)); } catch { /* already gone */ }
      }
    }
  } catch { /* views dir absent */ }
}

/**
 * Fully validate on-disk current.json and current.md to ensure valid ownership, schema,
 * hashes, freshness, and bounds before allowing a dedupe skip.
 */
function validateExistingFilesForDedupe(params: {
  nousRoot: string;
  viewsDir: string;
  slug: string;
  projectId: string;
  expectedInputDigest: string;
  expectedMarkdownDigest: string;
  nowMs: number;
}): boolean {
  const { nousRoot, viewsDir, slug, projectId, expectedInputDigest, expectedMarkdownDigest, nowMs } = params;

  const containment = checkPublicationContainment(nousRoot, viewsDir);
  if (!containment.ok) return false;

  const jsonPath = join(viewsDir, 'current.json');
  const mdPath = join(viewsDir, 'current.md');

  try {
    const jsonStat = lstatSync(jsonPath);
    const mdStat = lstatSync(mdPath);
    if (jsonStat.isSymbolicLink() || mdStat.isSymbolicLink()) return false;
    if (!jsonStat.isFile() || !mdStat.isFile()) return false;
    if (jsonStat.size > MAX_JSON_BYTES || mdStat.size > MAX_MD_BYTES) return false;

    const jsonRaw = readFileSync(jsonPath, 'utf8');
    const parsed = JSON.parse(jsonRaw);
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      parsed.schemaVersion !== ORIENTATION_SCHEMA_VERSION ||
      parsed.owner !== ORIENTATION_OWNER ||
      parsed.projectId !== projectId ||
      parsed.projectSlug !== slug ||
      parsed.inputDigest !== expectedInputDigest ||
      parsed.markdownDigest !== expectedMarkdownDigest ||
      typeof parsed.generatedAt !== 'string'
    ) {
      return false;
    }

    const genTime = Date.parse(parsed.generatedAt);
    if (Number.isNaN(genTime)) return false;
    // Must be within 24h freshness window to avoid infinite staleness on dedupe
    if (nowMs - genTime > MAX_AGE_MS || genTime > nowMs + 5 * 60 * 1000) {
      return false;
    }

    const mdBuf = readFileSync(mdPath);
    if (mdBuf.byteLength > MAX_MD_BYTES) return false;
    if (sha256Prefixed(mdBuf) !== expectedMarkdownDigest) return false;

    return true;
  } catch {
    return false;
  }
}

async function runWithClient(input: OrientationWorkerInput, client: QueryClient): Promise<OrientationWorkerResult> {
  const nowFn = input.now ?? (() => new Date());
  const now = nowFn();
  const nowMs = now.getTime();
  const generatedAt = now.toISOString();
  const lockKey = `${ORIENTATION_LOCK_PREFIX}${input.projectId}`;
  let locked = false;

  try {
    try {
      await client.query("SET lock_timeout = '5s'");
      await client.query('SELECT pg_advisory_lock(hashtext($1))', [lockKey]);
      locked = true;
    } catch {
      return { ok: false, error: 'orientation_lock_failed', workUnits: 0 };
    }

    let projectionRow: Record<string, unknown>;
    let decisions: Array<Record<string, unknown>> = [];
    let checkpoints: Array<Record<string, unknown>> = [];
    let existingReceipt: Record<string, unknown> | null = null;

    // Transaction 1: read authoritative state & existing receipt
    try {
      await client.query('BEGIN');

      const projection = await client.query(
        `SELECT state, last_event_id::text AS last_event_id
         FROM lifecycle_projection_state
         WHERE project_id = $1`,
        [input.projectId],
      );
      if (!projection.rows[0]) {
        await client.query('COMMIT');
        return { ok: false, error: 'missing_lifecycle_projection', workUnits: 0 };
      }
      projectionRow = projection.rows[0];
      if (!validStoredProjection(projectionRow.state, input.projectId, projectionRow.last_event_id)) {
        await client.query('COMMIT');
        return { ok: false, error: 'corrupt_lifecycle_projection', workUnits: 0 };
      }

      decisions = (await client.query(
        `SELECT decision_id, event_id::text AS event_id
         FROM decision_authority_store
         WHERE project_id = $1
           AND state = 'active'
           AND superseded_by_decision_id IS NULL
         ORDER BY updated_at DESC, decision_id ASC
         LIMIT $2`,
        [input.projectId, MAX_ACTIVE_DECISIONS],
      )).rows;

      checkpoints = (await client.query(
        `SELECT id, evidence_ref
         FROM memory_records
         WHERE project_slug = $1
           AND kind = 'checkpoint'
           AND forgotten_at IS NULL
         ORDER BY created_at DESC, id DESC
         LIMIT 1`,
        [input.registeredProjectSlug],
      )).rows;

      const receiptRes = await client.query(
        `SELECT project_id, authority_generation, input_digest, markdown_digest
         FROM orientation_projection_receipts
         WHERE project_id = $1`,
        [input.projectId],
      );
      existingReceipt = receiptRes?.rows?.[0] ?? null;

      await client.query('COMMIT');
    } catch {
      await client.query('ROLLBACK').catch(() => {});
      return { ok: false, error: 'orientation_authority_read_failed', workUnits: 0 };
    }

    let derived;
    try {
      derived = deriveOrientationContent({
        projectId: input.projectId,
        projectSlug: input.registeredProjectSlug,
        projectionState: projectionRow.state as LifecycleProjectionState,
        decisions,
        checkpoints,
        generatedAt,
      });
    } catch (err: any) {
      return { ok: false, error: err?.message || 'orientation_derivation_failed', workUnits: 0 };
    }

    const { manifest, markdown } = derived;
    const viewsDir = join(input.nousRoot, 'projects', input.registeredProjectSlug, 'views', 'orientation');

    // If DB receipt matches and files are fully intact and fresh, dedupe
    if (
      existingReceipt &&
      existingReceipt.input_digest === manifest.inputDigest &&
      existingReceipt.markdown_digest === manifest.markdownDigest &&
      validateExistingFilesForDedupe({
        nousRoot: input.nousRoot,
        viewsDir,
        slug: input.registeredProjectSlug,
        projectId: input.projectId,
        expectedInputDigest: manifest.inputDigest,
        expectedMarkdownDigest: manifest.markdownDigest,
        nowMs,
      })
    ) {
      return {
        ok: true,
        status: 'deduped',
        workUnits: 0,
        inputDigest: manifest.inputDigest,
        markdownDigest: manifest.markdownDigest,
      };
    }

    // Publish filesystem files (outside DB transaction, session lock stays held!)
    const publishRes = publishFilesAtomically({
      nousRoot: input.nousRoot,
      viewsDir,
      slug: input.registeredProjectSlug,
      projectId: input.projectId,
      markdown,
      manifest,
    });

    if (!publishRes.ok) {
      return { ok: false, error: publishRes.error, workUnits: 0 };
    }

    // Transaction 2: update or insert DB metadata receipt
    try {
      await client.query('BEGIN');

      await client.query(
        `INSERT INTO orientation_projection_receipts (
          project_id, project_slug, authority_generation, input_digest, markdown_digest, published_at
        ) VALUES ($1, $2, $3, $4, $5, $6)
        ON CONFLICT (project_id) DO UPDATE SET
          project_slug = EXCLUDED.project_slug,
          authority_generation = EXCLUDED.authority_generation,
          input_digest = EXCLUDED.input_digest,
          markdown_digest = EXCLUDED.markdown_digest,
          published_at = EXCLUDED.published_at`,
        [
          input.projectId,
          input.registeredProjectSlug,
          manifest.authorityGeneration,
          manifest.inputDigest,
          manifest.markdownDigest,
          generatedAt,
        ],
      );
      await client.query('COMMIT');
    } catch {
      await client.query('ROLLBACK').catch(() => {});
      // The authority has no receipt for these bytes, and SessionStart reads the
      // files without consulting the receipt table — leaving them would serve
      // orientation the database never recorded. Remove this run's publication so
      // the failure stays visible instead of degrading into silent authority.
      // ponytail: ceiling — a crash between rename and this cleanup still leaves
      // an unreceipted projection; add a janitor sweep keyed on receipt absence if
      // that window is ever observed.
      cleanupUnreceiptedPublication(viewsDir, manifest, publishRes.published);
      return { ok: false, error: 'orientation_receipt_write_failed', workUnits: 0 };
    }

    return {
      ok: true,
      status: 'published',
      workUnits: 1,
      inputDigest: manifest.inputDigest,
      markdownDigest: manifest.markdownDigest,
    };
  } finally {
    if (locked) {
      await client.query('SELECT pg_advisory_unlock(hashtext($1))', [lockKey]).catch(() => {});
    }
  }
}

export async function projectPendingOrientation(input: OrientationWorkerInput): Promise<OrientationWorkerResult> {
  const databaseUrl = input.databaseUrl ?? process.env.NOUS_WORKER_DATABASE_URL ?? '';
  if (!databaseUrl && !input.client) {
    return { ok: false, error: 'no_database_url', workUnits: 0 };
  }
  if (!ID_RE.test(input.projectId ?? '')) {
    return { ok: false, error: 'invalid_project_id', workUnits: 0 };
  }
  let slug = '';
  try {
    slug = normalizeProjectSlug(input.registeredProjectSlug ?? '');
  } catch {
    return { ok: false, error: 'invalid_project_slug', workUnits: 0 };
  }
  if (!slug) {
    return { ok: false, error: 'invalid_project_slug', workUnits: 0 };
  }
  if (!input.nousRoot) {
    return { ok: false, error: 'invalid_nous_root', workUnits: 0 };
  }

  if (input.client) {
    return runWithClient({ ...input, registeredProjectSlug: slug }, input.client);
  }

  const result = await withNousEventClient(
    (client) => runWithClient({ ...input, registeredProjectSlug: slug, databaseUrl }, client),
    databaseUrl,
  );

  return result.ok
    ? result.value
    : { ok: false, error: 'orientation_database_unavailable', workUnits: 0 };
}
