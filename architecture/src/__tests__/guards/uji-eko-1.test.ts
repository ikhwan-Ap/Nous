import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  MAX_UJI_ARTIFACT_BYTES,
  evaluateUjiAssertions,
  executeUjiCorpus,
  resolveRegisteredUjiRoots,
  resolveProductionUjiSeams,
  renderUjiHumanReport,
  runUjiEko,
  scanUjiCorpus,
} from '../../../../scripts/acceptance/uji-eko-1.js';

function fixture(): { root: string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'uji-eko-1-test-'));
  const project = join(root, 'projects', 'fixture');
  const runtime = join(project, 'runtime');
  const workspace = join(project, 'nous-workspace');
  mkdirSync(join(runtime, 'evidence'), { recursive: true });
  mkdirSync(join(runtime, 'test', 'probe'), { recursive: true });
  mkdirSync(join(runtime, 'raw', 'run-1'), { recursive: true });
  mkdirSync(join(runtime, 'credentials'), { recursive: true });
  mkdirSync(join(workspace, 'plans'), { recursive: true });
  mkdirSync(join(workspace, 'checkpoints'), { recursive: true });
  mkdirSync(join(workspace, 'apply-kits'), { recursive: true });
  writeFileSync(join(runtime, 'evidence', 'final-report.md'), '# Final report\nEvidence is current.\n');
  writeFileSync(join(runtime, 'evidence', 'duplicate-final-report.md'), '# Final report\nEvidence is current.\n');
  writeFileSync(join(runtime, 'evidence', 'verified-manifest.json'), '{"verified":true}\n');
  writeFileSync(join(runtime, 'evidence', 'superseded-report.md'), 'old report\n');
  writeFileSync(join(runtime, 'test', 'probe', 'probe.md'), 'probe output\n');
  writeFileSync(join(runtime, 'raw', 'run-1', 'stdout.txt'), 'raw stdout\n');
  writeFileSync(join(runtime, 'credentials', 'token.txt'), 'token=not-for-persistence\n');
  writeFileSync(join(workspace, 'plans', 'current-plan.md'), '# Current plan\n');
  writeFileSync(join(workspace, 'checkpoints', 'checkpoint-1.json'), '{"checkpoint":1}\n');
  writeFileSync(join(workspace, 'apply-kits', 'payload.json'), '{"raw":"kit"}\n');
  writeFileSync(join(runtime, 'noise.txt'), 'ordinary source noise\n');
  writeFileSync(join(runtime, 'large-final-report.md'), 'x'.repeat(MAX_UJI_ARTIFACT_BYTES + 1));
  mkdirSync(join(runtime, 'evidence', 'unsafe'), { recursive: true });
  writeFileSync(join(runtime, 'evidence', 'unsafe', 'final-report.md'), 'api_key=sk-test-secret-value\n');
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test('UJI EKO-1 resolves only registered runtime and Nous workspace roots', () => {
  const f = fixture();
  try {
    const roots = resolveRegisteredUjiRoots(f.root, 'fixture');
    assert.deepEqual(roots.map((root) => root.kind), ['runtime', 'nous-workspace']);
    assert.ok(roots.every((root) => root.path.startsWith(join(f.root, 'projects', 'fixture'))));
  } finally {
    f.cleanup();
  }
});

test('UJI EKO-1 inventories and classifies eligible artifacts without bodies', () => {
  const f = fixture();
  try {
    const result = scanUjiCorpus({ nousRoot: f.root, projectSlug: 'fixture' });
    assert.equal(result.status, 'scanned');
    assert.ok(result.metrics.corpusScanned >= 13);
    assert.ok(result.metrics.eligible >= 4);
    assert.ok(result.metrics.rejected >= 8);
    assert.ok(result.metrics.deduped >= 1);

    const eligible = result.entries.filter((entry) => entry.status === 'eligible');
    assert.ok(eligible.some((entry) => entry.classification === 'canonical_report'));
    assert.ok(eligible.some((entry) => entry.classification === 'verified_manifest'));
    assert.ok(eligible.some((entry) => entry.classification === 'current_plan'));
    assert.ok(eligible.some((entry) => entry.classification === 'checkpoint'));
    assert.ok(eligible.every((entry) => entry.pointer.startsWith('nous://project/fixture/')));
    assert.ok(eligible.every((entry) => (entry.boundedSummary?.length ?? 0) <= 500));
    assert.ok(eligible.every((entry) => !entry.boundedSummary?.includes('Evidence is current.')));
    assert.ok(eligible.every((entry) => entry.boundedSummary === `${entry.classification}; freshness=${entry.freshness}; bytes=${entry.byteSize}`));
    assert.deepEqual(result.roots, ['runtime', 'nous-workspace']);
    assert.equal(JSON.stringify(result).includes(f.root), false);
    assert.ok(result.entries.every((entry) => !('body' in entry) && !('content' in entry)));

    assert.ok(result.entries.some((entry) => entry.reason === 'excluded_test_probe'));
    assert.ok(result.entries.some((entry) => entry.reason === 'excluded_raw_run'));
    assert.ok(result.entries.some((entry) => entry.reason === 'excluded_credentials'));
    assert.ok(result.entries.some((entry) => entry.reason === 'bounds_exceeded'));
    assert.ok(result.entries.some((entry) => entry.reason === 'redaction_required'));
    assert.ok(result.entries.some((entry) => entry.reason === 'superseded_duplicate'));
  } finally {
    f.cleanup();
  }
});

test('UJI EKO-1 fixed assertions require exact production readback predicates', () => {
  const f = fixture();
  try {
    const corpus = scanUjiCorpus({ nousRoot: f.root, projectSlug: 'fixture' });
    const eligible = corpus.entries.filter((entry) => entry.status === 'eligible');
    const recalledPointers = eligible.map((entry) => entry.pointer);
    const passing = evaluateUjiAssertions(corpus, {
      recalledPointers,
      secondRunRowsWritten: 0,
      capsuleTokens: 200,
      staleLeaks: 0,
      supersededLeaks: 0,
      missingPointerFound: false,
    });
    assert.ok(passing.every((assertion) => assertion.status === 'pass'));
    assert.match(passing.find((assertion) => assertion.id === 'current_plan_continuity')?.detail ?? '', /mayTreatAsPassProof=false/);

    const failures = [
      evaluateUjiAssertions(corpus, { recalledPointers: recalledPointers.slice(1), secondRunRowsWritten: 0, capsuleTokens: 200, staleLeaks: 0, supersededLeaks: 0, missingPointerFound: false }),
      evaluateUjiAssertions(corpus, { recalledPointers, secondRunRowsWritten: 1, capsuleTokens: 200, staleLeaks: 0, supersededLeaks: 0, missingPointerFound: false }),
      evaluateUjiAssertions(corpus, { recalledPointers, secondRunRowsWritten: 0, capsuleTokens: 1501, staleLeaks: 0, supersededLeaks: 0, missingPointerFound: false }),
      evaluateUjiAssertions(corpus, { recalledPointers, secondRunRowsWritten: 0, capsuleTokens: 200, staleLeaks: 0, supersededLeaks: 1, missingPointerFound: false }),
      evaluateUjiAssertions(corpus, { recalledPointers: [...recalledPointers, corpus.entries.find((entry) => entry.reason === 'excluded_raw_run')!.pointer], secondRunRowsWritten: 0, capsuleTokens: 200, staleLeaks: 0, supersededLeaks: 0, missingPointerFound: false }),
      evaluateUjiAssertions(corpus, { recalledPointers, secondRunRowsWritten: 0, capsuleTokens: 200, staleLeaks: 0, supersededLeaks: 0, missingPointerFound: true }),
    ];
    assert.ok(failures.every((assertions) => assertions.some((assertion) => assertion.status === 'fail')));
  } finally {
    f.cleanup();
  }
});

test('UJI EKO-1 executes production contracts twice and passes only exact metadata readback', async () => {
  const f = fixture();
  try {
    const corpus = scanUjiCorpus({ nousRoot: f.root, projectSlug: 'fixture' });
    const stored = new Set<string>();
    let milestoneCalls = 0;
    let retentionCalls = 0;
    const result = await executeUjiCorpus(corpus, {
      async registerPointer(entry) {
        const status = stored.has(entry.pointer) ? 'deduped' as const : 'registered' as const;
        stored.add(entry.pointer);
        return { ok: true as const, artifactId: `art-${stored.size}`, status };
      },
      async recallPointers() { return [...stored]; },
      async missingPointerFound() { return false; },
      async projectMilestones() { milestoneCalls += 1; return { ok: true as const, memoryRowsWritten: 0 }; },
      async projectRetention() { retentionCalls += 1; return { ok: true as const }; },
      renderResume(input) {
        assert.equal(input.activePlan?.summary?.includes('Current plan'), false);
        return { tokens: 123 };
      },
    });

    assert.equal(result.status, 'acceptance_pass');
    assert.equal(result.metrics.secondRunRowsWritten, 0);
    assert.equal(result.metrics.memoryRowsWritten, 0);
    assert.equal(result.metrics.recallPrecision, 1);
    assert.equal(result.metrics.capsuleTokens, 123);
    assert.equal(milestoneCalls, 1);
    assert.equal(retentionCalls, 1);
    assert.ok(result.assertions.every((assertion) => assertion.status === 'pass'));
    const human = renderUjiHumanReport({
      schemaVersion: '1',
      status: result.status,
      acceptance: 'baseline',
      generatedAt: new Date(0).toISOString(),
      projectSlug: 'fixture',
      corpus,
      productionSeams: {
        status: 'ready', artifactPointerRegistration: true, memoryRetain: true,
        milestoneProjection: true, retentionProjection: true, resumeProjection: true,
        resumeRenderer: true, missing: [],
      },
      assertions: result.assertions,
      metrics: { ...corpus.metrics, ...result.metrics },
      blockers: result.blockers,
    });
    assert.equal(human.includes('This is non-acceptance evidence.'), false);
    assert.ok(human.includes('pre-activation baseline'));
    assert.ok(human.includes('not live PASS proof'));
  } finally {
    f.cleanup();
  }
});

test('UJI EKO-1 reports recalled stale current-plan pointers as leaks', async () => {
  const f = fixture();
  try {
    const corpus = scanUjiCorpus({ nousRoot: f.root, projectSlug: 'fixture' });
    const currentPlan = corpus.entries.find((entry) => entry.classification === 'current_plan')!;
    corpus.entries.push({
      ...currentPlan,
      pointer: currentPlan.pointer.replace('current-plan.md', 'stale-plan.md'),
      relativePath: 'plans/stale-plan.md',
      digest: 'b'.repeat(64),
      freshness: 'stale_risk',
    });
    corpus.metrics.corpusScanned += 1;
    corpus.metrics.eligible += 1;
    const stored = new Set<string>();
    const result = await executeUjiCorpus(corpus, {
      async registerPointer(entry) {
        const status = stored.has(entry.pointer) ? 'deduped' as const : 'registered' as const;
        stored.add(entry.pointer);
        return { ok: true as const, artifactId: `art-${stored.size}`, status };
      },
      async recallPointers() { return [...stored]; },
      async missingPointerFound() { return false; },
      async projectMilestones() { return { ok: true as const, memoryRowsWritten: 0 }; },
      async projectRetention() { return { ok: true as const }; },
      renderResume() { return { tokens: 123 }; },
    });

    assert.equal(result.metrics.staleLeaks, 1);
    assert.equal(result.status, 'acceptance_fail');
  } finally {
    f.cleanup();
  }
});

test('UJI EKO-1 awaits execution before releasing the production pool', () => {
  const source = readFileSync(join(process.cwd(), 'scripts', 'acceptance', 'uji-eko-1.ts'), 'utf8');
  assert.match(source, /return await executeUjiCorpus\(corpus,/);
});

test('UJI EKO-1 fails execution when a production contract rejects a pointer', async () => {
  const f = fixture();
  try {
    const corpus = scanUjiCorpus({ nousRoot: f.root, projectSlug: 'fixture' });
    const result = await executeUjiCorpus(corpus, {
      async registerPointer() { return { ok: false as const, error: 'artifact_registration_failed' }; },
      async recallPointers() { return []; },
      async missingPointerFound() { return false; },
      async projectMilestones() { return { ok: true as const, memoryRowsWritten: 0 }; },
      async projectRetention() { return { ok: true as const }; },
      renderResume() { return { tokens: 1 }; },
    });
    assert.equal(result.status, 'acceptance_fail');
    assert.ok(result.blockers.includes('artifact_registration_failed'));
  } finally {
    f.cleanup();
  }
});

test('UJI EKO-1 validates the isolated DB URL before scanning or writing reports', async () => {
  const missingRoot = join(tmpdir(), 'uji-eko-1-missing-root');
  const result = await runUjiEko({
    env: {},
    nousRoot: missingRoot,
    projectSlug: 'fixture',
  });

  assert.equal(result.exitCode, 1);
  assert.match(result.stderr ?? '', /^uji_eko_failed:/);
  assert.equal(result.report, undefined);
});

test('UJI EKO-1 package command targets the registered real corpus', () => {
  const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')) as {
    scripts: Record<string, string>;
  };
  assert.equal(
    pkg.scripts['acceptance:uji-eko-1'],
    'tsx scripts/acceptance/uji-eko-1.ts --project hermes',
  );
});

test('UJI EKO-1 resolves every required production seam', async () => {
  const seams = await resolveProductionUjiSeams();
  assert.equal(seams.status, 'ready');
  assert.deepEqual(seams.missing, []);
  assert.equal(seams.artifactPointerRegistration, true);
  assert.equal(seams.memoryRetain, true);
  assert.equal(seams.milestoneProjection, true);
  assert.equal(seams.retentionProjection, true);
  assert.equal(seams.resumeProjection, true);
  assert.equal(seams.resumeRenderer, true);
});
