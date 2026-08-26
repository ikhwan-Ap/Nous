/**
 * G2 — graphify_schedule prepare-only scheduler.
 *
 * Ownership: claim + durable prepared_fingerprint/digest receipt only.
 * G2 does NOT publish graph.json, reconcile annotations, or advance cursor.
 * (No OS process spawn / CLI — only worker_threads.)
 *
 * Identity split (never equated):
 *   lifecycleProjectId  → nous_events / graphify_build_state / advisory lock
 *   registeredProjectSlug → registered source root + projects/<slug>/runtime/graphify/bundles
 */
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { normalizeStoredNousEvent, withNousEventClient } from '../events/store.js';
import type { StoredNousEvent } from '../events/types.js';
import { isKnownProject, projectProfile, projectRoot } from '../core/domain.js';
import { resolveGraphifyIgnore } from '../integrations/graphify-stack-detect.js';
import { normalizeProjectSlug } from '../persistence/project-ensure.js';
import {
  GRAPHIFY_REBUILD_REQUEST_EVENT_TYPE,
  classifyGraphifyRebuildRequest,
} from './graphify-rebuild-request.js';

export const GRAPHIFY_FILE_CHANGED_EVENT_TYPE = 'host:file:changed' as const;

/**
 * The exact bounded event types G2 claims on and G3 re-reads.
 *
 * Both lanes MUST select this same ordered range and run the same coalescer:
 * G3 re-derives the candidate fingerprint to detect a stale receipt, so a page
 * widened on one side only would make every publication fail
 * `graphify_publish_stale_receipt` and would never advance the request cursor.
 */
export const GRAPHIFY_SOURCE_EVENT_TYPES = [
  GRAPHIFY_FILE_CHANGED_EVENT_TYPE,
  GRAPHIFY_REBUILD_REQUEST_EVENT_TYPE,
] as const;
export const GRAPHIFY_BUILD_LOCK_PREFIX = 'nous:graphify-build:v1:' as const;
export const GRAPHIFY_PREPARE_CONTRACT_VERSION = 'graphify-prepare/v1' as const;
export const GRAPHIFY_MAX_ATTEMPTS = 3;
export const GRAPHIFY_STALE_IN_FLIGHT_MS = 5 * 60 * 1000;
export const GRAPHIFY_VERSION_PIN = '0.17.1';

const FILE_DIGEST_RE = /^[0-9a-f]{64}$/;
const PATH_MAX = 500;
const CLAMP_MIN = 1;
const CLAMP_MAX = 500;
const ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;

type QueryClient = { query(sql: string, params?: unknown[]): Promise<{ rows: any[]; rowCount?: number }>; release?(): void };

export type GraphifyBuildStateRow = {
  projectId: string;
  pendingBuildAt: string | null;
  sourceFingerprint: string | null;
  preparedFingerprint: string | null;
  preparedDigest: string | null;
  lastPublishedDigest: string | null;
  lastPublishedAt: string | null;
  inFlight: boolean;
  cursorLastEventId: string;
  staleQueued: number;
  attempts: number;
  lastError: string | null;
  updatedAt: string;
};

export type GraphifyCoalescedCandidate = {
  eventCount: number;
  skippedMalformed: number;
  firstEventId: string;
  lastEventId: string;
  paths: string[];
  pathDigests: Array<{ path: string; digest: string }>;
  /** Admitted rebuild request event ids, numerically ascending and deduped. */
  rebuildRequestIds: string[];
  /**
   * Shape-valid rebuild requests whose payload names a different project than
   * the lane's bound slug. Distinct from `skippedMalformed` because these are
   * real asks: consuming them as poison would destroy them silently.
   */
  refusedBindingRequests: number;
  fingerprint: string;
};

export type GraphifyScheduleStatus =
  | 'prepared'
  | 'stale_completion'
  | 'noop'
  | 'in_flight'
  | 'max_attempts';

const STABLE_PREPARE_ERRORS = new Set([
  'graphify_prepare_failed',
  'graphify_prepare_timeout_terminated',
  'graphify_prepare_missing_output',
  'graphify_prepare_cluster_failed',
  'graphify_prepare_tojson_failed',
  'graphify_worker_spawn_failed',
  'graphify_package_missing',
  'graphify_package_unreadable',
  'graphify_version_mismatch',
  'graphify_entry_missing',
  'graphify_api_incomplete',
  'graphify_bundle_write_failed',
  'graphify_bundle_collision_mismatch',
  'graphify_bundle_missing_under_lock',
  'graphify_bundle_digest_mismatch_under_lock',
  'graphify_bundle_unreadable_under_lock',
  'invalid_project_slug',
  'invalid_prepared_fingerprint',
]);

function isStablePrepareError(code: unknown): code is string {
  return typeof code === 'string' && STABLE_PREPARE_ERRORS.has(code);
}

export type GraphifyScheduleResult =
  | {
      ok: true;
      status: GraphifyScheduleStatus;
      workUnits: number;
      eventsProcessed: number;
      attempts: number;
      takeover: boolean;
      prepared: boolean;
      skippedMalformed: number;
      lastEventId: string;
      preparedFingerprint?: string;
      preparedDigest?: string;
    }
  | { ok: false; error: string };

export type GraphifyScheduleDeps = {
  prepareBuild?: (input: {
    lifecycleProjectId: string;
    registeredProjectSlug: string;
    nousRoot: string;
    sourceRoot: string;
    profileStack: string | null;
    claim: { attempts: number; cursorLastEventId: string; sourceFingerprint: string };
    candidate: GraphifyCoalescedCandidate;
    prepareTimeoutMs: number;
  }) => Promise<
    | { ok: true; preparedFingerprint: string; preparedDigest: string; bundlePath: string }
    | { ok: false; error: string }
  >;
};

// ---------------------------------------------------------------------------
// Framing / fingerprint
// ---------------------------------------------------------------------------

/** Unambiguous binary length framing: u32be labelLen | label utf8 | u32be valueLen | value. */
export function frameLabeledField(label: string, value: Buffer): Buffer {
  const labelBuf = Buffer.from(label, 'utf8');
  const out = Buffer.allocUnsafe(4 + labelBuf.byteLength + 4 + value.byteLength);
  out.writeUInt32BE(labelBuf.byteLength, 0);
  labelBuf.copy(out, 4);
  out.writeUInt32BE(value.byteLength, 4 + labelBuf.byteLength);
  value.copy(out, 4 + labelBuf.byteLength + 4);
  return out;
}

export function computePrepareFingerprint(input: {
  head: string | null;
  graphifyVersion: string;
  prepareContractVersion: string;
  ignoreBytes: Buffer;
  files: Array<{ relPath: string; bytes: Buffer }>;
}): string {
  const parts: Buffer[] = [];
  parts.push(frameLabeledField('head', Buffer.from(input.head ?? '', 'utf8')));
  parts.push(frameLabeledField('graphifyVersion', Buffer.from(input.graphifyVersion, 'utf8')));
  parts.push(frameLabeledField('prepareContractVersion', Buffer.from(input.prepareContractVersion, 'utf8')));
  // `ignore` is framed as a fingerprint input, so correcting the ladder (prepare
  // now reaches rungs 2-3 instead of only 1 and 4) changes these bytes for every
  // existing non-default project and causes exactly one deterministic re-prepare
  // on the next run; it then stabilizes. That is the intended cost of the fix.
  // Independent of this: source_fingerprint is computed from event path/digests
  // only, so the noop/max_attempts claim path is unaffected, and the framing
  // itself is unchanged — GRAPHIFY_PREPARE_CONTRACT_VERSION stays at v1.
  parts.push(frameLabeledField('ignore', input.ignoreBytes));
  const sorted = [...input.files].sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0));
  for (const f of sorted) {
    parts.push(frameLabeledField('path', Buffer.from(f.relPath, 'utf8')));
    parts.push(frameLabeledField('bytes', f.bytes));
  }
  return createHash('sha256').update(Buffer.concat(parts)).digest('hex');
}

// ---------------------------------------------------------------------------
// HEAD resolution (bounded, no child_process)
// ---------------------------------------------------------------------------

function readTextIfFile(path: string): string | null {
  try {
    if (!existsSync(path) || !statSync(path).isFile()) return null;
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

/** Resolve .git dir, including gitfile / worktree when feasible. */
function resolveGitDir(root: string): string | null {
  const gitPath = join(root, '.git');
  try {
    if (!existsSync(gitPath)) return null;
    const st = statSync(gitPath);
    if (st.isDirectory()) return gitPath;
    if (st.isFile()) {
      const content = readFileSync(gitPath, 'utf8').trim();
      const m = content.match(/^gitdir:\s*(.+)$/i);
      if (!m) return null;
      const target = m[1].trim();
      const abs = isAbsolute(target) ? target : resolve(root, target);
      return existsSync(abs) && statSync(abs).isDirectory() ? abs : null;
    }
  } catch {
    return null;
  }
  return null;
}

function resolvePackedRef(gitDir: string, ref: string): string | null {
  const packed = readTextIfFile(join(gitDir, 'packed-refs'));
  if (!packed) return null;
  for (const line of packed.split(/\r?\n/)) {
    if (!line || line.startsWith('#') || line.startsWith('^')) continue;
    const sp = line.indexOf(' ');
    if (sp <= 0) continue;
    const hash = line.slice(0, sp).trim();
    const name = line.slice(sp + 1).trim();
    if (name === ref && /^[0-9a-f]{7,64}$/i.test(hash)) return hash.toLowerCase();
  }
  return null;
}

export function resolveBoundedHead(root: string): string | null {
  const gitDir = resolveGitDir(root);
  if (!gitDir) return null;
  const head = readTextIfFile(join(gitDir, 'HEAD'));
  if (!head) return null;
  const trimmed = head.trim();
  if (/^[0-9a-f]{7,64}$/i.test(trimmed)) return trimmed.toLowerCase();
  const m = trimmed.match(/^ref:\s*(.+)$/i);
  if (!m) return null;
  const ref = m[1].trim();
  const loose = readTextIfFile(join(gitDir, ref));
  if (loose && /^[0-9a-f]{7,64}$/i.test(loose.trim())) return loose.trim().toLowerCase();
  return resolvePackedRef(gitDir, ref);
}

/** Registered project source root only — never accept an arbitrary tree. */
export function registeredSourceRootForSlug(slug: string): string | null {
  if (!slug) return null;
  let normalized: string;
  try {
    normalized = normalizeProjectSlug(slug);
  } catch {
    return null;
  }
  if (!normalized || !isKnownProject(normalized)) return null;
  const root = projectRoot(normalized);
  return root && existsSync(root) ? root : null;
}

// ---------------------------------------------------------------------------
// Coalesce
// ---------------------------------------------------------------------------

function normalizeEventPath(path: string): string {
  const normalized = path.replace(/\\/g, '/');
  if (!normalized || normalized.length > PATH_MAX) return '';
  if (normalized.startsWith('/') || /^[A-Za-z]:\//.test(normalized)) return '';
  if (normalized.split('/').includes('..')) return '';
  return normalized;
}

function validFileChangedPayload(payload: unknown): { path: string; digest: string } | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const record = payload as Record<string, unknown>;
  const path = typeof record.path === 'string' ? normalizeEventPath(record.path) : '';
  const digest = typeof record.digest === 'string' ? record.digest : '';
  if (!path || !FILE_DIGEST_RE.test(digest)) return null;
  return { path, digest };
}

function batchFingerprint(projectId: string, pathDigests: Array<{ path: string; digest: string }>): string {
  const parts = [projectId];
  for (const item of [...pathDigests].sort((l, r) => (l.path < r.path ? -1 : l.path > r.path ? 1 : 0))) {
    parts.push(item.path, item.digest);
  }
  return createHash('sha256').update(parts.join('\0')).digest('hex');
}

/**
 * The single source fingerprint law for BOTH lanes.
 *
 * An empty request set reproduces the historical file-only digest byte for
 * byte. That is deliberate: admitting rebuild requests must not re-fingerprint
 * every existing project and force one spurious re-prepare across the fleet.
 *
 * When requests are present the digest covers the file contribution AND the
 * exact set of request event ids the claim answers, framed with the same
 * unambiguous length-prefixed encoding `computePrepareFingerprint` uses so a
 * path can never impersonate a request id. Request ids are the identity
 * because `nous_events` is append-only: the same bounded page always re-derives
 * the same set, which is what lets G3 detect that a later request arrived and
 * refuse a receipt that no longer describes current work.
 */
function sourceFingerprint(
  projectId: string,
  pathDigests: Array<{ path: string; digest: string }>,
  rebuildRequestIds: string[],
): string {
  const base = batchFingerprint(projectId, pathDigests);
  if (rebuildRequestIds.length === 0) return base;
  const parts = [frameLabeledField('base', Buffer.from(base, 'utf8'))];
  for (const id of rebuildRequestIds) parts.push(frameLabeledField('rebuild', Buffer.from(id, 'utf8')));
  return createHash('sha256').update(Buffer.concat(parts)).digest('hex');
}

/**
 * Coalesce one bounded ordered page into the candidate both lanes claim on.
 *
 * `boundSlug` is the lane's OWN registered slug and is REQUIRED. It is compared
 * against each rebuild request payload and never used to select a project. It
 * is not optional because an omitted slug silently refused every rebuild
 * request: the lane would look at a page of perfectly good asks, see an empty
 * candidate, and quarantine them — a wedge indistinguishable from noise. Both
 * production callers pass their own registered slug explicitly.
 *
 * A shape-valid request bound to ANOTHER project is reported separately in
 * `refusedBindingRequests` rather than folded into `skippedMalformed`: it is a
 * real ask that must not be consumed as poison. Callers fail closed on it.
 */
export function coalesceFileChangeEvents(
  projectId: string,
  events: StoredNousEvent[],
  boundSlug: string,
): GraphifyCoalescedCandidate {
  const latestByPath = new Map<string, { digest: string; eventId: string }>();
  const rebuildIds = new Set<string>();
  let firstEventId = '0';
  let lastEventId = '0';
  let skippedMalformed = 0;
  let refusedBindingRequests = 0;

  for (const event of events) {
    const idNum = BigInt(event.id);
    if (firstEventId === '0' || idNum < BigInt(firstEventId)) firstEventId = event.id;
    if (lastEventId === '0' || idNum > BigInt(lastEventId)) lastEventId = event.id;
    if (event.projectId !== projectId) {
      // Cross-project containment runs before payload classification: a foreign
      // envelope is not this lane's input at all.
      skippedMalformed += 1;
      continue;
    }
    if (event.eventType === GRAPHIFY_REBUILD_REQUEST_EVENT_TYPE) {
      // An explicit ask carries no file contribution: it invalidates the
      // fingerprint by identity alone, which is what makes a request-only page
      // claimable rather than an empty quarantine.
      const classified = classifyGraphifyRebuildRequest(
        { projectId, eventType: event.eventType, payload: event.payload },
        boundSlug,
      );
      if (classified.outcome === 'binding_mismatch') {
        refusedBindingRequests += 1;
        continue;
      }
      if (classified.outcome !== 'admitted') {
        skippedMalformed += 1;
        continue;
      }
      rebuildIds.add(event.id);
      continue;
    }
    if (event.eventType !== GRAPHIFY_FILE_CHANGED_EVENT_TYPE) {
      skippedMalformed += 1;
      continue;
    }
    const parsed = validFileChangedPayload(event.payload);
    if (!parsed) {
      skippedMalformed += 1;
      continue;
    }
    const current = latestByPath.get(parsed.path);
    if (!current || BigInt(event.id) > BigInt(current.eventId)) {
      latestByPath.set(parsed.path, { digest: parsed.digest, eventId: event.id });
    }
  }

  const pathDigests = [...latestByPath.entries()]
    .map(([path, value]) => ({ path, digest: value.digest }))
    .sort((l, r) => (l.path < r.path ? -1 : 1));
  // Numeric order, not lexicographic: event ids are bigints and the set must be
  // identical whatever order the page arrives in.
  const rebuildRequestIds = [...rebuildIds].sort((l, r) => (BigInt(l) < BigInt(r) ? -1 : BigInt(l) > BigInt(r) ? 1 : 0));
  return {
    eventCount: events.length,
    skippedMalformed,
    refusedBindingRequests,
    firstEventId,
    lastEventId,
    paths: pathDigests.map((i) => i.path),
    pathDigests,
    rebuildRequestIds,
    // Refused rows contribute nothing: the digest covers admitted work only, so
    // G3 re-derives an identical fingerprint for an identical admitted set.
    fingerprint: sourceFingerprint(projectId, pathDigests, rebuildRequestIds),
  };
}

// ---------------------------------------------------------------------------
// Bundle write-once
// ---------------------------------------------------------------------------

export function writePreparedBundle(input: {
  nousRoot: string;
  registeredProjectSlug: string;
  preparedFingerprint: string;
  graphJsonBytes: Buffer;
}): { ok: true; preparedDigest: string; bundlePath: string } | { ok: false; error: string } {
  let slug: string;
  try {
    slug = normalizeProjectSlug(input.registeredProjectSlug);
  } catch {
    return { ok: false, error: 'invalid_project_slug' };
  }
  if (!FILE_DIGEST_RE.test(input.preparedFingerprint)) {
    return { ok: false, error: 'invalid_prepared_fingerprint' };
  }
  const bundleDir = join(
    input.nousRoot,
    'projects',
    slug,
    'runtime',
    'graphify',
    'bundles',
    input.preparedFingerprint,
  );
  const finalPath = join(bundleDir, 'graph.json');
  const preparedDigest = createHash('sha256').update(input.graphJsonBytes).digest('hex');

  if (existsSync(finalPath)) {
    try {
      const existing = readFileSync(finalPath);
      if (existing.equals(input.graphJsonBytes)) {
        // Defence in depth for G3's reclaim, not its correctness condition:
        // reuse re-establishes this bundle as in-flight work, so refresh mtime
        // to re-arm the grace window. Liveness is decided by the committed
        // receipt G3 reads; a failed touch changes nothing.
        try {
          const stamp = new Date();
          utimesSync(finalPath, stamp, stamp);
        } catch { /* best effort */ }
        return { ok: true, preparedDigest, bundlePath: finalPath };
      }
    } catch {
      /* fall through to collision */
    }
    return { ok: false, error: 'graphify_bundle_collision_mismatch' };
  }

  mkdirSync(bundleDir, { recursive: true });
  const tmpPath = join(bundleDir, `.graph.json.${process.pid}.${Date.now()}.tmp`);
  try {
    writeFileSync(tmpPath, input.graphJsonBytes);
    renameSync(tmpPath, finalPath);
  } catch (err) {
    try { rmSync(tmpPath, { force: true }); } catch { /* ignore */ }
    // Race: another writer may have landed the same path.
    if (existsSync(finalPath)) {
      try {
        const existing = readFileSync(finalPath);
        if (existing.equals(input.graphJsonBytes)) {
          return { ok: true, preparedDigest, bundlePath: finalPath };
        }
      } catch { /* ignore */ }
      return { ok: false, error: 'graphify_bundle_collision_mismatch' };
    }
    return { ok: false, error: 'graphify_bundle_write_failed' };
  }
  return { ok: true, preparedDigest, bundlePath: finalPath };
}

// ---------------------------------------------------------------------------
// Worker-thread prepare
// ---------------------------------------------------------------------------

function workerEntryPath(): string {
  // Sibling .ts entry; tsx parent resolves it under the same loader.
  return fileURLToPath(new URL('./graphify-prepare-worker.ts', import.meta.url));
}

export async function runPrepareInWorker(input: {
  mode: 'hang' | 'graphify';
  stagingDir: string;
  nousRoot: string;
  outPath: string;
  timeoutMs: number;
}): Promise<{ ok: true; outPath: string } | { ok: false; error: string }> {
  const timeoutMs = Math.max(50, Math.min(input.timeoutMs, 600_000));
  return new Promise((resolvePromise) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const settle = (value: { ok: true; outPath: string } | { ok: false; error: string }) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolvePromise(value);
    };

    let worker: Worker;
    try {
      if (input.mode === 'hang') {
        // True sync busy-loop: proves parent timeout terminates a worker that
        // never yields to the event loop (not a setInterval idle worker).
        worker = new Worker(
          `const end = Date.now() + 1e9; while (Date.now() < end) {}`,
          { eval: true },
        );
      } else {
        worker = new Worker(workerEntryPath(), {
          workerData: {
            mode: input.mode,
            stagingDir: input.stagingDir,
            nousRoot: input.nousRoot,
            outPath: input.outPath,
          },
          execArgv: process.execArgv,
        });
      }
    } catch {
      settle({ ok: false, error: 'graphify_worker_spawn_failed' });
      return;
    }

    timer = setTimeout(() => {
      try { void worker.terminate(); } catch { /* ignore */ }
      settle({ ok: false, error: 'graphify_prepare_timeout_terminated' });
    }, timeoutMs);

    worker.on('message', (msg: { ok?: boolean; outPath?: string; error?: string }) => {
      try { void worker.terminate(); } catch { /* ignore */ }
      if (msg && msg.ok === true && typeof msg.outPath === 'string') {
        settle({ ok: true, outPath: msg.outPath });
      } else {
        settle({
          ok: false,
          error: isStablePrepareError(msg?.error) ? msg.error : 'graphify_prepare_failed',
        });
      }
    });
    worker.on('error', () => {
      settle({ ok: false, error: 'graphify_prepare_failed' });
    });
    worker.on('exit', (code) => {
      if (!settled) {
        settle({
          ok: false,
          error: code === 0 ? 'graphify_prepare_failed' : 'graphify_prepare_timeout_terminated',
        });
      }
    });
  });
}

// ---------------------------------------------------------------------------
// Snapshot + default prepare
// ---------------------------------------------------------------------------

const SNAPSHOT_EXCLUDES = new Set([
  'node_modules', '.git', 'vendor', 'dist', 'build', '.graphify', 'graphify-out',
]);

// Graphify-compatible ignore handling: same gitignore-line parsing and
// basename/path matching semantics as @sentropic/graphify's detect walker.
// Fingerprint files must honor .graphifyignore exactly the way detect does.

function matchGlob(text: string, pattern: string): boolean {
  const regex = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${regex}$`).test(text);
}

function matchesIgnorePattern(rel: string, name: string, pattern: string, anchored: boolean): boolean {
  const parts = rel.split('/');
  if (matchGlob(rel, pattern)) return true;
  if (!anchored && matchGlob(name, pattern)) return true;
  for (let i = 0; i < parts.length; i += 1) {
    if (!anchored && matchGlob(parts[i], pattern)) return true;
    if (matchGlob(parts.slice(0, i + 1).join('/'), pattern)) return true;
  }
  return false;
}

export type IgnoreRule = { pattern: string; negated: boolean; dirOnly: boolean; anchored: boolean };

function parseIgnoreLine(raw: string): IgnoreRule | null {
  const line = raw.trim();
  if (!line || line.startsWith('#')) return null;
  const negated = line.startsWith('!');
  const body = negated ? line.slice(1) : line;
  // Graphify 0.17.1 anchors a leading slash to the source root; capture it
  // before the slash-stripping below so /index.ts excludes only root index.ts.
  const anchored = body.startsWith('/');
  const dirOnly = body.endsWith('/');
  const pattern = body.replace(/^\/+|\/+$/g, '');
  if (!pattern) return null;
  return { pattern, negated, dirOnly, anchored };
}

export function loadIgnoreRules(ignoreBytes: Buffer): IgnoreRule[] {
  const rules: IgnoreRule[] = [];
  for (const raw of ignoreBytes.toString('utf8').split(/\r?\n/)) {
    const parsed = parseIgnoreLine(raw);
    if (parsed) rules.push(parsed);
  }
  return rules;
}

function isIgnoredRel(rel: string, rules: IgnoreRule[]): boolean {
  if (rules.length === 0) return false;
  const name = rel.split('/').pop() ?? rel;
  let ignored = false;
  for (const rule of rules) {
    const anchored = rule.anchored;
    if (matchesIgnorePattern(rel, name, rule.pattern, anchored)) {
      ignored = !rule.negated;
    }
  }
  return ignored;
}

/**
 * Walk `sourceRoot` into `stagingDir`, honoring caller-resolved ignore rules.
 *
 * `rules` is required: this function has no `nousRoot` in scope, so any default
 * it computed could only reach ladder rung 1 (the project-owned `.graphifyignore`)
 * and would silently disagree with the rung-2/3/4 preset the caller resolved.
 * Callers own the full ladder — see `loadIgnoreBytes` + `loadIgnoreRules`.
 */
export function snapshotSource(
  sourceRoot: string,
  stagingDir: string,
  rules: IgnoreRule[],
): Array<{ relPath: string; bytes: Buffer }> {
  const files: Array<{ relPath: string; bytes: Buffer }> = [];
  const hasNegation = rules.some((r) => r.negated);
  const walk = (abs: string, rel: string) => {
    let entries;
    try {
      entries = readdirSync(abs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (SNAPSHOT_EXCLUDES.has(entry.name)) continue;
      const childAbs = join(abs, entry.name);
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (isIgnoredRel(childRel, rules) && !hasNegation) continue;
        walk(childAbs, childRel);
      } else if (entry.isFile()) {
        if (isIgnoredRel(childRel, rules)) continue;
        try {
          const bytes = readFileSync(childAbs);
          files.push({ relPath: childRel.replace(/\\/g, '/'), bytes });
          const dest = join(stagingDir, childRel);
          mkdirSync(dirname(dest), { recursive: true });
          writeFileSync(dest, bytes);
        } catch {
          /* skip unreadable */
        }
      }
    }
  };
  walk(sourceRoot, '');
  return files;
}

/**
 * Ignore bytes for the prepare fingerprint, selected through the one ladder the
 * HTTP build path also uses (project file > profile.stack > auto-detect >
 * default). Sharing `resolveGraphifyIgnore` is what makes identical source +
 * profile select the identical ignore source on both paths; a second local
 * ladder here is exactly the drift this reuse removes.
 *
 * Scope: this returns the selected file's raw bytes. It deliberately does NOT
 * reproduce `writeStagingGraphifyIgnore`'s staging transform (utf8 re-join,
 * trailing-newline normalization, appended `profile.extraIgnore[]` block) —
 * that transform exists to author a staging `.graphifyignore` for the Graphify
 * CLI, and only the worker computes a prepare fingerprint. Parity here is
 * ladder selection, not byte-equality with that staged artifact.
 */
export function loadIgnoreBytes(sourceRoot: string, nousRoot: string, profileStack?: string | null): Buffer {
  const resolution = resolveGraphifyIgnore(nousRoot, sourceRoot, profileStack ?? null);
  const path = resolution.projectIgnore ? join(sourceRoot, '.graphifyignore') : resolution.presetUsed;
  if (!path) return Buffer.alloc(0);
  try { return readFileSync(path); } catch { return Buffer.alloc(0); }
}

async function defaultPrepareBuild(input: {
  lifecycleProjectId: string;
  registeredProjectSlug: string;
  nousRoot: string;
  sourceRoot: string;
  profileStack: string | null;
  claim: { attempts: number; cursorLastEventId: string; sourceFingerprint: string };
  candidate: GraphifyCoalescedCandidate;
  prepareTimeoutMs: number;
}): Promise<
  | { ok: true; preparedFingerprint: string; preparedDigest: string; bundlePath: string }
  | { ok: false; error: string }
> {
  // OS temp staging outside any VCS ancestry.
  const stagingDir = mkdtempSync(join(tmpdir(), 'nous-graphify-prepare-'));
  try {
    const ignoreBytes = loadIgnoreBytes(input.sourceRoot, input.nousRoot, input.profileStack ?? null);
    const files = snapshotSource(input.sourceRoot, stagingDir, loadIgnoreRules(ignoreBytes));
    // Write ignore into staging so detect honors it.
    if (ignoreBytes.byteLength > 0) {
      writeFileSync(join(stagingDir, '.graphifyignore'), ignoreBytes);
    }
    const head = resolveBoundedHead(input.sourceRoot);
    const preparedFingerprint = computePrepareFingerprint({
      head,
      graphifyVersion: GRAPHIFY_VERSION_PIN,
      prepareContractVersion: GRAPHIFY_PREPARE_CONTRACT_VERSION,
      ignoreBytes,
      files,
    });

    const outPath = join(stagingDir, 'graph.json');
    const prepared = await runPrepareInWorker({
      mode: 'graphify',
      stagingDir,
      nousRoot: input.nousRoot,
      outPath,
      timeoutMs: input.prepareTimeoutMs,
    });
    if (!prepared.ok) return prepared;
    if (!existsSync(outPath)) return { ok: false, error: 'graphify_prepare_missing_output' };
    const graphJsonBytes = readFileSync(outPath);
    const written = writePreparedBundle({
      nousRoot: input.nousRoot,
      registeredProjectSlug: input.registeredProjectSlug,
      preparedFingerprint,
      graphJsonBytes,
    });
    if (!written.ok) return written;
    return {
      ok: true,
      preparedFingerprint,
      preparedDigest: written.preparedDigest,
      bundlePath: written.bundlePath,
    };
  } catch {
    return { ok: false, error: 'graphify_prepare_failed' };
  } finally {
    try { rmSync(stagingDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

// ---------------------------------------------------------------------------
// DB helpers
// ---------------------------------------------------------------------------

function normalizeBuildStateRow(row: Record<string, unknown>): GraphifyBuildStateRow {
  return {
    projectId: String(row.project_id),
    pendingBuildAt: row.pending_build_at ? String(row.pending_build_at) : null,
    sourceFingerprint: row.source_fingerprint ? String(row.source_fingerprint) : null,
    preparedFingerprint: row.prepared_fingerprint ? String(row.prepared_fingerprint) : null,
    preparedDigest: row.prepared_digest ? String(row.prepared_digest) : null,
    lastPublishedDigest: row.last_published_digest ? String(row.last_published_digest) : null,
    lastPublishedAt: row.last_published_at ? String(row.last_published_at) : null,
    inFlight: row.in_flight === true,
    cursorLastEventId: row.cursor_last_event_id ? String(row.cursor_last_event_id) : '0',
    staleQueued: Number(row.stale_queued ?? 0),
    attempts: Number(row.attempts ?? 0),
    lastError: row.last_error ? String(row.last_error) : null,
    updatedAt: String(row.updated_at),
  };
}

function lockSql(): string {
  // Per-project lock: hashtext(prefix || lifecycleProjectId)
  return `SELECT pg_advisory_xact_lock(hashtext($1))`;
}

function lockKey(lifecycleProjectId: string): string {
  return `${GRAPHIFY_BUILD_LOCK_PREFIX}${lifecycleProjectId}`;
}

function success(
  status: GraphifyScheduleStatus,
  extras: {
    workUnits: number;
    eventsProcessed: number;
    attempts: number;
    takeover: boolean;
    prepared: boolean;
    skippedMalformed: number;
    lastEventId: string;
    preparedFingerprint?: string;
    preparedDigest?: string;
  },
): GraphifyScheduleResult {
  return {
    ok: true,
    status,
    workUnits: extras.workUnits,
    eventsProcessed: extras.eventsProcessed,
    attempts: extras.attempts,
    takeover: extras.takeover,
    prepared: extras.prepared,
    skippedMalformed: extras.skippedMalformed,
    lastEventId: extras.lastEventId,
    ...(extras.preparedFingerprint ? { preparedFingerprint: extras.preparedFingerprint } : {}),
    ...(extras.preparedDigest ? { preparedDigest: extras.preparedDigest } : {}),
  };
}

type ClaimInfo = {
  attempts: number;
  cursor: string;
  sourceFingerprint: string;
  pendingBuildAt: string;
  staleQueued: number;
  takeover: boolean;
};

type ClaimTxValue =
  | { kind: 'skip'; status: 'noop' | 'in_flight' | 'max_attempts'; candidate: GraphifyCoalescedCandidate | null }
  | { kind: 'claim'; candidate: GraphifyCoalescedCandidate; claim: ClaimInfo };

function claimDecision(
  row: GraphifyBuildStateRow | null,
  fingerprint: string,
  now: Date,
):
  | { kind: 'claim'; attempts: number; staleQueued: number; cursor: string; takeover: boolean }
  | { kind: 'skip'; status: 'noop' | 'in_flight' | 'max_attempts' } {
  if (!row) {
    return { kind: 'claim', attempts: 1, staleQueued: 0, cursor: '0', takeover: false };
  }
  if (row.inFlight) {
    const updatedAt = Date.parse(row.updatedAt);
    const fresh = Number.isFinite(updatedAt) && now.getTime() - updatedAt < GRAPHIFY_STALE_IN_FLIGHT_MS;
    if (fresh) return { kind: 'skip', status: 'in_flight' };
    return {
      kind: 'claim',
      attempts: row.attempts + 1,
      staleQueued: Math.min(row.staleQueued + 1, 1),
      cursor: row.cursorLastEventId,
      takeover: true,
    };
  }
  if (row.sourceFingerprint === fingerprint) {
    // Already prepared for this fingerprint → durable noop (G3 consumes receipt).
    if (row.preparedFingerprint && row.preparedDigest && row.lastError === null) {
      return { kind: 'skip', status: 'noop' };
    }
    if (row.lastError !== null && row.attempts >= GRAPHIFY_MAX_ATTEMPTS) {
      return { kind: 'skip', status: 'max_attempts' };
    }
    return {
      kind: 'claim',
      attempts: Math.max(row.attempts, 0) + 1,
      staleQueued: row.staleQueued,
      cursor: row.cursorLastEventId,
      takeover: false,
    };
  }
  return {
    kind: 'claim',
    attempts: 1,
    staleQueued: row.staleQueued,
    cursor: row.cursorLastEventId,
    takeover: false,
  };
}

// ---------------------------------------------------------------------------
// Lane
// ---------------------------------------------------------------------------

export async function projectPendingGraphifySchedule(opts: {
  lifecycleProjectId: string;
  registeredProjectSlug: string;
  nousRoot: string;
  sourceRoot?: string;
  /** Overrides the registry profile stack; omit in production to use the registry. */
  profileStack?: string | null;
  databaseUrl?: string;
  limit?: number;
  client?: QueryClient;
  prepareTimeoutMs?: number;
  prepareBuild?: GraphifyScheduleDeps['prepareBuild'];
  now?: () => Date;
}): Promise<GraphifyScheduleResult> {
  const lifecycleProjectId = opts.lifecycleProjectId;
  if (!lifecycleProjectId || !ID_RE.test(lifecycleProjectId)) {
    return { ok: false, error: 'missing_lifecycle_project_id' };
  }
  if (!opts.registeredProjectSlug) {
    return { ok: false, error: 'missing_registered_project_slug' };
  }
  let registeredProjectSlug: string;
  try {
    registeredProjectSlug = normalizeProjectSlug(opts.registeredProjectSlug);
  } catch {
    return { ok: false, error: 'invalid_project_slug' };
  }
  if (!opts.nousRoot) return { ok: false, error: 'missing_nous_root' };

  // Bind to registered project root when known. Reject a caller-supplied tree
  // that disagrees with the registered root (fail closed). Unknown slug keeps
  // prior injectability for tests; production CLI always passes registered root.
  const boundRoot = registeredSourceRootForSlug(registeredProjectSlug);
  if (boundRoot && opts.sourceRoot && resolve(opts.sourceRoot) !== resolve(boundRoot)) {
    return { ok: false, error: 'invalid_source_root' };
  }
  if (!boundRoot && opts.sourceRoot && isKnownProject(registeredProjectSlug)) {
    return { ok: false, error: 'invalid_source_root' };
  }
  const sourceRoot = boundRoot ?? opts.sourceRoot ?? '';
  // Same registry field the HTTP build path reads (profile?.stack ?? null), so
  // both paths enter the ignore ladder at the same rung.
  const profileStack = opts.profileStack ?? projectProfile(registeredProjectSlug)?.stack ?? null;

  const databaseUrl = opts.databaseUrl ?? process.env.NOUS_WORKER_DATABASE_URL ?? '';
  if (!databaseUrl) return { ok: false, error: 'no_database_url' };

  const limit = Math.max(CLAMP_MIN, Math.min(opts.limit ?? 100, CLAMP_MAX));
  const prepareTimeoutMs = opts.prepareTimeoutMs ?? 120_000;
  const prepareBuild = opts.prepareBuild ?? defaultPrepareBuild;
  const now = opts.now ?? (() => new Date());

  type ClaimOk = ClaimTxValue;
  const claimTx = await withNousEventClient(async (client): Promise<ClaimOk> => {
    await client.query('BEGIN');
    try {
      await client.query("SET LOCAL lock_timeout = '5s'");
      await client.query(lockSql(), [lockKey(lifecycleProjectId)]);

      const stateRows = await client.query(
        `SELECT project_id, pending_build_at, source_fingerprint, prepared_fingerprint,
                prepared_digest, last_published_digest, last_published_at, in_flight,
                cursor_last_event_id, stale_queued, attempts, last_error, updated_at
           FROM graphify_build_state
          WHERE project_id = $1
          FOR UPDATE`,
        [lifecycleProjectId],
      );
      const row = stateRows.rows[0] ? normalizeBuildStateRow(stateRows.rows[0]) : null;

      const selected = await client.query(
        `SELECT e.* FROM nous_events e
          WHERE e.project_id = $1
            AND e.event_type = ANY($2)
            AND e.id > $3::bigint
          ORDER BY e.id ASC
          LIMIT $4`,
        [lifecycleProjectId, GRAPHIFY_SOURCE_EVENT_TYPES, row?.cursorLastEventId ?? '0', limit + 1],
      );
      if (selected.rows.length > limit) {
        throw new Error('graphify_schedule_backlog_exceeds_limit');
      }

      const events = selected.rows.map(normalizeStoredNousEvent);
      if (events.length === 0) {
        await client.query('COMMIT');
        return { kind: 'skip', status: 'noop', candidate: null };
      }

      const candidate = coalesceFileChangeEvents(lifecycleProjectId, events, registeredProjectSlug);
      // A shape-valid ask bound to another project stops the lane BEFORE any
      // claim or cursor movement. It cannot be admitted (it is not this
      // project's work) and it must not be quarantined (the poison path
      // advances the cursor past it, destroying a real request with no signal).
      // Failing closed leaves the page exactly where it is, so the mis-bound
      // producer can be corrected and nothing is lost. This is checked before
      // the malformed-only branch so a mixed page — one good change plus one
      // mismatched ask — can never advance past the mismatch either.
      if (candidate.refusedBindingRequests > 0) {
        throw new Error('graphify_rebuild_binding_mismatch');
      }
      // An admitted rebuild request IS work even with no file contribution: the
      // operator asked for a rebuild, so a request-only page must claim rather
      // than quarantine.
      if (candidate.paths.length === 0 && candidate.rebuildRequestIds.length === 0) {
        // Malformed-only page. Every selected event failed payload validation, so
        // there is no graph input here and nothing to claim — but leaving the
        // cursor below them wedges the lane: the same bounded page is reselected
        // forever and a later valid event above it is never reached (the page is
        // bounded by `limit`, so the valid event need not even be visible yet).
        // Quarantine semantics are the same as E5's poison lane: the events are
        // skipped as graph input and the cursor advances past them, in this same
        // transaction, so a crash cannot leave a half-applied position.
        //
        // GREATEST keeps the write monotone under concurrent runners, and the
        // in_flight guard leaves any live claim's CAS tuple untouched. A live
        // prepared receipt always implies a pending VALID event above the cursor
        // (G3 nulls the receipt when it publishes and advances), so a
        // malformed-only page can never strand one.
        if (candidate.lastEventId !== '0') {
          await client.query(
            `INSERT INTO graphify_build_state (project_id, cursor_last_event_id, updated_at)
             VALUES ($1, $2::bigint, $3)
             ON CONFLICT (project_id) DO UPDATE SET
               cursor_last_event_id = GREATEST(
                 graphify_build_state.cursor_last_event_id,
                 EXCLUDED.cursor_last_event_id
               ),
               updated_at = EXCLUDED.updated_at
             WHERE graphify_build_state.in_flight = FALSE`,
            [lifecycleProjectId, candidate.lastEventId, now().toISOString()],
          );
        }
        await client.query('COMMIT');
        return { kind: 'skip', status: 'noop', candidate };
      }

      const decision = claimDecision(row, candidate.fingerprint, now());
      if (decision.kind === 'skip') {
        await client.query('COMMIT');
        return { kind: 'skip', status: decision.status, candidate };
      }

      const claim: ClaimInfo = {
        attempts: decision.attempts,
        cursor: decision.cursor,
        sourceFingerprint: candidate.fingerprint,
        pendingBuildAt: now().toISOString(),
        staleQueued: decision.staleQueued,
        takeover: decision.takeover,
      };

      // Claim: in_flight=TRUE. cursor_last_event_id NEVER advanced.
      await client.query(
        `INSERT INTO graphify_build_state (
           project_id, pending_build_at, source_fingerprint, in_flight,
           cursor_last_event_id, stale_queued, attempts, last_error, updated_at
         ) VALUES ($1,$2,$3,TRUE,$4,$5,$6,NULL,$7)
         ON CONFLICT (project_id) DO UPDATE SET
           pending_build_at = EXCLUDED.pending_build_at,
           source_fingerprint = EXCLUDED.source_fingerprint,
           in_flight = TRUE,
           stale_queued = EXCLUDED.stale_queued,
           attempts = EXCLUDED.attempts,
           last_error = NULL,
           updated_at = EXCLUDED.updated_at`,
        [
          lifecycleProjectId,
          claim.pendingBuildAt,
          claim.sourceFingerprint,
          claim.cursor,
          claim.staleQueued,
          claim.attempts,
          claim.pendingBuildAt,
        ],
      );

      await client.query('COMMIT');
      return { kind: 'claim', candidate, claim };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
  }, databaseUrl, opts.client);

  if (!claimTx.ok) {
    const msg = claimTx.error;
    if (msg === 'graphify_schedule_backlog_exceeds_limit') {
      return { ok: false, error: 'graphify_schedule_backlog_exceeds_limit' };
    }
    // Stable closed code. It names the condition and never the offending slug,
    // payload, or event body.
    if (msg === 'graphify_rebuild_binding_mismatch') {
      return { ok: false, error: 'graphify_rebuild_binding_mismatch' };
    }
    if (msg === 'no_database_url') return { ok: false, error: 'no_database_url' };
    return { ok: false, error: 'graphify_schedule_claim_failed' };
  }

  const claimState = claimTx.value;
  if (claimState.kind === 'skip') {
    return success(claimState.status, {
      workUnits: 0,
      eventsProcessed: claimState.candidate?.eventCount ?? 0,
      attempts: 0,
      takeover: false,
      prepared: false,
      skippedMalformed: claimState.candidate?.skippedMalformed ?? 0,
      lastEventId: claimState.candidate?.lastEventId ?? '0',
    });
  }

  const { candidate, claim } = claimState;

  // Heavy prepare OUTSIDE any DB transaction.
  let preparedOutcome: {
    prepared: boolean;
    errorCode: string | null;
    preparedFingerprint: string | null;
    preparedDigest: string | null;
    bundlePath: string | null;
  };
  try {
    if (!sourceRoot) {
      preparedOutcome = {
        prepared: false,
        errorCode: 'graphify_prepare_failed',
        preparedFingerprint: null,
        preparedDigest: null,
        bundlePath: null,
      };
    } else {
      const outcome = await prepareBuild({
        lifecycleProjectId,
        registeredProjectSlug,
        nousRoot: opts.nousRoot,
        sourceRoot,
        profileStack,
        claim: {
          attempts: claim.attempts,
          cursorLastEventId: claim.cursor,
          sourceFingerprint: claim.sourceFingerprint,
        },
        candidate,
        prepareTimeoutMs,
      });
      if (!outcome.ok) {
        preparedOutcome = {
          prepared: false,
          errorCode: isStablePrepareError(outcome.error) ? outcome.error : 'graphify_prepare_failed',
          preparedFingerprint: null,
          preparedDigest: null,
          bundlePath: null,
        };
      } else {
        preparedOutcome = {
          prepared: true,
          errorCode: null,
          preparedFingerprint: outcome.preparedFingerprint,
          preparedDigest: outcome.preparedDigest,
          bundlePath: outcome.bundlePath,
        };
      }
    }
  } catch {
    preparedOutcome = {
      prepared: false,
      errorCode: 'graphify_prepare_failed',
      preparedFingerprint: null,
      preparedDigest: null,
      bundlePath: null,
    };
  }

  // TX2: same per-project lock; exact CAS; re-hash bundle under lock before commit.
  const completionTx = await withNousEventClient(async (client) => {
    await client.query('BEGIN');
    try {
      await client.query("SET LOCAL lock_timeout = '5s'");
      await client.query(lockSql(), [lockKey(lifecycleProjectId)]);

      const stateRows = await client.query(
        `SELECT project_id, pending_build_at, source_fingerprint, prepared_fingerprint,
                prepared_digest, last_published_digest, last_published_at, in_flight,
                cursor_last_event_id, stale_queued, attempts, last_error, updated_at
           FROM graphify_build_state
          WHERE project_id = $1
          FOR UPDATE`,
        [lifecycleProjectId],
      );
      const row = stateRows.rows[0] ? normalizeBuildStateRow(stateRows.rows[0]) : null;
      const stillCurrent = row !== null
        && row.inFlight === true
        && row.attempts === claim.attempts
        && row.sourceFingerprint === claim.sourceFingerprint
        && row.cursorLastEventId === claim.cursor;

      if (!stillCurrent) {
        await client.query('COMMIT');
        return { status: 'stale_completion' as const, updated: false };
      }

      let finalPrepared = preparedOutcome.prepared;
      let finalError = preparedOutcome.errorCode;
      let finalFp = preparedOutcome.preparedFingerprint;
      let finalDigest = preparedOutcome.preparedDigest;

      // Re-read/re-hash bundle under lock before committing receipt.
      if (finalPrepared && finalFp && finalDigest && preparedOutcome.bundlePath) {
        try {
          if (!existsSync(preparedOutcome.bundlePath)) {
            finalPrepared = false;
            finalError = 'graphify_bundle_missing_under_lock';
            finalFp = null;
            finalDigest = null;
          } else {
            const bytes = readFileSync(preparedOutcome.bundlePath);
            const live = createHash('sha256').update(bytes).digest('hex');
            if (live !== finalDigest) {
              finalPrepared = false;
              finalError = 'graphify_bundle_digest_mismatch_under_lock';
              finalFp = null;
              finalDigest = null;
            }
          }
        } catch {
          finalPrepared = false;
          finalError = 'graphify_bundle_unreadable_under_lock';
          finalFp = null;
          finalDigest = null;
        }
      }

      const completedAt = now().toISOString();
      // Exact CAS on claim tuple. G2 never advances cursor_last_event_id.
      const updated = await client.query(
        `UPDATE graphify_build_state
            SET in_flight = FALSE,
                last_error = $5,
                prepared_fingerprint = $6,
                prepared_digest = $7,
                updated_at = $8
          WHERE project_id = $1
            AND in_flight = TRUE
            AND attempts = $2
            AND source_fingerprint = $3
            AND cursor_last_event_id = $4
          RETURNING project_id`,
        [
          lifecycleProjectId,
          claim.attempts,
          claim.sourceFingerprint,
          claim.cursor,
          finalError,
          finalFp,
          finalDigest,
          completedAt,
        ],
      );
      if (!updated.rows.length) {
        await client.query('COMMIT');
        return { status: 'stale_completion' as const, updated: false };
      }
      await client.query('COMMIT');
      return {
        status: finalPrepared ? 'prepared' as const : 'failed' as const,
        updated: true,
        preparedFingerprint: finalFp,
        preparedDigest: finalDigest,
        errorCode: finalError,
      };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
  }, databaseUrl, opts.client);

  if (!completionTx.ok) return { ok: false, error: 'graphify_schedule_completion_failed' };
  const completion = completionTx.value;

  if (completion.status === 'failed') {
    return {
      ok: false,
      error: isStablePrepareError(completion.errorCode) ? completion.errorCode : 'graphify_prepare_failed',
    };
  }

  return success(completion.status, {
    workUnits: candidate.eventCount,
    eventsProcessed: candidate.eventCount,
    attempts: claim.attempts,
    takeover: claim.takeover,
    prepared: completion.status === 'prepared',
    skippedMalformed: candidate.skippedMalformed,
    lastEventId: candidate.lastEventId,
    ...(completion.status === 'prepared' && completion.preparedFingerprint
      ? {
          preparedFingerprint: completion.preparedFingerprint,
          preparedDigest: completion.preparedDigest ?? undefined,
        }
      : {}),
  });
}
