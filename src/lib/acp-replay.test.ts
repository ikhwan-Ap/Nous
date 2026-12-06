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
