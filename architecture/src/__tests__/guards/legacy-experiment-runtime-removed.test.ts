import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

/**
 * Source boundary: the deleted experiment runtime is historical evidence only
 * and has no executable presence in the target architecture (AGENTS.md rule 10).
 *
 * What stays legal on purpose:
 *  - the `omni-rewind://` pointer scheme in lifecycle contracts, kept so old
 *    ephemeral pointers still parse and still fail closed as durable evidence;
 *  - negative-space lifecycle tests that prove those pointers are rejected;
 *  - frozen historical contract/evidence documents under `docs/`.
 *
 * What must never come back: an Omni binary runner, shadow evaluation, CLI
 * entrypoint, package script, hook, route, or any import of an Omni module.
 */
const ROOT = process.cwd();

/** Deleted dormant experiment runtime and its dedicated tests. */
const DELETED_PATHS = [
  'architecture/src/lib/integrations/omni.ts',
  'architecture/src/lib/integrations/omni-shadow-evaluation.ts',
  'architecture/src/cli/omni-experiment-run.ts',
  'architecture/src/lib/integrations/__tests__/omni-adapter.test.ts',
  'architecture/src/lib/integrations/__tests__/omni-shadow-evaluation.test.ts',
  // Renamed to the domain-neutral Nous-owned signal module.
  'architecture/src/lib/integrations/omni-signal-sandwich.ts',
  'architecture/src/lib/integrations/__tests__/omni-signal-sandwich.test.ts',
];

/**
 * The domain-neutral extractor survives the cleanup: it is Nous-owned signal
 * authority consumed by durable executor projection, never Omni runtime.
 */
const RETAINED_SIGNAL_MODULE = 'architecture/src/lib/tools/signal-lines.ts';

/** Executable Omni runtime surface. None of these may exist in any source file. */
const BANNED_RUNTIME_IDENTIFIERS = [
  'runOmniExperiment',
  'evaluateOmniExperimentGate',
  'verifyRawRecoveryAtGate',
  'classifyOmniTerminalState',
  'compareOmniSignals',
  'verifyOmniSignal',
  'composeOmniSignalSandwich',
  'spawnOmni',
  'OmniRunner',
  'runOmniShadowFixture',
  'runOmniShadowCorpus',
  'evaluateOmniShadowGate',
  'validateShadowEligibility',
  'OMNI_SHADOW_VERSION',
  'OMNI_SCANNER_VERSION',
  'SHADOW_FIXTURES',
  'STALE_MARKER_BASENAME',
  'verifyPinnedOmniBinary',
  'OMNI_V074_EXE_SHA256',
  'OMNI_REAL_SAMPLE_SPECS',
  'runOmniSample',
  'runOmniSampleWithCleanup',
  'validateOmniSampleSpecs',
  'spawnRawTest',
  'validateOmniIdentity',
  'deriveAttemptIdentity',
  'deriveAttemptDir',
  'removeAttemptDir',
  'OmniSampleSpec',
  'OmniSampleRunReport',
  'OmniSampleReport',
  'RawTestRunner',
  'RawTestResult',
  'OmniExperimentRecord',
  'validateOmniExperimentRecord',
  'OMNI_EXPERIMENT_CONTRACT_VERSION',
  'LCE_OMNI_',
  'SIGNAL_PROOF_SCHEME',
  'omni-signal-proof',
  'composeSandwich',
  'verifyNoRequiredSignalLoss',
  'omni init',
];

const SOURCE_ROOTS = ['architecture/src', 'src'];

/** The only non-runnable source-level compatibility and negative guard residuals. */
const ALLOWED_OMNI_SOURCE_RESIDUALS = [
  // Negative guard over the docs/skills surface; names the brand as its subject.
  'architecture/src/__tests__/guards/legacy-branding-docs-removed.test.ts',
  'architecture/src/__tests__/guards/legacy-conversational-runtime-removed.test.ts',
  // The D9 evidence-labelling and reactivation scan; names the brand as its subject.
  'architecture/src/__tests__/guards/legacy-experiment-evidence-and-reactivation.test.ts',
  'architecture/src/__tests__/guards/legacy-experiment-runtime-removed.test.ts',
  'architecture/src/lib/lifecycle/__tests__/lifecycle-achievement.test.ts',
  'architecture/src/lib/lifecycle/__tests__/lifecycle-contracts.test.ts',
  'architecture/src/lib/lifecycle/__tests__/recent-work.test.ts',
  'architecture/src/lib/lifecycle/contracts.ts',
  // Frozen hash-domain separator; exact bytes preserve existing proof bindings.
].sort();

/**
 * This test necessarily quotes every banned identifier as its denylist. It is
 * excluded only from content scans; its neutral filename remains subject to
 * the path scan. Nothing else may be added here: an exemption is how the
 * runtime returns.
 */
const SELF = 'architecture/src/__tests__/guards/legacy-experiment-runtime-removed.test.ts';

function listFiles(rel: string, include: (name: string) => boolean): string[] {
  const abs = join(ROOT, rel);
  if (!existsSync(abs)) return [];
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) {
        if (entry === 'node_modules') continue;
        walk(full);
        continue;
      }
      if (include(entry)) out.push(full);
    }
  };
  walk(abs);
  return out;
}

function listSourceFiles(rel: string): string[] {
  return listFiles(rel, (name) => /\.(?:ts|tsx|mts|cts)$/.test(name));
}

function listExecutableConfigFiles(rel: string): string[] {
  return listFiles(rel, (name) => /\.(?:ts|tsx|mts|cts|js|mjs|cjs|ps1|sh|json|ya?ml)$/.test(name));
}

function relPath(abs: string): string {
  return relative(ROOT, abs).split(sep).join('/');
}

const ALL_SOURCE_FILES = SOURCE_ROOTS.flatMap(listSourceFiles);
const CONTENT_SCAN_FILES = ALL_SOURCE_FILES.filter((abs) => relPath(abs) !== SELF);

test('the guard scans a real source population and exempts only itself from content checks', () => {
  // A scan that silently walks nothing would make every check below vacuous.
  assert.ok(ALL_SOURCE_FILES.length > 100, `expected a populated scan, got ${ALL_SOURCE_FILES.length} files`);
  assert.equal(existsSync(join(ROOT, SELF)), true, 'the guard must exempt a path that actually exists');
  assert.equal(CONTENT_SCAN_FILES.length, ALL_SOURCE_FILES.length - 1, 'only this denylist guard may be exempt');
});

test('dormant Omni experiment runtime and its dedicated tests are gone', () => {
  for (const rel of DELETED_PATHS) {
    assert.equal(existsSync(join(ROOT, rel)), false, `${rel} must not exist`);
  }
});

test('the domain-neutral signal classifier survives without the dead proof composer', () => {
  assert.equal(existsSync(join(ROOT, RETAINED_SIGNAL_MODULE)), true, `${RETAINED_SIGNAL_MODULE} must exist`);
  const source = readFileSync(join(ROOT, RETAINED_SIGNAL_MODULE), 'utf8');
  assert.doesNotMatch(source, /\bOmni\b|omni-signal-proof/i, `${RETAINED_SIGNAL_MODULE} must stay neutral`);
  assert.doesNotMatch(source, /composeSandwich|verifyNoRequiredSignalLoss|SIGNAL_PROOF_SCHEME/);
  // The durable executor projection consumes only the required-signal classifier.
  const durable = readFileSync(join(ROOT, 'architecture/src/lib/persistence/durable-executor-result.ts'), 'utf8');
  assert.match(durable, /import \{ isRequiredSignalLine \} from '\.\.\/tools\/signal-lines\.js'/);
});

test('only explicit compatibility and negative guards retain source-level Omni text', () => {
  const actual = ALL_SOURCE_FILES
    .filter((abs) => /omni/i.test(readFileSync(abs, 'utf8')))
    .map(relPath)
    .sort();
  assert.deepEqual(actual, ALLOWED_OMNI_SOURCE_RESIDUALS);
});

test('no source file lives at an Omni-named path', () => {
  const offenders = ALL_SOURCE_FILES.map(relPath).filter((rel) => /omni/i.test(rel));
  assert.deepEqual(offenders, [], 'Omni-named source modules must not exist');
});

test('no source file imports an Omni module', () => {
  const offenders: string[] = [];
  for (const abs of CONTENT_SCAN_FILES) {
    const source = readFileSync(abs, 'utf8');
    if (/(?:from|import\(|require\()\s*['"][^'"]*omni[^'"]*['"]/i.test(source)) offenders.push(relPath(abs));
  }
  assert.deepEqual(offenders, [], 'Omni module imports must not exist');
});

test('no source file declares executable Omni runtime', () => {
  const offenders: string[] = [];
  for (const abs of CONTENT_SCAN_FILES) {
    const source = readFileSync(abs, 'utf8');
    for (const token of BANNED_RUNTIME_IDENTIFIERS) {
      if (source.includes(token)) offenders.push(`${relPath(abs)}: ${token}`);
    }
  }
  assert.deepEqual(offenders, [], 'executable Omni runtime must not exist');
});

test('package.json exposes no Omni script or dependency', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
    scripts?: Record<string, string>;
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  for (const [name, command] of Object.entries(pkg.scripts ?? {})) {
    assert.doesNotMatch(name, /omni/i, `package.json scripts.${name} must not exist`);
    assert.doesNotMatch(command, /omni/i, `package.json scripts.${name} must not run Omni`);
  }
  for (const name of Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })) {
    assert.doesNotMatch(name, /^omni/i, `package.json must not depend on ${name}`);
  }
});

test('package scripts, executable config, and host hooks invoke no Omni entrypoint', () => {
  const executableConfig = [
    '.claude/settings.json',
    '.husky/pre-commit',
    '.husky/pre-push',
    'scripts',
  ];
  for (const rel of executableConfig) {
    const abs = join(ROOT, rel);
    if (!existsSync(abs)) continue;
    if (statSync(abs).isDirectory()) {
      for (const child of listExecutableConfigFiles(rel)) {
        assert.doesNotMatch(readFileSync(child, 'utf8'), /omni/i, `${relPath(child)} must not invoke Omni`);
      }
      continue;
    }
    assert.doesNotMatch(readFileSync(abs, 'utf8'), /omni/i, `${rel} must not reference Omni`);
  }
});

test('server and routes expose no Omni surface', () => {
  const routed = [
    'architecture/src/server.ts',
    'architecture/src/lib/server/http-app.ts',
    'architecture/src/lib/server/route-handlers.ts',
    'architecture/src/mcp-server.ts',
    ...listSourceFiles('architecture/src/routes').map(relPath),
    ...listSourceFiles('architecture/src/mcp').map(relPath),
  ];
  for (const rel of routed) {
    const abs = join(ROOT, rel);
    if (!existsSync(abs)) continue;
    assert.doesNotMatch(readFileSync(abs, 'utf8'), /omni/i, `${rel} must not expose an Omni surface`);
  }
});

test('the omni-rewind compatibility scheme stays parseable and fails closed as durable evidence', () => {
  const contracts = readFileSync(join(ROOT, 'architecture/src/lib/lifecycle/contracts.ts'), 'utf8');
  assert.match(contracts, /'omni-rewind'/, 'omni-rewind pointer parsing must be retained for compatibility');
  assert.match(contracts, /LCE_POINTER_EPHEMERAL_DURABLE/, 'omni-rewind pointers must still fail closed as durable');
});
