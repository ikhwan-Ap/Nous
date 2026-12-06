import test from 'node:test';
import assert from 'node:assert/strict';
import { replayAcpTranscript } from './acp-replay';
import { applyAcpUpdate } from './acp-desk';

const EXEC = 'desktop.exec.replay';

function line(message: unknown): string {
  return JSON.stringify(message);
}

const TRANSCRIPT = [
  line({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId: 'acp-1',
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Reading ' } },
    },
  }),
  line({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId: 'acp-1',
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'the README.' } },
    },
  }),
  line({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId: 'acp-1',
      update: {
        sessionUpdate: 'plan',
        entries: [
          { content: 'Read README.md', status: 'in_progress' },
          { content: 'List top-level folders', status: 'pending' },
        ],
      },
    },
  }),
  line({
    jsonrpc: '2.0',
    method: 'session/request_permission',
    params: { sessionId: 'acp-1', toolCall: { title: 'Read README.md' } },
  }),
  line({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId: 'acp-1',
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'call-1',
        title: 'Read README.md',
        kind: 'read',
        status: 'in_progress',
        locations: [{ path: 'README.md' }],
      },
    },
  }),
  line({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId: 'acp-1',
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call-1',
        title: 'Read README.md',
        kind: 'read',
        status: 'completed',
        locations: [{ path: 'README.md' }],
      },
    },
  }),
];

test('a recorded ACP transcript becomes one readable thread', () => {
  const [thread] = replayAcpTranscript(TRANSCRIPT, EXEC);
  assert.ok(thread);
  assert.equal(thread.messages[0]?.text, 'Reading the README.');
  assert.equal(thread.plan.length, 2);
  assert.equal(thread.plan[0]?.status, 'in_progress');
  assert.equal(thread.permissions[0]?.title, 'Read README.md');
  assert.equal(thread.permissions[0]?.decision, 'pending');
  assert.equal(thread.tools.length, 1);
  assert.equal(thread.tools[0]?.status, 'completed');
  assert.equal(thread.tools[0]?.target, 'README.md');
  assert.equal(thread.files[0]?.path, 'README.md');
  assert.equal(thread.step, '');
});

const CURSOR = [
  line({ jsonrpc: '2.0', id: 3, method: 'session/set_config_option', params: { sessionId: 'acp-cursor', configId: 'model', value: 'gpt-5' } }),
  line({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'acp-cursor', update: { sessionUpdate: 'session_info_update', title: 'Read the README' } } }),
  line({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'acp-cursor', update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Checking the workspace.' } } } }),
  line({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'acp-cursor', update: { sessionUpdate: 'tool_call', toolCallId: 'read-1', kind: 'read', title: 'Read README.md', status: 'completed', locations: [{ path: 'README.md' }] } } }),
  line({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'acp-cursor', update: { sessionUpdate: 'tool_call_update', toolCallId: 'edit-1', kind: 'edit', title: 'Edit README.md', status: 'completed', locations: [{ path: 'README.md' }], content: [{ type: 'diff', path: 'README.md', oldText: 'old', newText: 'new' }], rawOutput: { sha: 'abc123def456' } } } }),
  line({ jsonrpc: '2.0', id: 4, method: 'session/request_permission', params: { sessionId: 'acp-cursor', toolCall: { title: 'Edit README.md' }, options: [{ optionId: 'allow' }, { optionId: 'reject' }] } }),
  line({ jsonrpc: '2.0', id: 5, method: 'session/cancel', params: { sessionId: 'acp-cursor' } }),
];

test('a cursor sequence keeps model, thought, opened file, diff, sha, permission, cancel, and load', () => {
  const [cancelled] = replayAcpTranscript(CURSOR, EXEC);
  assert.equal(cancelled?.model, 'gpt-5');
  assert.equal(cancelled?.title, 'Read the README');
  assert.equal(cancelled?.messages[0]?.role, 'thought');
  assert.equal(cancelled?.messages[0]?.text, 'Checking the workspace.');
  assert.equal(cancelled?.files.find((file) => file.status === 'opened')?.path, 'README.md');
  const edit = cancelled?.tools.find((tool) => tool.id === 'edit-1');
  assert.equal(edit?.diff?.includes('+new'), true);
  assert.equal(edit?.sha, 'abc123def456');
  assert.equal(cancelled?.permissions[0]?.decision, 'pending');
  assert.equal(cancelled?.status, 'interrupted');
  const [thread] = replayAcpTranscript([
    ...CURSOR,
    line({ jsonrpc: '2.0', id: 6, method: 'session/load', params: { sessionId: 'acp-cursor' } }),
  ], EXEC);
  assert.equal(thread?.status, 'waiting');
  assert.equal(thread?.tools.find((tool) => tool.id === 'edit-1')?.sha, 'abc123def456');
});

test('cancel is a status the desk can show without inventing a transcript', () => {
  const started = replayAcpTranscript(TRANSCRIPT, EXEC);
  const [thread] = applyAcpUpdate(started, {
    executionId: EXEC,
    kind: 'status',
    status: 'interrupted',
  });
  assert.equal(thread?.status, 'interrupted');
  assert.equal(thread?.messages[0]?.text, 'Reading the README.');
});
