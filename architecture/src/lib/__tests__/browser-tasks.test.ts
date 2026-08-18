import test from 'node:test';
import assert from 'node:assert/strict';
import {
  claimTask,
  createTask,
  heartbeat,
  listTasks,
  reconcileStaleLocks,
  releaseTask,
  updateTaskStatus,
} from '../browser-tasks/index.js';

const FAKE_SLUG = 'nous';

test('browser task store returns clear DB unavailable errors', async () => {
  const old = process.env.NOUS_DATABASE_URL;
  delete process.env.NOUS_DATABASE_URL;
  try {
    const created = await createTask({ selectionId: '00000000-0000-0000-0000-000000000001', instruction: 'test', createdBy: 'PM', projectSlug: FAKE_SLUG });
    assert.equal(created.ok, false);
    if (!created.ok) assert.equal(created.error.code, 'TASK_DB_UNAVAILABLE');

    const claimed = await claimTask({ taskId: '00000000-0000-0000-0000-000000000001', agentId: 'a', agentName: 'Agent', sessionId: 's', projectSlug: FAKE_SLUG });
    assert.equal(claimed.ok, false);
    if (!claimed.ok) assert.equal(claimed.error.code, 'TASK_DB_UNAVAILABLE');

    const listed = await listTasks({ projectSlug: FAKE_SLUG });
    assert.equal(listed.ok, false);
    if (!listed.ok) assert.equal(listed.error.code, 'TASK_DB_UNAVAILABLE');
  } finally {
    if (old === undefined) delete process.env.NOUS_DATABASE_URL;
    else process.env.NOUS_DATABASE_URL = old;
  }
});

test('browser task status helpers return clear DB unavailable errors', async () => {
  const old = process.env.NOUS_DATABASE_URL;
  delete process.env.NOUS_DATABASE_URL;
  try {
    const updated = await updateTaskStatus({ taskId: '00000000-0000-0000-0000-000000000001', status: 'done', sessionId: 'session', projectSlug: FAKE_SLUG });
    assert.equal(updated.ok, false);
    if (!updated.ok) assert.equal(updated.error.code, 'TASK_DB_UNAVAILABLE');

    const beat = await heartbeat('00000000-0000-0000-0000-000000000001', 'session', FAKE_SLUG);
    assert.equal(beat.ok, false);
    if (!beat.ok) assert.equal(beat.error.code, 'TASK_DB_UNAVAILABLE');

    const released = await releaseTask('00000000-0000-0000-0000-000000000001', 'session', FAKE_SLUG);
    assert.equal(released.ok, false);
    if (!released.ok) assert.equal(released.error.code, 'TASK_DB_UNAVAILABLE');

    const reconciled = await reconcileStaleLocks();
    assert.equal(reconciled.ok, false);
    if (!reconciled.ok) assert.equal(reconciled.error.code, 'TASK_DB_UNAVAILABLE');
  } finally {
    if (old === undefined) delete process.env.NOUS_DATABASE_URL;
    else process.env.NOUS_DATABASE_URL = old;
  }
});
