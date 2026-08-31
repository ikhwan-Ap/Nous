/**
 * Stop-hook drain launcher.
 *
 * The lifecycle worker is a one-shot CLI and the host owns repetition. Claude
 * Code IS that host: every turn ends in a Stop hook, and a turn that appended
 * events is exactly when a drain is worth running. This launcher is what the
 * hook calls.
 *
 * Two properties are load-bearing and are what these tests pin:
 *
 *  1. It must NOT wait for the drain. The Stop hook has a 10s timeout and a
 *     `--lane all` pass over a real backlog takes far longer. The launcher
 *     spawns detached and returns immediately, so the hook always finishes in
 *     milliseconds regardless of how long the drain takes.
 *
 *  2. It must NOT stack. A fast series of turns would otherwise start a new
 *     `--lane all` on top of one still running. The lanes are individually
 *     advisory-locked so overlap cannot corrupt state, but a pile of blocked
 *     processes is its own failure. A pid lockfile keeps at most one drain
 *     alive; a second launch while one is live is a no-op, not a queue.
 */
import { strict as assert } from 'node:assert';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runDrainLauncher } from '../lifecycle-drain-launcher.js';

function workspace(): string {
  return mkdtempSync(join(tmpdir(), 'nous-drain-'));
}

const ENV = {
  NOUS_ROOT: 'D:/nous',
  NOUS_PROJECT_ID: 'nous',
  NOUS_PROJECT_SLUG: 'nous',
  NOUS_WORKER_DATABASE_URL: 'postgresql://u:p@127.0.0.1:55433/nous_acceptance',
};

test('launches the drain detached and reports started without awaiting it', () => {
  const root = workspace();
  try {
    const spawned: unknown[] = [];
    const result = runDrainLauncher({
      env: { ...ENV, NOUS_ROOT: root },
      spawn: (command, args, options) => {
        spawned.push({ command, args, options });
        return { pid: 4242, unref: () => {} };
      },
    });

    assert.equal(result.status, 'started');
    assert.equal(spawned.length, 1);
    const call = spawned[0] as { args: string[]; options: { detached: boolean } };
    // Detached is the whole point: the hook must not block on the drain.
    assert.equal(call.options.detached, true);
    assert.ok(call.args.some((arg) => arg.endsWith('lifecycle-worker.ts')));
    assert.deepEqual(call.args.slice(-2), ['--lane', 'all']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('refuses to stack a second drain while one is still alive', () => {
  const root = workspace();
  try {
    let spawns = 0;
    const spawn = () => {
      spawns += 1;
      return { pid: 4242, unref: () => {} };
    };
    const deps = {
      env: { ...ENV, NOUS_ROOT: root },
      spawn,
      // The first drain is still running.
      isAlive: () => true,
    };

    assert.equal(runDrainLauncher(deps).status, 'started');
    const second = runDrainLauncher(deps);

    assert.equal(second.status, 'already_running');
    assert.equal(spawns, 1, 'a live drain must not be duplicated');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('replaces a stale lockfile whose process is gone', () => {
  const root = workspace();
  try {
    const lock = join(root, 'data', 'nous-drain.pid');
    let spawns = 0;
    const result = runDrainLauncher({
      env: { ...ENV, NOUS_ROOT: root },
      spawn: () => {
        spawns += 1;
        return { pid: 777, unref: () => {} };
      },
      // A crashed or killed previous drain leaves its pid behind.
      isAlive: () => false,
      seedLock: '4242',
    });

    assert.equal(result.status, 'started');
    assert.equal(spawns, 1);
    assert.equal(readFileSync(lock, 'utf8').trim(), '777');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('stays silent and never throws when the worker is not configured', () => {
  const root = workspace();
  try {
    let spawns = 0;
    const result = runDrainLauncher({
      env: { NOUS_ROOT: root },
      spawn: () => {
        spawns += 1;
        return { pid: 1, unref: () => {} };
      },
    });

    // A missing worker URL is a normal state for a fresh checkout. The hook
    // must degrade quietly rather than fail every single turn.
    assert.equal(result.status, 'not_configured');
    assert.equal(spawns, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('never inherits the shared developer database url', () => {
  const root = workspace();
  try {
    let spawns = 0;
    const result = runDrainLauncher({
      env: {
        NOUS_ROOT: root,
        NOUS_PROJECT_ID: 'nous',
        NOUS_PROJECT_SLUG: 'nous',
        // Only the shared URL is set; the worker-scoped one is absent.
        NOUS_DATABASE_URL: 'postgresql://u:p@127.0.0.1:55433/nous_acceptance',
      },
      spawn: () => {
        spawns += 1;
        return { pid: 1, unref: () => {} };
      },
    });

    assert.equal(result.status, 'not_configured');
    assert.equal(spawns, 0, 'the drain must never fall through to the shared url');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a spawn failure is contained rather than surfaced to the hook', () => {
  const root = workspace();
  try {
    const result = runDrainLauncher({
      env: { ...ENV, NOUS_ROOT: root },
      spawn: () => {
        throw new Error('ENOENT');
      },
    });

    assert.equal(result.status, 'failed');
    // The lockfile must not be left claiming a drain that never started.
    assert.equal(existsSync(join(root, 'data', 'nous-drain.pid')), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('writes the drain log inside the project data directory', () => {
  const root = workspace();
  try {
    writeFileSync(join(root, 'marker'), 'x');
    let logPath = '';
    runDrainLauncher({
      env: { ...ENV, NOUS_ROOT: root },
      spawn: (_command, _args, options) => {
        logPath = String((options as { logPath?: string }).logPath ?? '');
        return { pid: 9, unref: () => {} };
      },
    });

    // data/ is gitignored, so drain output can never reach a commit.
    assert.ok(logPath.startsWith(join(root, 'data')), logPath);
    assert.ok(logPath.endsWith('.log'), logPath);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
