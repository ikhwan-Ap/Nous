import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import type { StoredNousEvent } from '../events/types.js';
import { isKnownProject, projectRoot } from '../core/domain.js';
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

const FILE_DIGEST_RE = /^[0-9a-f]{64}$/;
const PATH_MAX = 500;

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
