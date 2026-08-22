/**
 * G3 — graphify publication: consume one complete prepared receipt, publish the
 * immutable bundle to the canonical path, reconcile annotations, then advance
 * publication/cursor state atomically.
 *
 * Lock order is fixed and must not change: per-project build advisory lock
 * (shared with G2) FIRST, then the reconcile core's global advisory lock.
 *
 * Identity split (never equated):
 *   lifecycleProjectId    → graphify_build_state / nous_events / advisory lock
 *   registeredProjectSlug → bundle + canonical filesystem paths
 */
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync, type Dirent } from 'node:fs';
import { dirname, join } from 'node:path';
import { normalizeStoredNousEvent, withNousEventClient } from '../events/store.js';
import { normalizeProjectSlug } from '../persistence/project-ensure.js';
import {
  reconcileCore,
  type AnnotationQueryClient,
  type ReconcileCoreInput,
  type ReconcileCoreResult,
  type ResolveAuthority,
} from './graph-annotation-reconcile-core.js';
import { createGraphAuthorityResolver } from './graph-authority-resolver.js';
import {
  GRAPHIFY_BUILD_LOCK_PREFIX,
  GRAPHIFY_FILE_CHANGED_EVENT_TYPE,
  coalesceFileChangeEvents,
} from './graphify-schedule-worker.js';

/** Bounded reconcile pages per publication; exceeding it fails closed. */
export const GRAPHIFY_RECONCILE_MAX_PAGES = 200;

const ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const NODE_ID_MAX_CHARS = 240;
const MAX_GRAPH_NODES = 50_000;
const MAX_GRAPH_BYTES = 64 * 1024 * 1024;
const DRIVE_LETTER_RE = /^[A-Za-z]:[\\/]/;
const TRAVERSAL_SEGMENT_RE = /(^|[\\/])\.\.([\\/]|$)/;

const STABLE_PUBLISH_ERRORS = new Set([
  'graphify_publish_no_prepared_receipt',
  'graphify_publish_lock_unverified',
  'graphify_publish_backlog_exceeds_limit',
  'graphify_publish_stale_receipt',
  'graphify_bundle_unreadable',
  'graphify_bundle_digest_mismatch',
  'graphify_graph_unreadable',
  'graphify_canonical_replace_failed',
  'graphify_reconcile_failed',
  'graphify_reconcile_ceiling_exceeded',
  'graphify_publish_state_conflict',
]);

type QueryClient = AnnotationQueryClient & { release?(): void };

export type GraphifyCanonicalReplace = (args: {
  canonicalPath: string;
  bytes: Buffer;
}) => { ok: boolean; restore: () => void };

export type GraphifyPublishDeps = {
  reconcile?: (client: AnnotationQueryClient, input: ReconcileCoreInput) => Promise<ReconcileCoreResult>;
  resolveAuthority?: ResolveAuthority;
  replaceCanonical?: GraphifyCanonicalReplace;
};

export type GraphifyPublishInput = GraphifyPublishDeps & {
  lifecycleProjectId: string;
  registeredProjectSlug: string;
  nousRoot: string;
  databaseUrl?: string;
  client?: QueryClient;
  limit?: number;
  now?: () => Date;
};

export type GraphifyPublishResult =
  | {
      ok: true;
      status: 'published' | 'already_published' | 'noop';
      workUnits: number;
      cursorLastEventId: string;
      digest: string | null;
    }
  | { ok: false; error: string };

class PublishError extends Error {}

function fail(code: string): never {
  throw new PublishError(code);
}

function badNodeId(nodeId: string): boolean {
  return nodeId.length > NODE_ID_MAX_CHARS
    || DRIVE_LETTER_RE.test(nodeId)
    || nodeId.startsWith('/')
    || nodeId.startsWith('\\')
    || TRAVERSAL_SEGMENT_RE.test(nodeId);
}

/**
 * Derive canonical node IDs from Graphify 0.15 `toJson` output. Node IDs are
 * READ, never invented: any unreadable/empty/ambiguous/unbounded graph fails
 * closed with `null`.
 */
export function parseGraphNodeIds(bytes: Buffer): Set<string> | null {
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_GRAPH_BYTES) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString('utf8'));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const nodes = (parsed as { nodes?: unknown }).nodes;
  if (!Array.isArray(nodes) || nodes.length === 0 || nodes.length > MAX_GRAPH_NODES) return null;
  const ids = new Set<string>();
  for (const node of nodes) {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return null;
    const id = (node as { id?: unknown }).id;
    if (typeof id !== 'string' || !id || badNodeId(id)) return null;
    if (ids.has(id)) return null;
    ids.add(id);
  }
  return ids;
}

/**
 * Same-directory staged replace with bounded rollback compensation.
 *
 * ponytail: ceiling is the crash window between `renameSync` and the DB COMMIT —
 * filesystem + PostgreSQL cannot be made perfectly atomic across a process
 * crash, so a crash there can leave canonical bytes ahead of
 * `last_published_digest`. Authority stays with the immutable bundle and the DB
 * row, so the next run republishes deterministically. Upgrade path when that
 * window must close: a DB-backed publication pointer (canonical read resolves
 * through the committed digest) or a transactional filesystem journal.
 */
function defaultReplaceCanonical(args: { canonicalPath: string; bytes: Buffer }): { ok: boolean; restore: () => void } {
  const dir = dirname(args.canonicalPath);
  let previous: Buffer | null = null;
  try {
    mkdirSync(dir, { recursive: true });
    previous = readFileSync(args.canonicalPath);
  } catch {
    /* absent previous publication is normal */
  }
  const staged = join(dir, `.graph.json.${process.pid}.${Date.now()}.tmp`);
  try {
    writeFileSync(staged, args.bytes);
    renameSync(staged, args.canonicalPath);
  } catch {
    try { rmSync(staged, { force: true }); } catch { /* ignore */ }
    return { ok: false, restore: () => undefined };
  }
  return {
    ok: true,
    restore: () => {
      try {
        if (previous) writeFileSync(args.canonicalPath, previous);
        else rmSync(args.canonicalPath, { force: true });
      } catch {
        /* compensation is best-effort; DB state never advanced */
      }
    },
  };
}

/** Bounded bundle entries examined per prune; a larger directory is left alone. */
export const GRAPHIFY_PRUNE_MAX_ENTRIES = 500;

/**
 * Grace before an unreferenced bundle may be reclaimed. G2 writes bundles with
 * no transaction and no advisory lock (`writePreparedBundle`), and this prune
 * necessarily runs after COMMIT — which is exactly when the transaction-scoped
 * advisory lock is released. So a concurrent prepare can land a bundle that this
 * run's snapshot cannot know about. The grace does not make that race impossible,
 * only unlikely and recoverable: a prepare would have to outlive the whole window,
 * and a bundle reclaimed anyway is not lost work — the next publication reads a
 * missing `graph.json`, fails closed as `graphify_bundle_unreadable` with no state
 * advanced, and G2 deterministically re-prepares the same bytes.
 *
 * ponytail: mtime is inferred liveness, not a reference. Ceiling — a prepare
 * stalled longer than the window is reclaimed and must be redone. Upgrade path:
 * durable digest→bundle references (retained `prepared_fingerprint` history or a
 * bundle reference table) so the prune consults recorded references instead of
 * inferring reachability from file timestamps.
 */
export const GRAPHIFY_PRUNE_GRACE_MS = 60 * 60 * 1000;

type PruneScope = {
  bundlesDir: string;
  keepFingerprint: string;
  keepDigests: ReadonlySet<string>;
};

/**
 * Reclaim stale worker-owned bundle directories after a committed publication.
 *
 * There is no stored digest→bundle mapping (`prepared_fingerprint` is nulled by
 * the same UPDATE that advances `last_published_digest`), so a bundle's identity
 * is READ from its own bytes: a prepared digest is by definition the sha256 of a
 * bundle's `graph.json`. A directory is removed only when it is provably none of
 * the referenced bundles and provably worker-owned:
 *   - `bundles/` is derived from nousRoot + normalized slug, never a caller path;
 *   - `lstat` says both entries are real, non-symlink dir/file (Dirent flags are
 *     not trusted: before libuv 1.49 a Windows junction reports isDirectory());
 *   - its name is a 64-char lowercase hex fingerprint this worker would write;
 *   - it contains exactly `graph.json` and nothing else;
 *   - neither its name nor its content digest is referenced;
 *   - its bytes settled longer ago than any prepare could still be in flight.
 * Anything unrecognized is preserved. Cleanup never fails the publication: the
 * transaction is already committed and disk reclamation is not authority.
 */
function pruneStaleBundles(args: PruneScope & { nowMs: number }): void {
  let entries: Dirent[];
  try {
    entries = readdirSync(args.bundlesDir, { withFileTypes: true });
  } catch {
    return;
  }
  if (entries.length > GRAPHIFY_PRUNE_MAX_ENTRIES) return;
  for (const entry of entries) {
    if (!SHA256_RE.test(entry.name) || entry.name === args.keepFingerprint) continue;
    const dir = join(args.bundlesDir, entry.name);
    try {
      const dirStat = lstatSync(dir);
      if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) continue;
      const contents = readdirSync(dir);
      if (contents.length !== 1 || contents[0] !== 'graph.json') continue;
      const graphPath = join(dir, 'graph.json');
      const fileStat = lstatSync(graphPath);
      if (!fileStat.isFile() || fileStat.isSymbolicLink()) continue;
      if (args.nowMs - fileStat.mtimeMs < GRAPHIFY_PRUNE_GRACE_MS) continue;
      const bytes = readFileSync(graphPath);
      if (args.keepDigests.has(createHash('sha256').update(bytes).digest('hex'))) continue;
      rmSync(dir, { recursive: true, force: false });
    } catch {
      /* unreadable or concurrently changing entries are left in place */
    }
  }
}

export async function publishPreparedGraphify(
  opts: GraphifyPublishInput,
): Promise<GraphifyPublishResult> {
  const lifecycleProjectId = opts.lifecycleProjectId ?? '';
  if (!ID_RE.test(lifecycleProjectId)) return { ok: false, error: 'missing_lifecycle_project_id' };
  if (!opts.registeredProjectSlug) return { ok: false, error: 'missing_registered_project_slug' };
  let slug: string;
  try {
    slug = normalizeProjectSlug(opts.registeredProjectSlug);
  } catch {
    return { ok: false, error: 'invalid_project_slug' };
  }
  if (!opts.nousRoot) return { ok: false, error: 'missing_nous_root' };

  const databaseUrl = opts.databaseUrl ?? process.env.NOUS_WORKER_DATABASE_URL ?? '';
  if (!databaseUrl && !opts.client) return { ok: false, error: 'no_database_url' };
  const limit = Math.max(1, Math.min(opts.limit ?? 100, 500));
  const reconcile = opts.reconcile ?? reconcileCore;
  const replaceCanonical = opts.replaceCanonical ?? defaultReplaceCanonical;
  const now = opts.now ?? (() => new Date());

  let prune: PruneScope | undefined;

  const tx = await withNousEventClient(async (client): Promise<GraphifyPublishResult> => {
    await client.query('BEGIN');
    let restore: (() => void) | null = null;
    try {
      await client.query("SET LOCAL lock_timeout = '5s'");
      const lock = await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        `${GRAPHIFY_BUILD_LOCK_PREFIX}${lifecycleProjectId}`,
      ]);
      if ((lock.rows ?? []).length !== 1) fail('graphify_publish_lock_unverified');

      const stateRows = await client.query(
        `SELECT project_id, source_fingerprint, prepared_fingerprint, prepared_digest,
                last_published_digest, in_flight, cursor_last_event_id, last_error
           FROM graphify_build_state
          WHERE project_id = $1
          FOR UPDATE`,
        [lifecycleProjectId],
      );
      const row = stateRows.rows[0] as Record<string, unknown> | undefined;
      const preparedFingerprint = row?.prepared_fingerprint ? String(row.prepared_fingerprint) : '';
      const preparedDigest = row?.prepared_digest ? String(row.prepared_digest) : '';
      const lastPublishedDigest = row?.last_published_digest ? String(row.last_published_digest) : null;
      const sourceFingerprint = row?.source_fingerprint ? String(row.source_fingerprint) : null;
      const cursor = row?.cursor_last_event_id ? String(row.cursor_last_event_id) : '0';
      if (
        !row
        || row.in_flight === true
        || row.last_error !== null
        || !SHA256_RE.test(preparedFingerprint)
        || !SHA256_RE.test(preparedDigest)
      ) fail('graphify_publish_no_prepared_receipt');

      const selected = await client.query(
        `SELECT e.* FROM nous_events e
          WHERE e.project_id = $1
            AND e.event_type = $2
            AND e.id > $3::bigint
          ORDER BY e.id ASC
          LIMIT $4`,
        [lifecycleProjectId, GRAPHIFY_FILE_CHANGED_EVENT_TYPE, cursor, limit + 1],
      );
      const rows = selected.rows ?? [];
      if (rows.length > limit) fail('graphify_publish_backlog_exceeds_limit');
      const candidate = coalesceFileChangeEvents(
        lifecycleProjectId,
        rows.map(normalizeStoredNousEvent),
      );
      // A recorded claim fingerprint that disagrees with the pending events means
      // the receipt no longer describes current work: refuse, advance nothing.
      if (sourceFingerprint !== null && sourceFingerprint !== candidate.fingerprint) {
        fail('graphify_publish_stale_receipt');
      }

      const graphifyDir = join(opts.nousRoot, 'projects', slug, 'runtime', 'graphify');
      let bytes: Buffer;
      try {
        bytes = readFileSync(join(graphifyDir, 'bundles', preparedFingerprint, 'graph.json'));
      } catch {
        fail('graphify_bundle_unreadable');
      }
      if (createHash('sha256').update(bytes!).digest('hex') !== preparedDigest) {
        fail('graphify_bundle_digest_mismatch');
      }
      const newNodeIds = parseGraphNodeIds(bytes!);
      if (!newNodeIds) fail('graphify_graph_unreadable');

      if (lastPublishedDigest === preparedDigest) {
        // The graph bytes need no work, but this prepared receipt still owns the
        // pending event range and must be consumed or G2 will durable-noop it.
        const nextCursor = candidate.lastEventId === '0' ? cursor : candidate.lastEventId;
        const consumed = await client.query(
          `UPDATE graphify_build_state
              SET cursor_last_event_id = $3,
                  prepared_fingerprint = NULL,
                  prepared_digest = NULL,
                  updated_at = $5
            WHERE project_id = $1
              AND in_flight = FALSE
              AND prepared_fingerprint = $6
              AND prepared_digest = $2
              AND last_published_digest IS NOT DISTINCT FROM $4
            RETURNING project_id`,
          [
            lifecycleProjectId,
            preparedDigest,
            nextCursor,
            lastPublishedDigest,
            now().toISOString(),
            preparedFingerprint,
          ],
        );
        if ((consumed.rows ?? []).length !== 1) fail('graphify_publish_state_conflict');
        await client.query('COMMIT');
        return {
          ok: true,
          status: 'already_published',
          workUnits: 0,
          cursorLastEventId: nextCursor,
          digest: preparedDigest,
        };
      }

      const replaced = replaceCanonical({ canonicalPath: join(graphifyDir, 'graph.json'), bytes: bytes! });
      if (!replaced.ok) {
        replaced.restore();
        fail('graphify_canonical_replace_failed');
      }
      restore = replaced.restore;

      // First publication has no old digest: never invent or full-set insert
      // annotations. Equal digests are handled above.
      if (lastPublishedDigest !== null) {
        const resolveAuthority = opts.resolveAuthority
          ?? createGraphAuthorityResolver({
            client,
            projectId: lifecycleProjectId,
            registeredProjectSlug: slug,
          });
        let afterId = '0';
        for (let page = 1; ; page += 1) {
          if (page > GRAPHIFY_RECONCILE_MAX_PAGES) fail('graphify_reconcile_ceiling_exceeded');
          let result: ReconcileCoreResult;
          try {
            result = await reconcile(client, {
              projectId: lifecycleProjectId,
              oldDigest: lastPublishedDigest,
              newDigest: preparedDigest,
              newNodeIds,
              afterId,
              resolveAuthority,
            });
          } catch {
            fail('graphify_reconcile_failed');
          }
          if (!result!.truncated || !result!.nextCursor) break;
          afterId = result!.nextCursor;
        }
      }

      const publishedAt = now().toISOString();
      const advanced = await client.query(
        `UPDATE graphify_build_state
            SET last_published_digest = $2,
                cursor_last_event_id = $3,
                last_published_at = $5,
                prepared_fingerprint = NULL,
                prepared_digest = NULL,
                updated_at = $5
          WHERE project_id = $1
            AND in_flight = FALSE
            AND prepared_fingerprint = $6
            AND prepared_digest = $2
            AND last_published_digest IS NOT DISTINCT FROM $4
          RETURNING project_id`,
        [
          lifecycleProjectId,
          preparedDigest,
          candidate.lastEventId === '0' ? cursor : candidate.lastEventId,
          lastPublishedDigest,
          publishedAt,
          preparedFingerprint,
        ],
      );
      if ((advanced.rows ?? []).length !== 1) fail('graphify_publish_state_conflict');

      await client.query('COMMIT');
      // Reclaim is deferred past this try/catch: its `catch` performs ROLLBACK +
      // canonical restore, which are only correct before COMMIT.
      prune = {
        bundlesDir: join(graphifyDir, 'bundles'),
        keepFingerprint: preparedFingerprint,
        keepDigests: new Set(lastPublishedDigest ? [preparedDigest, lastPublishedDigest] : [preparedDigest]),
      };
      return {
        ok: true,
        status: 'published',
        workUnits: candidate.eventCount,
        cursorLastEventId: candidate.lastEventId === '0' ? cursor : candidate.lastEventId,
        digest: preparedDigest,
      };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      restore?.();
      throw error;
    }
  }, databaseUrl, opts.client);

  if (tx.ok) {
    if (prune) {
      pruneStaleBundles({
        bundlesDir: prune.bundlesDir,
        keepFingerprint: prune.keepFingerprint,
        keepDigests: prune.keepDigests,
        nowMs: now().getTime(),
      });
    }
    return tx.value;
  }
  return {
    ok: false,
    error: STABLE_PUBLISH_ERRORS.has(tx.error) ? tx.error : 'graphify_publish_failed',
  };
}
