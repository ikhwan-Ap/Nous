import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import type { Socket } from 'node:net';
import { execFile, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runDoctor, doctorCli, supportsNode, NODE_REQUIREMENT, probeAcceptancePort, probeClaude, nativeClaudePath, CLAUDE_BINARY_NAME, CLAUDE_PACKAGE_BINARY, type DoctorDependencies } from '../../../../scripts/local-doctor.js';

const healthy: DoctorDependencies = {
  nodeVersion: '26.14.0', env: {}, envFileExists: () => false,
  resolveDependency: () => '/synthetic/package', findPostgres: () => '/synthetic/pg',
  probePort: async () => 'unreachable', probeClaude: async () => 'available',
  probeAcpHarnesses: async () => [
    { name: 'cursor-agent', found: true, path: '/synthetic/cursor-agent', version: '0.0.0-test', acp: true },
    { name: 'agy', found: true, path: '/synthetic/agy', version: '0.0.0-test', acp: true },
  ],
};
const check = async (id: string, overrides: Partial<DoctorDependencies> = {}) =>
  (await runDoctor({ ...healthy, ...overrides })).checks.find((item) => item.id === id)!;

test('Node compatibility matches the release baseline (engines.node, .nvmrc) and rejects prereleases', () => {
  const require = createRequire(import.meta.url);
  const pkg = JSON.parse(readFileSync(require.resolve('../../../../package.json'), 'utf8'));
  assert.equal(pkg.engines.node, NODE_REQUIREMENT);
  const nvmrc = readFileSync(fileURLToPath(new URL('../../../../.nvmrc', import.meta.url)), 'utf8').trim();
  assert.equal(supportsNode(nvmrc), true, nvmrc);
  assert.equal(NODE_REQUIREMENT, `>=${nvmrc}`);
  const lock = JSON.parse(readFileSync(require.resolve('../../../../package-lock.json'), 'utf8'));
  assert.equal(lock.packages[''].engines?.node, NODE_REQUIREMENT);
  for (const version of ['26.14.0', '26.15.2', '27.0.0', '28.1.0']) assert.equal(supportsNode(version), true, version);
  for (const version of ['20.19.0', '22.12.0', '24.23.0', '26.13.9', '26.14.0-rc.1', 'invalid']) assert.equal(supportsNode(version), false, version);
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
test('probe exceptions are redacted and Claude stays informational', async () => {
  const result = await runDoctor({ ...healthy, probePort: async () => { throw Error('secret'); }, probeClaude: async () => { throw Error('secret'); } });
  assert.equal(result.exitCode, 0);
  assert.doesNotMatch(JSON.stringify(result), /secret/);
  const claude = result.checks.find((item) => item.id === 'claude');
  assert.equal(claude?.status, 'info');
  assert.equal(claude?.code, 'unavailable');
  assert.equal(claude?.hint, 'Optional; legacy PTY target, the ACP desk uses cursor-agent or agy.');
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
      assert.equal(command, CLAUDE_BINARY_NAME);
      assert.deepEqual(args, ['--version']);
      assert.equal(options.shell, false);
      assert.equal(options.timeout, 2000);
      assert.equal(options.killSignal, 'SIGKILL');
      assert.equal(options.maxBuffer, 4096);
      callback(failure ? Error('secret timeout or executable failure') : null, 'secret stdout', 'secret stderr');
    }) as unknown as typeof execFile;
    assert.equal(await probeClaude(run), failure ? 'unavailable' : 'available');
  }
  assert.equal(await probeClaude((() => { throw Error('secret'); }) as unknown as typeof execFile), 'unavailable');
});
test('the Claude probe falls back to the npm package native executable, never a shell wrapper', async () => {
  // npm puts `claude`/`claude.cmd`/`claude.ps1` shims on PATH and the real
  // executable inside the installed package. Refusing the shims is correct, but
  // reporting "unavailable" while a working native binary sits in node_modules
  // is a false negative every Windows npm user would hit.
  const nativePath = `/synthetic/node_modules/${CLAUDE_PACKAGE_BINARY}`;
  const attempted: string[] = [];
  const run = ((command: string, args: string[], options: Record<string, unknown>,
    callback: (error: Error | null, stdout: string, stderr: string) => void) => {
    attempted.push(command);
    assert.deepEqual(args, ['--version']);
    assert.equal(options.shell, false, 'no shell on any attempt');
    assert.equal(options.timeout, 2000);
    assert.equal(options.maxBuffer, 4096);
    // PATH lookup fails (only shims are there); the package executable works.
    callback(command === nativePath ? null : Error('secret ENOENT'), 'secret out', 'secret err');
  }) as unknown as typeof execFile;

  assert.equal(await probeClaude(run, () => nativePath), 'available');
  assert.equal(attempted.at(-1), nativePath, 'fallback runs the native executable directly');
  assert.ok(attempted.every((command) => !/\.(cmd|bat|ps1)$/i.test(command)),
    'a shell wrapper is never executed');

  // An unresolvable package must stay unavailable rather than throw or leak.
  assert.equal(await probeClaude(run, () => { throw Error('secret unresolvable'); }), 'unavailable');
});

test('the native path resolver finds both npm layouts and refuses to guess', () => {
  const sep = process.platform === 'win32' ? ';' : ':';
  // The host package name is imported, never spelled here: the
  // non-host-lifecycle guard fences `architecture/src` from naming it.
  const globalDir = '/npm-global';
  const globalBinary = `${globalDir}/node_modules/${CLAUDE_PACKAGE_BINARY}`;
  assert.equal(
    nativeClaudePath({ PATH: `/usr/bin${sep}${globalDir}` }, (path) => path === globalBinary),
    globalBinary,
  );
  // Local dependency: shims live in node_modules/.bin, package one level up.
  const binDir = '/project/node_modules/.bin';
  const localBinary = `/project/node_modules/${CLAUDE_PACKAGE_BINARY}`;
  assert.equal(
    nativeClaudePath({ PATH: binDir }, (path) => path === localBinary),
    localBinary,
  );
  // Nothing on disk, no PATH at all, and a PATH of pure noise all refuse rather
  // than return a path that was never verified to exist.
  for (const env of [{ PATH: globalDir }, {}, { PATH: `${sep}${sep}` }]) {
    assert.throws(() => nativeClaudePath(env, () => false));
  }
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
