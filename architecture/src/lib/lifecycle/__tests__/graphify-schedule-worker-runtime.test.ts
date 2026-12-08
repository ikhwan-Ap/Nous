import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, parse, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import {
  GRAPHIFY_BUILD_LOCK_PREFIX,
  GRAPHIFY_FILE_CHANGED_EVENT_TYPE,
  GRAPHIFY_MAX_ATTEMPTS,
  coalesceFileChangeEvents,
  projectPendingGraphifySchedule,
  resolveBoundedHead,
  type GraphifyScheduleDeps,
} from '../graphify-schedule-worker.js';
import {
  DIGEST_A,
  event,
  fakeCheckout,
  fakeClient,
  fakeGraphifyPackage,
  fakeLinkedWorktree,
  stateRow,
} from './graphify-schedule-worker.fixtures.js';
// ---------------------------------------------------------------------------
// Worker-thread timeout + Graphify ESM fixture + no child_process
// ---------------------------------------------------------------------------

test('filterWorkerExecArgv forwards only deduplicated loader flags and strips Node v24 test-runner flags', async () => {
  const { filterWorkerExecArgv } = await import('../graphify-schedule-worker.js');
  const filtered = filterWorkerExecArgv([
    '--test-isolation=process',
    '--stack-trace-limit=10',
    '--secure-heap=0',
    '--v8-pool-size=4',
    '--tls-cipher-list=TLS_AES_256_GCM_SHA384',
    '--import=file:///opt/tsx/loader.mjs',
    '--require=/opt/tsx/preflight.cjs',
    '--require',
    '/opt/tsx/preflight.cjs',
    '--import',
    'file:///opt/tsx/loader.mjs',
    '--conditions=node',
    '--node-snapshot',
  ]);
  assert.deepEqual(filtered, [
    '--import',
    'file:///opt/tsx/loader.mjs',
    '--require',
    '/opt/tsx/preflight.cjs',
    '--conditions',
    'node',
  ]);
});

test('prepare timeout actually terminates a synthetic hanging worker', async () => {
  const { runPrepareInWorker } = await import('../graphify-schedule-worker.js');
  const started = Date.now();
  const r = await runPrepareInWorker({
    mode: 'hang',
    stagingDir: mkdtempSync(join(tmpdir(), 'g2-hang-')),
    nousRoot: process.cwd(),
    outPath: join(tmpdir(), 'g2-hang-out.json'),
    timeoutMs: 400,
  });
  const elapsed = Date.now() - started;
  assert.equal(r.ok, false);
  assert.match(r.error, /timeout|terminated/i);
  assert.ok(elapsed < 5000, `timeout should not hang parent (elapsed=${elapsed})`);
});

test('Graphify ESM/WASM tiny fixture executes inside worker via public API only', async () => {
  const staging = mkdtempSync(join(tmpdir(), 'g2-fix-'));
  // Outside any VCS ancestry: OS temp is fine.
  writeFileSync(join(staging, 'hello.ts'), 'export function hello() { return 1; }\n');
  const outPath = join(staging, 'graph.json');
  const { runPrepareInWorker } = await import('../graphify-schedule-worker.js');
  const r = await runPrepareInWorker({
    mode: 'graphify',
    stagingDir: staging,
    nousRoot: resolve(process.cwd()),
    outPath,
    timeoutMs: 60_000,
  });
  assert.equal(r.ok, true, `prepare failed: ${JSON.stringify(r)}`);
  assert.ok(existsSync(outPath));
  const raw = readFileSync(outPath);
  assert.ok(raw.byteLength > 2);
  const parsed = JSON.parse(raw.toString('utf8'));
  assert.ok(Array.isArray(parsed.nodes) || Array.isArray(parsed.graph?.nodes) || typeof parsed === 'object');
  // Non-vacuous: the ESM/WASM tree-sitter path must actually extract the
  // fixture's declaration, not merely emit a well-formed empty envelope.
  const nodes: Array<{ source_file?: string }> = Array.isArray(parsed.nodes)
    ? parsed.nodes
    : (parsed.graph?.nodes ?? []);
  assert.ok(
    nodes.some((n) => n?.source_file === 'hello.ts'),
    `WASM extraction produced no node for the fixture: ${JSON.stringify(parsed).slice(0, 400)}`,
  );
  rmSync(staging, { recursive: true, force: true });
});

test('prepare resolves Graphify for a nested project root with no node_modules of its own', async () => {
  // AGENTS.md forbids per-worktree installs: a nested/worktree root legitimately
  // has no node_modules of its own and must reuse the trusted checkout's tree.
  const staging = mkdtempSync(join(tmpdir(), 'g2-anc-'));
  writeFileSync(join(staging, 'hello.ts'), 'export function hello() { return 1; }\n');
  const outPath = join(staging, 'graph.json');
  const nestedRoot = resolve(process.cwd(), 'architecture');
  assert.equal(
    existsSync(join(nestedRoot, 'node_modules')),
    false,
    'fixture precondition: nested root must have no node_modules of its own',
  );
  const { runPrepareInWorker } = await import('../graphify-schedule-worker.js');
  const r = await runPrepareInWorker({
    mode: 'graphify',
    stagingDir: staging,
    nousRoot: nestedRoot,
    outPath,
    timeoutMs: 60_000,
  });
  assert.equal(r.ok, true, `trusted resolution failed: ${JSON.stringify(r)}`);
  assert.ok(existsSync(outPath));
  rmSync(staging, { recursive: true, force: true });
});

test('trusted roots for a linked worktree are exactly the worktree root and its primary checkout', async () => {
  const { deriveTrustedRoots } = await import('../graphify-prepare-worker.js');
  const box = mkdtempSync(join(tmpdir(), 'g2-trust-'));
  const primary = fakeCheckout(join(box, 'hermes'));
  const worktree = fakeLinkedWorktree(primary, 'agent-x');

  const roots = deriveTrustedRoots(join(worktree, 'architecture', 'src', 'lib', 'lifecycle'));
  assert.deepEqual(roots, [worktree, primary]);
  // The intermediate plumbing directories are never trusted search roots.
  assert.equal(roots.includes(join(primary, '.claude')), false);
  assert.equal(roots.includes(join(primary, '.claude', 'worktrees')), false);
  rmSync(box, { recursive: true, force: true });
});

test('a worktree without node_modules resolves the primary checkout package', async () => {
  const { deriveTrustedRoots, resolveGraphifyPackageDirIn } = await import('../graphify-prepare-worker.js');
  const box = mkdtempSync(join(tmpdir(), 'g2-reuse-anc-'));
  const primary = fakeCheckout(join(box, 'hermes'));
  const worktree = fakeLinkedWorktree(primary, 'agent-x');
  const expected = fakeGraphifyPackage(primary, '0.17.1');

  const found = resolveGraphifyPackageDirIn(deriveTrustedRoots(join(worktree, 'architecture', 'src')));
  assert.equal(found, expected);
  rmSync(box, { recursive: true, force: true });
});

test('a relative gitdir pointer resolves against the checkout, not process.cwd()', async () => {
  const { deriveTrustedRoots } = await import('../graphify-prepare-worker.js');
  const box = mkdtempSync(join(tmpdir(), 'g2-relptr-'));
  const primary = fakeCheckout(join(box, 'hermes'));
  const worktree = fakeLinkedWorktree(primary, 'agent-x', { relativePointer: true });
  // Precondition: the pointer really is relative, and the test process cwd is
  // somewhere else entirely — so resolving against cwd cannot reach `primary`.
  const pointer = readFileSync(join(worktree, '.git'), 'utf8');
  assert.match(pointer, /gitdir:\s*\.\.[\\/]/, 'fixture must write a relative pointer');
  assert.notEqual(resolve(process.cwd()), primary);

  assert.deepEqual(deriveTrustedRoots(join(worktree, 'architecture', 'src')), [worktree, primary]);
  rmSync(box, { recursive: true, force: true });
});

test('a worktree whose admin directory has no reverse gitdir pointer is not trusted', async () => {
  const { deriveTrustedRoots } = await import('../graphify-prepare-worker.js');
  const box = mkdtempSync(join(tmpdir(), 'g2-norev-'));
  const primary = fakeCheckout(join(box, 'hermes'));
  // A stray or copied `.git` file is far likelier than a real attack; without
  // the reverse pointer it must not confer trust on the claimed primary.
  const worktree = fakeLinkedWorktree(primary, 'agent-x', { reversePointsTo: null });
  fakeGraphifyPackage(primary, '0.17.1');

  assert.deepEqual(deriveTrustedRoots(join(worktree, 'architecture', 'src')), [worktree]);
  rmSync(box, { recursive: true, force: true });
});

test('a checkout claiming an unrelated primary is rejected by the reverse pointer', async () => {
  const { deriveTrustedRoots, resolveGraphifyPackageDirIn } = await import('../graphify-prepare-worker.js');
  const box = mkdtempSync(join(tmpdir(), 'g2-hijack-'));
  const victim = fakeCheckout(join(box, 'hermes'));
  const attacker = fakeCheckout(join(box, 'attacker'));
  fakeGraphifyPackage(attacker, '0.17.1');
  // The attacker's admin dir has the right SHAPE and a reverse pointer, but the
  // reverse pointer names a different worktree — so the claim does not match.
  const worktree = fakeLinkedWorktree(victim, 'agent-x');
  const attackerAdmin = join(attacker, '.git', 'worktrees', 'agent-x');
  mkdirSync(attackerAdmin, { recursive: true });
  writeFileSync(join(attackerAdmin, 'gitdir'), `${join(box, 'someone-else', '.git')}\n`);
  writeFileSync(join(worktree, '.git'), `gitdir: ${attackerAdmin}\n`);

  const roots = deriveTrustedRoots(join(worktree, 'architecture', 'src'));
  assert.deepEqual(roots, [worktree], 'a mismatched reverse pointer must not add a trusted root');
  assert.equal(
    resolveGraphifyPackageDirIn(roots),
    null,
    "the attacker's same-version package must never become executable",
  );
  rmSync(box, { recursive: true, force: true });
});

test('a traversal gitdir pointer without the worktrees admin shape is rejected', async () => {
  const { deriveTrustedRoots } = await import('../graphify-prepare-worker.js');
  const box = mkdtempSync(join(tmpdir(), 'g2-traverse-'));
  const primary = fakeCheckout(join(box, 'hermes'));
  const worktree = fakeCheckout(join(primary, '.claude', 'worktrees', 'agent-x'));
  fakeGraphifyPackage(box, '0.17.1');
  // `..` segments aimed at the shared parent: three-levels-up would name `box`
  // as primary. The admin-shape requirement must reject it before that.
  writeFileSync(join(worktree, '.git'), 'gitdir: ../../../../.git/elsewhere/agent-x\n');

  assert.deepEqual(deriveTrustedRoots(join(worktree, 'architecture', 'src')), [worktree]);
  rmSync(box, { recursive: true, force: true });
});

test('a same-version Graphify above the trust boundary is rejected, never executed', async () => {
  const { deriveTrustedRoots, resolveGraphifyPackageDirIn } = await import('../graphify-prepare-worker.js');
  const box = mkdtempSync(join(tmpdir(), 'g2-outside-'));
  // Version-pin parity is deliberate: the pin must not be what saves us here.
  const intruder = fakeGraphifyPackage(box, '0.17.1');
  assert.ok(existsSync(join(intruder, 'package.json')), 'fixture must plant a same-version package');
  const primary = fakeCheckout(join(box, 'hermes'));

  const roots = deriveTrustedRoots(join(primary, 'architecture', 'src'));
  assert.deepEqual(roots, [primary], 'a standalone checkout trusts only itself');
  assert.equal(
    resolveGraphifyPackageDirIn(roots),
    null,
    'resolution must not escape the checkout to load a package it does not own',
  );
  rmSync(box, { recursive: true, force: true });
});

test('absence fails closed regardless of what lives above the trusted roots', async () => {
  const { resolveGraphifyPackageDirIn } = await import('../graphify-prepare-worker.js');
  const box = mkdtempSync(join(tmpdir(), 'g2-absent-'));
  const primary = fakeCheckout(join(box, 'hermes'));
  // Synthetic roots only: the verdict cannot depend on the real temp/home tree.
  assert.equal(resolveGraphifyPackageDirIn([primary]), null);
  assert.equal(resolveGraphifyPackageDirIn([]), null);
  rmSync(box, { recursive: true, force: true });
});

test('code-root discovery terminates at the filesystem root on this platform', async () => {
  const { findCodeRoot } = await import('../graphify-prepare-worker.js');
  // parse().root is the platform root: 'D:\\' on Windows, '/' on POSIX. A
  // non-terminating walk would hang here rather than return.
  const platformRoot = parse(resolve(tmpdir())).root;
  const nowhere = join(platformRoot, 'nous-no-such-dir-4f2a', 'deeper', 'still');
  assert.equal(findCodeRoot(nowhere), null);
});

test('schedule worker source never spawns child_process or Graphify CLI', () => {
  const src = readFileSync(new URL('../graphify-schedule-worker.ts', import.meta.url), 'utf8');
  const workerSrc = readFileSync(new URL('../graphify-prepare-worker.ts', import.meta.url), 'utf8');
  for (const body of [src, workerSrc]) {
    assert.doesNotMatch(body, /from ['"]node:child_process['"]/);
    assert.doesNotMatch(body, /from ['"]child_process['"]/);
    assert.doesNotMatch(body, /execFile\s*\(|spawn\s*\(|exec\s*\(/);
    assert.doesNotMatch(body, /graphify\.cmd|dist\/cli\.js/);
  }
  // Must use worker_threads
  assert.match(src, /worker_threads/);
  // Public API only (invoked inside the worker entry)
  assert.match(workerSrc, /detect/);
  assert.match(workerSrc, /extract/);
  assert.match(workerSrc, /buildFromJson/);
  assert.match(workerSrc, /toJson/);
});

// ---------------------------------------------------------------------------
// Prepare failure: public ok:false + durable last_error (never false green)
// ---------------------------------------------------------------------------

test('prepare failure returns ok:false graphify_prepare_* and persists last_error/in_flight false', async () => {
  const nousRoot = mkdtempSync(join(tmpdir(), 'g2-fail-'));
  const sourceRoot = mkdtempSync(join(tmpdir(), 'g2-fails-'));
  writeFileSync(join(sourceRoot, 'a.ts'), 'export {}\n');
  let phase: 'claim' | 'complete' = 'claim';
  let claimedFp: string | null = null;
  let completionParams: unknown[] | null = null;
  const client = fakeClient([
    {
      match: /FROM graphify_build_state/,
      respond: () => {
        if (phase === 'claim') return { rows: [stateRow()] };
        return {
          rows: [stateRow({
            in_flight: true,
            attempts: 1,
            source_fingerprint: claimedFp,
            cursor_last_event_id: '0',
          })],
        };
      },
    },
    {
      match: /FROM nous_events/,
      respond: () => ({
        rows: [{
          id: '3',
          event_type: GRAPHIFY_FILE_CHANGED_EVENT_TYPE,
          source: 'claude-code-hook',
          subject_type: 'file',
          subject_id: '3',
          task_id: null,
          session_id: 's',
          payload: { path: 'a.ts', digest: DIGEST_A },
          created_at: new Date(),
          consumed_at: null,
          idempotency_key: null,
          host_event_id: null,
          project_id: 'life-1',
          run_id: null,
          event_class: 'RAW_EVENT',
          causation_id: null,
          correlation_id: null,
          generation: 0,
          trust_level: 'high',
          received_at: new Date(),
        }],
      }),
    },
    {
      match: /INSERT INTO graphify_build_state/,
      respond: (call) => {
        claimedFp = String(call.params[2] ?? '');
        phase = 'complete';
        return { rows: [{ project_id: 'life-1' }] };
      },
    },
    {
      match: /UPDATE graphify_build_state/,
      respond: (call) => {
        completionParams = call.params;
        return { rows: [{ project_id: 'life-1' }], rowCount: 1 };
      },
    },
  ]);
  const result = await projectPendingGraphifySchedule({
    lifecycleProjectId: 'life-1',
    registeredProjectSlug: 'slug',
    nousRoot,
    sourceRoot,
    databaseUrl: 'postgres://x',
    client: client as any,
    prepareBuild: async () => ({ ok: false, error: 'graphify_prepare_failed' }),
  } as any);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.match(result.error, /^graphify_prepare_/);
  }
  assert.ok(Array.isArray(completionParams));
  // UPDATE params: project, attempts, source_fp, cursor, last_error, prepared_fp, prepared_digest, updated_at
  assert.equal(completionParams![4], 'graphify_prepare_failed');
  assert.equal(completionParams![5], null);
  assert.equal(completionParams![6], null);
  rmSync(nousRoot, { recursive: true, force: true });
  rmSync(sourceRoot, { recursive: true, force: true });
});

test('prepare timeout / missing output / mutated bundle return ok:false graphify_prepare_* only', async () => {
  const nousRoot = mkdtempSync(join(tmpdir(), 'g2-fail2-'));
  const sourceRoot = mkdtempSync(join(tmpdir(), 'g2-fails2-'));
  writeFileSync(join(sourceRoot, 'a.ts'), 'export {}\n');

  async function runWithPrepare(
    prepareBuild: GraphifyScheduleDeps['prepareBuild'],
    errorCode: string,
  ) {
    let phase: 'claim' | 'complete' = 'claim';
    let claimedFp: string | null = null;
    const client = fakeClient([
      {
        match: /FROM graphify_build_state/,
        respond: () => {
          if (phase === 'claim') return { rows: [stateRow()] };
          return {
            rows: [stateRow({
              in_flight: true,
              attempts: 1,
              source_fingerprint: claimedFp,
              cursor_last_event_id: '0',
            })],
          };
        },
      },
      {
        match: /FROM nous_events/,
        respond: () => ({
          rows: [{
            id: '3',
            event_type: GRAPHIFY_FILE_CHANGED_EVENT_TYPE,
            source: 'claude-code-hook',
            subject_type: 'file',
            subject_id: '3',
            task_id: null,
            session_id: 's',
            payload: { path: 'a.ts', digest: DIGEST_A },
            created_at: new Date(),
            consumed_at: null,
            idempotency_key: null,
            host_event_id: null,
            project_id: 'life-1',
            run_id: null,
            event_class: 'RAW_EVENT',
            causation_id: null,
            correlation_id: null,
            generation: 0,
            trust_level: 'high',
            received_at: new Date(),
          }],
        }),
      },
      {
        match: /INSERT INTO graphify_build_state/,
        respond: (call) => {
          claimedFp = String(call.params[2] ?? '');
          phase = 'complete';
          return { rows: [{ project_id: 'life-1' }] };
        },
      },
      {
        match: /UPDATE graphify_build_state/,
        respond: () => ({ rows: [{ project_id: 'life-1' }], rowCount: 1 }),
      },
    ]);
    const result = await projectPendingGraphifySchedule({
      lifecycleProjectId: 'life-1',
      registeredProjectSlug: 'slug',
      nousRoot,
      sourceRoot,
      databaseUrl: 'postgres://x',
      client: client as any,
      prepareBuild,
    } as any);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error, errorCode);
  }

  await runWithPrepare(
    async () => ({ ok: false, error: 'graphify_prepare_timeout_terminated' }),
    'graphify_prepare_timeout_terminated',
  );
  await runWithPrepare(
    async () => ({ ok: false, error: 'graphify_prepare_missing_output' }),
    'graphify_prepare_missing_output',
  );
  await runWithPrepare(
    async () => ({ ok: false, error: 'graphify_bundle_digest_mismatch_under_lock' }),
    'graphify_bundle_digest_mismatch_under_lock',
  );
  rmSync(nousRoot, { recursive: true, force: true });
  rmSync(sourceRoot, { recursive: true, force: true });
});

test('worker posts only stable error codes — never raw exception messages', () => {
  const workerSrc = readFileSync(new URL('../graphify-prepare-worker.ts', import.meta.url), 'utf8');
  // Catch path must not leak err.message / paths / secrets.
  assert.doesNotMatch(workerSrc, /err\.message|error\.message|String\(err\)|String\(error\)/);
  assert.match(workerSrc, /graphify_prepare_failed/);
  // toJson false must be handled as stable failure, not ignored.
  assert.match(workerSrc, /toJson[\s\S]{0,120}graphify_prepare_/);
});

// ---------------------------------------------------------------------------
// Deterministic community detection before toJson
// ---------------------------------------------------------------------------

test('the prepare worker clusters the graph and passes real communities to toJson', () => {
  const workerSrc = readFileSync(new URL('../graphify-prepare-worker.ts', import.meta.url), 'utf8');

  // cluster() must be pulled off the same public module as the rest of the API.
  assert.match(workerSrc, /\bcluster\b/, 'the worker must use the public cluster() export');
  assert.match(workerSrc, /mod\.cluster/, 'cluster comes from the resolved Graphify module');

  // The clustering has to run against the built graph, before serialisation.
  assert.match(
    workerSrc,
    /cluster\s*\(\s*graph[\s\S]{0,200}toJson\s*\(/,
    'communities must be computed from the built graph before toJson writes it',
  );

  // The old `{}` placeholder wrote a graph in which every node had community null.
  assert.doesNotMatch(
    workerSrc,
    /toJson\s*\(\s*graph\s*,\s*\{\s*\}\s*,/,
    'toJson must not be handed an empty communities placeholder',
  );

  // No Python / NetworkX / subprocess / standalone HTML may creep in with it.
  assert.doesNotMatch(workerSrc, /networkx|python|\.py\b/i);
  assert.doesNotMatch(workerSrc, /from ['"]node:child_process['"]|from ['"]child_process['"]/);
});

test('a missing or unusable cluster export fails closed with a stable code', () => {
  const workerSrc = readFileSync(new URL('../graphify-prepare-worker.ts', import.meta.url), 'utf8');
  // cluster must join the existing typeof-function API completeness gate rather
  // than being called blind on an older/newer package that lacks it.
  assert.match(
    workerSrc,
    /typeof\s+cluster\s*!==\s*['"]function['"]/,
    'cluster must be checked before use, like every other required export',
  );
  assert.match(workerSrc, /graphify_api_incomplete/);
});

test('clustering failure is a stable prepare error, never a silent uncommunitied graph', () => {
  const workerSrc = readFileSync(new URL('../graphify-prepare-worker.ts', import.meta.url), 'utf8');
  // A cluster() throw must surface as its own stable code, so a failed clustering
  // can never be published as a graph that merely looks like it has no communities.
  assert.match(workerSrc, /graphify_prepare_cluster_failed/);
  const parentSrc = readFileSync(new URL('../graphify-schedule-worker.ts', import.meta.url), 'utf8');
  assert.match(
    parentSrc,
    /graphify_prepare_cluster_failed/,
    'the parent must allowlist the cluster failure code or it degrades to a generic error',
  );
});

test('runPrepareInWorker allowlists stable error codes only', async () => {
  const { runPrepareInWorker } = await import('../graphify-schedule-worker.js');
  const src = readFileSync(new URL('../graphify-schedule-worker.ts', import.meta.url), 'utf8');
  // Parent must not forward arbitrary msg.error strings; allowlist only.
  assert.match(src, /STABLE_PREPARE_ERRORS|isStablePrepareError|ALLOWLIST/);
  // timer must be declared before settle so spawn failure cannot TDZ.
  assert.match(src, /let timer[\s\S]{0,200}settle|timer\s*=\s*null[\s\S]{0,80}settle|const timer[\s\S]{0,40}null/);
  void runPrepareInWorker;
});

// ---------------------------------------------------------------------------
// Bounded HEAD resolution honesty
// ---------------------------------------------------------------------------

test('resolveBoundedHead supports normal .git and returns null when unprovable', () => {
  const root = mkdtempSync(join(tmpdir(), 'g2-head-'));
  // No .git → honest null
  assert.equal(resolveBoundedHead(root), null);
  // Minimal .git/HEAD
  mkdirSync(join(root, '.git'), { recursive: true });
  writeFileSync(join(root, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  mkdirSync(join(root, '.git', 'refs', 'heads'), { recursive: true });
  writeFileSync(join(root, '.git', 'refs', 'heads', 'main'), 'abc123def456\n');
  assert.equal(resolveBoundedHead(root), 'abc123def456');
  // Detached HEAD
  writeFileSync(join(root, '.git', 'HEAD'), 'deadbeefcafebabe\n');
  assert.equal(resolveBoundedHead(root), 'deadbeefcafebabe');
  rmSync(root, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// Lock name contract
// ---------------------------------------------------------------------------

test('advisory lock prefix is nous:graphify-build:v1:', () => {
  assert.equal(GRAPHIFY_BUILD_LOCK_PREFIX, 'nous:graphify-build:v1:');
});

// ---------------------------------------------------------------------------
// I3: partial receipt (fingerprint XOR digest) must not noop
// ---------------------------------------------------------------------------

test('partial prepared receipt (fingerprint without digest) reclaims instead of noop', async () => {
  const nousRoot = mkdtempSync(join(tmpdir(), 'g2-part-'));
  const sourceRoot = mkdtempSync(join(tmpdir(), 'g2-parts-'));
  writeFileSync(join(sourceRoot, 'a.ts'), 'export {}\n');
  let claimed = false;
  const client = fakeClient([
    {
      match: /FROM graphify_build_state/,
      respond: () => ({
        rows: [stateRow({
          source_fingerprint: 'will-not-match-until-coalesced',
          prepared_fingerprint: 'f'.repeat(64),
          prepared_digest: null,
          last_error: null,
          in_flight: false,
        })],
      }),
    },
    {
      match: /FROM nous_events/,
      respond: () => ({
        rows: [{
          id: '9',
          event_type: GRAPHIFY_FILE_CHANGED_EVENT_TYPE,
          source: 'claude-code-hook',
          subject_type: 'file',
          subject_id: '9',
          task_id: null,
          session_id: 's',
          payload: { path: 'a.ts', digest: DIGEST_A },
          created_at: new Date(),
          consumed_at: null,
          idempotency_key: null,
          host_event_id: null,
          project_id: 'life-1',
          run_id: null,
          event_class: 'RAW_EVENT',
          causation_id: null,
          correlation_id: null,
          generation: 0,
          trust_level: 'high',
          received_at: new Date(),
        }],
      }),
    },
    {
      match: /INSERT INTO graphify_build_state/,
      respond: () => {
        claimed = true;
        return { rows: [{ project_id: 'life-1' }] };
      },
    },
    {
      match: /UPDATE graphify_build_state/,
      respond: () => ({ rows: [{ project_id: 'life-1' }], rowCount: 1 }),
    },
  ]);
  const result = await projectPendingGraphifySchedule({
    lifecycleProjectId: 'life-1',
    registeredProjectSlug: 'slug',
    nousRoot,
    sourceRoot,
    databaseUrl: 'postgres://x',
    client: client as any,
    prepareBuild: async () => ({
      ok: true,
      preparedFingerprint: '1'.repeat(64),
      preparedDigest: '2'.repeat(64),
      bundlePath: join(nousRoot, 'graph.json'),
    }),
  } as any);
  // Partial receipt must not skip as prepared-noop.
  if (result.ok) assert.notEqual(result.status, 'noop');
  assert.equal(claimed, true);
  rmSync(nousRoot, { recursive: true, force: true });
  rmSync(sourceRoot, { recursive: true, force: true });
});
test('arbitrary sourceRoot outside registered project fails closed', async () => {
  const nousRoot = mkdtempSync(join(tmpdir(), 'g2-arb-'));
  const outsider = mkdtempSync(join(tmpdir(), 'g2-out-'));
  writeFileSync(join(outsider, 'a.ts'), 'export {}\n');
  // nous is a known registered project; outsider must not be accepted as its root.
  const result = await projectPendingGraphifySchedule({
    lifecycleProjectId: 'life-1',
    registeredProjectSlug: 'nous',
    nousRoot,
    sourceRoot: outsider,
    databaseUrl: 'postgres://x',
    client: fakeClient([]) as any,
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.error, /source_root|unregistered|invalid_source/);
  rmSync(nousRoot, { recursive: true, force: true });
  rmSync(outsider, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// max_attempts must actually skip when fingerprint matches
// ---------------------------------------------------------------------------

test('max_attempts skips when same fingerprint already failed GRAPHIFY_MAX_ATTEMPTS times', async () => {
  const nousRoot = mkdtempSync(join(tmpdir(), 'g2-max-'));
  const sourceRoot = mkdtempSync(join(tmpdir(), 'g2-maxs-'));
  writeFileSync(join(sourceRoot, 'a.ts'), 'export {}\n');
  const events = [{
    id: '5',
    event_type: GRAPHIFY_FILE_CHANGED_EVENT_TYPE,
    source: 'claude-code-hook',
    subject_type: 'file',
    subject_id: '5',
    task_id: null,
    session_id: 's',
    payload: { path: 'a.ts', digest: DIGEST_A },
    created_at: new Date(),
    consumed_at: null,
    idempotency_key: null,
    host_event_id: null,
    project_id: 'life-1',
    run_id: null,
    event_class: 'RAW_EVENT',
    causation_id: null,
    correlation_id: null,
    generation: 0,
    trust_level: 'high',
    received_at: new Date(),
  }];
  // Same bound slug the lane below runs under, so the derived fingerprint the
  // state row carries is the one the lane recomputes.
  const candidate = coalesceFileChangeEvents('life-1', [event({
    id: '5', projectId: 'life-1', payload: { path: 'a.ts', digest: DIGEST_A },
  })], 'slug');
  let claimed = false;
  const client = fakeClient([
    {
      match: /FROM graphify_build_state/,
      respond: () => ({
        rows: [stateRow({
          attempts: GRAPHIFY_MAX_ATTEMPTS,
          source_fingerprint: candidate.fingerprint,
          last_error: 'graphify_prepare_failed',
          in_flight: false,
        })],
      }),
    },
    { match: /FROM nous_events/, respond: () => ({ rows: events }) },
    {
      match: /INSERT INTO graphify_build_state/,
      respond: () => {
        claimed = true;
        return { rows: [{ project_id: 'life-1' }] };
      },
    },
  ]);
  const r = await projectPendingGraphifySchedule({
    lifecycleProjectId: 'life-1',
    registeredProjectSlug: 'slug',
    nousRoot,
    sourceRoot,
    databaseUrl: 'postgres://x',
    client: client as any,
  });
  assert.equal(r.ok, true);
  if (r.ok) assert.equal(r.status, 'max_attempts');
  assert.equal(claimed, false);
  rmSync(nousRoot, { recursive: true, force: true });
  rmSync(sourceRoot, { recursive: true, force: true });
});

// Hang proof must be a sync busy-loop, not setInterval.
test('hang worker uses sync busy-loop not setInterval', () => {
  const src = readFileSync(new URL('../graphify-schedule-worker.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /setInterval\(\s*\(\)\s*=>\s*\{\s*\}\s*,\s*1e9\s*\)/);
  assert.match(src, /while\s*\(\s*Date\.now\(\)\s*<\s*end\s*\)|while\s*\(true\)/);
});