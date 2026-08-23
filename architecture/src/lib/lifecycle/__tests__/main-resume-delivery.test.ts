import assert from 'node:assert/strict';
import test from 'node:test';
import pg from 'pg';
import { runClaudeHookCli } from '../../../cli/claude-hook-ingest.js';
import { computeResumeDigest } from '../../context/context-lock.js';
import { projectPendingLifecycleEvents } from '../../events/subscribers/host-event-projector.js';
import { ingestClaudeHook } from '../../../cli/claude-hook-ingest.js';
import { projectPendingMainResume } from '../main-resume-worker.js';

const databaseUrl = process.env.NOUS_ACCEPTANCE_DATABASE_URL;
const projectId = 'main-resume-acceptance';
const privateSentinel = 'must-not-persist-main-resume-raw';

/**
 * Drive the projection lane to quiescence and report how much it consumed.
 *
 * The lane is bounded by a settled commit-visibility watermark, so it is
 * observe-then-consume: the run that first sees new events records the
 * watermark and consumes nothing, because ids at or below a freshly observed
 * watermark may still belong to a transaction in flight. A single call is
 * therefore never enough to drain — which is exactly what a scheduler already
 * does by running the lane repeatedly.
 */
async function drainProjection(url: string): Promise<number> {
  let processed = 0;
  for (let run = 0; run < 10; run += 1) {
    const result = await projectPendingLifecycleEvents({ databaseUrl: url });
    assert.equal(result.ok, true, `projection failed: ${result.ok ? '' : result.error}`);
    if (!result.ok) break;
    processed += result.eventsProcessed;
    if (result.eventsProcessed === 0 && !result.halted) break;
  }
  return processed;
}

test('production main resume publishes, projects, and delivers once per session digest', {
  skip: databaseUrl ? false : 'isolated acceptance database not configured',
}, async () => {
  assert.ok(databaseUrl);
  const bootstrap = await ingestClaudeHook({
    hook_event_name: 'SessionStart',
    session_id: 'bootstrap-session',
    source: 'startup',
    prompt: privateSentinel,
    transcript_path: `C:/private/${privateSentinel}.jsonl`,
  }, {
    projectId,
    receivedAt: '2026-08-17T12:00:00.000Z',
    databaseUrl,
  });
  assert.equal(bootstrap.status, 'success');

  assert.equal(await drainProjection(databaseUrl), 1, 'the session event must reach the projection');
  assert.deepEqual(await projectPendingMainResume({
    projectId,
    registeredProjectSlug: projectId,
    databaseUrl,
  }), {
    ok: true,
    status: 'published',
    workUnits: 1,
  });
  assert.deepEqual(await projectPendingMainResume({
    projectId,
    registeredProjectSlug: projectId,
    databaseUrl,
  }), {
    ok: true,
    status: 'deduped',
    workUnits: 0,
  });
  assert.equal(
    await drainProjection(databaseUrl),
    1,
    'the publication event must reach the projection',
  );

  const input = JSON.stringify({
    hook_event_name: 'SessionStart',
    session_id: 'delivery-session',
    source: 'startup',
    prompt: privateSentinel,
    transcript_path: `C:/private/${privateSentinel}.jsonl`,
  });
  const env = {
    NOUS_PROJECT_ID: projectId,
    NOUS_HOOK_DATABASE_URL: databaseUrl,
  };
  const first = await runClaudeHookCli(input, undefined, undefined, env);
  assert.equal(first.exitCode, 0);
  assert.equal(first.stderr, '');
  assert.match(first.stdout, /^\[Nous Nous — continuity only; revalidate live state\.\]\n/);
  const duplicate = await runClaudeHookCli(input, undefined, undefined, env);
  assert.deepEqual(duplicate, { exitCode: 0, stdout: '', stderr: '' });

  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const projected = await client.query(
      'SELECT state FROM lifecycle_projection_state WHERE project_id = $1',
      [projectId],
    );
    const resume = projected.rows[0]?.state?.mainResume;
    assert.equal(typeof resume?.summary, 'string');
    assert.equal(computeResumeDigest(resume.summary), resume.digest);

    const deliveries = await client.query(
      `SELECT project_id, session_id, resume_digest
       FROM main_resume_deliveries
       WHERE project_id = $1 AND session_id = $2 AND resume_digest = $3`,
      [projectId, 'delivery-session', resume.digest],
    );
    assert.equal(deliveries.rowCount, 1);

    const columns = await client.query(
      `SELECT column_name
       FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'main_resume_deliveries'
       ORDER BY ordinal_position`,
    );
    assert.deepEqual(columns.rows.map((row) => row.column_name), [
      'project_id',
      'session_id',
      'resume_digest',
      'delivered_at',
    ]);

    const durable = await client.query(
      `SELECT payload FROM nous_events WHERE project_id = $1
       UNION ALL
       SELECT state AS payload FROM lifecycle_projection_state WHERE project_id = $1`,
      [projectId],
    );
    assert.doesNotMatch(JSON.stringify(durable.rows), new RegExp(privateSentinel));
  } finally {
    await client.end();
  }
});
