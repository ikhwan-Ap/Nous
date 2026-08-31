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
  GRAPHIFY_SOURCE_EVENT_TYPES,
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
  'graphify_rebuild_binding_mismatch',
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
 * Digest the canonical publication as it currently exists on disk, or `null`
 * when there is nothing this worker would recognise as one.
 *
 * `null` deliberately covers absent, unreadable, oversized, symlinked, and
 * non-file paths alike, because every one of them means the same thing to the
 * caller: the bytes `last_published_digest` claims are not verifiably there.
 * The shape checks run BEFORE the read so a directory or a link at the
 * canonical path is never digested as if it were a graph, and an oversized blob
 * is never pulled into memory to prove it is wrong — the same discipline the
 * bundle prune applies.
 */
function readCanonicalDigest(canonicalPath: string): string | null {
  try {
    const stat = lstatSync(canonicalPath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_GRAPH_BYTES) return null;
    return createHash('sha256').update(readFileSync(canonicalPath)).digest('hex');
  } catch {
    return null;
  }
}

/**
 * Same-directory staged replace with bounded rollback compensation.
 *
 * The crash window between `renameSync` and the DB COMMIT remains real —
 * filesystem and PostgreSQL cannot be made perfectly atomic across a process
 * crash — so a crash there can still leave canonical bytes ahead of
 * `last_published_digest`. What changed is that the divergence is no longer
 * permanent or silent: `publishPreparedGraphify` verifies the canonical bytes
 * against the committed digest before trusting the row, so the next run detects
 * the gap and republishes the proven bundle bytes idempotently. Authority stays
 * with the immutable bundle and the DB row; a partial or foreign file is
 * replaced rather than served.
 *
 * ponytail: detection is per publication run, so a divergence is repaired when
 * the lane next runs for that project rather than the instant it appears, and a
 * reader between those points still sees whatever is on disk. Upgrade path if
 * that window must close too: a DB-backed publication pointer so a canonical
 * read resolves through the committed digest, or a transactional filesystem
 * journal.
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
 * Grace before an unreferenced bundle may be reclaimed. Liveness is decided by
 * the committed receipts read in `collectLiveBundleRefs`, so the grace now covers
 * only the narrow window in which a bundle exists on disk but its receipt is not
 * yet committed (or was committed after this run's sweep). It is a second line of
 * defence, not the reference.
 *
 * ponytail: the sweep + grace pair does not make the prune provably race-free.
 * Ceiling — a prepare that reuses an existing aged bundle and stalls past the
 * window before committing its receipt can still be reclaimed. `writePreparedBundle`
 * refreshes mtime on reuse to shrink that window, but it is defence-in-depth, not
 * the correctness condition. Upgrade path: a durable bundle reference table
 * written in the same transaction as the receipt, so reachability is read rather
 * than inferred from timestamps at all.
 */
export const GRAPHIFY_PRUNE_GRACE_MS = 60 * 60 * 1000;

/**
 * Bounded live receipts read per prune. `graphify_build_state` is keyed by
 * lifecycle project while `bundles/` is keyed by slug, so several projects share
 * one directory and every live receipt in the table is a potential reference.
 * More rows than this and the prune fails closed rather than guessing.
 */
export const GRAPHIFY_PRUNE_MAX_LIVE_REFS = 500;

type PruneScope = {
  bundlesDir: string;
  keepFingerprints: ReadonlySet<string>;
  keepDigests: ReadonlySet<string>;
};

/**
 * Read every currently live bundle reference across all projects: each row's
 * unconsumed prepared receipt plus its published digest. Returns `null` —
 * meaning "prune nothing" — on any query failure or once the bounded row cap is
 * exceeded, so uncertainty never authorises a delete. Runs after COMMIT on the
 * same connection but outside the transaction, so it can never roll back or
 * alter the publication that already succeeded.
 */
async function collectLiveBundleRefs(
  client: QueryClient,
): Promise<{ fingerprints: Set<string>; digests: Set<string> } | null> {
  let rows: Record<string, unknown>[];
  try {
    const live = await client.query(
      `SELECT prepared_fingerprint, prepared_digest, last_published_digest
         FROM graphify_build_state
        WHERE prepared_fingerprint IS NOT NULL
           OR prepared_digest IS NOT NULL
           OR last_published_digest IS NOT NULL
        LIMIT $1`,
      [GRAPHIFY_PRUNE_MAX_LIVE_REFS + 1],
    );
    rows = live.rows ?? [];
  } catch {
    return null;
  }
  if (rows.length > GRAPHIFY_PRUNE_MAX_LIVE_REFS) return null;
  const fingerprints = new Set<string>();
  const digests = new Set<string>();
  for (const row of rows) {
    for (const [key, sink] of [
      ['prepared_fingerprint', fingerprints],
      ['prepared_digest', digests],
      ['last_published_digest', digests],
    ] as const) {
      const value = row[key];
      if (value === null || value === undefined) continue;
      if (typeof value !== 'string' || !SHA256_RE.test(value.trim())) return null;
      sink.add(value.trim());
    }
  }
  return { fingerprints, digests };
}

/**
 * Reclaim stale worker-owned bundle directories after a committed publication.
 *
 * References come from `collectLiveBundleRefs`: every live receipt across the
 * whole table, because build state is keyed by lifecycle project while `bundles/`
 * is keyed by slug. A bundle's identity is additionally READ from its own bytes —
 * a prepared digest is by definition the sha256 of a bundle's `graph.json` — so a
 * bundle stays protected by digest even after its own fingerprint was nulled.
 * A directory is removed only when it is provably none of the referenced bundles
 * and provably worker-owned:
 *   - `bundles/` is derived from nousRoot + normalized slug, never a caller path;
 *   - `lstat` says both entries are real, non-symlink dir/file (Dirent flags are
 *     not trusted: before libuv 1.49 a Windows junction reports isDirectory());
 *   - its name is a 64-char lowercase hex fingerprint this worker would write;
 *   - it contains exactly `graph.json` and nothing else;
 *   - neither its name nor its content digest is referenced by ANY live receipt;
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
    if (!SHA256_RE.test(entry.name) || args.keepFingerprints.has(entry.name)) continue;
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
                last_published_digest, in_flight, cursor_last_event_id, last_error,
                watermark_event_id::text AS watermark_event_id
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

      // Exactly the range and law G2 claimed on — same types, same order, same
      // coalescer, same bound slug, and now the same settled upper bound. Any
      // divergence here would re-derive a different fingerprint and refuse every
      // receipt as stale.
      //
      // The watermark is READ, never observed here. G2 owns observation: it is
      // the lane that decides which range a receipt describes, and a second
      // observer could move the bound between prepare and publish, splitting the
      // two lanes onto different pages. This upper bound is what stops the
      // cursor advancing past an id that was allocated but not yet committed —
      // a file change lost that way never reaches any future graph.
      const watermark = row?.watermark_event_id ? String(row.watermark_event_id) : '0';
      const selected = await client.query(
        `SELECT e.* FROM nous_events e
          WHERE e.project_id = $1
            AND e.event_type = ANY($2)
            AND e.id > $3::bigint
            AND e.id <= $5::bigint
          ORDER BY e.id ASC
          LIMIT $4`,
        [lifecycleProjectId, GRAPHIFY_SOURCE_EVENT_TYPES, cursor, limit + 1, watermark],
      );
      const rows = selected.rows ?? [];
      if (rows.length > limit) fail('graphify_publish_backlog_exceeds_limit');
      const candidate = coalesceFileChangeEvents(
        lifecycleProjectId,
        rows.map(normalizeStoredNousEvent),
        slug,
      );
      // A shape-valid ask bound to another project refuses publication before
      // any canonical write or cursor advance, mirroring G2. Publishing here
      // would advance the cursor past the mismatched request and consume it
      // silently — the exact loss G2's fail-closed check prevents. Checked
      // before the stale-receipt comparison because a mismatch is a stronger,
      // more specific fact than a fingerprint disagreement.
      if (candidate.refusedBindingRequests > 0) {
        fail('graphify_rebuild_binding_mismatch');
      }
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

      const canonicalPath = join(graphifyDir, 'graph.json');

      if (lastPublishedDigest === preparedDigest) {
        // `last_published_digest` is a CLAIM about canonical, not evidence that
        // the bytes are still there. Verify it rather than assume it: a crash
        // between the rename and this transaction's COMMIT, a truncated write,
        // or an external removal all leave the row ahead of the filesystem.
        //
        // Trusting the row on this branch is precisely what made such a
        // divergence permanent. The receipt is consumed and the cursor
        // advances, and because every later prepare of unchanged source derives
        // this same digest, control returns here forever — no run would ever
        // rewrite the missing bytes. Detection has to happen on the branch that
        // would otherwise skip the write.
        const diverged = readCanonicalDigest(canonicalPath) !== preparedDigest;
        if (diverged) {
          // Repaired from the bundle, whose digest was proven against
          // `preparedDigest` above — never from whatever is on disk, which is
          // the thing under suspicion. Identical bytes for an identical digest
          // makes the repair idempotent: repeated runs converge instead of
          // producing a new publication each time.
          const repaired = replaceCanonical({ canonicalPath, bytes: bytes! });
          if (!repaired.ok) {
            // Fail closed. Consuming the receipt here would advance the cursor
            // past the only work that repairs the divergence.
            repaired.restore();
            fail('graphify_canonical_replace_failed');
          }
          // Deliberately NOT registered for compensation, unlike the publish
          // path below. There the run writes NEW bytes while the row still
          // names the OLD digest, so a rollback must put the old bytes back or
          // the file would outrun the committed claim. Here the bytes written
          // ARE the digest the row already claims: the write can only make that
          // existing claim true, and a rollback does not withdraw it. Restoring
          // would put the corrupt bytes back and re-open the divergence this
          // run just closed.
        }
        // No reconcile in either case: the old and new digests are equal, so
        // the node set is unchanged and there is no annotation lineage to carry.
        //
        // The graph bytes need no further work, but this prepared receipt still
        // owns the pending event range and must be consumed or G2 will
        // durable-noop it.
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
        // No `restore` to drop here: this branch registers no compensation, by
        // the argument above.
        return {
          ok: true,
          // Truthful by construction. `already_published` asserts the bytes
          // were ALREADY canonical, which is false when this run had to write
          // them; a repair is a publication and is reported as one.
          status: diverged ? 'published' : 'already_published',
          workUnits: 0,
          cursorLastEventId: nextCursor,
          digest: preparedDigest,
        };
      }

      const replaced = replaceCanonical({ canonicalPath, bytes: bytes! });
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
      // Past COMMIT nothing may compensate: drop the canonical restore so the
      // catch below can never revert published bytes.
      restore = null;
      const published: GraphifyPublishResult = {
        ok: true,
        status: 'published',
        workUnits: candidate.eventCount,
        cursorLastEventId: candidate.lastEventId === '0' ? cursor : candidate.lastEventId,
        digest: preparedDigest,
      };
      // Reclaim runs here — after COMMIT, still on this connection so live
      // references are readable — but is fully contained: any failure leaves
      // the committed publication and its result untouched.
      try {
        const live = await collectLiveBundleRefs(client);
        if (live) {
          // This row's own references: the UPDATE above nulled the receipt, so
          // the sweep can no longer see them.
          live.fingerprints.add(preparedFingerprint);
          live.digests.add(preparedDigest);
          if (lastPublishedDigest) live.digests.add(lastPublishedDigest);
          pruneStaleBundles({
            bundlesDir: join(graphifyDir, 'bundles'),
            keepFingerprints: live.fingerprints,
            keepDigests: live.digests,
            nowMs: now().getTime(),
          });
        }
      } catch {
        /* reclamation is never authority; the publication already committed */
      }
      return published;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      restore?.();
      throw error;
    }
  }, databaseUrl, opts.client);

  if (tx.ok) return tx.value;
  return {
    ok: false,
    error: STABLE_PUBLISH_ERRORS.has(tx.error) ? tx.error : 'graphify_publish_failed',
  };
}
