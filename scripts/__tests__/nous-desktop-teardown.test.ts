// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createDesktopLogger,
  runDesktopSupervisor,
  runForegroundCommand,
  spawnManagedProcess,
  stopChildProcessTree,
} from '../nous-desktop.js';
import { delay, getFreePort, isPidAlive, REPO_ROOT } from './nous-desktop.fixtures.js';

// ── 6. Integration test: SIGTERM leaves 0 orphan child PIDs (fake child tree) ─

describe('US-06 integration: SIGTERM leaves 0 orphan child PIDs across fake child trees', () => {
  test('sending SIGTERM to supervisor stops fake server + fake host and all grandchild PIDs cleanly', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'nous-us06-sigterm-'));
    const serverPidsFile = join(tmp, 'server-pids.json');
    const hostPidsFile = join(tmp, 'host-pids.json');
    const serverPort = await getFreePort();

    // Fake server script: spawns a grandchild sleeper, exposes /api/health, records both PIDs.
    const fakeServerScript = join(tmp, 'fake-server.mjs');
    writeFileSync(
      fakeServerScript,
      [
        "import { spawn } from 'node:child_process';",
        "import { createServer } from 'node:http';",
        "import { writeFileSync } from 'node:fs';",
        `const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 60000)'], { stdio: 'ignore' });`,
        `writeFileSync(${JSON.stringify(serverPidsFile)}, JSON.stringify({ parent: process.pid, grandchild: grandchild.pid }));`,
        'const srv = createServer((req, res) => {',
        "  if (req.url === '/api/health') {",
        "    res.writeHead(200, { 'Content-Type': 'application/json' });",
        "    res.end(JSON.stringify({ status: 'ok' }));",
        '    return;',
        '  }',
        '  res.writeHead(404).end();',
        '});',
        `srv.listen(${serverPort}, '127.0.0.1');`,
        "process.on('SIGTERM', () => { try { grandchild.kill('SIGTERM'); } catch {} srv.close(() => process.exit(0)); });",
      ].join('\n'),
      'utf8',
    );

    // Fake host script: spawns a STUBBORN grandchild (ignores SIGTERM!) and records both PIDs.
    // This proves process-group teardown reaps even grandchildren that do not die with their parent.
    const fakeHostScript = join(tmp, 'fake-host.mjs');
    writeFileSync(
      fakeHostScript,
      [
        "import { spawn } from 'node:child_process';",
        "import { writeFileSync } from 'node:fs';",
        `const grandchild = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 60000);"], { stdio: 'ignore' });`,
        `writeFileSync(${JSON.stringify(hostPidsFile)}, JSON.stringify({ parent: process.pid, grandchild: grandchild.pid }));`,
        "process.on('SIGTERM', () => process.exit(0));",
        'setInterval(() => {}, 60000);',
      ].join('\n'),
      'utf8',
    );

    // Mini supervisor driver script executed as its own process so we send a real OS SIGTERM.
    const supervisorDriver = join(tmp, 'driver.mts');
    writeFileSync(
      supervisorDriver,
      [
        `import { runDesktopSupervisor, spawnManagedProcess } from ${JSON.stringify(join(REPO_ROOT, 'scripts', 'nous-desktop.ts'))};`,
        'async function run() {',
        'const res = await runDesktopSupervisor({ dev: false }, {',
        `  repoRoot: ${JSON.stringify(REPO_ROOT)},`,
        '  env: {',
        '    PATH: process.env.PATH ?? "",',
        '    NOUS_PROJECT_SLUG: "nous",',
        `    NOUS_V2_PORT: ${JSON.stringify(String(serverPort))},`,
        '    DATABASE_URL: "postgresql://nous:supersecretpw@127.0.0.1:5432/nous_fake",',
        '  },',
        '  graceMs: 300,',
        '  runMigrations: async () => ({ total: 0, applied: [], skipped: 0, files: [], schema: { ok: true, missingTables: [], missingColumns: [] } }),',
        '  bootstrapProject: async () => {},',
        '  ensureDist: async () => ({ action: "fresh", rebuilt: false }),',
        '  ensureHost: async () => ({ binaryPath: "fake-host", built: false }),',
        '  spawnServer: ({ env, log, graceMs }) => spawnManagedProcess({',
        '    name: "server",',
        '    command: process.execPath,',
        `    args: [${JSON.stringify(fakeServerScript)}],`,
        `    cwd: ${JSON.stringify(tmp)},`,
        '    env, log, graceMs,',
        '  }),',
        '  spawnHost: ({ env, log, graceMs }) => spawnManagedProcess({',
        '    name: "host",',
        '    command: process.execPath,',
        `    args: [${JSON.stringify(fakeHostScript)}],`,
        `    cwd: ${JSON.stringify(tmp)},`,
        '    env, log, graceMs,',
        '  }),',
        '});',
        'process.exit(res.exitCode);',
        '}',
        'void run();',
      ].join('\n'),
      'utf8',
    );

    const recordedPids: number[] = [];
    const supervisor = spawn(process.execPath, ['--import', 'tsx', supervisorDriver], {
      cwd: REPO_ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    supervisor.stdout.on('data', (chunk: Buffer) => { output += chunk.toString('utf8'); });
    supervisor.stderr.on('data', (chunk: Buffer) => { output += chunk.toString('utf8'); });

    try {
      // Wait until both fake server and fake host (with their grandchildren) are up.
      const readyDeadline = Date.now() + 15_000;
      while (Date.now() < readyDeadline) {
        if (existsSync(serverPidsFile) && existsSync(hostPidsFile)) break;
        if (supervisor.exitCode !== null) {
          throw new Error(`supervisor exited prematurely (code=${supervisor.exitCode}):\n${output}`);
        }
        await delay(50);
      }
      assert.equal(existsSync(serverPidsFile), true, `fake server PIDs file missing:\n${output}`);
      assert.equal(existsSync(hostPidsFile), true, `fake host PIDs file missing:\n${output}`);

      const serverPids = JSON.parse(readFileSync(serverPidsFile, 'utf8')) as { parent: number; grandchild: number };
      const hostPids = JSON.parse(readFileSync(hostPidsFile, 'utf8')) as { parent: number; grandchild: number };
      recordedPids.push(serverPids.parent, serverPids.grandchild, hostPids.parent, hostPids.grandchild);

      for (const pid of recordedPids) {
        assert.equal(isPidAlive(pid), true, `expected child/grandchild PID ${pid} to be alive before SIGTERM`);
      }

      // Send real SIGTERM to the supervisor.
      const exitCode = await new Promise<number | null>((resolveExit, rejectExit) => {
        const timer = setTimeout(() => {
          rejectExit(new Error(`supervisor did not exit after SIGTERM:\n${output}`));
        }, 10_000);
        supervisor.once('exit', (code) => {
          clearTimeout(timer);
          resolveExit(code);
        });
        supervisor.kill('SIGTERM');
      });

      assert.equal(exitCode, 0, `supervisor should exit 0 after SIGTERM teardown:\n${output}`);
      assert.equal(output.includes('supersecretpw'), false, 'DATABASE_URL password must never appear in logs');

      // Allow a brief kernel reap tick, then assert 0 surviving PIDs across both child trees.
      await delay(100);
      const survivors = recordedPids.filter((pid) => isPidAlive(pid));
      assert.deepEqual(survivors, [], `SIGTERM must leave 0 orphan child PIDs, found survivors: ${survivors.join(', ')}`);
    } finally {
      if (supervisor.exitCode === null) {
        await stopChildProcessTree(supervisor, { graceMs: 300 }).catch(() => undefined);
      }
      for (const pid of recordedPids) {
        if (isPidAlive(pid)) {
          try { process.kill(pid, 'SIGKILL'); } catch { /* already dead */ }
        }
      }
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('runForegroundCommand awaits stopChildProcessTree on abort before settling even with stubborn grandchild', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'nous-us06-fg-abort-'));
    const pidsFile = join(tmp, 'fg-pids.json');
    const leaderScript = join(tmp, 'fg-leader.mjs');
    writeFileSync(
      leaderScript,
      [
        "import { spawn } from 'node:child_process';",
        "import { writeFileSync } from 'node:fs';",
        `const grandchild = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 60000);"], { stdio: 'ignore' });`,
        `writeFileSync(${JSON.stringify(pidsFile)}, JSON.stringify({ parent: process.pid, grandchild: grandchild.pid }));`,
        // Leader exits 0 immediately on SIGTERM, leaving the SIGTERM-ignoring grandchild in the same process group.
        "process.on('SIGTERM', () => process.exit(0));",
        'setInterval(() => {}, 60000);',
      ].join('\n'),
      'utf8',
    );

    const abortController = new AbortController();
    const silentLog = createDesktopLogger({ writeOut: () => {}, writeErr: () => {} });
    let pids: { parent: number; grandchild: number } | null = null;

    try {
      const cmdPromise = runForegroundCommand(process.execPath, [leaderScript], {
        cwd: tmp,
        env: { PATH: process.env.PATH ?? '' },
        log: silentLog,
        abortSignal: abortController.signal,
        graceMs: 250,
      });

      const readyDeadline = Date.now() + 10_000;
      while (Date.now() < readyDeadline && !existsSync(pidsFile)) {
        await delay(25);
      }
      assert.equal(existsSync(pidsFile), true, 'foreground leader should record PIDs');
      pids = JSON.parse(readFileSync(pidsFile, 'utf8')) as { parent: number; grandchild: number };
      assert.equal(isPidAlive(pids.parent), true);
      assert.equal(isPidAlive(pids.grandchild), true);

      abortController.abort();
      await assert.rejects(() => cmdPromise);

      // Immediately after cmdPromise settles, the stubborn grandchild must ALREADY be dead.
      assert.equal(isPidAlive(pids.parent), false, 'foreground leader must be dead when promise settles');
      assert.equal(isPidAlive(pids.grandchild), false, 'stubborn grandchild must be reaped before promise settles');
    } finally {
      if (pids) {
        for (const pid of [pids.parent, pids.grandchild]) {
          if (isPidAlive(pid)) {
            try { process.kill(pid, 'SIGKILL'); } catch { /* already dead */ }
          }
        }
      }
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
