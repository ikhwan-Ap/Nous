/**
 * Task 556 acceptance: commit-visibility safety for the GRAPHIFY cursor, on
 * disposable PostgreSQL with real concurrent transactions.
 *
 * The defect is a property of BIGSERIAL allocation, so no in-memory fake can
 * reproduce it:
 *
 *   `nous_events.id` defaults to nextval(), evaluated during INSERT — BEFORE
 *   the inserting transaction is assigned an xid and long before it commits.
 *   Allocation order and commit order are therefore independent. A hook writing
 *   a `host:file:changed` event can take id 10, stall, and commit after another
 *   hook takes id 11 and commits. G3 selects `id > cursor`, sees 11 and never
 *   10, publishes, and advances the cursor to 11. When 10 finally commits it
 *   sits below the cursor and is excluded from every future graph FOREVER —
 *   no error, no dead letter, no retry.
 *
 * Why it matters specifically for Graphify: the lost event is a file change.
 * The graph then permanently describes a tree that no longer exists, and
 * nothing can notice — a file change is not referenced by any other event, so
 * no consistency check can detect its absence. Only a watermark can hold this
 * line, which is why the milestone, lifecycle-projection, and
 * decision-invalidation lanes already carry one (`ledger-watermark.ts`).
 *
 * G2 (schedule/prepare) does NOT normally advance the cursor — G3 does, at
 * publication. The cursor movement is therefore proven against G3, while G2 is
 * checked for the same barrier because its bounded page decides what G3 will
 * later be asked to publish.
 */

import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import pg from 'pg';
import { projectPendingGraphifySchedule } from '../graphify-schedule-worker.js';
import { publishPreparedGraphify } from '../graphify-publication-worker.js';

const databaseUrl = process.env.NOUS_ACCEPTANCE_DATABASE_URL;
const skip = databaseUrl ? false : 'isolated acceptance database not configured';

/**
 * Append one `host:file:changed` event exactly as the Claude Code hook does.
 * The caller controls the transaction, which is the whole point: an event
 * inserted inside an uncommitted transaction already owns its id.
 *
 * The payload must satisfy `validFileChangedPayload` — a normalizable relative
 * path AND a 64-char lowercase hex digest. An event missing either is
 * "malformed" to the coalescer, which routes the page down the QUARANTINE
 * branch. That branch advances the cursor by design, so a malformed fixture
 * would reproduce the same symptom for an entirely different and legitimate
 * reason, and the test would pass again the moment quarantine were disabled
 * rather than when the watermark was added. Every event here is deliberately
 * valid graph input so the failure can only come from the missing barrier.
 */
async function insertFileChangeEvent(
  client: pg.Client,
  projectId: string,
  path: string,
): Promise<string> {
  const digest = createHash('sha256').update(path).digest('hex');
  const { rows } = await client.query(
    `INSERT INTO nous_events (
       project_id, event_type, event_class, source, subject_type, subject_id,
       session_id, payload, idempotency_key
     ) VALUES ($1, 'host:file:changed', 'ACTION_EVENT', 'acceptance', 'file', $2,
       'sess-1', $3::jsonb, $4)
     RETURNING id::text AS id`,
    [
      projectId,
      path.slice(0, 160),
      JSON.stringify({ path, digest, changeType: 'modified' }),
      `${projectId}:${randomUUID()}`,
    ],
  );
  return String(rows[0].id);
}

async function readCursor(client: pg.Client, projectId: string): Promise<string> {
  const { rows } = await client.query(
    'SELECT cursor_last_event_id::text AS id FROM graphify_build_state WHERE project_id = $1',
    [projectId],
  );
  return rows[0]?.id ?? '0';
}

async function cleanup(client: pg.Client, projectId: string): Promise<void> {
  for (const sql of [
    'DELETE FROM graph_lifecycle_annotations WHERE project_id = $1',
    'DELETE FROM graphify_build_state WHERE project_id = $1',
    'DELETE FROM nous_events WHERE project_id = $1',
  ]) {
    await client.query(sql, [projectId]).catch(() => undefined);
  }
}

test('graphify cursor: a committed higher id must not strand an in-flight lower id', {
  skip,
}, async () => {
  assert.ok(databaseUrl);
  // Two INDEPENDENT file changes. Nothing about the committed event refers to
  // the in-flight one, so no per-event check could ever notice the loss — this
  // is the case only a watermark can hold.
  const projectId = `t556-gfy-${randomUUID().slice(0, 8)}`;
  const nousRoot = mkdtempSync(join(tmpdir(), 'nous-t556-'));

  const observer = new pg.Client({ connectionString: databaseUrl });
  const slowWriter = new pg.Client({ connectionString: databaseUrl });
  await Promise.all([observer.connect(), slowWriter.connect()]);

  try {
    // The slow writer holds its transaction open: id allocated, not committed.
    await slowWriter.query('BEGIN');
    const lowId = await insertFileChangeEvent(slowWriter, projectId, 'src/slow.ts');
    const highId = await insertFileChangeEvent(observer, projectId, 'src/fast.ts');
    assert.ok(
      BigInt(highId) > BigInt(lowId),
      'the committed event must hold the higher id for this to test anything',
    );

    // Give the lanes every chance to consume. Neither may cross the in-flight id.
    await projectPendingGraphifySchedule({
      lifecycleProjectId: projectId,
      registeredProjectSlug: 'nous',
      nousRoot,
      databaseUrl,
      client: observer as never,
      limit: 100,
    });
    await publishPreparedGraphify({
      lifecycleProjectId: projectId,
      registeredProjectSlug: 'nous',
      nousRoot,
      databaseUrl,
      client: observer as never,
      limit: 100,
    });

    const advancedTo = await readCursor(observer, projectId);
    assert.ok(
      BigInt(advancedTo) < BigInt(lowId),
      `cursor advanced to ${advancedTo}, past in-flight id ${lowId} — that file change `
      + 'would be excluded from every future graph, permanently and silently',
    );

    // Once the slow writer commits, the event must still be reachable: it may
    // not have been consumed, but it must not have been skipped.
    await slowWriter.query('COMMIT');
    const afterCommit = await readCursor(observer, projectId);
    assert.ok(
      BigInt(afterCommit) < BigInt(lowId),
      `cursor ${afterCommit} is at or past ${lowId} without ever having consumed it`,
    );
  } finally {
    await slowWriter.query('ROLLBACK').catch(() => undefined);
    await cleanup(observer, projectId);
    rmSync(nousRoot, { recursive: true, force: true });
    await Promise.all([
      observer.end().catch(() => undefined),
      slowWriter.end().catch(() => undefined),
    ]);
  }
});

test('graphify cursor: the barrier still lets settled work through', { skip }, async () => {
  assert.ok(databaseUrl);
  // The counterpart to the test above, and the one that keeps the fix honest.
  // A lane that consumed nothing would pass the safety assertion trivially, so
  // liveness has to be asserted too: with no writer holding a transaction open,
  // the watermark must settle and the cursor must actually reach the event.
  //
  // It takes two passes by construction — the first observes a watermark that
  // is not yet settled and consumes nothing, the second consumes up to it. That
  // is the observe-then-consume shape every watermarked lane has, and it is why
  // a scheduler runs lanes to quiescence rather than once.
  const projectId = `t556-live-${randomUUID().slice(0, 8)}`;
  const nousRoot = mkdtempSync(join(tmpdir(), 'nous-t556-live-'));

  const observer = new pg.Client({ connectionString: databaseUrl });
  await observer.connect();

  try {
    const eventId = await insertFileChangeEvent(observer, projectId, 'src/settled.ts');

    let advanced = '0';
    for (let pass = 0; pass < 4; pass += 1) {
      await projectPendingGraphifySchedule({
        lifecycleProjectId: projectId,
        registeredProjectSlug: 'nous',
        nousRoot,
        databaseUrl,
        client: observer as never,
        limit: 100,
      });
      await publishPreparedGraphify({
        lifecycleProjectId: projectId,
        registeredProjectSlug: 'nous',
        nousRoot,
        databaseUrl,
        client: observer as never,
        limit: 100,
      });
      advanced = await readCursor(observer, projectId);
      if (BigInt(advanced) >= BigInt(eventId)) break;
    }

    assert.ok(
      BigInt(advanced) >= BigInt(eventId),
      `cursor stalled at ${advanced} below committed id ${eventId} — the barrier is `
      + 'blocking work that is provably safe, which is a starved lane, not a safe one',
    );
  } finally {
    await cleanup(observer, projectId);
    rmSync(nousRoot, { recursive: true, force: true });
    await observer.end().catch(() => undefined);
  }
});
