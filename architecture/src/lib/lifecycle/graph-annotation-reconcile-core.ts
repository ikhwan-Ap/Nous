/**
 * Graphify reconcile core — caller-owned transaction seam (slice G3 enabler).
 *
 * This module contains the reconcile WORK for `graph-annotation-store.ts` and
 * is deliberately TRANSACTION-BOUNDARY-FREE:
 *
 *   - It injects ONE transaction-bound `pg` client (or pg-like test client)
 *     and issues ONLY lock/work statements — it MUST NOT issue BEGIN, COMMIT,
 *     or ROLLBACK. The caller (standalone wrapper or G3's build-state
 *     transaction) owns the transaction boundary and the rollback decision.
 *   - It first probes that the injected client is inside an open transaction
 *     with a core-owned `SAVEPOINT` + immediate `RELEASE SAVEPOINT` (real pg
 *     ERRORS with SQLSTATE 25P01 outside a transaction block). The probe is
 *     never a transaction boundary. Then it acquires the advisory transaction
 *     lock itself: `SET LOCAL lock_timeout` then
 *     `pg_advisory_xact_lock(hashtext('nous:graphify-reconcile:v1'))`, and it
 *     VERIFIES the lock query returned exactly one row (real pg always does;
 *     a zero-row response is an unverified lock). Either condition throws
 *     `ReconcileCoreError` with `mustRollback: true`. `SET LOCAL lock_timeout`
 *     is transaction-scoped and lasts until the caller COMMITs or ROLLBACKs.
 *   - Every core failure THROWS a stable `ReconcileCoreError` (never returns
 *     a success-shaped `{ok:true,...}` value and never a `{ok:false,error}`
 *     value the caller could mistake for a committable page). `mustRollback`
 *     is always `true` for core-thrown errors, so a G3 caller cannot commit
 *     partial state.
 *   - The standalone wrapper in `graph-annotation-store.ts` keeps its own
 *     `BEGIN → core → COMMIT` boundary and maps any thrown core error to the
 *     existing bounded `{ok:false,error:'graph_annotation_store_failed'}`
 *     after issuing `ROLLBACK`, preserving its accepted output exactly.
 *
 * All accepted G1 semantics are preserved: lock-before-read, keyset
 * pagination (`id > $cursor ORDER BY id ASC LIMIT $limit+1`), sync/async
 * authority resolver, stale-destination no-revival (copy is always
 * `ON CONFLICT DO NOTHING`), affected-row counters derived from
 * `RETURNING id`, validation fail-close, and unreadable-graph refusal.
 */

import {
  GRAPH_DIGEST_RE,
  GRAPH_ID_RE,
  type AnnotationAuthorityResolution,
} from './graph-annotations.js';

/** Advisory lock serializing per-project reconcile (mirrors the worker locks). */
export const RECONCILE_ADVISORY_LOCK = 'nous:graphify-reconcile:v1';
/** Bounded number of active old-digest rows processed per reconcile page. */
export const RECONCILE_BATCH_LIMIT = 500;

/** Stable core error code. The wrapper maps this to the bounded public code. */
export const RECONCILE_CORE_MUST_ROLLBACK = 'graph_reconcile_core_must_rollback';

export type AnnotationQueryClient = {
  query(sql: string, params?: unknown[]): Promise<{ rows: any[] }>;
};

/** Resolves an authority reference read from an old-digest annotation row.
 * May return synchronously or a Promise. REQUIRED on every reconcile call. */
export type ResolveAuthority = (
  authorityRef: string,
  authorityKind: string,
) => AnnotationAuthorityResolution | Promise<AnnotationAuthorityResolution>;

export type ReconcileCoreInput = {
  projectId: string;
  oldDigest: string;
  newDigest: string;
  /** Node-id set read from the NEW graph.json; empty/missing = unreadable graph. */
  newNodeIds: ReadonlySet<string> | readonly string[] | null;
  /** Keyset continuation cursor (BIGSERIAL as string); omitted = fresh (0). */
  afterId?: string;
  /**
   * Fresh-authority gate. REQUIRED: no fail-open default. For every selected
   * active old-digest row, the resolver must return resolvable &&
   * state==='active' before the annotation is copied onto the new digest;
   * unresolvable/inactive → staled on the old row, never copied.
   */
  resolveAuthority: ResolveAuthority;
};

export type ReconcileCoreResult = {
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

/**
 * Thrown by the core for every failure AFTER the caller has opened a
 * transaction. `mustRollback` is always true: a caller that catches this
 * error has an open transaction whose work is invalid and MUST be rolled
 * back. There is deliberately no success-shaped error return from the core —
 * a result returned by `reconcileCore` is always a committable page.
 */
export class ReconcileCoreError extends Error {
  readonly code: string;
  readonly mustRollback: boolean;

  constructor(code: string) {
    super(code);
    this.name = 'ReconcileCoreError';
    this.code = code;
    this.mustRollback = true;
  }
}

export type ReconcileInputValidation =
  | { ok: true; input: ReconcileCoreInput; afterId: string; newNodeIds: ReadonlySet<string> }
  | { ok: false; error: string };

const CURSOR_RE = /^\d+$/;

// Reconcile-specific copy: NEVER modifies an existing destination row. An
// existing destination on the new digest — whether stale or already active —
// is left untouched (DO NOTHING); only a brand-new destination is created,
// as active. This prevents a reconcile from reactivating a
// stale_requires_revalidation destination row, which fresh authority
// evidence must come through upsertAnnotations to clear.
const COPY_ON_CONFLICT_DO_NOTHING_SQL = `INSERT INTO graph_lifecycle_annotations (
  project_id, graph_digest, node_id, tag_type, authority_ref,
  authority_kind, metadata, status, created_at, updated_at
) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,NOW(),NOW())
ON CONFLICT (project_id, graph_digest, node_id, tag_type, authority_ref) DO NOTHING
RETURNING id`;

// RETURNING id yields a row only when a row actually transitioned active → stale.
const STALE_SQL = `UPDATE graph_lifecycle_annotations
SET status = 'stale_requires_revalidation', updated_at = NOW()
WHERE project_id = $1 AND graph_digest = $2 AND node_id = $3 AND tag_type = $4 AND authority_ref = $5
  AND status = 'active'
RETURNING id`;

// Keyset pagination over ACTIVE rows: id > cursor, ORDER BY id, fetch limit+1
// so a lookahead row drives the truncated flag without being processed.
const SELECT_ACTIVE_SQL = `SELECT id, node_id, tag_type, authority_ref, authority_kind, metadata::text AS metadata, status
FROM graph_lifecycle_annotations
WHERE project_id = $1 AND graph_digest = $2 AND status = 'active' AND id > $3
ORDER BY id ASC
LIMIT $4`;

function metadataText(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value ?? {});
}

/**
 * Pure input validation shared by the wrapper and the core. Bounded stable
 * error codes only, and zero SQL is issued for any refusal. The unreadable
 * graph (missing/empty node set) and the missing resolver both fail closed
 * BEFORE any client call — nodes are never invented and nothing is advanced.
 */
export function validateReconcileInput(input: Partial<ReconcileCoreInput> | null | undefined): ReconcileInputValidation {
  const candidate = input as Partial<ReconcileCoreInput> | null | undefined;
  if (!candidate?.projectId || !GRAPH_ID_RE.test(candidate.projectId)) {
    return { ok: false, error: 'invalid_project_id' };
  }
  if (!candidate.oldDigest || !GRAPH_DIGEST_RE.test(candidate.oldDigest)) {
    return { ok: false, error: 'invalid_old_digest' };
  }
  if (!candidate.newDigest || !GRAPH_DIGEST_RE.test(candidate.newDigest)) {
    return { ok: false, error: 'invalid_new_digest' };
  }
  const afterId = candidate.afterId ?? '0';
  if (!CURSOR_RE.test(afterId)) return { ok: false, error: 'invalid_cursor' };

  const newNodeIds =
    candidate.newNodeIds instanceof Set ? candidate.newNodeIds
      : Array.isArray(candidate.newNodeIds) ? new Set(candidate.newNodeIds)
        : null;
  // Unreadable graph.json: refuse before any client call — never invent
  // nodes, never stale anything, never advance any state.
  if (!newNodeIds || newNodeIds.size === 0) return { ok: false, error: 'graph_unreadable' };

  // Runtime guard for JS callers (TypeScript omission is a compile error, but
  // this module may be called from untyped JS): the resolver is REQUIRED —
  // there is no fail-open default. Refuse before BEGIN/SQL.
  if (typeof candidate.resolveAuthority !== 'function') {
    return { ok: false, error: 'authority_resolver_required' };
  }

  return {
    ok: true,
    input: candidate as ReconcileCoreInput,
    afterId,
    newNodeIds,
  };
}

/**
 * Caller-owned-transaction reconcile core.
 *
 * The caller MUST have opened a transaction on `client` and MUST commit it
 * only after this resolves, or roll it back when this throws. This function
 * issues the advisory transaction lock first and verifies it, then performs
 * the bounded page of copy/stale work. It never opens or closes a
 * transaction, and it never returns a partial-page success on failure —
 * failure is always `ReconcileCoreError` with `mustRollback: true`.
 *
 * Semantics (accepted G1, unchanged):
 *  (a) node still present + authority active → copied onto the new digest;
 *  (b) node absent OR authority superseded   → old-digest row marked stale;
 *  (c) old-digest rows are never deleted (auditable);
 *  (d) replay is inert — copy/stale counted from RETURNING id, zero new effects;
 *  (e) stale rows are never copied forward (no auto-revival);
 *  (f) missing/empty node set = unreadable graph → refuse before SQL;
 *  (g) bounded but continuable via keyset `afterId` → `nextCursor`.
 */
export async function reconcileCore(
  client: AnnotationQueryClient,
  input: ReconcileCoreInput,
): Promise<ReconcileCoreResult> {
  // Fail-close before any SQL: a returned value is a committable page.
  const validation = validateReconcileInput(input);
  if (!validation.ok) {
    throw new ReconcileCoreError(RECONCILE_CORE_MUST_ROLLBACK);
  }
  const { afterId, newNodeIds } = validation;
  const projectId = input.projectId;
  const oldDigest = input.oldDigest;
  const newDigest = input.newDigest;
  const resolveAuthority = input.resolveAuthority;

  try {
    // Transaction-presence probe (I-2): real pg ERRORS on SAVEPOINT outside a
    // transaction block (SQLSTATE 25P01). Both statements are core-owned and
    // stay inside the caller's transaction — never a BEGIN/COMMIT/ROLLBACK.
    // Failures map to ReconcileCoreError(mustRollback) before any lock/read/
    // write, so a bare-client call cannot degrade to autocommit partial pages.
    const probeName = 'nous_reconcile_core_tx';
    await client.query(`SAVEPOINT ${probeName}`);
    await client.query(`RELEASE SAVEPOINT ${probeName}`);

    // SET LOCAL is transaction-scoped and lasts until the caller COMMITs or
    // ROLLBACKs (any later lock acquisition in the same transaction inherits
    // this 5s timeout). G3 should take its own locks before calling the core
    // if a different timeout is required.
    await client.query("SET LOCAL lock_timeout = '5s'");
    // The core acquires the advisory transaction lock itself on the injected
    // transaction-bound client. A lock-query failure (driver error or
    // lock_timeout) throws and is wrapped as ReconcileCoreError(mustRollback)
    // BELOW before any SELECT/work is issued — there is no code path that
    // skips this lock. Real pg always returns exactly one row; a zero-row
    // response is an unverified lock and is refused (I-1).
    const lockResult = await client.query(
      `SELECT pg_advisory_xact_lock(hashtext('${RECONCILE_ADVISORY_LOCK}'))`,
    );
    if ((lockResult.rows ?? []).length !== 1) {
      throw new ReconcileCoreError(RECONCILE_CORE_MUST_ROLLBACK);
    }

    const selected = await client.query(SELECT_ACTIVE_SQL, [
      projectId,
      oldDigest,
      afterId,
      RECONCILE_BATCH_LIMIT + 1,
    ]);
    const fetched: any[] = selected.rows ?? [];
    const truncated = fetched.length > RECONCILE_BATCH_LIMIT;
    const page = truncated ? fetched.slice(0, RECONCILE_BATCH_LIMIT) : fetched;

    let copied = 0;
    let staled = 0;

    for (const row of page) {
      // No-auto-revival (in-code layer): even if a lenient client leaks
      // non-active rows past the WHERE clause, only ACTIVE rows are copied.
      if (String(row.status) !== 'active') continue;

      const nodeId = String(row.node_id);
      const authorityRef = String(row.authority_ref);
      const authorityKind = String(row.authority_kind);
      // Await supports sync and async resolvers; a throw is caught below and
      // surfaces as ReconcileCoreError(mustRollback) — no partial page.
      const authority = await resolveAuthority(authorityRef, authorityKind);

      if (newNodeIds.has(nodeId) && authority.resolvable && authority.state === 'active') {
        const insertResult = await client.query(COPY_ON_CONFLICT_DO_NOTHING_SQL, [
          projectId,
          newDigest,
          nodeId,
          String(row.tag_type),
          authorityRef,
          authorityKind,
          metadataText(row.metadata),
          'active',
        ]);
        copied += (insertResult.rows ?? []).length;
      } else {
        const staleResult = await client.query(STALE_SQL, [
          projectId,
          oldDigest,
          nodeId,
          String(row.tag_type),
          authorityRef,
        ]);
        staled += (staleResult.rows ?? []).length;
      }
    }

    const nextCursor = truncated ? String(page[page.length - 1].id) : null;
    return {
      copied,
      staled,
      examined: page.length,
      truncated,
      nextCursor,
    };
  } catch (error) {
    if (error instanceof ReconcileCoreError) throw error;
    throw new ReconcileCoreError(RECONCILE_CORE_MUST_ROLLBACK);
  }
}
