/**
 * OPT-IN genuine Claude Code host gate for the H0 start-delivery seam.
 *
 * WHAT THIS FILE IS FOR
 *
 * `claude/__tests__/host-control-adapter.test.ts` drives the adapter with in-process
 * fakes. It proves decisions and bounds; it proves nothing about a real host.
 * This file is the only place in this lane that may be cited as host evidence,
 * and it earns that by making a real `claude` process do the work: the host
 * builds the hook stdin envelope, spawns the command, parses stdout, injects
 * the context, and writes its own transcript. Every assertion below reads the
 * HOST's record of what it did — never model prose, which would happily
 * hallucinate a plausible execution id.
 *
 * WHY IT IS OPT-IN
 *
 * Running it starts a real, billable Claude Code process. It therefore stays
 * off unless BOTH are true:
 *   * NOUS_GENUINE_HOST_ACCEPTANCE is explicitly set to `1`; and
 *   * a directly-executable `claude` binary is on PATH.
 * Either one missing is reported as an honest SKIP with the reason. A skip is
 * never evidence: an unrun gate means the native claim is UNPROVEN, which is a
 * different statement from proven-false.
 *
 * WHAT IT DOES AND DOES NOT PROVE
 *
 * Proves: a genuine configured Claude Code process invokes the host-owned
 * startup-delivery seam, receives the bounded `ClaudeStartIntent` bytes that
 * the PRODUCTION `buildClaudeStartIntent` produced, and injects exactly those
 * bytes into its session — carrying canonical identity and no prompt, model,
 * command, cwd, or credential.
 *
 * Does NOT prove: stop, live input, or native resume. The adapter advertises
 * those as false because Claude Code exposes no API for them against a
 * canonical Nous execution id, so there is nothing here to gate. It also does
 * not prove a shipped start-delivery CLI exists: the hook entry point below is
 * a thin temp launcher that imports the production adapter. The host, the hook
 * invocation, the transport, and the intent bytes are genuine; the launcher is
 * scaffolding and is labelled as such rather than counted as product surface.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildClaudeStartIntent } from '../host-control-adapter.js';

/** Explicit opt-in only. Any value other than '1' leaves the gate off. */
const OPT_IN = process.env.NOUS_GENUINE_HOST_ACCEPTANCE === '1';

const canonical = {
  projectId: 'acc-native-project',
  sessionId: 'acc-native-session',
  executionId: 'acc-native-execution',
  taskId: 'acc-native-task',
  state: 'admitted' as const,
};

/**
 * Locates a directly-executable Claude Code binary. `where claude` on Windows
 * lists the extensionless npm shell script first, which spawn(shell:false)
 * cannot exec — so each candidate is verified with `--version` before use.
 * Returns null when none is runnable, so the gate reports honestly instead of
 * silently degrading into an in-process call.
 */
function findClaudeCli(): string | null {
  const probe = spawnSync(
    process.platform === 'win32' ? 'where' : 'which',
    ['claude'],
    { encoding: 'utf8', shell: false },
  );
  if (probe.status !== 0) return null;

  const candidates = probe.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (const candidate of candidates) {
    const sibling = join(
      candidate.replace(/[\\/][^\\/]+$/, ''),
      'node_modules', '@anthropic-ai', 'claude-code', 'bin',
      process.platform === 'win32' ? 'claude.exe' : 'claude',
    );
    for (const exe of [sibling, candidate]) {
      if (!existsSync(exe)) continue;
      const version = spawnSync(exe, ['--version'], { encoding: 'utf8', shell: false, timeout: 60_000 });
      if (version.status === 0) return exe;
    }
  }
  return null;
}

/** Resolves the tsx ESM loader by walking up: a worktree has no node_modules of its own. */
function findTsxLoader(): string | null {
  let dir = fileURLToPath(new URL('.', import.meta.url));
  for (let depth = 0; depth < 12; depth += 1) {
    const candidate = join(dir, 'node_modules', 'tsx', 'dist', 'loader.mjs');
    if (existsSync(candidate)) return candidate;
    const parent = join(dir, '..');
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

/**
 * Claude Code stores each session transcript under
 * `~/.claude/projects/<slugified-cwd>/<session-id>.jsonl`. The host ran in a
 * unique throwaway directory, so the newest transcript there is this run's.
 */
function findHostTranscript(hostDir: string): string | null {
  const projectsDir = join(homedir(), '.claude', 'projects');
  if (!existsSync(projectsDir)) return null;
  const wanted = hostDir.replace(/[^a-zA-Z0-9]/g, '-');
  const candidates = readdirSync(projectsDir).filter(
    (d) => d === wanted || d.toLowerCase() === wanted.toLowerCase(),
  );
  for (const dir of candidates) {
    const files = readdirSync(join(projectsDir, dir))
      .filter((f) => f.endsWith('.jsonl'))
      .map((f) => join(projectsDir, dir, f))
      .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
    if (files[0]) return files[0];
  }
  return null;
}

/** Reports the gate's status honestly, including WHY it is off. */
function gateStatus(): { run: true; cli: string } | { run: false; reason: string } {
  if (!OPT_IN) {
    return {
      run: false,
      reason: 'genuine_host_gate_not_configured: set NOUS_GENUINE_HOST_ACCEPTANCE=1 to run a real, billable Claude Code process',
    };
  }
  const cli = findClaudeCli();
  return cli
    ? { run: true, cli }
    : { run: false, reason: 'claude_cli_absent: no directly-executable claude binary on PATH' };
}

const gate = gateStatus();

test('the genuine host gate is opt-in and never runs a billable process implicitly', () => {
  // This assertion is the honest-reporting contract itself: the gate must be
  // gated on an explicit env var, not on mere CLI presence. A machine that
  // happens to have Claude Code installed must not start billing because
  // someone ran `npm test`.
  const source = readFileSync(fileURLToPath(import.meta.url), 'utf8');
  assert.match(source, /NOUS_GENUINE_HOST_ACCEPTANCE === '1'/);
  assert.equal(OPT_IN, process.env.NOUS_GENUINE_HOST_ACCEPTANCE === '1');
  if (!gate.run) {
    assert.match(gate.reason, /genuine_host_gate_not_configured|claude_cli_absent/);
  }
});

test('the host run loads no ambient settings source', () => {
  // Checked statically because the gate above stays skipped by default: this is
  // the only assertion that runs on an ordinary test run, and the isolation it
  // pins is what keeps the gate reproducible rather than dependent on whatever
  // hooks the developer happens to have installed.
  //
  // `--settings` ADDS to the ambient user/project/local settings, so without an
  // explicit empty `--setting-sources` a developer's own SessionStart hook would
  // fire during the run.
  const source = readFileSync(fileURLToPath(import.meta.url), 'utf8');
  // Anchored on the spawn call itself. Searching for an argument literal would
  // instead find this assertion's own text further down the file. The line
  // ending is matched loosely because this file is checked out CRLF on Windows.
  const spawnAt = source.search(/spawnSync\(\s*claudeCli,/);
  assert.ok(spawnAt >= 0, 'the host spawn call must be locatable; update this guard if it moved');
  const args = source.slice(spawnAt);
  const argv = args.slice(0, args.indexOf(']'));
  assert.ok(argv.includes('--permission-mode'), 'the located block must be the host argument list');
  assert.match(argv, /'--setting-sources',\s*''/);
  assert.match(argv, /'--settings',\s*settingsPath/);
  // Ambient sources must never be re-enabled by naming them here.
  assert.doesNotMatch(argv, /'--setting-sources',\s*'(user|project|local)/);
});

test('this suite is not registered as PostgreSQL acceptance evidence', async () => {
  // It opens no database. Listing it as a PostgreSQL suite would inflate the
  // headline acceptance count with something that proves nothing about
  // PostgreSQL, so it must stay out of that manifest.
  const { POSTGRES_SUITES } = await import('../../../../../../scripts/acceptance/run-acceptance.js');
  const name = 'architecture/src/lib/integrations/claude/__tests__/host-control-native.acceptance.test.ts';
  assert.equal(POSTGRES_SUITES.includes(name), false);
  const source = readFileSync(fileURLToPath(import.meta.url), 'utf8');
  // Both patterns are assembled from parts so these assertions do not match
  // their own source text.
  assert.doesNotMatch(source, new RegExp(['NOUS', 'ACCEPTANCE', 'DATABASE', 'URL'].join('_')));
  assert.doesNotMatch(source, new RegExp(`new ${'pg'}\\.(Client|Pool)`));
});

test('a genuine configured Claude Code host consumes the production-built bounded start intent', {
  skip: gate.run ? false : gate.reason,
}, async (t) => {
  assert.ok(gate.run);
  const claudeCli = (gate as { run: true; cli: string }).cli;

  const root = join(tmpdir(), `nous-host-control-native-${Date.now()}`);
  const hostDir = join(root, 'host-gate');
  mkdirSync(hostDir, { recursive: true });

  try {
    // The intent bytes are built by the PRODUCTION adapter here, and the launcher
    // below builds them again independently. Asserting the host's injected text
    // against this value proves the host consumed production output.
    const intent = buildClaudeStartIntent(canonical);
    assert.ok(intent, 'the production builder must accept canonical identity');
    const expected = JSON.stringify(intent);

    const loaderPath = findTsxLoader();
    assert.ok(loaderPath, 'tsx loader must be resolvable to run the hook outside the repository');
    const loaderUrl = pathToFileURL(loaderPath!).href;

    // SCAFFOLDING, not product surface: a thin launcher that imports the
    // production adapter and emits its bytes in the host's hook protocol. It
    // adds no logic of its own — the intent is built by the imported module.
    const adapterUrl = new URL('../host-control-adapter.ts', import.meta.url).href;
    const launcher = join(hostDir, 'deliver-start-intent.mjs');
    writeFileSync(
      launcher,
      [
        `const { buildClaudeStartIntent } = await import(${JSON.stringify(adapterUrl)});`,
        `const intent = buildClaudeStartIntent(${JSON.stringify(canonical)});`,
        'process.stdout.write(JSON.stringify({',
        '  hookSpecificOutput: {',
        "    hookEventName: 'SessionStart',",
        '    additionalContext: JSON.stringify(intent),',
        '  },',
        '}));',
      ].join('\n'),
      'utf8',
    );

    const hookCommand = [
      JSON.stringify(process.execPath),
      '--import', JSON.stringify(loaderUrl),
      JSON.stringify(launcher),
    ].join(' ');

    // Throwaway settings OUTSIDE the repository: the repository's own
    // .claude/settings.json is never written, read, or activated by this test.
    const settingsPath = join(hostDir, 'settings.json');
    writeFileSync(
      settingsPath,
      JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: hookCommand }] }] } }),
      'utf8',
    );

    // `--settings` ADDS settings; it does not replace the ambient ones. Without
    // `--setting-sources ''` the developer's own user/project/local SessionStart
    // hooks would also fire, so this run would be neither isolated nor
    // reproducible — and a foreign hook's transcript entry could be mistaken for
    // this test's evidence. Empty means: load no ambient source, use only the
    // throwaway file above.
    const hostRun = spawnSync(
      claudeCli,
      [
        '-p', 'Reply with the single word ready.',
        '--setting-sources', '',
        '--settings', settingsPath,
        '--permission-mode', 'plan',
        '--max-turns', '1',
      ],
      {
        cwd: hostDir,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: false,
        timeout: 300_000,
        env: { ...process.env, NOUS_DATABASE_URL: '', NOUS_WORKER_DATABASE_URL: '' },
      },
    );
    assert.equal(hostRun.status, 0, `claude host run failed: ${String(hostRun.stderr).slice(0, 800)}`);

    const transcriptPath = findHostTranscript(hostDir);
    assert.ok(transcriptPath, 'Claude Code must have written a session transcript for this run');
    const entries = readFileSync(transcriptPath!, 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .flatMap((line) => {
        try { return [JSON.parse(line) as Record<string, any>]; } catch { return []; }
      });

    // (a) The host really invoked THIS test's configured SessionStart hook, and
    // it exited clean. Matching on the launcher path as well as the event name
    // is what makes the entry unambiguously ours: `--setting-sources ''` should
    // already exclude ambient hooks, but evidence that identifies itself does
    // not depend on that flag continuing to behave as documented.
    const isOwnHook = (e: Record<string, any>): boolean =>
      String(e?.attachment?.command ?? '').includes('deliver-start-intent.mjs');
    const hookSuccess = entries.find(
      (e) => e?.attachment?.type === 'hook_success'
        && e?.attachment?.hookEvent === 'SessionStart'
        && isOwnHook(e),
    );
    // Surface OUR hook's own error in preference to any other, so a failure
    // message describes the thing under test rather than a bystander.
    const hookError = entries.find((e) => String(e?.attachment?.type ?? '').startsWith('hook_') && e?.attachment?.stderr && isOwnHook(e))
      ?? entries.find((e) => String(e?.attachment?.type ?? '').startsWith('hook_') && e?.attachment?.stderr);
    assert.ok(
      hookSuccess,
      `Claude Code must record a successful SessionStart hook invocation for this test's launcher; host reported: ${
        String(hookError?.attachment?.stderr ?? '(no hook attachment recorded)').slice(0, 600)
      }`,
    );
    assert.equal(hookSuccess!.attachment.exitCode, 0);
    // The command the host ran is this test's launcher, with no wrapper.
    assert.match(String(hookSuccess!.attachment.command), /deliver-start-intent\.mjs/);

    // (b) The stdout the host captured is exactly the production-built intent.
    const hookOut = JSON.parse(String(hookSuccess!.attachment.stdout)) as {
      hookSpecificOutput: { hookEventName: string; additionalContext: string };
    };
    assert.equal(hookOut.hookSpecificOutput.hookEventName, 'SessionStart');
    assert.equal(hookOut.hookSpecificOutput.additionalContext, expected);

    // (c) The host accepted those bytes and injected them into the session.
    const injected = entries.find((e) => e?.attachment?.type === 'hook_additional_context');
    assert.ok(injected, 'Claude Code must inject the hook additionalContext into the session');
    const injectedText = (injected!.attachment.content as string[]).join('\n');
    assert.equal(injectedText, expected);

    // (d) What crossed the seam is canonical identity and nothing else.
    const crossed = JSON.parse(injectedText) as Record<string, unknown>;
    assert.deepEqual(Object.keys(crossed).sort(), [
      'executionId', 'projectId', 'schemaVersion', 'sessionId', 'taskId',
    ]);
    assert.equal(crossed.executionId, canonical.executionId);
    assert.doesNotMatch(injectedText, /prompt|transcript|model|command|executable|cwd|worktree|apiKey|credential/i);

    // The repository's own settings were never involved in that run.
    const repoRoot = fileURLToPath(new URL('../../../../../../', import.meta.url));
    assert.equal(settingsPath.startsWith(repoRoot), false, 'host settings must live outside the repository');
    t.diagnostic(`genuine_host_gate_proven: start delivery consumed by ${claudeCli}`);
  } finally {
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch { /* disposable temp fixture */ }
  }
});
