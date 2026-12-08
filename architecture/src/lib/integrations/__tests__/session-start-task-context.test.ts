import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { writeHostEndpointHandoff } from '../host-endpoint-handoff.js';
import { compileTaskContext } from '../../context/task-context-compiler.js';
import { buildClaudeStartIntent } from '../claude-host-control-adapter.js';
import * as pickup from '../session-start-task-context.js';
test('the hook import graph contains no PostgreSQL driver', () => {
  const moduleUrl = new URL('../session-start-task-context.ts', import.meta.url).href;
  // Observe Node's actual evaluated dependency graph in a fresh process. This
  // catches CommonJS pg even through transitive TS imports without depending on
  // a bundler that could tree-shake away imports the live hook still evaluates.
  function loadedDrivers(url: string): string[] {
    const script = `import { createRequire } from 'node:module';
      await import(${JSON.stringify(url)});
      const cache = Object.keys(createRequire(import.meta.url).cache);
      process.stdout.write(JSON.stringify(cache.filter(path => /[\\\\/]node_modules[\\\\/]pg(?:-|[\\\\/])/.test(path))));`;
    const child = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script],
      { encoding: 'utf8', timeout: 7000, maxBuffer: 16384 });
    assert.equal(child.status, 0);
    assert.equal(child.stderr, '');
    return JSON.parse(child.stdout);
  }
  // Positive control: the previous import target really does load pg. An empty
  // cache caused by a broken probe cannot silently pass the absence assertion.
  assert.ok(loadedDrivers(new URL('../../context/mandatory-task-projection.ts', import.meta.url).href).length > 0);
  assert.deepEqual(loadedDrivers(moduleUrl), []);
});

const identity = { projectId: 'p1', sessionId: 's1', executionId: 'e1', taskId: 't1' };
const envIdentity = { NOUS_START_PROJECT_ID: 'p1', NOUS_START_SESSION_ID: 's1', NOUS_START_EXECUTION_ID: 'e1' };
const input = JSON.stringify({ hook_event_name: 'SessionStart', source: 'startup', session_id: 'cli-session-not-nous' });
function intent() {
  const compiled = compileTaskContext({
    projectId: 'p1', taskId: 't1', capsuleId: 'c1', capsuleGeneration: 1,
    dependencyDigest: 'b'.repeat(64), sourceStateDigest: `sha256:${'c'.repeat(64)}`,
    records: ['active_task', 'acceptance_criterion', 'scope_bound', 'stop_condition'].map((reason, i) => ({
      projectId: 'p1', recordId: i === 0 ? 't1' : `t1.${reason}`, version: 1, digest: String(i + 1).repeat(64),
      priority: 'P0', authorityClass: 'lifecycle_state', inclusionReasons: [reason], state: 'current',
    })),
  });
  assert.ok(compiled.ok);
  const value = buildClaudeStartIntent({ ...identity, state: 'admitted',
    taskContextIdentity: { capsuleId: 'c1', capsuleDigest: 'a'.repeat(64), capsuleGeneration: 1, dependencyDigest: 'b'.repeat(64) },
    taskContext: { contractVersion: 'context_mandatory_task_projection/v1', watermark: '1', compiled: compiled.value },
  });
  assert.ok(value?.schemaVersion === '2');
  return value;
}

async function endpoint(handler: (req: IncomingMessage, res: ServerResponse) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'nous-task-pickup-'));
  const server = createServer(handler);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  writeHostEndpointHandoff({ bind: '127.0.0.1', port: address.port, token: 'fixture-local-token' }, dir);
  return { env: { ...envIdentity, LOCALAPPDATA: dir }, async close() {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  } };
}
const args = ['--nous-root', process.cwd(), '--project-slug', 'nous', '--project-id', 'p1'];

async function run(env: Record<string, string | undefined>, raw = input) {
  assert.equal(typeof pickup.runSessionStartTaskContextCli, 'function', 'task pickup must have a hook caller');
  return pickup.runSessionStartTaskContextCli(raw, args, env);
}

test('task SessionStart delivers production V2 bytes through authenticated scoped loopback', async () => {
  const expected = intent();
  let calls = 0;
  const fixture = await endpoint((req, res) => {
    calls++;
    assert.equal(req.method, 'GET');
    assert.equal(req.url, '/api/host-control/start-context?executionId=e1');
    assert.equal(req.headers.authorization, 'Bearer fixture-local-token');
    assert.equal(req.headers['x-nous-session'], 's1', 'native CLI session_id is not a Nous session');
    res.end(JSON.stringify({ contractVersion: 'nous_local_host/v1', status: 'admitted', intent: expected }));
  });
  try {
    const result = await run(fixture.env);
    assert.equal(result?.exitCode, 0);
    assert.equal(result?.stderr, '');
    const hook = JSON.parse(result!.stdout).hookSpecificOutput;
    assert.equal(hook.hookEventName, 'SessionStart');
    assert.deepEqual(JSON.parse(hook.additionalContext), expected);
    assert.doesNotMatch(result!.stdout, /fixture-local-token|127\.0\.0\.1|Bearer/);
    assert.equal(calls, 1);
  } finally { await fixture.close(); }
});

test('absent correlation and non-start hooks do not collect task context', async () => {
  assert.equal(await run({}), null);
  assert.equal(await run(envIdentity, JSON.stringify({ hook_event_name: 'UserPromptSubmit' })), null);
  for (const source of ['resume', 'compact', undefined]) {
    const raw = JSON.stringify({ hook_event_name: 'SessionStart', source });
    assert.equal(await run({}, raw), null);
    const correlated = await run(envIdentity, raw);
    assert.ok(correlated, 'correlated wrong-source startup must explicitly fall back');
    assert.match(correlated.stdout, /mutation authority not established/,
      'a fresh-start correlation on another hook source cannot silently skip the task floor');
  }
});

test('missing or malformed scope falls back before any HTTP request', async () => {
  let calls = 0;
  const fixture = await endpoint((_req, res) => { calls++; res.end('{}'); });
  try {
    for (const env of [{ ...fixture.env, NOUS_START_SESSION_ID: undefined },
      { ...fixture.env, NOUS_START_EXECUTION_ID: 'e1\r\n' }, { ...fixture.env, NOUS_START_PROJECT_ID: 'foreign' }]) {
      const result = await run(env);
      assert.match(result!.stdout, /mutation authority not established/);
      assert.doesNotMatch(result!.stdout, /context_task|hostCapsuleDigest/);
    }
    assert.equal(calls, 0);
  } finally { await fixture.close(); }
});

test('wrong identity, corrupt accounting and extra fields are refused as a whole', async () => {
  const good = intent();
  for (const changed of [
    { ...good, executionId: 'e2' }, { ...good, sessionId: 's2' }, { ...good, projectId: 'p2' },
    { ...good, schemaVersion: '1' }, { ...good, prompt: 'must-not-deliver' },
    { ...good, taskContext: { ...good.taskContext, compiled: { ...good.taskContext.compiled, bytes: 1 } } },
    { ...good, taskContext: { ...good.taskContext, compiled: { ...good.taskContext.compiled, records: [] } } },
  ]) {
    const fixture = await endpoint((_req, res) => res.end(JSON.stringify({ contractVersion: 'nous_local_host/v1', status: 'admitted', intent: changed })));
    try {
      const result = await run(fixture.env);
      assert.match(result!.stdout, /mutation authority not established/);
      assert.doesNotMatch(result!.stdout, /must-not-deliver|hostCapsuleDigest/);
    } finally { await fixture.close(); }
  }
});

test('redirects, errors, oversized and trickling responses fail within the total deadline', async () => {
  let redirected = false;
  const handlers = [
    (req: IncomingMessage, res: ServerResponse) => {
      if (req.url === '/redirected') redirected = true;
      res.writeHead(302, { Location: '/redirected' }); res.end();
    },
    (_req: IncomingMessage, res: ServerResponse) => { res.writeHead(500); res.end('private-error'); },
    (_req: IncomingMessage, res: ServerResponse) => res.end('x'.repeat(524289)),
    (_req: IncomingMessage, res: ServerResponse) => {
      res.write('{');
      const timer = setInterval(() => res.write(' '), 30);
      res.once('close', () => clearInterval(timer));
    },
  ];
  for (const handler of handlers) {
    const fixture = await endpoint(handler);
    try {
      const started = performance.now();
      const result = await run(fixture.env);
      assert.ok(performance.now() - started < 5000);
      assert.match(result!.stdout, /mutation authority not established/);
      assert.doesNotMatch(result!.stdout, /private-error|fixture-local-token/);
    } finally { await fixture.close(); }
  }
  assert.equal(redirected, false);
});

test('the real hook CLI entrypoint emits task additionalContext', async () => {
  const expected = intent();
  const fixture = await endpoint((_req, res) => res.end(JSON.stringify({ contractVersion: 'nous_local_host/v1', status: 'admitted', intent: expected })));
  try {
    const cli = fileURLToPath(new URL('../../../cli/session-start-orientation.ts', import.meta.url));
    const result = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn(process.execPath, ['--import', 'tsx', cli, ...args], {
        env: { ...process.env, ...fixture.env }, stdio: ['pipe', 'pipe', 'pipe'], timeout: 7000,
      });
      let stdout = '', stderr = '';
      child.stdout.on('data', chunk => { stdout += chunk; });
      child.stderr.on('data', chunk => { stderr += chunk; });
      child.on('error', reject);
      child.on('close', code => resolve({ code, stdout, stderr }));
      child.stdin.end(input);
    });
    assert.equal(result.code, 0);
    assert.equal(result.stderr, '');
    assert.deepEqual(JSON.parse(JSON.parse(result.stdout).hookSpecificOutput.additionalContext), expected);
  } finally { await fixture.close(); }
});
