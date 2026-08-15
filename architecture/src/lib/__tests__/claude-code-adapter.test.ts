import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { mapClaudeCodeHook, type ClaudeHookInput } from '../integrations/claude-code-adapter.js';
import { validateEventEnvelope } from '../lifecycle/contracts.js';
import { digestBoundedFile, fingerprintChangedFile, ingestClaudeHook, runClaudeHookCli } from '../../cli/claude-hook-ingest.js';

const now = '2026-08-14T10:00:00.000Z';
const common = { session_id: 'session-1', transcript_path: 'C:/private/transcript.jsonl', cwd: 'D:/repo' };

function mapped(input: ClaudeHookInput, changedFile?: { path: string; digest: string }) {
  const result = mapClaudeCodeHook(input, { projectId: 'hermes', receivedAt: now, changedFile });
  assert.equal(result.status, 'mapped');
  if (result.status !== 'mapped') throw new Error('expected mapped');
  for (const envelope of result.envelopes) assert.deepEqual(validateEventEnvelope(envelope), { ok: true });
  return result.envelopes;
}

test('maps the ratified Claude hook subset to valid lifecycle envelopes', () => {
  const fixtures: ClaudeHookInput[] = [
    { ...common, hook_event_name: 'SessionStart', source: 'startup' },
    { ...common, hook_event_name: 'PostToolUse', prompt_id: 'prompt-1', tool_name: 'Bash', tool_use_id: 'tool-1', tool_input: { command: 'npm test' }, tool_response: { output: 'secret' } },
    { ...common, hook_event_name: 'SubagentStop', prompt_id: 'prompt-1', agent_id: 'agent-1', agent_type: 'general-purpose', last_assistant_message: 'private' },
    { ...common, hook_event_name: 'Stop', prompt_id: 'prompt-1', last_assistant_message: 'private', stop_hook_active: false },
    { ...common, hook_event_name: 'PreCompact', prompt_id: 'prompt-1', trigger: 'auto' },
    { ...common, hook_event_name: 'SessionEnd', reason: 'logout' },
  ];
  const expected = ['host:session:started', 'host:tool:completed', 'host:agent:run:finished', 'host:turn:completed', 'host:context:compacting', 'host:session:ended'];
  assert.deepEqual(fixtures.flatMap((fixture) => mapped(fixture).map((event) => event.type)), expected);
});

test('captures optional model and bounded tool duration without raw host data', () => {
  const session = mapped({
    ...common,
    hook_event_name: 'SessionStart',
    source: 'startup',
    model: 'claude-opus-5',
  })[0];
  assert.equal(session.payload.model, 'claude-opus-5');

  const tool = mapped({
    ...common,
    hook_event_name: 'PostToolUse',
    prompt_id: 'prompt-1',
    tool_name: 'Read',
    tool_use_id: 'tool-duration',
    duration_ms: 321,
    tool_response: { output: 'private' },
  })[0];
  assert.equal(tool.payload.durationMs, 321);
  assert.doesNotMatch(JSON.stringify(tool.payload), /private|tool_response/i);
});

test('ignores invalid optional duration instead of persisting unbounded values', () => {
  for (const duration_ms of [-1, Number.POSITIVE_INFINITY, '321']) {
    const event = mapped({
      ...common,
      hook_event_name: 'PostToolUse',
      prompt_id: 'prompt-1',
      tool_name: 'Read',
      tool_use_id: `tool-duration-${String(duration_ms)}`,
      duration_ms: duration_ms as unknown as number,
    })[0];
    assert.equal('durationMs' in event.payload, false);
  }
});

test('Edit and Write completion emit bounded file fingerprints without content', () => {
  const events = mapped(
    { ...common, hook_event_name: 'PostToolUse', prompt_id: 'prompt-1', tool_name: 'Edit', tool_use_id: 'tool-2', tool_input: { file_path: 'src/a.ts', new_string: 'private source' }, tool_response: { filePath: 'src/a.ts', output: 'secret-tool-body' } },
    { path: 'src/a.ts', digest: 'a'.repeat(64) },
  );
  assert.deepEqual(events.map((event) => event.type), ['host:tool:completed', 'host:file:changed']);
  const serialized = JSON.stringify(events);
  assert.doesNotMatch(serialized, /private source|transcript|tool_response|secret-tool-body|new_string/i);
  assert.deepEqual(events[1].payload, { path: 'src/a.ts', digest: 'a'.repeat(64) });
});

test('stable host facts produce stable idempotency across retries', () => {
  const input: ClaudeHookInput = { ...common, hook_event_name: 'PostToolUse', prompt_id: 'prompt-1', tool_name: 'Read', tool_use_id: 'tool-3', tool_input: { file_path: 'README.md' } };
  const first = mapped(input)[0];
  const second = mapClaudeCodeHook(input, { projectId: 'hermes', receivedAt: '2026-08-14T10:01:00.000Z' });
  assert.equal(second.status, 'mapped');
  if (second.status !== 'mapped') return;
  assert.equal(first.idempotencyKey, second.envelopes[0].idempotencyKey);
  assert.equal(first.hostEventId, second.envelopes[0].hostEventId);
});

test('unsupported and privacy-sensitive hooks produce no event', () => {
  for (const hook_event_name of ['UserPromptSubmit', 'Notification', 'PreToolUse', 'Unknown']) {
    const result = mapClaudeCodeHook({ ...common, hook_event_name, prompt: 'private' }, { projectId: 'hermes', receivedAt: now });
    assert.equal(result.status, 'ignored');
  }
});

test('supported hooks without stable identity fail closed', () => {
  const result = mapClaudeCodeHook({ ...common, hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: {} }, { projectId: 'hermes', receivedAt: now });
  assert.deepEqual(result, { status: 'failed', error: 'missing_tool_use_id' });
});

test('ingest appends mapped envelopes and reports success or dedupe honestly', async () => {
  const input: ClaudeHookInput = { ...common, hook_event_name: 'PostToolUse', prompt_id: 'prompt-1', tool_name: 'Read', tool_use_id: 'tool-4', tool_input: {} };
  let calls = 0;
  const success = await ingestClaudeHook(input, {
    projectId: 'hermes',
    receivedAt: now,
    append: async () => ({ ok: true, status: 'success', eventId: `event-${++calls}`, event: input as never }),
  });
  assert.deepEqual(success, { status: 'success', eventIds: ['event-1'] });

  const deduped = await ingestClaudeHook(input, {
    projectId: 'hermes',
    receivedAt: now,
    append: async () => ({ ok: true, status: 'deduped', eventId: 'event-1' }),
  });
  assert.deepEqual(deduped, { status: 'deduped', eventIds: ['event-1'] });
});

test('Stop continuation and completion observations remain distinct but retry-stable', () => {
  const input: ClaudeHookInput = { ...common, hook_event_name: 'Stop', prompt_id: 'prompt-stop' };
  const completed = mapped({ ...input, stop_hook_active: false })[0];
  const continued = mapped({ ...input, stop_hook_active: true })[0];
  const retried = mapped({ ...input, stop_hook_active: true })[0];
  assert.notEqual(completed.idempotencyKey, continued.idempotencyKey);
  assert.equal(continued.idempotencyKey, retried.idempotencyKey);
});

test('turn and compaction hooks require prompt identity and remain distinct across prompts', () => {
  for (const input of [
    { ...common, hook_event_name: 'Stop' },
    { ...common, hook_event_name: 'PreCompact', trigger: 'auto' },
  ]) assert.equal(mapClaudeCodeHook(input, { projectId: 'hermes', receivedAt: now }).status, 'failed');

  for (const input of [
    { ...common, hook_event_name: 'Stop' },
    { ...common, hook_event_name: 'PreCompact', trigger: 'auto' },
  ]) {
    const first = mapped({ ...input, prompt_id: 'prompt-1' })[0];
    const second = mapped({ ...input, prompt_id: 'prompt-2' })[0];
    assert.notEqual(first.idempotencyKey, second.idempotencyKey);
  }
});

test('project identity participates in global event idempotency', () => {
  const input: ClaudeHookInput = { ...common, hook_event_name: 'PostToolUse', tool_name: 'Read', tool_use_id: 'tool-cross-project' };
  const first = mapClaudeCodeHook(input, { projectId: 'hermes-a', receivedAt: now });
  const second = mapClaudeCodeHook(input, { projectId: 'hermes-b', receivedAt: now });
  assert.equal(first.status, 'mapped');
  assert.equal(second.status, 'mapped');
  if (first.status !== 'mapped' || second.status !== 'mapped') return;
  assert.notEqual(first.envelopes[0].idempotencyKey, second.envelopes[0].idempotencyKey);
});

test('bounded file digest rejects bytes beyond the configured ceiling', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nous-hook-bound-'));
  try {
    const path = join(root, 'file.ts');
    await writeFile(path, '12345', 'utf8');
    assert.equal(await digestBoundedFile(path, 4), undefined);
    assert.equal(await digestBoundedFile(path, 5), createHash('sha256').update('12345').digest('hex'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('file fingerprints are computed from successful Edit and Write inputs only', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nous-hook-'));
  try {
    const path = join(root, 'file.ts');
    await writeFile(path, 'bounded source', 'utf8');
    const input: ClaudeHookInput = { ...common, cwd: root, hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_use_id: 'tool-file', tool_input: { file_path: 'file.ts' } };
    assert.deepEqual(await fingerprintChangedFile(input), {
      path: 'file.ts',
      digest: createHash('sha256').update('bounded source').digest('hex'),
    });
    assert.equal(await fingerprintChangedFile({ ...input, tool_name: 'Read' }), undefined);
    assert.equal(await fingerprintChangedFile({ ...input, tool_input: { file_path: '../outside.ts' } }), undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('invalid caller-supplied file fingerprints fail closed', () => {
  const input: ClaudeHookInput = { ...common, hook_event_name: 'PostToolUse', tool_name: 'Write', tool_use_id: 'tool-invalid-file' };
  for (const changedFile of [
    { path: '../secret.ts', digest: 'a'.repeat(64) },
    { path: 'src/a.ts', digest: 'private source' },
  ]) {
    assert.equal(mapClaudeCodeHook(input, { projectId: 'hermes', receivedAt: now, changedFile }).status, 'failed');
  }
});

test('mapper failures report no committed event ids', async () => {
  const result = await ingestClaudeHook(
    { ...common, hook_event_name: 'PostToolUse', tool_name: 'Read' },
    { projectId: 'hermes', receivedAt: now },
  );
  assert.deepEqual(result, { status: 'failed', error: 'missing_tool_use_id', eventIds: [] });
});

test('partial multi-envelope delivery preserves committed event ids', async () => {
  const input: ClaudeHookInput = { ...common, hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_use_id: 'tool-partial' };
  let call = 0;
  const result = await ingestClaudeHook(input, {
    projectId: 'hermes',
    receivedAt: now,
    changedFile: { path: 'src/a.ts', digest: 'a'.repeat(64) },
    append: async (event) => ++call === 1
      ? { ok: true, status: 'success', eventId: 'event-1', event }
      : { ok: false, status: 'degraded', error: 'database_unavailable' },
  });
  assert.deepEqual(result, { status: 'degraded', error: 'database_unavailable', eventIds: ['event-1'] });
});

test('CLI observer stays silent and non-blocking for ingest outcomes', async () => {
  const input = JSON.stringify({ ...common, hook_event_name: 'PostToolUse', tool_name: 'Read', tool_use_id: 'tool-cli' });
  for (const result of [
    { status: 'success' as const, eventIds: ['1'] },
    { status: 'deduped' as const, eventIds: ['1'] },
    { status: 'degraded' as const, error: 'database_unavailable', eventIds: [] },
    { status: 'failed' as const, error: 'invalid_event', eventIds: [] },
  ]) {
    const calls: string[] = [];
    const output = await runClaudeHookCli(input, async () => result, async () => { calls.push('closed'); });
    assert.deepEqual(output, { exitCode: 0, stdout: '', stderr: '' });
    assert.deepEqual(calls, ['closed']);
  }
  const calls: string[] = [];
  assert.deepEqual(
    await runClaudeHookCli('{private malformed json', undefined, async () => { calls.push('closed'); }),
    { exitCode: 0, stdout: '', stderr: '' },
  );
  assert.deepEqual(calls, ['closed']);
});
