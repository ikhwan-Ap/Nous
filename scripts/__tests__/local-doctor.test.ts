// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra
import assert from 'node:assert/strict';
import type { ChildProcess, ExecFileOptions, SpawnSyncOptions } from 'node:child_process';
import { execFile } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  ACP_PROBE_MAX_BUFFER,
  ACP_PROBE_TIMEOUT_MS,
  doctorCli,
  killProbeProcessTree,
  probeAcpHarnesses,
  resolveAcpHarness,
  runDoctor,
  type AcpHarnessObservation,
  type DoctorDependencies,
  type DoctorFs,
} from '../local-doctor.js';

const exe = { isFile: true, mode: 0o755 };
const ownerExe = { isFile: true, mode: 0o100 };
const plain = { isFile: true, mode: 0o644 };
const directory = { isFile: false, mode: 0o755 };
const winFile = { isFile: true, mode: 0 };

type SpawnCall = { command: string; args: readonly string[]; options: ExecFileOptions };

function recordingFs(entries: Record<string, { isFile: boolean; mode: number }>): { fs: DoctorFs; calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    fs: {
      stat(candidate) {
        calls.push(candidate);
        return entries[candidate] ?? null;
      },
    },
  };
}

function fakeSpawn(
  respond: (call: SpawnCall) => { error?: Error | null; stdout?: string; stderr?: string },
  calls: SpawnCall[] = [],
): typeof execFile {
  return ((command: string, args: readonly string[], options: ExecFileOptions, callback: (error: Error | null, stdout: string, stderr: string) => void) => {
    const call = { command, args, options };
    calls.push(call);
    assert.equal(options.shell, false);
    assert.equal(options.timeout, ACP_PROBE_TIMEOUT_MS);
    assert.equal(options.killSignal, 'SIGKILL');
    assert.equal(options.maxBuffer, ACP_PROBE_MAX_BUFFER);
    assert.equal(options.windowsHide, true);
    const joined = `${command} ${args.join(' ')}`;
    assert.equal(joined.includes('login'), false);
    const result = respond(call);
    callback(result.error ?? null, result.stdout ?? '', result.stderr ?? '');
  }) as unknown as typeof execFile;
}

function deps(overrides: Partial<DoctorDependencies> = {}): DoctorDependencies {
  return {
    nodeVersion: '26.14.0',
    env: {},
    envFileExists: () => false,
    resolveDependency: () => '/synthetic/package',
    findPostgres: () => '/synthetic/pg',
    probePort: async () => 'unreachable',
    probeClaude: async () => 'available',
    probeAcpHarnesses: async () => [
      { name: 'cursor-agent', found: true, path: '/synthetic/cursor-agent', version: '2026.12.04-test', acp: true },
      { name: 'agy', found: true, path: '/synthetic/agy', version: '1.5.26', acp: true },
    ],
    ...overrides,
  };
}

function harness(report: Awaited<ReturnType<typeof runDoctor>>, id: string) {
  const check = report.checks.find((item) => item.id === id);
  assert.ok(check, id);
  return check;
}

test('probe timeout is the D-US20-002 bound', () => {
  assert.equal(ACP_PROBE_TIMEOUT_MS, 2000);
  assert.equal(ACP_PROBE_MAX_BUFFER, 4096);
});

test('PATH order keeps the earlier executable and falls through non-files', () => {
  const { fs, calls } = recordingFs({
    '/opt/first/cursor-agent': ownerExe,
    '/opt/first/agy': plain,
    '/opt/dir/agy': directory,
    '/opt/good/agy': exe,
    '/home/dev/.local/bin/agy': exe,
    '/home/dev/.local/bin/cursor-agent': exe,
  });
  const env = { PATH: '/opt/first:/opt/dir:/opt/good', HOME: '/home/dev' };
  assert.equal(resolveAcpHarness('cursor-agent', { env, fs, platform: 'linux' }), '/opt/first/cursor-agent');
  assert.equal(resolveAcpHarness('agy', { env, fs, platform: 'linux' }), '/opt/good/agy');
  assert.equal(calls.includes('/home/dev/.local/bin/agy'), false);
  assert.equal(calls.includes('/home/dev/.local/bin/cursor-agent'), false);
});

test('an empty PATH entry is skipped and the walk stops at 128 entries', () => {
  const entries: Record<string, { isFile: boolean; mode: number }> = { '/opt/good/agy': exe };
  const parts = ['', '/opt/good'];
  for (let index = 0; index < 129; index += 1) {
    const dir = `/p/${index}`;
    parts.push(dir);
    if (index === 128) entries[`${dir}/cursor-agent`] = exe;
  }
  const { fs, calls } = recordingFs(entries);
  const env = { PATH: parts.join(':'), HOME: '/home/none' };
  assert.equal(resolveAcpHarness('agy', { env, fs, platform: 'linux' }), '/opt/good/agy');
  assert.equal(calls.includes('agy'), false);
  assert.equal(calls.includes('./agy'), false);
  assert.equal(resolveAcpHarness('cursor-agent', { env, fs, platform: 'linux' }), null);
  assert.equal(calls.includes('/p/126/cursor-agent'), true);
  assert.equal(calls.includes('/p/127/cursor-agent'), false);
  assert.equal(calls.includes('/p/128/cursor-agent'), false);
});

test('non-absolute PATH and home entries are skipped so CWD binaries are never probed', () => {
  const posix = recordingFs({
    agy: exe,
    './agy': exe,
    'bin/agy': exe,
    '../bin/agy': exe,
    '.local/bin/agy': exe,
    '/opt/good/agy': exe,
  });
  assert.equal(resolveAcpHarness('agy', {
    env: { PATH: '.:bin:./bin:../bin:/opt/good', HOME: '.' },
    fs: posix.fs,
    platform: 'linux',
  }), '/opt/good/agy');
  assert.deepEqual(posix.calls, ['/opt/good/agy']);

  const relativeOnly = recordingFs({ agy: exe, 'bin/agy': exe, '.local/bin/agy': exe });
  assert.equal(resolveAcpHarness('agy', {
    env: { PATH: '.:bin:./bin', HOME: 'relative-home' },
    fs: relativeOnly.fs,
    platform: 'linux',
  }), null);
  assert.deepEqual(relativeOnly.calls, []);

  const win = recordingFs({
    'agy.EXE': winFile,
    'bin\\agy.EXE': winFile,
    'C:bin\\agy.EXE': winFile,
    'C:\\agy.EXE': winFile,
  });
  assert.equal(resolveAcpHarness('agy', {
    env: { PATH: '.;bin;.\\bin;C:bin;C:\\', PATHEXT: '.EXE', USERPROFILE: 'relative-profile' },
    fs: win.fs,
    platform: 'win32',
  }), 'C:\\agy.EXE');
  assert.deepEqual(win.calls, ['C:\\agy.EXE']);
});

test('Windows PATHEXT order falls through a non-file and ignores extensions outside the safe set', () => {
  const { fs, calls } = recordingFs({
    'C:\\bin\\agy.EXE': directory,
    'C:\\bin\\agy.CMD': winFile,
    'C:\\right\\cursor-agent.EXE': winFile,
  });
  const env = {
    Path: 'C:\\wrong',
    PATH: 'C:\\bin;C:\\right',
    PATHEXT: '.PS1;.COM;.EXE;.BAT;.CMD',
    USERPROFILE: 'C:\\Users\\dev',
    LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local',
  };
  assert.equal(resolveAcpHarness('agy', { env, fs, platform: 'win32' }), 'C:\\bin\\agy.CMD');
  assert.deepEqual(calls.slice(0, 5), [
    'C:\\bin\\agy.COM',
    'C:\\bin\\agy.com',
    'C:\\bin\\agy.EXE',
    'C:\\bin\\agy.exe',
    'C:\\bin\\agy.BAT',
  ]);
  assert.equal(calls.includes('C:\\bin\\agy.PS1'), false);
  assert.equal(calls.includes('C:\\wrong\\agy.COM'), false);
  const cursor = recordingFs({ 'C:\\only\\cursor-agent.EXE': winFile });
  assert.equal(resolveAcpHarness('cursor-agent', {
    env: { Path: 'C:\\only', PATHEXT: '.EXE', USERPROFILE: 'C:\\Users\\dev' },
    fs: cursor.fs,
    platform: 'win32',
  }), 'C:\\only\\cursor-agent.EXE');
  assert.deepEqual(cursor.calls, ['C:\\only\\cursor-agent.EXE']);
});

test('a PATHEXT of only unsafe extensions resolves nothing', () => {
  const { fs, calls } = recordingFs({ 'C:\\bin\\agy.EXE': winFile });
  assert.equal(resolveAcpHarness('agy', {
    env: { PATH: 'C:\\bin', PATHEXT: '.PS1', USERPROFILE: 'C:\\Users\\dev', LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local' },
    fs,
    platform: 'win32',
  }), null);
  assert.equal(calls.some((candidate) => candidate.endsWith('.PS1')), false);
  assert.equal(calls.includes('C:\\bin\\agy.EXE'), false);
});

test('known install directories are used only after PATH misses', () => {
  const posix = recordingFs({
    '/home/dev/.local/bin/cursor-agent': exe,
    '/home/dev/.local/bin/agy': exe,
  });
  const env = { PATH: '/usr/bin', HOME: '/home/dev' };
  assert.equal(resolveAcpHarness('cursor-agent', { env, fs: posix.fs, platform: 'linux' }), '/home/dev/.local/bin/cursor-agent');
  assert.equal(resolveAcpHarness('agy', { env, fs: posix.fs, platform: 'linux' }), '/home/dev/.local/bin/agy');
  assert.equal(posix.calls[0], '/usr/bin/cursor-agent');

  const windows = recordingFs({
    'C:\\Users\\dev\\AppData\\Local\\agy\\bin\\agy.CMD': winFile,
    'C:\\Users\\dev\\AppData\\Local\\cursor-agent\\cursor-agent.EXE': winFile,
    'C:\\Users\\dev\\.local\\bin\\agy.EXE': winFile,
  });
  const winEnv = {
    PATH: 'C:\\Windows\\System32',
    USERPROFILE: 'C:\\Users\\dev',
    LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local',
    PATHEXT: '.EXE;.CMD',
  };
  assert.equal(resolveAcpHarness('agy', { env: winEnv, fs: windows.fs, platform: 'win32' }), 'C:\\Users\\dev\\AppData\\Local\\agy\\bin\\agy.CMD');
  assert.equal(resolveAcpHarness('cursor-agent', { env: winEnv, fs: windows.fs, platform: 'win32' }), 'C:\\Users\\dev\\AppData\\Local\\cursor-agent\\cursor-agent.EXE');
  assert.equal(windows.calls.includes('C:\\Users\\dev\\.local\\bin\\agy.EXE'), false);
});

test('Windows known directories derive LOCALAPPDATA and accept a quoted PATH entry', () => {
  const derived = recordingFs({ 'C:\\Users\\dev\\AppData\\Local\\agy\\bin\\agy.EXE': winFile });
  assert.equal(resolveAcpHarness('agy', {
    env: { PATH: '', USERPROFILE: 'C:\\Users\\dev', PATHEXT: '.EXE' },
    fs: derived.fs,
    platform: 'win32',
  }), 'C:\\Users\\dev\\AppData\\Local\\agy\\bin\\agy.EXE');

  const quoted = recordingFs({ 'C:\\Program Files\\cursor-agent\\cursor-agent.EXE': winFile });
  assert.equal(resolveAcpHarness('cursor-agent', {
    env: { PATH: '"C:\\Program Files\\cursor-agent"', PATHEXT: '.EXE', USERPROFILE: 'C:\\Users\\dev' },
    fs: quoted.fs,
    platform: 'win32',
  }), 'C:\\Program Files\\cursor-agent\\cursor-agent.EXE');
});

test('version and acp probes keep the first line, a 2000ms shell-less timeout, and drop stderr', async () => {
  const calls: SpawnCall[] = [];
  const spawn = fakeSpawn((call) => {
    if (call.args[0] === '--version') return { stdout: '1.5.26\nsecret second line\n', stderr: 'secret-stderr' };
    return { stdout: 'help secret', stderr: 'secret-stderr' };
  }, calls);
  const { fs } = recordingFs({ '/home/dev/.local/bin/agy': exe });
  const observed = await probeAcpHarnesses({
    env: { HOME: '/home/dev', PATH: '' },
    fs,
    spawn,
    platform: 'linux',
  });
  const agy = observed.find((item) => item.name === 'agy');
  assert.equal(agy?.found, true);
  assert.equal(agy?.version, '1.5.26');
  assert.equal(agy?.acp, true);
  assert.equal(agy?.path, '/home/dev/.local/bin/agy');
  assert.equal(observed.find((item) => item.name === 'cursor-agent')?.found, false);
  assert.deepEqual(calls.map((call) => [call.command, ...call.args]), [
    ['/home/dev/.local/bin/agy', '--version'],
    ['/home/dev/.local/bin/agy', 'acp', '--help'],
  ]);
  assert.equal(calls[0]?.options.env?.HOME, '/home/dev');
  assert.equal(JSON.stringify(observed).includes('secret'), false);
});

test('a version timeout does not start the ACP probe and keeps the error text out of the result', async () => {
  const calls: SpawnCall[] = [];
  const spawn = fakeSpawn(() => ({ error: Object.assign(new Error('secret timed out'), { killed: true }) }), calls);
  const { fs } = recordingFs({ '/opt/bin/cursor-agent': exe });
  const observed = await probeAcpHarnesses({
    env: { HOME: '/home/none', PATH: '/opt/bin' },
    fs,
    spawn,
    platform: 'linux',
  });
  const cursor = observed.find((item) => item.name === 'cursor-agent');
  assert.equal(cursor?.found, true);
  assert.equal(cursor?.version, undefined);
  assert.equal(cursor?.acp, false);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0]?.args, ['--version']);
  assert.equal(JSON.stringify(observed).includes('secret'), false);
});

test('Windows .cmd and .bat use safe cross-spawn cmd.exe escaping, absolute ComSpec, and injected env', async () => {
  const calls: SpawnCall[] = [];
  const spawn = fakeSpawn((call) => {
    const line = call.args.join(' ');
    if (line.includes('--version') || call.args[0] === '--version') return { stdout: '2026.12.04-test' };
    return { stdout: 'acp help' };
  }, calls);
  const { fs } = recordingFs({
    'C:\\Program Files\\agy\\agy.CMD': winFile,
    'C:\\Users\\dev\\AppData\\Local\\cursor-agent\\cursor-agent.EXE': winFile,
  });
  const winEnv = {
    PATH: '"C:\\Program Files\\agy"',
    USERPROFILE: 'C:\\Users\\dev',
    LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local',
    PATHEXT: '.EXE;.CMD;.BAT',
    ComSpec: 'D:\\Win\\System32\\cmd.exe',
    CUSTOM_MARKER: 'from-injected-env',
  };
  const observed = await probeAcpHarnesses({
    env: winEnv,
    fs,
    spawn,
    platform: 'win32',
  });
  assert.equal(observed.find((item) => item.name === 'agy')?.acp, true);
  assert.equal(observed.find((item) => item.name === 'cursor-agent')?.acp, true);

  const agyVersion = calls.find((call) => call.command === 'D:\\Win\\System32\\cmd.exe' && call.args.join(' ').includes('agy.CMD') && call.args.join(' ').includes('--version'));
  assert.ok(agyVersion);
  assert.deepEqual(agyVersion.args, [
    '/d',
    '/s',
    '/c',
    '"C:\\Program^ Files\\agy\\agy.CMD ^"--version^""',
  ]);
  assert.equal(agyVersion.options.windowsVerbatimArguments, true);
  assert.equal(agyVersion.options.shell, false);
  assert.equal(agyVersion.options.env?.CUSTOM_MARKER, 'from-injected-env');

  const agyAcp = calls.find((call) => call.command === 'D:\\Win\\System32\\cmd.exe' && call.args.join(' ').includes('--help'));
  assert.ok(agyAcp);
  assert.deepEqual(agyAcp.args, [
    '/d',
    '/s',
    '/c',
    '"C:\\Program^ Files\\agy\\agy.CMD ^"acp^" ^"--help^""',
  ]);

  const direct = calls.find((call) => call.command === 'C:\\Users\\dev\\AppData\\Local\\cursor-agent\\cursor-agent.EXE');
  assert.ok(direct);
  assert.deepEqual(direct.args, ['--version']);
  assert.equal(direct.options.windowsVerbatimArguments, undefined);
  assert.equal(direct.options.env?.CUSTOM_MARKER, 'from-injected-env');

  // Relative / bare / UNC ComSpec must fall back to SYSTEMROOT\System32\cmd.exe (or C:\Windows\System32\cmd.exe).
  for (const [envOverride, expectedCmd] of [
    [{ ComSpec: 'cmd.exe', SYSTEMROOT: 'E:\\WinOS' }, 'E:\\WinOS\\System32\\cmd.exe'],
    [{ ComSpec: '.\\cmd.exe', SYSTEMROOT: 'relative\\win' }, 'C:\\Windows\\System32\\cmd.exe'],
    [{ ComSpec: '\\\\evil\\share\\cmd.exe' }, 'C:\\Windows\\System32\\cmd.exe'],
    [{ ComSpec: 'C:\\Windows\\System32\\powershell.exe', SystemRoot: 'F:\\Windows' }, 'F:\\Windows\\System32\\cmd.exe'],
  ] as const) {
    const fallbackCalls: SpawnCall[] = [];
    const fallbackFs = recordingFs({ 'C:\\bin\\agy.cmd': winFile });
    await probeAcpHarnesses({
      env: { PATH: 'C:\\bin', PATHEXT: '.CMD', USERPROFILE: 'C:\\Users\\none', LOCALAPPDATA: 'C:\\none', ...envOverride },
      fs: fallbackFs.fs,
      spawn: fakeSpawn(() => ({ error: new Error('stop') }), fallbackCalls),
      platform: 'win32',
    });
    assert.equal(fallbackCalls[0]?.command, expectedCmd);
  }

  // Metacharacters including `&`, `=`, and `\t` are caret-escaped inside outer `/s /c` quotes.
  const tricky: SpawnCall[] = [];
  const trickyFs = recordingFs({ 'C:\\bin & tools\\env=prod\tdir\\agy.bat': winFile });
  await probeAcpHarnesses({
    env: { PATH: 'C:\\bin & tools\\env=prod\tdir', PATHEXT: '.BAT', USERPROFILE: 'C:\\Users\\none', LOCALAPPDATA: 'C:\\none' },
    fs: trickyFs.fs,
    spawn: fakeSpawn(() => ({ error: new Error('stop') }), tricky),
    platform: 'win32',
  });
  assert.equal(tricky[0]?.command, 'C:\\Windows\\System32\\cmd.exe');
  assert.equal(
    tricky[0]?.args[3],
    '"C:\\bin^ ^&^ tools\\env^=prod^\tdir\\agy.bat ^"--version^""',
  );
  assert.equal(tricky[0]?.args[3]?.includes(' & '), false);
});

test('Windows .cmd and .bat paths with unsafe characters fail closed without invoking cmd.exe', async () => {
  for (const unsafeDir of [
    'C:\\Users\\dev\\%TEMP%',
    'C:\\Users\\dev\\foo"bar',
    'C:\\Users\\dev\\foo\nbar',
    'C:\\Users\\dev\\foo\rbar',
    'C:\\Users\\dev\\foo\0bar',
  ]) {
    const calls: SpawnCall[] = [];
    const { fs } = recordingFs({ [`${unsafeDir}\\agy.cmd`]: winFile });
    const observed = await probeAcpHarnesses({
      env: { PATH: unsafeDir, PATHEXT: '.CMD', USERPROFILE: 'C:\\Users\\none', LOCALAPPDATA: 'C:\\none' },
      fs,
      spawn: fakeSpawn(() => ({ stdout: '1.0.0' }), calls),
      platform: 'win32',
    });
    assert.equal(calls.length, 0, `must not invoke cmd.exe for ${JSON.stringify(unsafeDir)}`);
    const agy = observed.find((item) => item.name === 'agy');
    assert.equal(agy?.version, undefined);
    assert.equal(agy?.acp, false);
  }
});

test('killProbeProcessTree uses taskkill /T /F with absolute path on Windows and negative PID on POSIX', () => {
  const syncCalls: Array<{ command: string; args: readonly string[]; options: SpawnSyncOptions }> = [];
  const fakeSync = ((command: string, args: readonly string[], options: SpawnSyncOptions) => {
    syncCalls.push({ command, args, options });
    return { status: 0 };
  }) as unknown as typeof import('node:child_process').spawnSync;
  const killedSignals: Array<NodeJS.Signals | number | undefined> = [];
  const fakeChild = {
    kill(signal?: NodeJS.Signals | number) {
      killedSignals.push(signal);
      return true;
    },
  } as Pick<ChildProcess, 'kill'>;

  killProbeProcessTree(4321, fakeChild, { SYSTEMROOT: 'D:\\Win' }, 'win32', fakeSync);
  assert.deepEqual(syncCalls, [{
    command: 'D:\\Win\\System32\\taskkill.exe',
    args: ['/PID', '4321', '/T', '/F'],
    options: { stdio: 'ignore', windowsHide: true },
  }]);
  assert.deepEqual(killedSignals, ['SIGKILL']);

  syncCalls.length = 0;
  killProbeProcessTree(4321, fakeChild, { SYSTEMROOT: 'relative' }, 'win32', fakeSync);
  assert.equal(syncCalls[0]?.command, 'C:\\Windows\\System32\\taskkill.exe');

  const posixKills: Array<{ pid: number; signal: string | number | undefined }> = [];
  const fakeKill = ((pid: number, signal?: string | number) => {
    posixKills.push({ pid, signal });
    return true;
  }) as unknown as typeof process.kill;
  killedSignals.length = 0;
  killProbeProcessTree(9876, fakeChild, {}, 'linux', fakeSync, fakeKill);
  assert.deepEqual(posixKills, [{ pid: -9876, signal: 'SIGKILL' }]);
  assert.deepEqual(killedSignals, ['SIGKILL']);
});

test('real subprocess probe timeout kills a wrapper and its sleeping grandchild within the timeout bound', {
  skip: process.platform === 'win32',
}, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'nous-doctor-timeout-'));
  const pidFile = path.join(dir, 'grandchild.pid');
  const sleeperFile = path.join(dir, 'sleeper.mjs');
  const wrapperFile = path.join(dir, 'agy');
  const quote = (value: string) => `'${value.replace(/'/g, "'\\''")}'`;
  let grandchildPid = 0;
  try {
    writeFileSync(sleeperFile, 'setTimeout(() => {}, 30_000);\n', 'utf8');
    writeFileSync(
      wrapperFile,
      `#!/bin/sh\n${quote(process.execPath)} ${quote(sleeperFile)} &\necho "$!" > ${quote(pidFile)}\nwait\n`,
      'utf8',
    );
    chmodSync(wrapperFile, 0o755);

    const startedAt = Date.now();
    const observed = await probeAcpHarnesses({
      env: { PATH: dir, HOME: dir },
      platform: process.platform,
    });
    const elapsedMs = Date.now() - startedAt;

    const agy = observed.find((item) => item.name === 'agy');
    assert.equal(agy?.found, true);
    assert.equal(agy?.path, wrapperFile);
    assert.equal(agy?.version, undefined);
    assert.equal(agy?.acp, false);
    assert.equal(observed.find((item) => item.name === 'cursor-agent')?.found, false);
    assert.ok(elapsedMs >= ACP_PROBE_TIMEOUT_MS - 100, `expected timeout near ${ACP_PROBE_TIMEOUT_MS}ms, got ${elapsedMs}ms`);
    assert.ok(elapsedMs < ACP_PROBE_TIMEOUT_MS + 2500, `probe exceeded timeout bound: ${elapsedMs}ms`);

    grandchildPid = Number(readFileSync(pidFile, 'utf8').trim());
    assert.ok(Number.isInteger(grandchildPid) && grandchildPid > 0, `invalid grandchild pid: ${grandchildPid}`);

    // Wait briefly only if init/tini is still reaping the SIGKILL'd process.
    const reapDeadline = Date.now() + 250;
    let dead = false;
    while (!dead && Date.now() <= reapDeadline) {
      try {
        process.kill(grandchildPid, 0);
        await new Promise((resolve) => setTimeout(resolve, 10));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ESRCH') {
          dead = true;
          break;
        }
        throw error;
      }
    }
    assert.equal(dead, true, `grandchild PID ${grandchildPid} remained alive after probe timeout`);
  } finally {
    if (grandchildPid > 0) {
      try { process.kill(grandchildPid, 'SIGKILL'); } catch { /* already dead */ }
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test('doctor reports pass, warn, info, and a failure only when no harness is present', async () => {
  const both = await runDoctor(deps());
  assert.equal(both.exitCode, 0);
  assert.equal(harness(both, 'cursor-agent').status, 'pass');
  assert.equal(harness(both, 'cursor-agent').version, '2026.12.04-test');
  assert.equal(harness(both, 'cursor-agent').path, '/synthetic/cursor-agent');
  assert.equal(harness(both, 'agy').code, 'acp_capable');
  for (const code of ['available', 'unavailable'] as const) {
    const report = await runDoctor(deps({ probeClaude: async () => code }));
    const claude = harness(report, 'claude');
    assert.equal(claude.status, 'info');
    assert.equal(claude.code, code);
    assert.equal(claude.hint, 'Optional; legacy PTY target, the ACP desk uses cursor-agent or agy.');
  }

  const acpFailed: AcpHarnessObservation[] = [
    { name: 'cursor-agent', found: false, acp: false },
    { name: 'agy', found: true, path: '/opt/agy', version: '1.5.26\nsecret', acp: false },
  ];
  const warned = await runDoctor(deps({ probeAcpHarnesses: async () => acpFailed }));
  assert.equal(warned.exitCode, 0);
  assert.equal(harness(warned, 'cursor-agent').status, 'info');
  assert.equal(harness(warned, 'cursor-agent').code, 'not_found');
  assert.equal(harness(warned, 'agy').status, 'warn');
  assert.equal(harness(warned, 'agy').code, 'acp_probe_failed');
  assert.equal(harness(warned, 'agy').version, '1.5.26');
  assert.equal(JSON.stringify(warned).includes('secret'), false);

  const versionFailed = await runDoctor(deps({
    probeAcpHarnesses: async () => [
      { name: 'cursor-agent', found: true, path: '/opt/cursor-agent', acp: false },
      { name: 'agy', found: false, acp: false },
    ],
  }));
  assert.equal(versionFailed.exitCode, 0);
  assert.equal(harness(versionFailed, 'cursor-agent').code, 'version_probe_failed');
  assert.equal(harness(versionFailed, 'cursor-agent').path, '/opt/cursor-agent');

  const missing = await runDoctor(deps({
    probeAcpHarnesses: async () => [
      { name: 'cursor-agent', found: false, acp: false },
      { name: 'agy', found: false, acp: false },
    ],
  }));
  assert.equal(missing.exitCode, 1);
  assert.equal(harness(missing, 'cursor-agent').status, 'fail');
  assert.equal(harness(missing, 'agy').status, 'fail');
  assert.equal(harness(missing, 'node').status, 'pass');

  const thrown = await runDoctor(deps({
    probeAcpHarnesses: async () => { throw new Error('secret probe exploded'); },
  }));
  assert.equal(thrown.exitCode, 1);
  assert.equal(harness(thrown, 'cursor-agent').status, 'fail');
  assert.equal(harness(thrown, 'cursor-agent').code, 'probe_failed');
  assert.equal(harness(thrown, 'agy').status, 'fail');
  assert.equal(harness(thrown, 'agy').code, 'probe_failed');
  assert.match(harness(thrown, 'agy').hint, /probe failed/i);
  assert.equal(JSON.stringify(thrown).includes('secret'), false);

  const partialProbeErrorMissing = await runDoctor(deps({
    probeAcpHarnesses: async () => [
      { name: 'cursor-agent', found: false, acp: false },
      { name: 'agy', found: false, acp: false, probeError: true },
    ],
  }));
  assert.equal(partialProbeErrorMissing.exitCode, 1);
  assert.equal(harness(partialProbeErrorMissing, 'agy').status, 'fail');
  assert.equal(harness(partialProbeErrorMissing, 'agy').code, 'probe_failed');
  assert.equal(harness(partialProbeErrorMissing, 'cursor-agent').status, 'fail');

  const partialProbeErrorPresent = await runDoctor(deps({
    probeAcpHarnesses: async () => [
      { name: 'cursor-agent', found: true, path: '/opt/cursor-agent', version: '2026.12.04-test', acp: true },
      { name: 'agy', found: false, acp: false, probeError: true },
    ],
  }));
  assert.equal(partialProbeErrorPresent.exitCode, 0);
  assert.equal(harness(partialProbeErrorPresent, 'cursor-agent').status, 'pass');
  assert.equal(harness(partialProbeErrorPresent, 'agy').status, 'warn');
  assert.equal(harness(partialProbeErrorPresent, 'agy').code, 'probe_failed');
});

test('JSON keeps the existing check fields and adds harness version and path', async () => {
  const json = JSON.parse((await doctorCli(['--json'], deps())).output) as {
    scope: string;
    exitCode: number;
    checks: Array<Record<string, string>>;
  };
  assert.equal(json.scope, 'local_setup_only');
  assert.equal(json.exitCode, 0);
  const node = json.checks.find((item) => item.id === 'node');
  assert.deepEqual(Object.keys(node ?? {}).sort(), ['code', 'hint', 'id', 'status']);
  const agy = json.checks.find((item) => item.id === 'agy');
  assert.equal(agy?.status, 'pass');
  assert.equal(agy?.version, '1.5.26');
  assert.equal(agy?.path, '/synthetic/agy');
  assert.equal(json.checks.find((item) => item.id === 'claude')?.status, 'info');
});
