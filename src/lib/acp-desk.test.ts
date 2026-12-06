import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyAcpUpdate,
  describeAcpRefusal,
  recordedForExecution,
  replaceThreads,
} from './acp-desk';

test('chunks from the agent append onto one message and a tool stays one row', () => {
  let threads = applyAcpUpdate([], {
    executionId: 'desktop.exec.1',
    kind: 'message',
    role: 'agent',
    text: 'Hel',
    status: 'running',
  });
  threads = applyAcpUpdate(threads, {
    executionId: 'desktop.exec.1',
    kind: 'message',
    role: 'agent',
    text: 'lo',
    status: 'running',
  });
  threads = applyAcpUpdate(threads, {
    executionId: 'desktop.exec.1',
    kind: 'tool',
    toolId: 't1',
    toolName: 'edit',
    title: 'Edit adapter',
    status: 'in_progress',
    path: 'src/lib/api.ts',
  });
  threads = applyAcpUpdate(threads, {
    executionId: 'desktop.exec.1',
    kind: 'tool',
    toolId: 't1',
    toolName: 'edit',
    title: 'Edit adapter',
    status: 'completed',
    path: 'src/lib/api.ts',
  });
  threads = applyAcpUpdate(threads, {
    executionId: 'desktop.exec.1',
    kind: 'plan',
    entries: [{ title: 'Read the seam', status: 'completed' }],
    status: 'running',
  });
  assert.equal(threads.length, 1);
  assert.equal(threads[0]?.messages[0]?.text, 'Hello');
  assert.equal(threads[0]?.tools.length, 1);
  assert.equal(threads[0]?.tools[0]?.status, 'completed');
  assert.equal(threads[0]?.files[0]?.path, 'src/lib/api.ts');
  assert.equal(threads[0]?.plan[0]?.title, 'Read the seam');
});

test('a snapshot replaces the live list and evidence is matched by execution', () => {
  const threads = replaceThreads([{
    executionId: 'desktop.exec.2',
    title: 'Inspect',
    status: 'waiting',
    harness: 'grok-build',
    messages: [{ role: 'user', text: 'Look' }],
    tools: [],
    plan: [],
    files: [],
  }]);
  assert.equal(threads[0]?.title, 'Inspect');
  const recorded = recordedForExecution([
    { id: '1', label: 'Agent reply', status: 'completed', time: null, executionId: 'desktop.exec.2' },
    { id: '2', label: 'Other', time: null, executionId: 'desktop.exec.9' },
  ], 'desktop.exec.2');
  assert.deepEqual(recorded.map((entry) => entry.id), ['1']);
});

test('auth and a missing binary name the owner action', () => {
  assert.match(describeAcpRefusal('auth_required', 'grok-build') ?? '', /grok login --device-auth/);
  assert.match(describeAcpRefusal('auth_required', 'cursor-agent') ?? '', /NO_OPEN_BROWSER=1 cursor-agent login/);
  assert.match(describeAcpRefusal('auth_required', 'agy') ?? '', /agy acp --login/);
  assert.match(describeAcpRefusal('auth_required', 'agy') ?? '', /Authentication required/);
  assert.match(describeAcpRefusal('harness_missing', 'grok-build') ?? '', /not on PATH/);
  assert.equal(describeAcpRefusal(null, 'grok-build'), null);
});
