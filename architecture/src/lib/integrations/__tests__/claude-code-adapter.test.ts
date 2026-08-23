import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { mapClaudeCodeHook, type ClaudeHookInput } from '../claude-code-adapter.js';
import { validateEventEnvelope } from '../../lifecycle/contracts.js';
import { digestBoundedFile, fingerprintChangedFile, ingestClaudeHook, renderSessionStartContext, runClaudeHookCli } from '../../../cli/claude-hook-ingest.js';

const now = '2026-08-14T10:00:00.000Z';
const common = { session_id: 'session-1', transcript_path: 'C:/private/transcript.jsonl', cwd: 'D:/repo' };

function mapped(input: ClaudeHookInput, changedFile?: { path: string; digest: string }) {
  const result = mapClaudeCodeHook(input, { projectId: 'nous', receivedAt: now, changedFile });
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

test('SessionStart persists bounded host facts without raw cwd or model', () => {
  const input: ClaudeHookInput = {
    ...common,
    hook_event_name: 'SessionStart',
    source: 'startup',
    model: 'claude-opus-5',
    permission_mode: 'acceptEdits',
  };
  const session = mapped(input)[0];
  assert.deepEqual(session.payload, { source: 'startup', permissionMode: 'acceptEdits' });
  assert.doesNotMatch(JSON.stringify(session), /D:\/repo|claude-opus-5/);

  // Dropping raw fields must not change host-derived identity.
  const retried = mapClaudeCodeHook(input, { projectId: 'nous', receivedAt: '2026-08-14T11:00:00.000Z' });
  assert.equal(retried.status, 'mapped');
  if (retried.status !== 'mapped') return;
  assert.equal(session.idempotencyKey, retried.envelopes[0].idempotencyKey);
  assert.equal(session.hostEventId, retried.envelopes[0].hostEventId);

  const other = mapped({ ...input, cwd: 'D:/elsewhere', model: 'claude-haiku-9' })[0];
  assert.equal(other.idempotencyKey, session.idempotencyKey);
});

test('captures bounded tool duration without raw host data', () => {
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
  const second = mapClaudeCodeHook(input, { projectId: 'nous', receivedAt: '2026-08-14T10:01:00.000Z' });
  assert.equal(second.status, 'mapped');
  if (second.status !== 'mapped') return;
  assert.equal(first.idempotencyKey, second.envelopes[0].idempotencyKey);
  assert.equal(first.hostEventId, second.envelopes[0].hostEventId);
});

test('unsupported and privacy-sensitive hooks produce no event', () => {
  for (const hook_event_name of ['UserPromptSubmit', 'Notification', 'PreToolUse', 'Unknown']) {
    const result = mapClaudeCodeHook({ ...common, hook_event_name, prompt: 'private' }, { projectId: 'nous', receivedAt: now });
    assert.equal(result.status, 'ignored');
  }
});

test('supported hooks without stable identity fail closed', () => {
  const result = mapClaudeCodeHook({ ...common, hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: {} }, { projectId: 'nous', receivedAt: now });
  assert.deepEqual(result, { status: 'failed', error: 'missing_tool_use_id' });
});

test('ingest appends mapped envelopes and reports success or dedupe honestly', async () => {
  const input: ClaudeHookInput = { ...common, hook_event_name: 'PostToolUse', prompt_id: 'prompt-1', tool_name: 'Read', tool_use_id: 'tool-4', tool_input: {} };
  let calls = 0;
  const success = await ingestClaudeHook(input, {
    projectId: 'nous',
    receivedAt: now,
    append: async () => ({ ok: true, status: 'success', eventId: `event-${++calls}`, event: input as never }),
  });
  assert.deepEqual(success, { status: 'success', eventIds: ['event-1'] });

  const deduped = await ingestClaudeHook(input, {
    projectId: 'nous',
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
  ]) assert.equal(mapClaudeCodeHook(input, { projectId: 'nous', receivedAt: now }).status, 'failed');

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
  const first = mapClaudeCodeHook(input, { projectId: 'nous-a', receivedAt: now });
  const second = mapClaudeCodeHook(input, { projectId: 'nous-b', receivedAt: now });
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
    assert.equal(mapClaudeCodeHook(input, { projectId: 'nous', receivedAt: now, changedFile }).status, 'failed');
  }
});

test('mapper failures report no committed event ids', async () => {
  const result = await ingestClaudeHook(
    { ...common, hook_event_name: 'PostToolUse', tool_name: 'Read' },
    { projectId: 'nous', receivedAt: now },
  );
  assert.deepEqual(result, { status: 'failed', error: 'missing_tool_use_id', eventIds: [] });
});

test('partial multi-envelope delivery preserves committed event ids', async () => {
  const input: ClaudeHookInput = { ...common, hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_use_id: 'tool-partial' };
  let call = 0;
  const result = await ingestClaudeHook(input, {
    projectId: 'nous',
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
  const env = { NOUS_PROJECT_ID: 'nous', NOUS_HOOK_DATABASE_URL: 'postgres://hook-db' };
  for (const result of [
    { status: 'success' as const, eventIds: ['1'] },
    { status: 'deduped' as const, eventIds: ['1'] },
    { status: 'degraded' as const, error: 'database_unavailable', eventIds: [] },
    { status: 'failed' as const, error: 'invalid_event', eventIds: [] },
  ]) {
    const calls: string[] = [];
    const output = await runClaudeHookCli(input, async () => result, async () => { calls.push('closed'); }, env);
    assert.deepEqual(output, { exitCode: 0, stdout: '', stderr: '' });
    assert.deepEqual(calls, ['closed']);
  }
  const calls: string[] = [];
  assert.deepEqual(
    await runClaudeHookCli('{private malformed json', undefined, async () => { calls.push('closed'); }, env),
    { exitCode: 0, stdout: '', stderr: '' },
  );
  assert.deepEqual(calls, ['closed']);
});

test('CLI requires explicit NOUS_HOOK_DATABASE_URL and validated NOUS_PROJECT_ID', async () => {
  const input = JSON.stringify({ ...common, hook_event_name: 'PostToolUse', tool_name: 'Read', tool_use_id: 'tool-hook-url' });
  const captured: Array<{ projectId?: unknown; databaseUrl?: unknown }> = [];
  let fingerprints = 0;
  const output = await runClaudeHookCli(
    input,
    async (_event, options) => {
      captured.push({ projectId: options.projectId, databaseUrl: options.databaseUrl });
      return { status: 'ignored' as const };
    },
    async () => undefined,
    { NOUS_PROJECT_ID: 'my-project', NOUS_HOOK_DATABASE_URL: 'postgres://hook-db' },
    async () => { fingerprints += 1; return undefined; },
  );
  assert.deepEqual(output, { exitCode: 0, stdout: '', stderr: '' });
  assert.deepEqual(captured, [{ projectId: 'my-project', databaseUrl: 'postgres://hook-db' }]);
  assert.equal(fingerprints, 1);
});

test('CLI never reads NOUS_DATABASE_URL or NOUS_WORKER_DATABASE_URL', async () => {
  const input = JSON.stringify({ ...common, hook_event_name: 'PostToolUse', tool_name: 'Read', tool_use_id: 'tool-dev-db' });
  let ingested = 0;
  let fingerprints = 0;
  const output = await runClaudeHookCli(
    input,
    async () => { ingested += 1; return { status: 'success', eventIds: ['1'] }; },
    async () => undefined,
    {
      NOUS_PROJECT_ID: 'nous',
      NOUS_DATABASE_URL: 'postgres://developer-db',
      NOUS_WORKER_DATABASE_URL: 'postgres://worker-db',
    },
    async () => { fingerprints += 1; return undefined; },
  );
  assert.deepEqual(output, { exitCode: 0, stdout: '', stderr: '' });
  assert.equal(ingested, 0);
  assert.equal(fingerprints, 0);
});

test('CLI never falls back to a hardcoded nous project id', async () => {
  const input = JSON.stringify({ ...common, hook_event_name: 'PostToolUse', tool_name: 'Read', tool_use_id: 'tool-no-project' });
  for (const env of [
    { NOUS_HOOK_DATABASE_URL: 'postgres://hook-db' },
    { NOUS_PROJECT_ID: '   ', NOUS_HOOK_DATABASE_URL: 'postgres://hook-db' },
    { NOUS_PROJECT_ID: 'bad!project', NOUS_HOOK_DATABASE_URL: 'postgres://hook-db' },
  ]) {
    let ingested = 0;
    let fingerprints = 0;
    const output = await runClaudeHookCli(
      input,
      async () => { ingested += 1; return { status: 'success', eventIds: ['1'] }; },
      async () => undefined,
      env,
      async () => { fingerprints += 1; return undefined; },
    );
    assert.deepEqual(output, { exitCode: 0, stdout: '', stderr: '' });
    assert.equal(ingested, 0);
    assert.equal(fingerprints, 0);
  }
});

test('ingest rejects invalid, blank, and non-string project ids before append', async () => {
  const input: ClaudeHookInput = { ...common, hook_event_name: 'PostToolUse', prompt_id: 'prompt-1', tool_name: 'Read', tool_use_id: 'tool-project' };
  for (const projectId of ['', '   ', 'bad!project', 123 as unknown as string]) {
    let appended = 0;
    const result = await ingestClaudeHook(input, {
      projectId,
      receivedAt: now,
      append: async () => { appended += 1; return { ok: true, status: 'success', eventId: 'event-1', event: input as never }; },
    });
    assert.deepEqual(result, { status: 'failed', error: 'invalid_project_id', eventIds: [] });
    assert.equal(appended, 0);
  }
});

test('ingest without injected append or hook url degrades without store fallback', async () => {
  const input: ClaudeHookInput = { ...common, hook_event_name: 'PostToolUse', prompt_id: 'prompt-1', tool_name: 'Read', tool_use_id: 'tool-no-url' };
  for (const databaseUrl of [undefined, '   ']) {
    const result = await ingestClaudeHook(input, { projectId: 'nous', receivedAt: now, databaseUrl });
    assert.deepEqual(result, { status: 'degraded', error: 'no_database_url', eventIds: [] });
  }
});

const resumeSummary = '## Next Safe Action\n- run focused tests';
const projectedResume = {
  publicationVersion: '1' as const,
  rendererVersion: '8',
  summary: resumeSummary,
  digest: createHash('sha256').update(resumeSummary).digest('hex'),
  sourceDigest: 'b'.repeat(64),
  tokens: 12,
  publishedEventId: '10',
  publishedAt: now,
};

const successfulSessionIngest: typeof ingestClaudeHook = async () => ({
  status: 'success',
  eventIds: ['session-event'],
});

test('SessionStart preserves host event ingestion while delivering resume context', async () => {
  const input: ClaudeHookInput = { ...common, hook_event_name: 'SessionStart', source: 'startup' };
  const ingested: ClaudeHookInput[] = [];
  const output = await runClaudeHookCli(JSON.stringify(input), async (received) => {
    ingested.push(received);
    return { status: 'success', eventIds: ['session-event'] };
  }, async () => undefined, {
    NOUS_PROJECT_ID: 'nous',
    NOUS_HOOK_DATABASE_URL: 'postgres://hook-db',
  }, async () => undefined, {
    readMainResume: async () => projectedResume,
    claimMainResumeDelivery: async () => true,
  });

  assert.deepEqual(ingested, [input]);
  assert.match(output.stdout, /run focused tests/);
});

test('Claude hook executable writes returned SessionStart context to stdout', async () => {
  const source = await readFile(new URL('../../../cli/claude-hook-ingest.ts', import.meta.url), 'utf8');
  assert.match(source, /if \(output\.stdout\) process\.stdout\.write\(output\.stdout\)/);
});

test('SessionStart renders final context before consuming its delivery claim', async () => {
  let summaryReads = 0;
  let claims = 0;
  const unstable = { ...projectedResume };
  Object.defineProperty(unstable, 'summary', {
    enumerable: true,
    get() {
      summaryReads += 1;
      if (summaryReads > 3) throw new Error('render failed');
      return resumeSummary;
    },
  });

  const output = await runClaudeHookCli(JSON.stringify({ ...common, hook_event_name: 'SessionStart' }), successfulSessionIngest, async () => undefined, {
    NOUS_PROJECT_ID: 'nous',
    NOUS_HOOK_DATABASE_URL: 'postgres://hook-db',
  }, async () => undefined, {
    readMainResume: async () => unstable,
    claimMainResumeDelivery: async () => { claims += 1; return true; },
  });

  assert.equal(claims, 0);
  assert.deepEqual(output, { exitCode: 0, stdout: '', stderr: '' });
});

test('main resume delivery migration stores identity metadata only', async () => {
  const migration = await readFile(new URL('../../../../db/migrations/2026-08-17_main_resume_delivery.sql', import.meta.url), 'utf8');
  const columns = [...migration.matchAll(/^\s{2}([a-z_]+)\s+[A-Z]/gm)].map((match) => match[1]);
  assert.deepEqual(columns, ['project_id', 'session_id', 'resume_digest', 'delivered_at']);
  assert.match(migration, /PRIMARY KEY \(project_id, session_id, resume_digest\)/);
  assert.match(migration, /resume_digest CHAR\(64\)/);
  assert.doesNotMatch(columns.join(' '), /\b(summary|payload|content|stdout|stderr|prompt|transcript)\b/i);
});

test('SessionStart exact correction normally trims once', () => {
  let trims = 0;
  const output = renderSessionStartContext(resumeSummary, {
    count: (text) => {
      if (text === '[Nous Nous — continuity only; revalidate live state.]\n') return 10;
      return text.includes(resumeSummary) ? 1600 : 1499;
    },
    trim: () => {
      trims += 1;
      return 'trimmed summary';
    },
  });
  assert.match(output, /trimmed summary$/);
  assert.equal(trims, 1);
});

test('SessionStart gives the first trim the full available summary budget', () => {
  const budgets: number[] = [];
  const output = renderSessionStartContext(resumeSummary, {
    count: (text) => text === '[Nous Nous — continuity only; revalidate live state.]\n' ? 10 : 1600,
    trim: (_text, maxTokens) => {
      budgets.push(maxTokens);
      return '';
    },
  });
  assert.equal(output, '');
  assert.deepEqual(budgets, [1489]);
});

test('SessionStart bounds final correction attempts', () => {
  let trims = 0;
  const output = renderSessionStartContext(resumeSummary, {
    count: (text) => text.startsWith('[Nous Nous') ? 1501 : 1490,
    trim: (text) => {
      trims += 1;
      return text.length > 1 ? text.slice(0, -1) : '';
    },
  });
  assert.equal(output, '');
  assert.ok(trims <= 8, `trimmed ${trims} times`);
});

test('SessionStart emits plain additional context once per durable project/session/digest delivery claim', async () => {  const input: ClaudeHookInput = { ...common, hook_event_name: 'SessionStart', source: 'startup' };
  const claims = new Set<string>();
  const claim = async (projectId: string, sessionId: string, digest: string) => {
    const key = `${projectId}:${sessionId}:${digest}`;
    if (claims.has(key)) return false;
    claims.add(key);
    return true;
  };
  const first = await runClaudeHookCli(JSON.stringify(input), undefined, async () => undefined, {
    NOUS_PROJECT_ID: 'nous',
    NOUS_HOOK_DATABASE_URL: 'postgres://hook-db',
  }, async () => undefined, {
    readMainResume: async () => projectedResume,
    claimMainResumeDelivery: claim,
  });
  assert.equal(first.exitCode, 0);
  assert.equal(first.stderr, '');
  assert.match(first.stdout, /^\[Nous Nous — continuity only; revalidate live state\.\]\n/);
  assert.match(first.stdout, /run focused tests/);

  const duplicate = await runClaudeHookCli(JSON.stringify(input), undefined, async () => undefined, {
    NOUS_PROJECT_ID: 'nous',
    NOUS_HOOK_DATABASE_URL: 'postgres://hook-db',
  }, async () => undefined, {
    readMainResume: async () => projectedResume,
    claimMainResumeDelivery: claim,
  });
  assert.equal(duplicate.stdout, '');
});

test('SessionStart exact-counts disclaimer plus dense summary and stays within 1500 tokens', async () => {
  const { countTokens } = await import('../../context/tokenizer.js');
  const dense = Array.from({ length: 1800 }, (_, index) => String.fromCodePoint(0x4e00 + index)).join('');
  const output = await runClaudeHookCli(JSON.stringify({ ...common, hook_event_name: 'SessionStart', source: 'compact' }), undefined, async () => undefined, {
    NOUS_PROJECT_ID: 'nous',
    NOUS_HOOK_DATABASE_URL: 'postgres://hook-db',
  }, async () => undefined, {
    readMainResume: async () => ({
      ...projectedResume,
      summary: dense,
      digest: createHash('sha256').update(dense).digest('hex'),
      tokens: 1490,
    }),
    claimMainResumeDelivery: async () => true,
  });
  assert.ok(countTokens(output.stdout) <= 1500, `got ${countTokens(output.stdout)} tokens`);
  assert.match(output.stdout, /^\[Nous Nous — continuity only; revalidate live state\.\]/);
});

test('SessionStart emits no context for corrupt projection, dedupe, or hook database failure', async () => {
  const input = JSON.stringify({ ...common, hook_event_name: 'SessionStart', source: 'resume' });
  for (const deps of [
    { readMainResume: async () => ({ ...projectedResume, digest: 'a'.repeat(64) }), claimMainResumeDelivery: async () => true },
    { readMainResume: async () => projectedResume, claimMainResumeDelivery: async () => false },
    { readMainResume: async () => { throw new Error('db unavailable'); }, claimMainResumeDelivery: async () => true },
  ]) {
    const output = await runClaudeHookCli(input, undefined, async () => undefined, {
      NOUS_PROJECT_ID: 'nous',
      NOUS_HOOK_DATABASE_URL: 'postgres://hook-db',
    }, async () => undefined, deps);
    assert.deepEqual(output, { exitCode: 0, stdout: '', stderr: '' });
  }
});
