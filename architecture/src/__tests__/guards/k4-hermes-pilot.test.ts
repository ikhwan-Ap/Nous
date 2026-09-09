import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  HERMES_PILOT_ACTIVATION_BLOCKED_REASONS,
  HERMES_PILOT_BASELINE_MAX,
  compareHermesPointerBaseline,
  compileHermesPointerPilotContext,
  loadHermesHeadInventory,
  parseHermesPointerBaseline,
  runHermesPilot,
  runHermesPilotProductionComposition,
  writeHermesPilotReport,
} from '../../../../scripts/acceptance/pilot-k4-hermes.js';

const digest = (character: string) => character.repeat(64);
const entry = (
  relativePath: string,
  contentDigest: string | undefined,
  freshness: 'current' | 'stale_risk' = 'current',
  root: 'runtime' | 'nous-workspace' = 'runtime',
) => ({
  pointer: `nous://project/hermes/${root}/${encodeURIComponent(relativePath)}`,
  root,
  relativePath,
  ...(contentDigest === undefined ? {} : { digest: contentDigest }),
  byteSize: 10,
  classification: 'verified_manifest',
  freshness,
  status: 'eligible',
  reason: 'eligible',
});

function baseline(entries: unknown[]) {
  return {
    schemaVersion: '1',
    status: 'acceptance_fail',
    acceptance: 'baseline',
    generatedAt: '2026-08-19T23:03:11.186Z',
    projectSlug: 'hermes',
    corpus: {
      schemaVersion: '1',
      status: 'scanned',
      projectSlug: 'hermes',
      roots: ['runtime', 'nous-workspace'],
      generatedAt: '2026-08-19T23:03:09.853Z',
      entries,
      metrics: { corpusScanned: entries.length, eligible: entries.length, rejected: 0, deduped: 0 },
    },
  };
}

test('baseline comparison distinguishes included, version update, stale, and degraded metadata', () => {
  const parsed = parseHermesPointerBaseline(baseline([
    entry('tracked/same.json', digest('a')),
    entry('tracked/changed.json', digest('b')),
    entry('missing/old.json', digest('c'), 'stale_risk', 'nous-workspace'),
    entry('ignored/runtime.json', digest('d')),
  ]));
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  if (!parsed.ok) return;

  const comparison = compareHermesPointerBaseline(parsed.value, {
    headSha: digest('e'),
    tracked: [
      { path: 'projects/hermes/runtime/tracked/same.json', mode: '100644', digest: digest('a'), byteSize: 10 },
      { path: 'projects/hermes/runtime/tracked/changed.json', mode: '100644', digest: digest('f'), byteSize: 12 },
    ],
    ignoredPaths: ['projects/hermes/runtime/ignored/runtime.json'],
  });

  assert.equal(comparison.ok, true, JSON.stringify(comparison));
  if (!comparison.ok) return;
  assert.deepEqual(comparison.value.counts, {
    considered: 4,
    included: 1,
    versionUpdate: 1,
    stale: 1,
    degraded: 1,
  });
  assert.deepEqual(
    comparison.value.records.map((record) => [record.relativePath, record.disposition, record.reason]),
    [
      ['ignored/runtime.json', 'degraded', 'baseline_pointer_untracked_by_git'],
      ['missing/old.json', 'stale', 'tracked_candidate_absent_from_head'],
      ['tracked/changed.json', 'version_update', 'head_digest_changed'],
      ['tracked/same.json', 'included', 'head_digest_equal'],
    ],
  );
});

test('the real runtime-only shape degrades honestly instead of manufacturing stale or knowledge records', () => {
  const parsed = parseHermesPointerBaseline(baseline([
    entry('evidence/composer/.registry/R134/manifest.json', digest('a'), 'stale_risk'),
    entry('evidence/skills-cleanup/sha256-manifest.txt', digest('b')),
  ]));
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  const comparison = compareHermesPointerBaseline(parsed.value, {
    headSha: digest('c'),
    tracked: [],
    ignoredPaths: [
      'projects/hermes/runtime/evidence/composer/.registry/R134/manifest.json',
      'projects/hermes/runtime/evidence/skills-cleanup/sha256-manifest.txt',
    ],
  });
  assert.equal(comparison.ok, true);
  if (!comparison.ok) return;
  assert.deepEqual(comparison.value.counts, {
    considered: 2,
    included: 0,
    versionUpdate: 0,
    stale: 0,
    degraded: 2,
  });

  const first = compileHermesPointerPilotContext(comparison.value);
  const second = compileHermesPointerPilotContext(comparison.value);
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(second.ok, true, JSON.stringify(second));
  if (!first.ok || !second.ok) return;
  assert.equal(first.value.capsuleDigest, second.value.capsuleDigest);
  assert.equal(first.value.records.length, 4);
  assert.equal(first.value.records.every((record) => record.priority === 'P0'), true);
  assert.equal(first.value.records.some((record) => record.priority === 'P2'), false);
  assert.equal(first.value.selectedCount, 4);
});

test('baseline parser rejects malformed, sparse, and unbounded metadata before comparison', () => {
  assert.equal(parseHermesPointerBaseline(null).ok, false);
  assert.equal(parseHermesPointerBaseline(baseline([entry('../escape.json', digest('a'))])).ok, false);
  assert.equal(parseHermesPointerBaseline(baseline([entry('valid.json', undefined)])).ok, false);

  const sparse = Array(HERMES_PILOT_BASELINE_MAX);
  sparse[0] = entry('valid.json', digest('a'));
  assert.equal(parseHermesPointerBaseline(baseline(sparse)).ok, false);

  const tooMany = Array.from(
    { length: HERMES_PILOT_BASELINE_MAX + 1 },
    (_, index) => entry(`manifest-${index}.json`, digest((index % 10).toString())),
  );
  assert.equal(parseHermesPointerBaseline(baseline(tooMany)).ok, false);
});

test('activation stays frozen false with closed blockers and pointer identities never become record ids', () => {
  const parsed = parseHermesPointerBaseline(baseline([entry('has/slashes.json', digest('a'))]));
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  const comparison = compareHermesPointerBaseline(parsed.value, {
    headSha: digest('b'),
    tracked: [],
    ignoredPaths: ['projects/hermes/runtime/has/slashes.json'],
  });
  assert.equal(comparison.ok, true);
  if (!comparison.ok) return;

  assert.equal(comparison.value.activationEligible, false);
  assert.deepEqual(comparison.value.activationBlockedReasons, HERMES_PILOT_ACTIVATION_BLOCKED_REASONS);
  assert.equal(Object.isFrozen(comparison.value), true);
  assert.equal(Object.isFrozen(comparison.value.activationBlockedReasons), true);
  assert.throws(() => {
    (comparison.value as { activationEligible: boolean }).activationEligible = true;
  }, TypeError);

  const compiled = compileHermesPointerPilotContext(comparison.value);
  assert.equal(compiled.ok, true);
  if (!compiled.ok) return;
  assert.equal(compiled.value.records.some((record) => /[/%\\]/.test(record.recordId)), false);
});

test('HEAD inventory treats Git pathspec metacharacters as literal filename bytes', () => {
  const repo = mkdtempSync(join(tmpdir(), 'nous-k4-pilot-literal-git-'));
  try {
    execFileSync('git', ['init'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'pilot@example.invalid'], { cwd: repo });
    execFileSync('git', ['config', 'user.name', 'Pilot'], { cwd: repo });
    writeFileSync(join(repo, 'AGENT[SX].md'), 'literal brackets\n');
    execFileSync('git', ['add', 'AGENT[SX].md'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'literal'], { cwd: repo, stdio: 'ignore' });

    const inventory = loadHermesHeadInventory(repo, ['AGENT[SX].md']);
    assert.equal(inventory.ok, true, JSON.stringify(inventory));
    if (!inventory.ok) return;
    assert.equal(inventory.value.tracked.length, 1);
    assert.equal(inventory.value.tracked[0]?.path, 'AGENT[SX].md');
    assert.equal(
      inventory.value.tracked[0]?.digest,
      createHash('sha256').update('literal brackets\n').digest('hex'),
    );
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('HEAD inventory refuses directory and non-regular Git modes', () => {
  const repo = mkdtempSync(join(tmpdir(), 'nous-k4-pilot-mode-git-'));
  try {
    execFileSync('git', ['init'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'pilot@example.invalid'], { cwd: repo });
    execFileSync('git', ['config', 'user.name', 'Pilot'], { cwd: repo });
    mkdirSync(join(repo, 'docs'));
    writeFileSync(join(repo, 'docs', 'tracked.txt'), 'tracked\n');
    execFileSync('git', ['add', 'docs/tracked.txt'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'tree'], { cwd: repo, stdio: 'ignore' });

    const inventory = loadHermesHeadInventory(repo, ['docs']);
    assert.deepEqual(inventory, { ok: false, error: 'git_inventory_failed' });
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('HEAD inventory refuses a tracked symlink mode without reading its target', () => {
  const repo = mkdtempSync(join(tmpdir(), 'nous-k4-pilot-symlink-git-'));
  try {
    execFileSync('git', ['init'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'pilot@example.invalid'], { cwd: repo });
    execFileSync('git', ['config', 'user.name', 'Pilot'], { cwd: repo });
    writeFileSync(join(repo, 'bootstrap.txt'), 'bootstrap\n');
    execFileSync('git', ['add', 'bootstrap.txt'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'bootstrap'], { cwd: repo, stdio: 'ignore' });
    const objectId = execFileSync('git', ['hash-object', '-w', '--stdin'], {
      cwd: repo,
      input: 'outside-target',
      encoding: 'utf8',
    }).trim();
    execFileSync('git', ['update-index', '--add', '--cacheinfo', `120000,${objectId},link.txt`], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'symlink-mode'], { cwd: repo, stdio: 'ignore' });

    const inventory = loadHermesHeadInventory(repo, ['link.txt']);
    assert.deepEqual(inventory, { ok: false, error: 'git_inventory_failed' });
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('HEAD inventory hashes committed blob bytes and ignores a dirty working-tree replacement', () => {
  const repo = mkdtempSync(join(tmpdir(), 'nous-k4-pilot-git-'));
  try {
    execFileSync('git', ['init'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'pilot@example.invalid'], { cwd: repo });
    execFileSync('git', ['config', 'user.name', 'Pilot'], { cwd: repo });
    mkdirSync(join(repo, 'docs'), { recursive: true });
    writeFileSync(join(repo, 'docs', 'tracked.txt'), 'committed\n');
    execFileSync('git', ['add', 'docs/tracked.txt'], { cwd: repo });
    execFileSync('git', ['commit', '-m', 'baseline'], { cwd: repo, stdio: 'ignore' });
    writeFileSync(join(repo, 'docs', 'tracked.txt'), 'dirty replacement\n');

    const inventory = loadHermesHeadInventory(repo, ['docs/tracked.txt']);
    assert.equal(inventory.ok, true, JSON.stringify(inventory));
    if (!inventory.ok) return;
    assert.match(inventory.value.headSha, /^[a-f0-9]{40}$/);
    assert.equal(inventory.value.tracked.length, 1);
    assert.equal(
      inventory.value.tracked[0]?.digest,
      createHash('sha256').update('committed\n').digest('hex'),
    );
    assert.equal(inventory.value.tracked[0]?.byteSize, Buffer.byteLength('committed\n'));
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('pilot runner fails closed before loading baseline when acceptance DB target is unsafe', async () => {
  let baselineLoads = 0;
  const result = await runHermesPilot({
    env: { NOUS_ACCEPTANCE_DATABASE_URL: 'postgresql://developer.invalid:5432/app' },
    repoRoot: 'not-read',
    baselinePath: 'not-read',
  }, {
    loadBaseline: () => { baselineLoads += 1; return baseline([]); },
  });
  assert.equal(result.ok, false);
  assert.equal(result.ok ? '' : result.error, 'unsafe_acceptance_database');
  assert.equal(baselineLoads, 0);
});

test('bounded pilot report persists metadata and accounting without source bodies', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nous-k4-pilot-report-'));
  try {
    const paths = writeHermesPilotReport(dir, {
      contract: 'pilot_k4_hermes/v1',
      label: 'Hermes-derived pointer metadata',
      generatedAt: '2026-08-29T00:00:00.000Z',
      projectSlug: 'hermes',
      baselineGeneratedAt: '2026-08-19T23:03:11.186Z',
      headSha: digest('a'),
      counts: { considered: 20, included: 0, versionUpdate: 0, stale: 0, degraded: 20 },
      overlapCount: 0,
      production: {
        p0Count: 4, p2Count: 0, semanticKnowledgeProjected: false,
        knowledgeOverviewResolverInvoked: true, knowledgeOverviewProjected: false, watermark: '4',
        capsuleDigest: digest('b'), bytes: 320, chars: 320, tokenCeiling: 80,
      },
      activationEligible: false,
      activationBlockedReasons: HERMES_PILOT_ACTIVATION_BLOCKED_REASONS,
      semanticLearningClaimed: false,
    });
    const json = readFileSync(paths.jsonPath, 'utf8');
    const markdown = readFileSync(paths.reportPath, 'utf8');
    assert.doesNotMatch(json, /"(?:body|prompt|transcript|stdout|stderr|credential|secret)"\s*:/i);
    assert.doesNotMatch(json + markdown, /private-payload-sentinel/);
    assert.match(markdown, /contains no artifact body, source body, prompt, transcript, stdout, stderr, credential, or secret/i);
    assert.match(markdown, /included: 0/);
    assert.match(markdown, /degraded: 20/);
    assert.match(markdown, /P0 records: 4/);
    assert.match(markdown, /P2 records: 0/);
    assert.match(markdown, /K4 overview resolver invoked: true/);
    assert.match(markdown, /K4 overview projected: false/);
    assert.match(markdown, /learned semantic knowledge: false/);
    assert.match(markdown, /activation eligible: false/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('historical project-only pilot refuses before persistence without an admitted task scope', async () => {
  let writes = 0;
  const result = await runHermesPilotProductionComposition({
    databaseUrl: 'postgresql://acceptance.invalid/db', projectId: 'hermes.pointer.pilot',
    projectSlug: 'hermes', comparisonDigest: digest('a'),
  }, { ingest: async () => { writes += 1; return { ok: true, status: 'appended', eventSequence: '1' }; } });
  assert.equal(writes, 0);
  assert.deepEqual(result, { ok: false, error: 'production_composition_refused' });
});

test('production composition reports overview invocation only when compose calls the seam', async () => {
  const result = await runHermesPilotProductionComposition({
    databaseUrl: 'postgresql://acceptance.invalid/db',
    projectId: 'hermes.pointer.pilot',
    projectSlug: 'hermes',
    comparisonDigest: digest('a'),
  }, {
    ingest: async () => ({ ok: true, status: 'appended', eventSequence: '1' }),
    compose: async () => ({
      contractVersion: 'context_mandatory_task_projection/v1',
      watermark: '4',
      compiled: (compileHermesPointerPilotContext({
        contract: 'pilot_k4_hermes/v1', label: 'Hermes-derived pointer metadata', projectSlug: 'hermes',
        baselineGeneratedAt: '2026-08-19T23:03:11.186Z', headSha: digest('b'), records: [],
        counts: { considered: 0, included: 0, versionUpdate: 0, stale: 0, degraded: 0 },
        activationEligible: false, activationBlockedReasons: HERMES_PILOT_ACTIVATION_BLOCKED_REASONS,
        semanticLearningClaimed: false,
      }) as { ok: true; value: any }).value,
    }),
    resolveOverview: async () => null,
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  if (result.ok) assert.equal(result.value.knowledgeOverviewResolverInvoked, false);
});

test('production composition delegates to mandatory persistence and active K4 overview seams', async () => {
  const calls: string[] = [];
  const result = await runHermesPilotProductionComposition({
    databaseUrl: 'postgresql://acceptance.invalid/db',
    projectId: 'hermes.pointer.pilot',
    projectSlug: 'hermes',
    comparisonDigest: digest('a'),
  }, {
    ingest: async (attestation) => {
      calls.push(`ingest:${attestation.kind}`);
      return { ok: true, status: 'appended', eventSequence: String(calls.length) };
    },
    compose: async (_input, deps) => {
      calls.push('compose');
      assert.equal(deps.env?.NOUS_MANDATORY_CONTEXT_TASK_ENABLED, 'true');
      assert.equal(deps.registeredProjectSlug, 'hermes');
      assert.equal(typeof deps.resolveKnowledgeOverview, 'function');
      const overview = await deps.resolveKnowledgeOverview?.({
        databaseUrl: 'postgresql://acceptance.invalid/db',
        lifecycleProjectId: 'hermes.pointer.pilot',
        registeredProjectSlug: 'hermes',
      });
      assert.equal(overview, null);
      return {
        contractVersion: 'context_mandatory_task_projection/v1',
        watermark: '4',
        compiled: compileHermesPointerPilotContext({
          contract: 'pilot_k4_hermes/v1',
          label: 'Hermes-derived pointer metadata',
          projectSlug: 'hermes',
          baselineGeneratedAt: '2026-08-19T23:03:11.186Z',
          headSha: digest('b'),
          records: [],
          counts: { considered: 0, included: 0, versionUpdate: 0, stale: 0, degraded: 0 },
          activationEligible: false,
          activationBlockedReasons: HERMES_PILOT_ACTIVATION_BLOCKED_REASONS,
          semanticLearningClaimed: false,
        }).ok
          ? (compileHermesPointerPilotContext({
              contract: 'pilot_k4_hermes/v1', label: 'Hermes-derived pointer metadata', projectSlug: 'hermes',
              baselineGeneratedAt: '2026-08-19T23:03:11.186Z', headSha: digest('b'), records: [],
              counts: { considered: 0, included: 0, versionUpdate: 0, stale: 0, degraded: 0 }, activationEligible: false,
              activationBlockedReasons: HERMES_PILOT_ACTIVATION_BLOCKED_REASONS, semanticLearningClaimed: false,
            }) as { ok: true; value: any }).value
          : assert.fail('pure compiler refused'),
      };
    },
    resolveOverview: async () => {
      calls.push('overview');
      return null;
    },
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(calls, [
    'ingest:active_task',
    'ingest:acceptance_criterion',
    'ingest:scope_bound',
    'ingest:stop_condition',
    'compose',
    'overview',
  ]);
  if (result.ok) {
    assert.equal(result.value.p0Count, 4);
    assert.equal(result.value.p2Count, 0);
    assert.equal(result.value.semanticKnowledgeProjected, false);
  }
});
