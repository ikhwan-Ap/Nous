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

const AGY_CURSOR = [
  line({ jsonrpc: '2.0', id: 3, method: 'session/set_config_option', params: { sessionId: 'acp-agy', configId: 'model', value: 'gemini-pro-orchestrator' } }),
  line({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'acp-agy', update: { sessionUpdate: 'session_info_update', title: 'Read the README' } } }),
  line({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'acp-agy', update: { sessionUpdate: 'usage_update', used: 1200, size: 100000 } } }),
  line({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'acp-agy', update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Checking the workspace.' } } } }),
  line({ jsonrpc: '2.0', id: 4, method: 'session/request_permission', params: { sessionId: 'acp-agy', toolCall: { title: 'Read README.md' }, options: [{ optionId: 'allow' }, { optionId: 'reject' }] } }),
  line({ jsonrpc: '2.0', id: 5, method: 'session/cancel', params: { sessionId: 'acp-agy' } }),
];

test('agy and cursor sequences keep model, title, usage, permission, cancel, and load', () => {
  const [cancelled] = replayAcpTranscript(AGY_CURSOR, EXEC);
  assert.equal(cancelled?.model, 'gemini-pro-orchestrator');
  assert.equal(cancelled?.title, 'Read the README');
  assert.equal(cancelled?.usage, '1200/100000');
  assert.equal(cancelled?.messages[0]?.role, 'thought');
  assert.equal(cancelled?.permissions[0]?.decision, 'pending');
  assert.equal(cancelled?.status, 'interrupted');
  const [thread] = replayAcpTranscript([
    ...AGY_CURSOR,
    line({ jsonrpc: '2.0', id: 6, method: 'session/load', params: { sessionId: 'acp-agy' } }),
  ], EXEC);
  assert.equal(thread?.status, 'waiting');
  const hidden = replayAcpTranscript([
    line({ jsonrpc: '2.0', id: 1, method: 'session/set_config_option', params: { configId: 'model', value: 'claude-sonnet' } }),
  ], EXEC);
  assert.equal(hidden.length, 0);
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
