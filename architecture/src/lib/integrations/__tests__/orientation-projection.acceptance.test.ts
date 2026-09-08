import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import pg from 'pg';
import { projectPendingOrientation } from '../../lifecycle/orientation-projection-worker.js';
import { type OrientationManifest } from '../session-start-orientation.js';

const databaseUrl = process.env.NOUS_ACCEPTANCE_DATABASE_URL;
const lifecycleProjectId = 'orient-acc-proj-1';
const registeredProjectSlug = 'orientation-acceptance';
const CHECKPOINT_SHA = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';

const HOOK_CLI = fileURLToPath(new URL('../../../cli/session-start-orientation.ts', import.meta.url));

function sha256Prefix(buf: Buffer | string): string {
  return 'sha256:' + createHash('sha256').update(buf).digest('hex');
}

/**
 * Locates a directly-executable Claude Code binary. `where claude` on Windows
 * lists the extensionless npm shell script first, which spawn(shell:false)
 * cannot exec — so each candidate is verified with `--version` before use.
 * Returns null when none is runnable, so the host gate reports honestly instead
 * of silently degrading into an in-process call.
 */
function findClaudeCli(): string | null {
  const probe = spawnSync(
    process.platform === 'win32' ? 'where' : 'which',
    ['claude'],
    { encoding: 'utf8', shell: false },
  );
  if (probe.status !== 0) return null;

  const candidates = probe.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  // A .cmd/.ps1 launcher just forwards to bin/claude.exe next to it; prefer that
  // real executable, then fall back to any candidate that runs.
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

/**
 * Guard inclusion. These run without a database: they prove this suite can only
 * reach PostgreSQL through the guarded harness. Run standalone with no
 * acceptance URL it skips (never falling back to a developer database), and the
 * harness refuses any URL that is not the disposable acceptance target before
 * opening a connection.
 */
test('this suite is registered as a guarded PostgreSQL acceptance suite', async () => {
  const { POSTGRES_SUITES, classifySuite } = await import('../../../../../scripts/acceptance/run-acceptance.js');
  const name = 'architecture/src/lib/integrations/__tests__/orientation-projection.acceptance.test.ts';
  assert.ok(POSTGRES_SUITES.includes(name), 'orientation acceptance must be a PostgreSQL suite');
  assert.equal(classifySuite(name), 'postgres');
});

test('the harness refuses to run this suite against a non-acceptance database before connecting', async () => {
  const { runAcceptance } = await import('../../../../../scripts/acceptance/run-acceptance.js');
  const name = 'architecture/src/lib/integrations/__tests__/orientation-projection.acceptance.test.ts';

  // No URL at all: fail closed, no connection, no suite spawned.
  const missing = await runAcceptance({}, ['--suites', name]);
  assert.equal(missing.exitCode, 1);
  assert.match(missing.stderr, /missing_acceptance_url/);
  assert.equal(missing.stdout, '');

  // A URL that is not the disposable target is refused on shape alone. This is
  // a synthetic non-existent host: no developer or production database is named
  // or contacted anywhere in this test.
  const wrongTarget = await runAcceptance(
    { NOUS_ACCEPTANCE_DATABASE_URL: 'postgresql://u:p@127.0.0.1:5432/not_the_acceptance_db' },
    ['--suites', name],
  );
  assert.equal(wrongTarget.exitCode, 1);
  assert.match(wrongTarget.stderr, /port_mismatch|database_mismatch/);
  assert.equal(wrongTarget.stdout, '');
});

test('the suite skips rather than falling back to any other database when run standalone', () => {
  // Standalone `node --test` on this file with no acceptance URL must skip. The
  // suite reads NOUS_ACCEPTANCE_DATABASE_URL and nothing else — no developer or
  // worker URL is ever consulted.
  const source = readFileSync(fileURLToPath(import.meta.url), 'utf8');
  assert.doesNotMatch(source, /process\.env\.NOUS_DATABASE_URL/);
  assert.doesNotMatch(source, /process\.env\.NOUS_WORKER_DATABASE_URL/);
  assert.match(source, /skip: databaseUrl \? false :/);
});

/**
 * Resolves the tsx ESM loader by walking up from this file. A worktree has no
 * node_modules of its own and reuses the primary checkout's ancestor copy, so
 * the repository root is not necessarily where tsx lives.
 */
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
 * unique throwaway directory, so the newest transcript in that project folder is
 * unambiguously this run's.
 */
function findHostTranscript(hostDir: string, projectsDir = join(homedir(), '.claude', 'projects')): string | null {
  if (!existsSync(projectsDir)) return null;
  // The host dir is unique per run; match its folder by the slug Claude Code
  // derives from the path (non-alphanumeric runs collapse to '-').
  // Hosts may canonicalize their cwd (macOS /var -> /private/var). Keep the
  // supplied spelling too for hosts that retain it; never search other projects.
  const wanted = new Set([hostDir, realpathSync(hostDir)]
    .map((dir) => dir.replace(/[^a-zA-Z0-9]/g, '-').toLowerCase()));
  const candidates = readdirSync(projectsDir).filter(
    (d) => wanted.has(d.toLowerCase()),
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

test('host transcript lookup recognizes a canonical cwd behind a directory alias', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'nous-host-transcript-')));
  try {
    const hostDir = join(root, 'host');
    const alias = join(root, 'alias');
    const projectsDir = join(root, 'projects');
    mkdirSync(hostDir);
    symlinkSync(hostDir, alias, process.platform === 'win32' ? 'junction' : 'dir');
    const transcriptDir = join(projectsDir, hostDir.replace(/[^a-zA-Z0-9]/g, '-'));
    mkdirSync(transcriptDir, { recursive: true });
    const transcript = join(transcriptDir, 'synthetic-session.jsonl');
    writeFileSync(transcript, '{}\n');
    assert.equal(findHostTranscript(alias, projectsDir), transcript);
    assert.equal(findHostTranscript(hostDir, projectsDir), transcript);
    const unrelated = join(root, 'unrelated');
    mkdirSync(unrelated);
    assert.equal(findHostTranscript(unrelated, projectsDir), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('production orientation projection derives from live PostgreSQL authority and a genuine configured Claude Code SessionStart host consumes the worker-produced bytes', {
  skip: databaseUrl ? false : 'isolated acceptance database not configured',
}, async (t) => {
  assert.ok(databaseUrl);

  const nousRoot = join(tmpdir(), `nous-orientation-acceptance-${Date.now()}`);
  mkdirSync(nousRoot, { recursive: true });

  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();

  try {
    // 1. Clean isolated fixture state (disposable acceptance database only).
    await client.query('DELETE FROM orientation_projection_receipts WHERE project_id = $1', [lifecycleProjectId]);
    await client.query('DELETE FROM decision_authority_store WHERE project_id = $1', [lifecycleProjectId]);
    await client.query('DELETE FROM memory_records WHERE project_slug = $1', [registeredProjectSlug]);
    await client.query('DELETE FROM lifecycle_projection_state WHERE project_id = $1', [lifecycleProjectId]);

    // 2. Seed authoritative PostgreSQL state.
    const sampleState = {
      schemaVersion: '1',
      projectId: lifecycleProjectId,
      lastEventId: '100',
      plans: {
        'plan-acc-1@v1': {
          plan: {
            schemaVersion: '1',
            planId: 'plan-acc-1',
            planVersion: 'v1',
            state: 'active',
            requirements: [],
            acceptanceCriteria: [],
          },
          lastEventId: '90',
          lastGeneration: 1,
        },
      },
      tasks: {
        'task-acc-1': {
          planId: 'plan-acc-1',
          planVersion: 'v1',
          status: 'started',
          lastEventId: '95',
          lastGeneration: 2,
        },
      },
      hostSessions: {},
    };

    await client.query(
      `INSERT INTO lifecycle_projection_state (project_id, schema_version, state, last_event_id, updated_at)
       VALUES ($1, '1', $2, 100, NOW())`,
      [lifecycleProjectId, JSON.stringify(sampleState)],
    );

    await client.query(
      `INSERT INTO decision_authority_store (
         project_id, decision_id, event_id, idempotency_key, state, rationale, created_at, updated_at
       ) VALUES ($1, $2, 101, $3, 'active', 'Orientation Acceptance Rationale', NOW(), NOW())`,
      [lifecycleProjectId, 'dec-orient-01', `key-dec-${lifecycleProjectId}-1`],
    );

    // The checkpoint SHA lives in the evidence pointer, which is where the
    // schema CHECK requires a resolvable pointer for kind='checkpoint'.
    await client.query(
      `INSERT INTO memory_records (
         id, project_slug, kind, content, evidence_ref, metadata, created_at, updated_at
       ) VALUES ($1, $2, 'checkpoint', 'Orientation Checkpoint', $3, $4, NOW(), NOW())`,
      [
        'mem-rec-01',
        registeredProjectSlug,
        JSON.stringify({ gitRevision: CHECKPOINT_SHA }),
        JSON.stringify({ source: 'orientation_acceptance' }),
      ],
    );

    // 3. Run the production worker against live PostgreSQL.
    const workerResult = await projectPendingOrientation({
      projectId: lifecycleProjectId,
      registeredProjectSlug,
      nousRoot,
      databaseUrl,
    });
    assert.equal(workerResult.ok, true, `worker failed: ${JSON.stringify(workerResult)}`);
    if (!workerResult.ok) return;
    assert.equal(workerResult.status, 'published');
    assert.equal(workerResult.workUnits, 1);

    // 4. The receipt is metadata-only: identity, generation, digests, timestamp.
    const receiptRes = await client.query(
      `SELECT project_id, project_slug, authority_generation, input_digest, markdown_digest
       FROM orientation_projection_receipts WHERE project_id = $1`,
      [lifecycleProjectId],
    );
    assert.equal(receiptRes.rowCount, 1);
    assert.equal(receiptRes.rows[0].input_digest, workerResult.inputDigest);
    assert.equal(receiptRes.rows[0].markdown_digest, workerResult.markdownDigest);

    const columnsRes = await client.query(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'orientation_projection_receipts'
       ORDER BY ordinal_position`,
    );
    assert.deepEqual(columnsRes.rows.map((r) => r.column_name), [
      'project_id',
      'project_slug',
      'authority_generation',
      'input_digest',
      'markdown_digest',
      'published_at',
    ]);

    // 5. The published bytes match the worker's declared digests.
    const viewsDir = join(nousRoot, 'projects', registeredProjectSlug, 'views', 'orientation');
    const jsonPath = join(viewsDir, 'current.json');
    const mdPath = join(viewsDir, 'current.md');
    assert.ok(existsSync(jsonPath));
    assert.ok(existsSync(mdPath));

    const mdRaw = readFileSync(mdPath);
    assert.equal(sha256Prefix(mdRaw), workerResult.markdownDigest);

    const manifest = JSON.parse(readFileSync(jsonPath, 'utf8')) as OrientationManifest;
    assert.equal(manifest.schemaVersion, 'nous-orientation/v1');
    assert.equal(manifest.owner, 'nous:orientation-projection-worker');
    assert.equal(manifest.projectId, lifecycleProjectId);
    assert.equal(manifest.projectSlug, registeredProjectSlug);
    assert.equal(manifest.markdownDigest, workerResult.markdownDigest);
    assert.equal(manifest.inputDigest, workerResult.inputDigest);
    // The checkpoint SHA read from live PostgreSQL evidence reaches the manifest.
    assert.equal(manifest.checkpointSha, CHECKPOINT_SHA);

    // 6. Replay dedupes without rewriting.
    const dedupeResult = await projectPendingOrientation({
      projectId: lifecycleProjectId,
      registeredProjectSlug,
      nousRoot,
      databaseUrl,
    });
    assert.equal(dedupeResult.ok, true);
    if (dedupeResult.ok) {
      assert.equal(dedupeResult.status, 'deduped');
      assert.equal(dedupeResult.workUnits, 0);
    }

    // 7. GENUINE HOST GATE. A real `claude` process is configured — via a
    // throwaway --settings file outside the repository — to run the real hook
    // CLI as its SessionStart command. Claude Code itself builds the hook stdin
    // envelope, spawns the command, parses stdout, and injects additionalContext
    // into the session. Nothing here calls runSessionStartOrientationCli in
    // process, and no repository .claude settings are written or activated.
    const claudeCli = findClaudeCli();
    if (!claudeCli) {
      t.diagnostic('claude_cli_absent: genuine SessionStart host gate NOT proven on this machine');
      assert.fail('claude_cli_absent: the configured-host gate cannot be proven without the Claude Code CLI');
    }

    const hostDir = join(nousRoot, 'host-gate');
    mkdirSync(hostDir, { recursive: true });

    // Claude Code invokes the production CLI directly — no wrapper, no recorder,
    // nothing of this test's between the host and the code under test. The tsx
    // loader is passed as an absolute file:// URL because the host runs the hook
    // from its own working directory, outside the repository.
    const loaderPath = findTsxLoader();
    assert.ok(loaderPath, 'tsx loader must be resolvable to run the hook CLI outside the repository');
    const loaderUrl = pathToFileURL(loaderPath!).href;
    const hookCommand = [
      JSON.stringify(process.execPath),
      '--import', JSON.stringify(loaderUrl),
      JSON.stringify(HOOK_CLI),
      '--nous-root', JSON.stringify(nousRoot),
      '--project-slug', JSON.stringify(registeredProjectSlug),
      '--project-id', JSON.stringify(lifecycleProjectId),
    ].join(' ');

    const settingsPath = join(hostDir, 'settings.json');
    writeFileSync(
      settingsPath,
      JSON.stringify({
        hooks: {
          SessionStart: [{ hooks: [{ type: 'command', command: hookCommand }] }],
        },
      }),
      'utf8',
    );

    const hostRun = spawnSync(
      claudeCli,
      [
        '-p', 'Reply with the single word ready.',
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
    assert.equal(hostRun.status, 0, `claude host run failed: ${hostRun.stderr.slice(0, 800)}`);

    // All evidence below is Claude Code's OWN transcript record of what it did
    // with the hook — never model prose. A model asked to echo the checkpoint SHA
    // will happily hallucinate a plausible 40-hex string, so model output is
    // never the evidence here.
    const transcriptPath = findHostTranscript(hostDir);
    assert.ok(transcriptPath, 'Claude Code must have written a session transcript for this run');
    const entries = readFileSync(transcriptPath!, 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .flatMap((line) => {
        try { return [JSON.parse(line) as Record<string, any>]; } catch { return []; }
      });

    // (a) The host really invoked the configured SessionStart hook, and the hook
    // exited cleanly.
    const hookSuccess = entries.find(
      (e) => e?.attachment?.type === 'hook_success' && e?.attachment?.hookEvent === 'SessionStart',
    );
    // Surface the host's own hook error rather than a bare "not found".
    const hookError = entries.find((e) => String(e?.attachment?.type ?? '').startsWith('hook_') && e?.attachment?.stderr);
    assert.ok(
      hookSuccess,
      `Claude Code must record a successful SessionStart hook invocation; host reported: ${
        String(hookError?.attachment?.stderr ?? '(no hook attachment recorded)').slice(0, 600)
      }`,
    );
    assert.equal(hookSuccess!.attachment.exitCode, 0);
    // The command the host ran is the production CLI, with no wrapper.
    assert.match(String(hookSuccess!.attachment.command), /session-start-orientation\.ts/);

    // (b) The stdout the host captured from that CLI is exactly the bytes the
    // worker published — byte for byte, digest for digest.
    const hookOut = JSON.parse(String(hookSuccess!.attachment.stdout)) as {
      hookSpecificOutput: { hookEventName: string; additionalContext: string };
    };
    assert.equal(hookOut.hookSpecificOutput.hookEventName, 'SessionStart');
    assert.equal(hookOut.hookSpecificOutput.additionalContext, mdRaw.toString('utf8'));
    assert.equal(sha256Prefix(hookOut.hookSpecificOutput.additionalContext), workerResult.markdownDigest);
    assert.match(hookOut.hookSpecificOutput.additionalContext, new RegExp(CHECKPOINT_SHA));

    // (c) The host accepted those bytes and injected them into the session.
    const injected = entries.find((e) => e?.attachment?.type === 'hook_additional_context');
    assert.ok(injected, 'Claude Code must inject the hook additionalContext into the session');
    const injectedText = (injected!.attachment.content as string[]).join('\n');
    assert.match(injectedText, new RegExp(CHECKPOINT_SHA));
    assert.equal(injectedText, mdRaw.toString('utf8'));

    // The repository's own settings were never involved in that run.
    const repoRoot = fileURLToPath(new URL('../../../../../', import.meta.url));
    assert.match(settingsPath, /host-gate/);
    assert.equal(settingsPath.startsWith(repoRoot), false, 'host settings must live outside the repository');
  } finally {
    await client.end().catch(() => {});
    // Best-effort: the host process can still hold a handle on its cwd for a
    // moment after exit (EBUSY on Windows). This is disposable temp state, so a
    // failed unlink must not mask the acceptance verdict.
    try {
      rmSync(nousRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch { /* disposable temp fixture */ }
  }
});
