import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import type { Socket } from 'node:net';
import { execFile, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runDoctor, doctorCli, supportsNode, probeAcceptancePort, probeClaude, type DoctorDependencies } from '../../../../scripts/local-doctor.js';

const healthy: DoctorDependencies = {
  nodeVersion: '22.12.0', env: {}, envFileExists: () => false,
  resolveDependency: () => '/synthetic/package', findPostgres: () => '/synthetic/pg',
  probePort: async () => 'unreachable', probeClaude: async () => 'available',
};
const check = async (id: string, overrides: Partial<DoctorDependencies> = {}) =>
  (await runDoctor({ ...healthy, ...overrides })).checks.find((item) => item.id === id)!;

test('Node compatibility matches the pinned Vite engine and rejects prereleases', () => {
  const require = createRequire(import.meta.url);
  assert.equal(JSON.parse(readFileSync(require.resolve('vite/package.json'), 'utf8')).engines.node, '^20.19.0 || >=22.12.0');
  for (const version of ['20.19.0', '20.20.0', '22.12.0', '23.0.0', '26.3.1']) assert.equal(supportsNode(version), true, version);
  for (const version of ['18.20.0', '20.18.9', '21.9.0', '22.11.9', '22.12.0-rc.1', 'invalid']) assert.equal(supportsNode(version), false, version);
});
test('unsupported Node and missing dependencies/PostgreSQL fail required checks', async () => {
  assert.equal((await check('node', { nodeVersion: '18.0.0' })).status, 'fail');
  assert.equal((await check('dependency:pg', { resolveDependency: () => { throw Error('secret'); } })).status, 'fail');
  assert.equal((await check('postgres', { findPostgres: () => { throw Error('secret'); } })).status, 'fail');
});
test('unset URL warns and does not inherit the developer URL', async () => {
  assert.equal((await check('acceptance-url', { env: { NOUS_DATABASE_URL: 'secret' } })).status, 'warn');
});
test('invalid acceptance URL exposes only fixed code, never credentials or guard message', async () => {
  const result = await runDoctor({ ...healthy, env: { NOUS_ACCEPTANCE_DATABASE_URL: 'very-secret-invalid-url' } });
  assert.equal(result.exitCode, 1);
  assert.equal(result.checks.find((item) => item.id === 'acceptance-url')?.code, 'invalid_url');
  assert.doesNotMatch(JSON.stringify(result), /very-secret/);
});
test('acceptance guard enforces developer and worker identity boundaries', async () => {
  const url = 'postgresql://user:secret@127.0.0.1:55433/nous_acceptance';
  assert.equal((await check('acceptance-url', { env: { NOUS_ACCEPTANCE_DATABASE_URL: url } })).status, 'pass');
  for (const key of ['NOUS_DATABASE_URL', 'NOUS_WORKER_DATABASE_URL']) {
    assert.equal((await check('acceptance-url', { env: { NOUS_ACCEPTANCE_DATABASE_URL: url, [key]: url } })).status, 'fail');
  }
});
test('TCP status is informational and does not claim database readiness', async () => {
  for (const status of ['reachable', 'unreachable', 'timeout'] as const) {
    const result = await runDoctor({ ...healthy, probePort: async () => status });
    assert.equal(result.exitCode, 0);
    assert.equal(result.checks.find((item) => item.id === 'acceptance-port')?.status, 'info');
  }
});
test('probe exceptions are redacted, optional Claude failure warns', async () => {
  const result = await runDoctor({ ...healthy, probePort: async () => { throw Error('secret'); }, probeClaude: async () => { throw Error('secret'); } });
  assert.equal(result.exitCode, 0);
  assert.doesNotMatch(JSON.stringify(result), /secret/);
  assert.equal(result.checks.find((item) => item.id === 'claude')?.status, 'warn');
});
test('env presence only invokes presence seam; environment remains unchanged', async () => {
  const env = Object.freeze({ NOUS_DATABASE_URL: 'synthetic-secret' });
  let calls = 0;
  const result = await runDoctor({ ...healthy, env, envFileExists: () => { calls++; return true; } });
  assert.equal(calls, 1);
  assert.equal(result.checks.find((item) => item.id === 'env-file')?.code, 'present_not_loaded');
  assert.deepEqual(env, { NOUS_DATABASE_URL: 'synthetic-secret' });
});
test('CLI JSON is parseable, human output is bounded, invalid flags skip probes', async () => {
  const json = await doctorCli(['--json'], healthy);
  assert.equal(JSON.parse(json.output).exitCode, 0);
  assert.equal(json.exitCode, 0);
  const human = await doctorCli([], healthy);
  assert.match(human.output, /local setup/i);
  assert.ok(human.output.length < 5000);
  const bad = await doctorCli(['--secret-flag'], { ...healthy, findPostgres: () => { assert.fail('must not probe'); } });
  assert.equal(bad.exitCode, 2);
  assert.doesNotMatch(bad.output, /secret/);
});
test('CLI preserves required failure exit code', async () => {
  assert.equal((await doctorCli(['--json'], { ...healthy, nodeVersion: '18.0.0' })).exitCode, 1);
});

test('TCP probe bounds silent peers and destroys sockets on every completion path', async () => {
  for (const event of ['connect', 'error', 'close', 'silent']) {
    const socket = new EventEmitter() as Socket;
    let destroyed = false;
    socket.destroy = () => { destroyed = true; return socket; };
    const pending = probeAcceptancePort(() => socket);
    if (event !== 'silent') socket.emit(event);
    assert.equal(await pending, event === 'connect' ? 'reachable' : event === 'silent' ? 'timeout' : 'unreachable');
    assert.equal(destroyed, true);
  }
  assert.equal(await probeAcceptancePort(() => { throw Error('secret'); }), 'unreachable');
});
test('Claude executable probe has no shell, bounded output/timeout, and redacts errors', async () => {
  for (const failure of [false, true]) {
    const run = ((command: string, args: string[], options: Record<string, unknown>, callback: (error: Error | null, stdout: string, stderr: string) => void) => {
      assert.equal(command, process.platform === 'win32' ? 'claude.exe' : 'claude');
      assert.deepEqual(args, ['--version']);
      assert.equal(options.shell, false);
      assert.equal(options.timeout, 1500);
      assert.equal(options.killSignal, 'SIGKILL');
      assert.equal(options.maxBuffer, 4096);
      callback(failure ? Error('secret timeout or executable failure') : null, 'secret stdout', 'secret stderr');
    }) as unknown as typeof execFile;
    assert.equal(await probeClaude(run), failure ? 'unavailable' : 'available');
  }
  assert.equal(await probeClaude((() => { throw Error('secret'); }) as unknown as typeof execFile), 'unavailable');
});
test('actual CLI help and invalid arguments have correct exit codes without running checks', () => {
  const script = fileURLToPath(new URL('../../../../scripts/local-doctor.ts', import.meta.url));
  for (const [arg, status] of [['--help', 0], ['--unknown-secret', 2]] as const) {
    const result = spawnSync(process.execPath, ['--import', 'tsx', script, arg], { encoding: 'utf8', timeout: 5000 });
    assert.equal(result.status, status, result.stderr);
    assert.match(result.stdout, /Usage:/);
    assert.doesNotMatch(result.stdout, /secret|acceptance-port/);
    assert.equal(result.stderr, '');
  }
});
