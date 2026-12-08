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
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { normalizeStoredNousEvent, withNousEventClient } from '../events/store.js';
import { isKnownProject, projectProfile } from '../core/domain.js';
import { normalizeProjectSlug } from '../persistence/project-ensure.js';
import {
  loadIgnoreBytes,
  loadIgnoreRules,
  snapshotSource,
} from './graphify-ignore.js';
import {
  WATERMARK_CURSOR_SELECT_SQL,
  WATERMARK_PROBE_SELECT_SQL,
  planWatermarkConsumption,
  watermarkDrained,
} from './ledger-watermark.js';
import {
  GRAPHIFY_FILE_CHANGED_EVENT_TYPE,
  GRAPHIFY_SOURCE_EVENT_TYPES,
  coalesceFileChangeEvents,
  computePrepareFingerprint,
  frameLabeledField,
  registeredSourceRootForSlug,
  resolveBoundedHead,
  writePreparedBundle,
  type GraphifyCoalescedCandidate,
} from './graphify-fingerprint.js';

export {
  GRAPHIFY_FILE_CHANGED_EVENT_TYPE,
  GRAPHIFY_SOURCE_EVENT_TYPES,
  coalesceFileChangeEvents,
  computePrepareFingerprint,
  frameLabeledField,
  registeredSourceRootForSlug,
  resolveBoundedHead,
  writePreparedBundle,
  type GraphifyCoalescedCandidate,
} from './graphify-fingerprint.js';

export const GRAPHIFY_BUILD_LOCK_PREFIX = 'nous:graphify-build:v1:' as const;
export const GRAPHIFY_PREPARE_CONTRACT_VERSION = 'graphify-prepare/v1' as const;
export const GRAPHIFY_MAX_ATTEMPTS = 3;
export const GRAPHIFY_STALE_IN_FLIGHT_MS = 5 * 60 * 1000;
export const GRAPHIFY_VERSION_PIN = '0.29.1';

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
// Worker-thread prepare
// ---------------------------------------------------------------------------

function workerEntryPath(): string {
  // Sibling .ts entry; tsx parent resolves it under the same loader.
  return fileURLToPath(new URL('./graphify-prepare-worker.ts', import.meta.url));
}

const WORKER_LOADER_FLAGS = new Set([
  '--import',
  '--require',
  '-r',
  '--loader',
  '--experimental-loader',
  '--conditions',
  '-C',
]);

/**
 * Forward only module-loader / preload flags from `process.execArgv` into the
 * prepare Worker thread. Under Node v24+ `tsx --test`, `process.execArgv`
 * includes process-only flags (`--stack-trace-limit`, `--secure-heap`,
 * `--v8-pool-size`, `--tls-cipher-list`, `--test-*`, etc.) that `new Worker()`
 * rejects with `ERR_WORKER_INVALID_EXEC_ARGV`.
 */
export function filterWorkerExecArgv(argv: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    const eq = token.indexOf('=');
    if (eq > 0) {
      const flag = token.slice(0, eq);
      const value = token.slice(eq + 1);
      if (!WORKER_LOADER_FLAGS.has(flag) || !value) continue;
      const key = `${flag}=${value}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(flag, value);
      continue;
    }
    if (WORKER_LOADER_FLAGS.has(token) && i + 1 < argv.length) {
      const value = argv[i + 1];
      i += 1;
      if (!value) continue;
      const key = `${token}=${value}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(token, value);
    }
  }
  return out;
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
          { eval: true, execArgv: [] },
        );
      } else {
        worker = new Worker(workerEntryPath(), {
          workerData: {
            mode: input.mode,
            stagingDir: input.stagingDir,
            nousRoot: input.nousRoot,
            outPath: input.outPath,
          },
          execArgv: filterWorkerExecArgv(process.execArgv),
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

export {
  type IgnoreRule,
  loadIgnoreRules,
  snapshotSource,
  loadIgnoreBytes,
} from './graphify-ignore.js';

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
                cursor_last_event_id, stale_queued, attempts, last_error, updated_at,
                ${WATERMARK_CURSOR_SELECT_SQL}
           FROM graphify_build_state
          WHERE project_id = $1
          FOR UPDATE`,
        [lifecycleProjectId],
      );
      const row = stateRows.rows[0] ? normalizeBuildStateRow(stateRows.rows[0]) : null;
      const cursor = row?.cursorLastEventId ?? '0';

      // Commit-visibility barrier. `nous_events.id` comes from nextval() during
      // INSERT, before the writer has an xid, so id order is independent of
      // commit order: a concurrent hook can hold a LOWER id and commit LATER.
      // Consuming the live tail would let G3 advance past that id, excluding a
      // real file change from every future graph with no error and no dead
      // letter. Only ids at or below a SETTLED watermark are provably safe,
      // because every transaction in flight when it was observed has ended.
      //
      // G2 is the sole observer: G3 must bound its select to exactly the same
      // range or the two lanes would coalesce different pages, derive different
      // source fingerprints, and G3 would refuse every receipt as stale. G3
      // cannot run without a G2 receipt anyway, so one observer costs no
      // liveness.
      const storedWatermark = stateRows.rows[0]?.watermark_event_id ?? '0';
      const observed = stateRows.rows[0]?.watermark_snapshot_xmax != null;
      const settled = stateRows.rows[0]?.settled === true;

      // Re-observe only once the current watermark is drained. Refreshing an
      // unsettled watermark every run would reset the settle clock and starve
      // the lane under a steady stream of file changes.
      let probedMax: string | null = null;
      let probedXmax: unknown = null;
      if (watermarkDrained(cursor, storedWatermark, observed)) {
        const probe = await client.query(
          `SELECT ${WATERMARK_PROBE_SELECT_SQL}
             FROM nous_events e
            WHERE e.project_id = $1 AND e.event_type = ANY($2)`,
          [lifecycleProjectId, GRAPHIFY_SOURCE_EVENT_TYPES],
        );
        probedMax = String(probe.rows[0]?.max_id ?? '0');
        probedXmax = probe.rows[0]?.xmax ?? null;
      }
      const plan = planWatermarkConsumption({ cursor, storedWatermark, settled, probedMax });
      if (plan.persist) {
        // Watermark only — never in_flight, never the cursor. A project with no
        // row yet gets one here so the barrier can bootstrap; the claim below
        // still owns every other column.
        await client.query(
          `INSERT INTO graphify_build_state
             (project_id, cursor_last_event_id, watermark_event_id, watermark_snapshot_xmax, updated_at)
           VALUES ($1, $2::bigint, $3::bigint, $4, $5)
           ON CONFLICT (project_id) DO UPDATE SET
             watermark_event_id = EXCLUDED.watermark_event_id,
             watermark_snapshot_xmax = EXCLUDED.watermark_snapshot_xmax,
             updated_at = EXCLUDED.updated_at`,
          [lifecycleProjectId, cursor, probedMax, probedXmax, now().toISOString()],
        );
      }

      // Nothing proven safe yet (first run, or the watermark has not settled).
      // Commit so the observation above is durable, and report noop — the lane
      // is waiting, not broken.
      if (BigInt(plan.consumeTo) <= BigInt(cursor)) {
        await client.query('COMMIT');
        return { kind: 'skip', status: 'noop', candidate: null };
      }

      const selected = await client.query(
        `SELECT e.* FROM nous_events e
          WHERE e.project_id = $1
            AND e.event_type = ANY($2)
            AND e.id > $3::bigint
            AND e.id <= $5::bigint
          ORDER BY e.id ASC
          LIMIT $4`,
        [
          lifecycleProjectId,
          GRAPHIFY_SOURCE_EVENT_TYPES,
          cursor,
          limit + 1,
          plan.consumeTo,
        ],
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
