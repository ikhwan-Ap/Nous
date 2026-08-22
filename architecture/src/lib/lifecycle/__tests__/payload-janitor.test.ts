import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync, existsSync, lstatSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import {
  projectPendingPayloadDeletion,
  PAYLOAD_DELETED_EVENT_TYPE,
  PAYLOAD_DELETION_SKIPPED_EVENT_TYPE,
} from '../payload-janitor.js';

const PROJECT_ID = 'nous';

type SqlCall = { sql: string; params: unknown[] };
type Handlers = Array<{ match: RegExp; respond: (call: SqlCall) => { rows: any[] } }>;

function fakeClient(handlers: Handlers, opts: { eventResult?: { rows: any[] } } = {}) {
  const calls: SqlCall[] = [];
  const inserts: SqlCall[] = [];
  const allPresent = {
    orchestration_submissions: 'present',
    decision_dependency_edges: 'present',
    executor_jobs: 'present',
    advisor_jobs: 'present',
    lifecycle_projection_state: 'present',
    memory_records: 'present',
    advisor_stages: 'present',
    artifact_run_receipts: 'present',
    artifact_registry: 'present',
  };
  const client = {
    calls,
    inserts,
    async query(sql: string, params: unknown[] = []) {
      const call: SqlCall = { sql, params };
      calls.push(call);
      const trimmed = sql.trim();
      if (trimmed === 'BEGIN' || trimmed === 'COMMIT' || trimmed === 'ROLLBACK') return { rows: [] };
      // Per-row savepoint scaffolding: recorded but never routed to a handler.
      if (/^(SAVEPOINT|RELEASE SAVEPOINT|ROLLBACK TO SAVEPOINT) /.test(trimmed)) return { rows: [] };
      if (trimmed === "SET LOCAL lock_timeout = '5s'") return { rows: [] };
      if (/^SELECT pg_advisory_xact_lock/.test(trimmed)) return { rows: [] };
      for (const handler of handlers) {
        if (handler.match.test(trimmed)) return handler.respond(call);
      }
      if (/^SELECT\s+to_regclass/.test(trimmed)) return { rows: [{ ...allPresent }] };
      if (/^INSERT INTO artifact_events/.test(trimmed)) {
        inserts.push(call);
        return { rows: [...(opts.eventResult?.rows ?? [])] };
      }
      throw new Error('unexpected query: ' + sql);
    },
  };
  return client;
}

const presenceMatch = /^SELECT\s+to_regclass/;
const candidateMatch = /FROM artifact_registry[\s\S]*payload_status/;
const referenceMatch = /FROM advisor_stages/;
const eventInsertMatch = /^INSERT INTO artifact_events/;

function presenceHandler(missing: string[]) {
  return {
    match: presenceMatch,
    respond: () => {
      const row: Record<string, unknown> = {
        orchestration_submissions: 'present',
        decision_dependency_edges: 'present',
        executor_jobs: 'present',
        advisor_jobs: 'present',
        lifecycle_projection_state: 'present',
        memory_records: 'present',
        advisor_stages: 'present',
        artifact_run_receipts: 'present',
        artifact_registry: 'present',
      };
      for (const table of missing) row[table] = null;
      return { rows: [row] };
    },
  };
}

const candidateRow = {
  id: 'art_1',
  path: 'projects/nous/runtime/evidence/advisor/job_1/architect_draft.md',
  job_id: 'job_1',
  job_type: 'advisor_jobs',
};

test('projectPendingPayloadDeletion fails closed with no_database_url before any query', async () => {
  const result = await projectPendingPayloadDeletion({
    projectId: PROJECT_ID,
    nousRoot: '/unused',
    databaseUrl: '',
  });
  assert.equal(result.ok, false);
  assert.match((result as { error: string }).error, /no_database_url/);
});

test('projectPendingPayloadDeletion rejects missing project id before side effects', async () => {
  const result = await projectPendingPayloadDeletion({
    projectId: '',
    nousRoot: '/unused',
    client: { async query() { throw new Error('should not query'); } } as any,
  });
  assert.equal(result.ok, false);
  assert.match((result as { error: string }).error, /missing_project_id/);
});

test('unreferenced expired+pending candidate is unlinked and records deterministic terminal event', async () => {
  const temp = mkdtempSync(join(tmpdir(), 'nous-janitor-'));
  const payloadPath = join(temp, 'projects', 'nous', 'runtime', 'evidence', 'advisor', 'job_1', 'architect_draft.md');
  mkdirSync(join(payloadPath, '..'), { recursive: true });
  writeFileSync(payloadPath, 'payload bytes');

  const client = fakeClient([
    { match: candidateMatch, respond: () => ({ rows: [{ ...candidateRow, path: payloadPath }] }) },
    { match: referenceMatch, respond: () => ({ rows: [] }) },
  ]);
  const result = await projectPendingPayloadDeletion({
    projectId: PROJECT_ID,
    nousRoot: temp,
    client: client as any,
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.scanned, 1);
  assert.equal(result.payloadsDeleted, 1);
  assert.equal(result.payloadsAlreadyAbsent, 0);
  assert.equal(result.payloadsSkippedReferenced, 0);
  assert.equal(result.payloadsSkippedUnverified, 0);

  const ev = client.calls.find((call) => eventInsertMatch.test(call.sql.trim()));
  assert.ok(ev, 'must insert terminal event');
  assert.match(ev!.sql, /ON CONFLICT \(id\) DO NOTHING/);
  assert.equal(String(ev!.params[0]), 'artevt_payload:art_1:deleted');
  assert.equal(String(ev!.params[1]), 'art_1');
  assert.equal(String(ev!.params[4]), PAYLOAD_DELETED_EVENT_TYPE);
  const meta = JSON.parse(String(ev!.params[5])) as Record<string, unknown>;
  assert.equal(meta.payload_status, 'deleted');
  assert.equal(meta.reason, 'retention_payload_janitor');
  assert.equal(client.calls.some((call) => /DELETE FROM artifact_registry/.test(call.sql)), false, 'registry row never deleted');
  assert.equal(client.calls.some((call) => /DELETE FROM artifact_events/.test(call.sql)), false, 'history never deleted');
});

test('referenced candidate is skipped, not unlinked', async () => {
  const temp = mkdtempSync(join(tmpdir(), 'nous-janitor-'));
  const payloadPath = join(temp, 'projects', 'nous', 'runtime', 'evidence', 'advisor', 'job_1', 'architect_draft.md');
  mkdirSync(join(payloadPath, '..'), { recursive: true });
  writeFileSync(payloadPath, 'payload bytes');

  const client = fakeClient([
    { match: candidateMatch, respond: () => ({ rows: [{ ...candidateRow, path: payloadPath }] }) },
    { match: referenceMatch, respond: () => ({ rows: [{ one: 1 }] }) },
  ]);
  const result = await projectPendingPayloadDeletion({
    projectId: PROJECT_ID,
    nousRoot: temp,
    client: client as any,
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.scanned, 1);
  assert.equal(result.payloadsDeleted, 0);
  assert.equal(result.payloadsSkippedReferenced, 1);
  assert.equal(client.inserts.length, 0, 'no event for referenced candidate');
  assert.equal(existsSync(payloadPath), true, 'payload must survive');
});

test('missing decision_dependency_edges blocks deletion: skippedUnverified, stable error, no unlink', async () => {
  const temp = mkdtempSync(join(tmpdir(), 'nous-janitor-'));
  const payloadPath = join(temp, 'projects', 'nous', 'runtime', 'evidence', 'advisor', 'job_1', 'architect_draft.md');
  mkdirSync(join(payloadPath, '..'), { recursive: true });
  writeFileSync(payloadPath, 'payload bytes');

  const client = fakeClient([
    presenceHandler(['decision_dependency_edges']),
    { match: candidateMatch, respond: () => ({ rows: [{ ...candidateRow, path: payloadPath }] }) },
  ]);
  const result = await projectPendingPayloadDeletion({
    projectId: PROJECT_ID,
    nousRoot: temp,
    client: client as any,
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.scanned, 1);
  assert.equal(result.payloadsDeleted, 0);
  assert.equal(result.payloadsSkippedUnverified, 1);
  assert.ok(result.errors.includes('reference_table_missing:decision_dependency_edges'));
  assert.equal(client.calls.some((call) => referenceMatch.test(call.sql.trim())), false, 'no recheck without full authority coverage');
  assert.equal(existsSync(payloadPath), true, 'payload must survive');
});

test('path outside the registered runtime/evidence root is never unlinked', async () => {
  const temp = mkdtempSync(join(tmpdir(), 'nous-janitor-'));
  const outside = join(temp, 'elsewhere', 'payload.md');
  mkdirSync(join(outside, '..'), { recursive: true });
  writeFileSync(outside, 'payload bytes');

  const client = fakeClient([
    { match: candidateMatch, respond: () => ({ rows: [{ ...candidateRow, path: outside }] }) },
    { match: referenceMatch, respond: () => ({ rows: [] }) },
  ]);
  const result = await projectPendingPayloadDeletion({
    projectId: PROJECT_ID,
    nousRoot: temp,
    client: client as any,
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.payloadsDeleted, 0);
  assert.equal(result.payloadsSkippedUnverified, 0);
  assert.equal(result.payloadsSkippedNotContained, 1);
  assert.ok(result.errors.includes('payload_path_not_contained'));
  // Honest non-deleted terminal so the row leaves the candidate set; never payload_deleted.
  assert.equal(client.inserts.length, 1, 'must record skipped_not_contained terminal');
  const ev = client.inserts[0];
  assert.equal(String(ev.params[0]), 'artevt_payload:art_1:skipped_not_contained');
  assert.equal(String(ev.params[4]), PAYLOAD_DELETION_SKIPPED_EVENT_TYPE);
  const meta = JSON.parse(String(ev.params[5])) as Record<string, unknown>;
  assert.equal(meta.payload_status, 'skipped_not_contained');
  assert.notEqual(String(ev.params[4]), PAYLOAD_DELETED_EVENT_TYPE);
  assert.equal(existsSync(outside), true, 'out-of-root payload must survive');
});

test('patch_backup under .nous/worker-runs is never unlinked and records skipped terminal', async () => {
  const temp = mkdtempSync(join(tmpdir(), 'nous-janitor-'));
  // Live writer path (worker-contract writePatchBackup): .nous/worker-runs/<slug>/<run>/patch-backups/
  const patchBackup = join(
    temp, '.nous', 'worker-runs', 'nous', 'run_1', 'patch-backups', 'abcd1234.bak',
  );
  mkdirSync(join(patchBackup, '..'), { recursive: true });
  writeFileSync(patchBackup, 'pre-edit body');

  const client = fakeClient([
    {
      match: candidateMatch,
      respond: () => ({
        rows: [{
          id: 'art_patch_1',
          path: patchBackup,
          job_id: 'run_1',
          job_type: 'executor_jobs',
        }],
      }),
    },
    { match: referenceMatch, respond: () => ({ rows: [] }) },
  ]);
  const result = await projectPendingPayloadDeletion({
    projectId: PROJECT_ID,
    nousRoot: temp,
    client: client as any,
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.scanned, 1);
  assert.equal(result.payloadsDeleted, 0);
  assert.equal(result.payloadsAlreadyAbsent, 0);
  assert.equal(result.payloadsSkippedNotContained, 1);
  assert.ok(result.errors.includes('payload_path_not_contained'));
  assert.equal(existsSync(patchBackup), true, 'patch_backup bytes must survive');

  assert.equal(client.inserts.length, 1);
  const ev = client.inserts[0];
  assert.equal(String(ev.params[0]), 'artevt_payload:art_patch_1:skipped_not_contained');
  assert.equal(String(ev.params[4]), PAYLOAD_DELETION_SKIPPED_EVENT_TYPE);
  assert.notEqual(String(ev.params[4]), PAYLOAD_DELETED_EVENT_TYPE);
  const meta = JSON.parse(String(ev.params[5])) as Record<string, unknown>;
  assert.equal(meta.payload_status, 'skipped_not_contained');
  assert.equal(meta.reason, 'retention_payload_janitor');
  // Candidate exclusion must cover both terminal ids so replay leaves the set.
  const cand = client.calls.find((c) => candidateMatch.test(c.sql.trim()));
  assert.ok(cand, 'candidate select must run');
  assert.match(cand!.sql, /skipped_not_contained/);
  assert.match(cand!.sql, /:deleted/);
});

test('replay after skipped_not_contained terminal produces zero new effects', async () => {
  // Candidate SQL NOT EXISTS both terminals → empty candidate set on replay.
  const client = fakeClient([
    { match: candidateMatch, respond: () => ({ rows: [] }) },
  ]);
  const result = await projectPendingPayloadDeletion({
    projectId: PROJECT_ID,
    nousRoot: '/unused',
    client: client as any,
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.scanned, 0);
  assert.equal(result.payloadsDeleted, 0);
  assert.equal(result.payloadsSkippedNotContained, 0);
  assert.equal(client.inserts.length, 0);
});

test('symlink escape outside the evidence root is rejected', async (t) => {
  const temp = mkdtempSync(join(tmpdir(), 'nous-janitor-'));
  const evidenceRoot = join(temp, 'projects', 'nous', 'runtime', 'evidence');
  mkdirSync(evidenceRoot, { recursive: true });
  const outside = join(temp, 'outside.md');
  writeFileSync(outside, 'payload bytes');
  const link = join(evidenceRoot, 'advisor', 'link.md');
  mkdirSync(join(link, '..'), { recursive: true });
  try {
    symlinkSync(outside, link);
  } catch (err) {
    // Windows hosts without Developer Mode / SeCreateSymbolicLinkPrivilege
    // cannot create symlinks. Skip the fixture, not the assertion path.
    if ((err as NodeJS.ErrnoException).code === 'EPERM' || (err as NodeJS.ErrnoException).code === 'EACCES') {
      t.skip('symlink creation not permitted on this host: ' + (err as NodeJS.ErrnoException).code);
      return;
    }
    throw err;
  }

  const client = fakeClient([
    { match: candidateMatch, respond: () => ({ rows: [{ ...candidateRow, path: link }] }) },
    { match: referenceMatch, respond: () => ({ rows: [] }) },
  ]);
  const result = await projectPendingPayloadDeletion({
    projectId: PROJECT_ID,
    nousRoot: temp,
    client: client as any,
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.payloadsDeleted, 0);
  assert.ok(result.errors.includes('payload_path_not_contained'));
  assert.equal(existsSync(outside), true, 'symlink target must survive');
  assert.equal(lstatSync(link).isSymbolicLink(), true, 'symlink itself must survive');
});

test('absent payload is already_absent and still records terminal bounded history', async () => {
  const temp = mkdtempSync(join(tmpdir(), 'nous-janitor-'));
  const missing = join(temp, 'projects', 'nous', 'runtime', 'evidence', 'advisor', 'job_1', 'gone.md');

  const client = fakeClient([
    { match: candidateMatch, respond: () => ({ rows: [{ ...candidateRow, path: missing }] }) },
    { match: referenceMatch, respond: () => ({ rows: [] }) },
  ]);
  const result = await projectPendingPayloadDeletion({
    projectId: PROJECT_ID,
    nousRoot: temp,
    client: client as any,
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.payloadsDeleted, 0);
  assert.equal(result.payloadsAlreadyAbsent, 1);
  const ev = client.calls.find((call) => eventInsertMatch.test(call.sql.trim()));
  assert.ok(ev, 'already-absent must still record terminal history');
  const meta = JSON.parse(String(ev!.params[5])) as Record<string, unknown>;
  assert.equal(meta.payload_status, 'already_absent');
  assert.equal(meta.reason, 'retention_payload_janitor');
});

test('replay over already-deleted state produces zero new effects', async () => {
  const client = fakeClient([
    { match: candidateMatch, respond: () => ({ rows: [] }) },
  ]);
  const result = await projectPendingPayloadDeletion({
    projectId: PROJECT_ID,
    nousRoot: '/unused',
    client: client as any,
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.scanned, 0);
  assert.equal(result.payloadsDeleted, 0);
  assert.equal(result.payloadsAlreadyAbsent, 0);
  assert.equal(result.payloadsSkippedReferenced, 0);
  assert.equal(result.payloadsSkippedUnverified, 0);
  assert.equal(client.inserts.length, 0);
});

test('top-level thrown error is sanitized to a stable code', async () => {
  const client = {
    async query() {
      throw new Error('token sk-live-SECRET refused postgres://u:p@db.internal/x');
    },
  };
  const result = await projectPendingPayloadDeletion({
    projectId: PROJECT_ID,
    nousRoot: '/unused',
    client: client as any,
  });
  assert.equal(result.ok, false);
  assert.equal((result as { error: string }).error, 'payload_janitor_error');
  const blob = JSON.stringify(result);
  for (const leak of ['sk-live-SECRET', 'postgres://', 'db.internal']) {
    assert.equal(blob.includes(leak), false, 'top-level error must not contain ' + leak);
  }
});

test('per-candidate errors are stable codes only; no path/url/token can leak', async () => {
  const client = fakeClient([
    {
      match: candidateMatch,
      respond: () => { throw new Error('token sk-live-SECRET refused postgres://u:p@db.internal/x at /var/lib/nous'); },
    },
  ]);
  const result = await projectPendingPayloadDeletion({
    projectId: PROJECT_ID,
    nousRoot: '/unused',
    client: client as any,
  });
  assert.equal(result.ok, true, 'lane survives candidate-source failure with bounded result');
  if (!result.ok) return;
  assert.deepEqual(result.errors, ['payload_janitor_error'], 'stable code only, never the raw message');
  const blob = JSON.stringify(result);
  for (const leak of ['sk-live-SECRET', 'postgres://', 'db.internal', '/var/lib/nous']) {
    assert.equal(blob.includes(leak), false, 'result must not contain ' + leak);
  }
});

test('payload janitor takes its advisory lock after lock_timeout and before any probe', async () => {
  const client = fakeClient([
    { match: candidateMatch, respond: () => ({ rows: [] }) },
  ]);
  const result = await projectPendingPayloadDeletion({
    projectId: PROJECT_ID,
    nousRoot: '/unused',
    client: client as any,
  });
  assert.equal(result.ok, true);
  const sqls = client.calls.map((call) => call.sql.trim());
  const timeout = sqls.indexOf("SET LOCAL lock_timeout = '5s'");
  const lock = sqls.findIndex((sql) => /SELECT pg_advisory_xact_lock\(hashtext\('nous:payload_janitor:v1'\)\)/.test(sql));
  const firstProbe = sqls.findIndex((sql) => presenceMatch.test(sql));
  assert.ok(timeout >= 0, 'must bound lock wait');
  assert.ok(lock > timeout, 'lock must come after lock_timeout');
  assert.ok(firstProbe > lock, 'reference authority check must run under the advisory lock');
});

// ===================================================================
// E1 retention closure (Task #364): bounded tombstone after deletion.
// ===================================================================

const tombstoneMatch = /^UPDATE artifact_registry[\s\S]*payload_deleted_at/;

test('a deleted payload leaves a bounded tombstone on the registry row', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nous-janitor-tomb-'));
  const nousRoot = dir;
  const rel = join('projects', PROJECT_ID, 'runtime', 'evidence', 'a.md');
  const abs = join(nousRoot, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, 'payload');
  try {
    const client = fakeClient([
      { match: candidateMatch, respond: () => ({ rows: [{ ...candidateRow, path: rel }] }) },
      { match: referenceMatch, respond: () => ({ rows: [] }) },
    ]);
    const result = await projectPendingPayloadDeletion({
      projectId: PROJECT_ID, nousRoot, client: client as any,
    });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.payloadsDeleted, 1);
    assert.equal(existsSync(abs), false, 'bytes are gone');

    const tomb = client.calls.find((c) => tombstoneMatch.test(c.sql.trim()));
    assert.ok(tomb, 'the row must record that its payload was collected');
    // Paired columns: a reason without a timestamp is a half-written tombstone.
    assert.match(tomb!.sql, /payload_deleted_reason/);
    // Bounded: a stable code, never a driver message, path, or free text.
    const reason = tomb!.params.find((p) => typeof p === 'string' && /^[a-z_]+$/.test(String(p)));
    assert.equal(reason, 'retention_payload_janitor');
    // The registry row itself survives — tombstone, not deletion.
    assert.equal(/DELETE FROM artifact_registry/.test(tomb!.sql), false);
    // Digest/path identity is NOT erased: lineage and audit remain readable.
    assert.equal(/SET[\s\S]*\bdigest\s*=/.test(tomb!.sql), false, 'digest identity is durable');
    assert.equal(/SET[\s\S]*\bpath\s*=/.test(tomb!.sql), false, 'canonical pointer stays readable');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an already-absent payload records its own distinct tombstone reason', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nous-janitor-absent-'));
  const nousRoot = dir;
  const rel = join('projects', PROJECT_ID, 'runtime', 'evidence', 'gone.md');
  mkdirSync(dirname(join(nousRoot, rel)), { recursive: true });
  try {
    const client = fakeClient([
      { match: candidateMatch, respond: () => ({ rows: [{ ...candidateRow, path: rel }] }) },
      { match: referenceMatch, respond: () => ({ rows: [] }) },
    ]);
    const result = await projectPendingPayloadDeletion({
      projectId: PROJECT_ID, nousRoot, client: client as any,
    });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.payloadsAlreadyAbsent, 1);
    const tomb = client.calls.find((c) => tombstoneMatch.test(c.sql.trim()));
    assert.ok(tomb, 'an absent payload is still a collected payload');
    const reason = tomb!.params.find((p) => typeof p === 'string' && /^[a-z_]+$/.test(String(p)));
    assert.equal(reason, 'already_absent', 'must not claim this janitor deleted the bytes');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a payload skipped as not-contained is NEVER tombstoned', async () => {
  const client = fakeClient([
    { match: candidateMatch, respond: () => ({ rows: [{ ...candidateRow, path: '.nous/worker-runs/x.patch' }] }) },
    { match: referenceMatch, respond: () => ({ rows: [] }) },
  ]);
  const result = await projectPendingPayloadDeletion({
    projectId: PROJECT_ID, nousRoot: '/nous', client: client as any,
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.payloadsSkippedNotContained, 1);
  assert.equal(result.payloadsDeleted, 0);
  const tomb = client.calls.find((c) => tombstoneMatch.test(c.sql.trim()));
  assert.equal(tomb, undefined, 'the bytes still exist; claiming otherwise would be a false tombstone');
});

// ===================================================================
// canonical_pointer rows store a nous:// URI in `path`, not a filesystem
// path. Resolving it as one always failed containment, so pointer payloads
// expired forever without a single byte being reclaimed.
// ===================================================================

/** Build a janitor run over one canonical_pointer candidate. */
async function runPointer(pointer: string, nousRoot: string, projectId = PROJECT_ID) {
  const client = fakeClient([
    {
      match: candidateMatch,
      respond: () => ({ rows: [{ ...candidateRow, path: pointer, artifact_type: 'canonical_pointer' }] }),
    },
    { match: referenceMatch, respond: () => ({ rows: [] }) },
  ]);
  const result = await projectPendingPayloadDeletion({
    projectId, nousRoot, client: client as any,
  });
  return { result, client };
}

test('a canonical nous:// pointer is decoded to its contained path and unlinked', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nous-janitor-uri-'));
  const abs = join(dir, 'projects', PROJECT_ID, 'runtime', 'evidence', 'report.md');
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, 'pointer payload');
  try {
    const pointer = `nous://project/${PROJECT_ID}/runtime/${encodeURIComponent('evidence/report.md')}`;
    const { result } = await runPointer(pointer, dir);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.payloadsSkippedNotContained, 0, 'the URI must not be resolved as a path');
    assert.equal(result.payloadsDeleted, 1);
    assert.equal(existsSync(abs), false, 'bytes removed at the canonical mapped path');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a malformed pointer URI fails closed and unlinks nothing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nous-janitor-bad-'));
  try {
    for (const bad of [
      `nous://project/${PROJECT_ID}/runtime/`,            // no path segment
      `nous://project/${PROJECT_ID}/secrets/x.md`,        // not runtime|nous-workspace
      `nous://project/${PROJECT_ID}/runtime/a/b.md`,      // unencoded separator
      'https://example.com/evil.md',                      // not a nous pointer
    ]) {
      const { result } = await runPointer(bad, dir);
      assert.equal(result.ok, true);
      if (!result.ok) return;
      assert.equal(result.payloadsDeleted, 0, `must not delete for: ${bad}`);
      assert.equal(result.payloadsSkippedNotContained, 1, `must fail closed for: ${bad}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a pointer naming ANOTHER project is rejected, not followed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nous-janitor-xproj-'));
  // Real bytes exist under the OTHER project — a followed pointer would
  // delete another project's evidence.
  const victim = join(dir, 'projects', 'victim', 'runtime', 'evidence', 'secret.md');
  mkdirSync(dirname(victim), { recursive: true });
  writeFileSync(victim, 'another project payload');
  try {
    const pointer = `nous://project/victim/runtime/${encodeURIComponent('evidence/secret.md')}`;
    const { result } = await runPointer(pointer, dir, PROJECT_ID);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.payloadsDeleted, 0);
    assert.equal(result.payloadsSkippedNotContained, 1);
    assert.equal(existsSync(victim), true, 'cross-project evidence must survive');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('traversal and encoded-traversal pointers cannot escape the project root', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nous-janitor-trav-'));
  const outside = join(dir, 'outside.md');
  writeFileSync(outside, 'must not be touched');
  try {
    for (const rel of ['../../../outside.md', '..%2F..%2F..%2Foutside.md', './evidence/../../outside.md']) {
      const pointer = `nous://project/${PROJECT_ID}/runtime/${encodeURIComponent(rel)}`;
      const { result } = await runPointer(pointer, dir);
      assert.equal(result.ok, true);
      if (!result.ok) return;
      assert.equal(result.payloadsDeleted, 0, `must not delete for: ${rel}`);
      assert.equal(existsSync(outside), true, `bytes outside the root must survive: ${rel}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an ordinary evidence path keeps its existing relative/absolute behaviour', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nous-janitor-plain-'));
  const rel = join('projects', PROJECT_ID, 'runtime', 'evidence', 'plain.md');
  const abs = join(dir, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, 'ordinary payload');
  try {
    // artifact_type is NOT canonical_pointer: the URI decode must not engage.
    const client = fakeClient([
      { match: candidateMatch, respond: () => ({ rows: [{ ...candidateRow, path: rel, artifact_type: 'evidence' }] }) },
      { match: referenceMatch, respond: () => ({ rows: [] }) },
    ]);
    const result = await projectPendingPayloadDeletion({
      projectId: PROJECT_ID, nousRoot: dir, client: client as any,
    });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.payloadsDeleted, 1, 'non-pointer rows are unaffected by this change');
    assert.equal(existsSync(abs), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
