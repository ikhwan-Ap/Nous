/**
 * Graphify lifecycle-annotation persistence (slice G1).
 *
 * Worker-only persistence seam for the G0 annotation contract
 * (`./graph-annotations.ts`). Every external fact is INJECTED: the pg-like
 * client, the worker-computed digest, the node-id set for that digest, the
 * authority resolution, and the reconcile continuation cursor. This module
 * reads NO environment/config and never applies the migration DDL — the
 * tables are created forward-only by
 * `architecture/db/migrations/2026-08-16_graph_lifecycle_annotations.sql`.
 *
 * Ratified semantics (binding):
 *  - `upsertAnnotations` validates each input with the G0 validator FIRST;
 *    invalid items are skipped before any SQL. Valid items are written in a
 *    SINGLE transaction with ON CONFLICT on the ratified unique key guarded
 *    by `IS DISTINCT FROM` + `RETURNING id`, so a duplicate identical write
 *    updates nothing and counts zero new effects. A mid-batch DB failure
 *    rolls back (atomic) and returns a bounded stable error code.
 *  - `reconcileToNewDigest` runs in ONE transaction under advisory lock
 *    `nous:graphify-reconcile:v1`: ACTIVE annotations on the old digest are
 *    copied onto the new digest when their node still exists AND their
 *    authority is still active; otherwise the old-digest row is marked
 *    `stale_requires_revalidation` ON THE OLD-DIGEST ROW. Old-digest rows
 *    are never deleted. Replay is inert (zero new effects, updated_at
 *    unchanged) because copy/stale effects are counted from `RETURNING id`.
 *  - No auto-revival: the copy source is restricted to ACTIVE rows at BOTH
 *    the SQL level (`status = 'active'` in the WHERE clause) and in code
 *    (a defensive guard skips any non-active row a hostile/lenient client
 *    leaks past the filter). A node re-appearing in a later digest is never
 *    revived from a stale row; fresh authority evidence is required, and
 *    that write arrives through `upsertAnnotations`.
 *  - An unreadable graph (missing/empty node set) REFUSES with
 *    `graph_unreadable` and performs zero writes: nodes are never invented
 *    and nothing is advanced or staled.
 *  - Bounded but CONTINUABLE: the active-source SELECT uses keyset pagination
 *    (`id > $cursor ORDER BY id ASC LIMIT $limit+1`). A fresh call uses
 *    cursor 0; the result carries `nextCursor: string|null` and `truncated`
 *    derived from the lookahead row. Replay of page 1 never claims
 *    reconciliation complete (it still returns a cursor).
 *  - Fresh-authority enforcement: an injected `resolveAuthority(ref, kind)`
 *    callback gates the copy. An annotation whose authority was superseded
 *    since the old graph is staled on its old-digest row, never copied.
 *
 * Changed-reference detection is node-id absence ONLY (no property diffing).
 */

import {
  validateAnnotationWrite,
  type AnnotationAuthorityResolution,
  type AnnotationWriteInput,
} from './graph-annotations.js';
import {
  reconcileCore,
  validateReconcileInput,
  type ResolveAuthority,
} from './graph-annotation-reconcile-core.js';

/** Advisory lock serializing per-project reconcile (mirrors the worker locks). */
export { RECONCILE_ADVISORY_LOCK, RECONCILE_BATCH_LIMIT } from './graph-annotation-reconcile-core.js';
/** Per-item rejection reasons are reported for at most this many items. */
export const MAX_REPORTED_REJECTIONS = 10;

/** Bounded stable error code surfaced for any DB failure (no driver text leaks). */
export const STORE_FAILED = 'graph_annotation_store_failed';

export type AnnotationQueryClient = {
  query(sql: string, params?: unknown[]): Promise<{ rows: any[] }>;
};

/** One validated-or-rejected upsert request with its injected external facts. */
export type AnnotationUpsertItem = {
  input: AnnotationWriteInput;
  /** Worker-computed digest of graph.json bytes (never caller-supplied). */
  computedDigest: string;
  /** Node-id set for that digest; node-id absence is the ratified change signal. */
  nodeIds: ReadonlySet<string>;
  /** Authority resolution result; inactive/unresolvable refs are rejected. */
  authority: AnnotationAuthorityResolution | null;
};

export type AnnotationUpsertRejection = {
  /** Index of the rejected item in the caller's array. */
  index: number;
  /** Bounded G0 rejection codes — never metadata bodies or secrets. */
  codes: string[];
};

export type AnnotationUpsertResult = {
  ok: true;
  /** Genuinely changed/inserted rows (counted from RETURNING id), not attempts. */
  upserted: number;
  skippedInvalid: number;
  /** Bounded to MAX_REPORTED_REJECTIONS entries. */
  rejections: AnnotationUpsertRejection[];
  rejectionsTruncated: boolean;
};

export type AnnotationStoreFailure = { ok: false; error: string };

/** Resolves an authority reference read from an old-digest annotation row.
 * May return synchronously or a Promise (the production resolver will likely
 * hit the DB, so async is supported). REQUIRED on every reconcile call. */
export type { ResolveAuthority };

export type ReconcileToNewDigestInput = {
  projectId: string;
  oldDigest: string;
  newDigest: string;
  /** Node-id set read from the NEW graph.json; empty/missing = unreadable graph. */
  newNodeIds: ReadonlySet<string> | readonly string[] | null;
  /**
   * Keyset continuation cursor (BIGSERIAL represented as a string). A fresh
   * call omits it (cursor 0); page N+1 passes the `nextCursor` from page N.
   */
  afterId?: string;
  /**
   * Fresh-authority gate. REQUIRED: no production caller exists yet, so there
   * is no fail-open default. For every selected active old-digest row, the
   * resolver must return resolvable && state==='active' before the annotation
   * is copied onto the new digest; unresolvable/inactive → staled on the old
   * row, never copied. A resolver that throws rolls back the page and returns
   * `{ok:false,error:'graph_annotation_store_failed'}`. May be sync or async.
   */
  resolveAuthority: ResolveAuthority;
};

export type ReconcileToNewDigestResult = {
  ok: true;
  /** Active old-digest annotations copied onto the new digest (RETURNING id count). */
  copied: number;
  /** Active old-digest annotations marked stale ON the old row (RETURNING id count). */
  staled: number;
  /** Active old-digest rows examined in this bounded page (excludes the lookahead row). */
  examined: number;
  /** True when the lookahead row was present (more rows remain). */
  truncated: boolean;
  /** Continuation cursor (id of the last processed row); null when complete. */
  nextCursor: string | null;
};

// ON CONFLICT update is guarded by IS DISTINCT FROM so an identical write
// updates nothing and RETURNING yields no row — replay is inert and counts
// are honest effects, not attempts.
const UPSERT_SQL = `INSERT INTO graph_lifecycle_annotations (
  project_id, graph_digest, node_id, tag_type, authority_ref,
  authority_kind, metadata, status, created_at, updated_at
) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,NOW(),NOW())
ON CONFLICT (project_id, graph_digest, node_id, tag_type, authority_ref) DO UPDATE SET
  authority_kind = EXCLUDED.authority_kind,
  metadata = EXCLUDED.metadata,
  status = EXCLUDED.status,
  updated_at = NOW()
WHERE (graph_lifecycle_annotations.authority_kind,
       graph_lifecycle_annotations.metadata,
       graph_lifecycle_annotations.status)
      IS DISTINCT FROM (EXCLUDED.authority_kind, EXCLUDED.metadata, EXCLUDED.status)
RETURNING id`;

/**
 * Validate-then-write a batch of annotation inputs. Validation runs FIRST for
 * the whole batch via the G0 validator; invalid items produce bounded
 * rejection entries and are never sent to the client. Valid items are written
 * in a SINGLE transaction (BEGIN → inserts → COMMIT); a mid-batch DB failure
 * ROLLBACKs (atomic, no partial batch) and returns `{ok:false,error:STORE_FAILED}`.
 * Effects are counted from `RETURNING id`, so an identical replay updates
 * nothing and reports `upserted=0`.
 */
export async function upsertAnnotations(
  client: AnnotationQueryClient,
  items: readonly AnnotationUpsertItem[],
): Promise<AnnotationUpsertResult | AnnotationStoreFailure> {
  const valid: AnnotationUpsertItem[] = [];
  const rejections: AnnotationUpsertRejection[] = [];
  let skippedInvalid = 0;
  let truncated = false;

  for (let index = 0; index < items.length; index += 1) {
    const entry = items[index];
    const verdict = validateAnnotationWrite({
      input: entry.input,
      computedDigest: entry.computedDigest,
      nodeIds: entry.nodeIds,
      authority: entry.authority,
    });
    if (verdict.ok) {
      valid.push(entry);
      continue;
    }
    skippedInvalid += 1;
    if (rejections.length < MAX_REPORTED_REJECTIONS) {
      rejections.push({ index, codes: verdict.errors.map((error) => error.code) });
    } else {
      truncated = true;
    }
  }

  if (valid.length === 0) {
    return { ok: true, upserted: 0, skippedInvalid, rejections, rejectionsTruncated: truncated };
  }

  try {
    await client.query('BEGIN');
    let upserted = 0;
    for (const entry of valid) {
      const input = entry.input;
      const inserted = await client.query(UPSERT_SQL, [
        input.projectId,
        input.graphDigest,
        input.nodeId,
        input.tagType,
        input.authorityRef,
        input.authorityKind,
        JSON.stringify(input.metadata),
        input.status,
      ]);
      upserted += (inserted.rows ?? []).length;
    }
    await client.query('COMMIT');
    return { ok: true, upserted, skippedInvalid, rejections, rejectionsTruncated: truncated };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    return { ok: false, error: STORE_FAILED };
  }
}

/**
 * Reconcile ACTIVE annotations from an old graph digest onto a new one, in
 * ONE transaction under the reconcile advisory lock:
 *  (a) node still present + authority active → copied onto the new digest;
 *  (b) node absent OR authority superseded   → old-digest row marked stale;
 *  (c) old-digest rows are never deleted (auditable);
 *  (d) replay is inert — copy/stale counted from RETURNING id, zero new effects;
 *  (e) stale rows are never copied forward (no auto-revival);
 *  (f) missing/empty node set = unreadable graph → refuse, zero writes;
 *  (g) bounded but continuable via keyset `afterId` → `nextCursor`.
 * A mid-reconcile DB failure ROLLBACKs and returns `{ok:false,error:STORE_FAILED}`.
 *
 * This is the accepted STANDALONE wrapper. It owns BEGIN/COMMIT and delegates
 * the caller-owned-transaction WORK to `reconcileCore` (which acquires the
 * advisory lock and never issues a transaction boundary itself). Any core
 * failure — lock acquisition failure, DB error, or resolver throw — throws
 * `ReconcileCoreError(mustRollback)`, which this wrapper catches and maps to
 * the bounded `{ok:false,error:STORE_FAILED}` after ROLLBACK, preserving the
 * accepted output exactly.
 */
export async function reconcileToNewDigest(
  client: AnnotationQueryClient,
  input: ReconcileToNewDigestInput,
): Promise<ReconcileToNewDigestResult | AnnotationStoreFailure> {
  const validation = validateReconcileInput(input);
  if (!validation.ok) return { ok: false, error: validation.error };

  try {
    await client.query('BEGIN');
    const page = await reconcileCore(client, input);
    await client.query('COMMIT');
    return { ok: true, ...page };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    return { ok: false, error: STORE_FAILED };
  }
}
