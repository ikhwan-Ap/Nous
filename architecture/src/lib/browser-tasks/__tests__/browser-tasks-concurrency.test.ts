import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import {
  claimTask,
  closeBrowserTaskPool,
  ensureBrowserTasksTable,
  reconcileStaleLocks,
  updateTaskStatus,
} from '../store.js';

const databaseUrl = process.env.NOUS_ACCEPTANCE_DATABASE_URL;

test('browser task state transitions remain atomic under PostgreSQL contention', {
  skip: databaseUrl ? false : 'isolated acceptance database not configured',
}, async (t) => {
  assert.ok(databaseUrl);
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  const projectId = randomUUID();
  const projectSlug = `browser-race-${projectId.slice(0, 8)}`;

  const insertTask = async (overrides: {
    status?: string;
    lockStatus?: string;
    ownerSessionId?: string | null;
    lockExpiresAt?: string | null;
  } = {}) => {
    const id = randomUUID();
    await client.query(
      `INSERT INTO browser_tasks (
         id, selection_id, instruction, status, created_by, project_id,
         lock_status, owner_session_id, lock_expires_at
       ) VALUES ($1, $2, 'concurrency acceptance', $3, 'acceptance', $4, $5, $6, $7)`,
      [
        id,
        randomUUID(),
        overrides.status ?? 'pending',
        projectId,
        overrides.lockStatus ?? 'unclaimed',
        overrides.ownerSessionId ?? null,
        overrides.lockExpiresAt ?? null,
      ],
    );
    return id;
  };

  try {
    await client.query(
      'INSERT INTO projects (id, slug, name) VALUES ($1, $2, $3)',
      [projectId, projectSlug, 'Browser task concurrency acceptance'],
    );
    assert.deepEqual(await ensureBrowserTasksTable(databaseUrl), { ok: true });

    await t.test('competing claims have exactly one winner', async () => {
      const taskId = await insertTask();
      const claims = await Promise.all([
        claimTask({ taskId, agentId: 'agent-a', agentName: 'Agent A', sessionId: 'session-a', projectSlug }, databaseUrl),
        claimTask({ taskId, agentId: 'agent-b', agentName: 'Agent B', sessionId: 'session-b', projectSlug }, databaseUrl),
      ]);
      assert.equal(claims.filter((result) => result.ok).length, 1);
      const loser = claims.find((result) => !result.ok);
      assert.ok(loser && !loser.ok);
      assert.equal(loser.error.code, 'TASK_LOCK_CONTENTION');
    });

    await t.test('competing terminal updates have exactly one non-null winner', async () => {
      const taskId = await insertTask();
      const claimed = await claimTask({
        taskId,
        agentId: 'terminal-agent',
        agentName: 'Terminal Agent',
        sessionId: 'terminal-session',
        projectSlug,
      }, databaseUrl);
      assert.equal(claimed.ok, true);

      const updates = await Promise.all([
        updateTaskStatus({ taskId, status: 'done', sessionId: 'terminal-session', projectSlug }, databaseUrl),
        updateTaskStatus({ taskId, status: 'problem', sessionId: 'terminal-session', projectSlug }, databaseUrl),
      ]);
      assert.ok(updates.every((result) => result.ok));
      assert.equal(updates.filter((result) => result.ok && result.task !== null).length, 1);
      const row = await client.query(
        'SELECT status, lock_status, owner_session_id, lock_expires_at FROM browser_tasks WHERE id = $1',
        [taskId],
      );
      assert.ok(['done', 'problem'].includes(row.rows[0].status));
      assert.equal(row.rows[0].lock_status, 'released');
      assert.equal(row.rows[0].owner_session_id, null);
      assert.equal(row.rows[0].lock_expires_at, null);
    });

    await t.test('claim racing stale reconciliation leaves a coherent lock state', async () => {
      const taskId = await insertTask({
        status: 'pending',
        lockStatus: 'claimed',
        ownerSessionId: 'expired-session',
        lockExpiresAt: new Date(Date.now() - 60_000).toISOString(),
      });
      const [claim, reconciled] = await Promise.all([
        claimTask({ taskId, agentId: 'fresh-agent', agentName: 'Fresh Agent', sessionId: 'fresh-session', projectSlug }, databaseUrl),
        reconcileStaleLocks(databaseUrl),
      ]);
      assert.equal(reconciled.ok, true);
      const row = await client.query(
        'SELECT status, lock_status, owner_session_id, lock_expires_at FROM browser_tasks WHERE id = $1',
        [taskId],
      );
      assert.notDeepEqual(
        [row.rows[0].status, row.rows[0].lock_status],
        ['pending', 'claimed'],
      );
      if (claim.ok) {
        assert.equal(row.rows[0].status, 'in_progress');
        assert.equal(row.rows[0].lock_status, 'claimed');
        assert.equal(row.rows[0].owner_session_id, 'fresh-session');
        assert.ok(row.rows[0].lock_expires_at);
      } else {
        assert.equal(row.rows[0].status, 'pending');
        assert.equal(row.rows[0].lock_status, 'unclaimed');
        assert.equal(row.rows[0].owner_session_id, null);
      }
    });

    await t.test('reconciliation is idempotent and preserves fresh locks', async () => {
      const staleId = await insertTask({
        status: 'in_progress',
        lockStatus: 'claimed',
        ownerSessionId: 'stale-session',
        lockExpiresAt: new Date(Date.now() - 60_000).toISOString(),
      });
      const freshId = await insertTask({
        status: 'in_progress',
        lockStatus: 'claimed',
        ownerSessionId: 'fresh-session',
        lockExpiresAt: new Date(Date.now() + 60_000).toISOString(),
      });
      const first = await reconcileStaleLocks(databaseUrl);
      const second = await reconcileStaleLocks(databaseUrl);
      assert.equal(first.ok, true);
      assert.equal(second.ok, true);
      if (first.ok) assert.equal(first.resetCount, 1);
      if (second.ok) assert.equal(second.resetCount, 0);

      const rows = await client.query(
        'SELECT id, status, lock_status, owner_session_id FROM browser_tasks WHERE id = ANY($1::uuid[]) ORDER BY id',
        [[staleId, freshId]],
      );
      const stale = rows.rows.find((row) => row.id === staleId);
      const fresh = rows.rows.find((row) => row.id === freshId);
      assert.deepEqual(
        [stale.status, stale.lock_status, stale.owner_session_id],
        ['pending', 'unclaimed', null],
      );
      assert.deepEqual(
        [fresh.status, fresh.lock_status, fresh.owner_session_id],
        ['in_progress', 'claimed', 'fresh-session'],
      );
    });
  } finally {
    await client.query('DELETE FROM browser_tasks WHERE project_id = $1', [projectId]).catch(() => undefined);
    await client.query('DELETE FROM projects WHERE id = $1', [projectId]).catch(() => undefined);
    await client.end().catch(() => undefined);
    await closeBrowserTaskPool().catch(() => undefined);
  }
});
