import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createArtifactRegistry } from '../persistence/artifact-registry.js';
import {
  classifyFreshness,
  computeMaySupportClaim,
  inspectEvidence,
  inferSourceTypeFromPath,
  recommendedCheckOrderFor,
  resolveEvidencePath,
  STALE_MS,
  DUAL_PROMOTE_HINT,
  EVIDENCE_INSPECT_CONTRACT,
} from '../persistence/evidence-inspect.js';

function tempHermesRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'hermes-evidence-inspect-'));
  mkdirSync(join(root, 'projects'), { recursive: true });
  return root;
}

test('missing caseId yields freshness=missing and maySupportClaim=false', async () => {
  const root = tempHermesRoot();
  try {
    const registry = createArtifactRegistry(root, root);
    const result = await inspectEvidence({ caseId: 'R999' }, { hermesRoot: root, artifactRegistry: registry });
    assert.equal(result.ok, true);
    assert.equal(result.contract, EVIDENCE_INSPECT_CONTRACT);
    assert.equal(result.freshness, 'missing');
    assert.equal(result.exists, false);
    assert.equal(result.claimClass, 'current_state');
    assert.equal(result.maySupportClaim, false);
    assert.equal(result.mustRevalidate, true);
    assert.equal(result.caseId, 'R999');
    assert.deepEqual(result.recommendedCheckOrder, ['repo_status']);
    assert.equal(result.dualPromoteHint, DUAL_PROMOTE_HINT);
    assert.match(result.notes.join(' '), /not found/i);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('no identifiers → missing', async () => {
  const root = tempHermesRoot();
  try {
    const registry = createArtifactRegistry(root, root);
    const result = await inspectEvidence({}, { hermesRoot: root, artifactRegistry: registry });
    assert.equal(result.freshness, 'missing');
    assert.equal(result.maySupportClaim, false);
    assert.match(result.notes.join(' '), /at least one/i);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('non-promoted composer case is historical_only', async () => {
  const root = tempHermesRoot();
  try {
    const registry = createArtifactRegistry(root, root);
    const caseId = registry.createCase('review freshness gate', 'hermes');
    const result = await inspectEvidence({ caseId }, { hermesRoot: root, artifactRegistry: registry });
    assert.equal(result.exists, true);
    assert.equal(result.sourceType, 'composer_artifact');
    assert.equal(result.freshness, 'historical_only');
    assert.equal(result.maySupportClaim, false);
    assert.equal(result.mustRevalidate, true);
    assert.equal(result.caseId, caseId);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('promoted case: default current_state keeps maySupportClaim=false (Agent D)', async () => {
  const root = tempHermesRoot();
  try {
    const registry = createArtifactRegistry(root, root);
    const caseId = registry.createCase('promote me', 'hermes');
    const manifest = registry.getCase(caseId)!;
    manifest.status = 'complete';
    manifest.artifacts.push({
      role: 'architect',
      status: 'complete',
      needsNextRole: false,
      requiresPmApproval: false,
      artifactPath: join(root, 'projects', 'hermes', 'runtime', 'evidence', 'composer', '.registry', caseId, '01_architect.md'),
      artifactJson: '{}',
      summary: 'ok',
      evidenceLinks: [],
      trustLabel: 'candidate',
      createdAt: new Date().toISOString(),
      caseId,
      question: 'promote me',
    });
    const caseDir = join(root, 'projects', 'hermes', 'runtime', 'evidence', 'composer', '.registry', caseId);
    writeFileSync(join(caseDir, 'manifest.json'), JSON.stringify({ ...manifest, status: 'complete' }, null, 2));
    const promoted = await registry.promoteToEvidence(caseId);
    assert.ok(promoted);

    const now = new Date();
    const result = await inspectEvidence(
      { caseId },
      { hermesRoot: root, artifactRegistry: registry, now },
    );
    assert.equal(result.sourceType, 'evidence');
    assert.equal(result.freshness, 'fresh');
    assert.equal(result.claimClass, 'current_state');
    assert.equal(result.maySupportClaim, false);
    assert.equal(result.mustRevalidate, true);
    assert.ok(result.promotedAt);
    assert.equal(result.dualPromoteHint, DUAL_PROMOTE_HINT);
    assert.match(result.notes.join(' '), /current_state/i);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('promoted case: claimClass=historical may set maySupportClaim=true', async () => {
  const root = tempHermesRoot();
  try {
    const registry = createArtifactRegistry(root, root);
    const caseId = registry.createCase('promote historical', 'hermes');
    const manifest = registry.getCase(caseId)!;
    manifest.status = 'complete';
    manifest.artifacts.push({
      role: 'architect',
      status: 'complete',
      needsNextRole: false,
      requiresPmApproval: false,
      artifactPath: join(root, 'projects', 'hermes', 'runtime', 'evidence', 'composer', '.registry', caseId, '01_architect.md'),
      artifactJson: '{}',
      summary: 'ok',
      evidenceLinks: [],
      trustLabel: 'candidate',
      createdAt: new Date().toISOString(),
      caseId,
      question: 'promote historical',
    });
    const caseDir = join(root, 'projects', 'hermes', 'runtime', 'evidence', 'composer', '.registry', caseId);
    writeFileSync(join(caseDir, 'manifest.json'), JSON.stringify({ ...manifest, status: 'complete' }, null, 2));
    assert.ok(await registry.promoteToEvidence(caseId));

    const result = await inspectEvidence(
      { caseId, claimClass: 'historical' },
      { hermesRoot: root, artifactRegistry: registry, now: new Date() },
    );
    assert.equal(result.freshness, 'fresh');
    assert.equal(result.claimClass, 'historical');
    assert.equal(result.maySupportClaim, true);
    assert.equal(result.mustRevalidate, true);
    assert.match(result.notes.join(' '), /historical\/planning/i);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('computeMaySupportClaim: current_state always false', () => {
  assert.equal(
    computeMaySupportClaim({
      claimClass: 'current_state',
      exists: true,
      freshness: 'fresh',
      isPromoted: true,
    }),
    false,
  );
  assert.equal(
    computeMaySupportClaim({
      claimClass: 'historical',
      exists: true,
      freshness: 'fresh',
      isPromoted: true,
    }),
    true,
  );
  assert.equal(
    computeMaySupportClaim({
      claimClass: 'planning',
      exists: true,
      freshness: 'historical_only',
      isPromoted: false,
    }),
    false,
  );
});

test('classifyFreshness: promoted older than 7 days → stale_risk', () => {
  const now = new Date('2026-08-06T00:00:00.000Z');
  const old = new Date(now.getTime() - STALE_MS - 1000);
  assert.equal(
    classifyFreshness({ exists: true, isPromoted: true, referenceTime: old, now }),
    'stale_risk',
  );
  assert.equal(
    classifyFreshness({ exists: true, isPromoted: false, referenceTime: now, now }),
    'historical_only',
  );
  assert.equal(
    classifyFreshness({ exists: false, isPromoted: true, referenceTime: now, now }),
    'missing',
  );
});

test('path under projects resolves and plan_md inferred', async () => {
  const root = tempHermesRoot();
  try {
    const planDir = join(root, 'projects', 'hermes', 'nous-workspace', 'plans');
    mkdirSync(planDir, { recursive: true });
    const planPath = join(planDir, 'SAMPLE.md');
    writeFileSync(planPath, '# sample\n');
    const resolved = resolveEvidencePath(root, 'hermes/nous-workspace/plans/SAMPLE.md');
    assert.ok(resolved.absolute);
    assert.equal(inferSourceTypeFromPath(resolved.display), 'plan_md');

    const registry = createArtifactRegistry(root, root);
    const result = await inspectEvidence(
      { path: 'hermes/nous-workspace/plans/SAMPLE.md' },
      { hermesRoot: root, artifactRegistry: registry },
    );
    assert.equal(result.exists, true);
    assert.equal(result.sourceType, 'plan_md');
    assert.equal(result.freshness, 'historical_only');
    assert.equal(result.maySupportClaim, false);
    assert.equal(result.dualPromoteHint, DUAL_PROMOTE_HINT);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('path outside projects is missing', async () => {
  const root = tempHermesRoot();
  try {
    const registry = createArtifactRegistry(root, root);
    const result = await inspectEvidence(
      { path: join(tmpdir(), 'not-under-projects.txt') },
      { hermesRoot: root, artifactRegistry: registry },
    );
    assert.equal(result.freshness, 'missing');
    assert.equal(result.maySupportClaim, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('artifactId soft-fails without lookup; promoted stale stays maySupportClaim=false for current_state', async () => {
  const root = tempHermesRoot();
  try {
    const registry = createArtifactRegistry(root, root);
    const noLookup = await inspectEvidence(
      { artifactId: 'art-1' },
      { hermesRoot: root, artifactRegistry: registry },
    );
    assert.equal(noLookup.freshness, 'missing');
    assert.equal(noLookup.maySupportClaim, false);

    const evidenceFile = join(root, 'projects', 'hermes', 'runtime', 'evidence', 'tool-outputs', 'a.json');
    mkdirSync(join(root, 'projects', 'hermes', 'runtime', 'evidence', 'tool-outputs'), { recursive: true });
    writeFileSync(evidenceFile, '{}');
    const old = new Date(Date.now() - STALE_MS - 60_000);
    utimesSync(evidenceFile, old, old);

    const withLookup = await inspectEvidence(
      { artifactId: 'art-1' },
      {
        hermesRoot: root,
        artifactRegistry: registry,
        lookupArtifact: async () => ({
          id: 'art-1',
          path: 'hermes/runtime/evidence/tool-outputs/a.json',
          lifecycleState: 'promoted',
          promotedAt: old.toISOString(),
          createdAt: old.toISOString(),
          updatedAt: old.toISOString(),
          projectSlug: 'hermes',
          metadata: { trustLabel: 'curated' },
        }),
      },
    );
    assert.equal(withLookup.exists, true);
    assert.equal(withLookup.sourceType, 'evidence');
    assert.equal(withLookup.freshness, 'stale_risk');
    assert.equal(withLookup.claimClass, 'current_state');
    assert.equal(withLookup.maySupportClaim, false);
    assert.equal(withLookup.mustRevalidate, true);
    assert.equal(withLookup.trustLabel, 'curated');
    assert.equal(withLookup.artifactId, 'art-1');
    assert.equal(withLookup.dualPromoteHint, DUAL_PROMOTE_HINT);

    const historical = await inspectEvidence(
      { artifactId: 'art-1', claimClass: 'historical' },
      {
        hermesRoot: root,
        artifactRegistry: registry,
        lookupArtifact: async () => ({
          id: 'art-1',
          path: 'hermes/runtime/evidence/tool-outputs/a.json',
          lifecycleState: 'promoted',
          promotedAt: old.toISOString(),
          createdAt: old.toISOString(),
          updatedAt: old.toISOString(),
          projectSlug: 'hermes',
          metadata: { trustLabel: 'curated' },
        }),
      },
    );
    assert.equal(historical.maySupportClaim, true);
    assert.equal(historical.claimClass, 'historical');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('recommendedCheckOrder depends on sourceType / claim hint', () => {
  assert.deepEqual(recommendedCheckOrderFor('unknown'), ['repo_status']);
  assert.deepEqual(recommendedCheckOrderFor('evidence'), ['repo_status', 'repo_read_file']);
  assert.deepEqual(recommendedCheckOrderFor('knowledge'), ['quiet_decision_lookup', 'governance_memory_search']);
  assert.deepEqual(
    recommendedCheckOrderFor('composer_artifact', { hasJobId: true }),
    ['job_status', 'repo_status'],
  );
});

test('missing caseId falls through to resolvable path (promote+path)', async () => {
  const root = tempHermesRoot();
  try {
    const registry = createArtifactRegistry(root, root);
    const rel = 'projects/hermes/runtime/evidence/promote-fallback.json';
    const abs = join(root, 'projects', 'hermes', 'runtime', 'evidence');
    mkdirSync(abs, { recursive: true });
    writeFileSync(join(abs, 'promote-fallback.json'), '{"ok":true}', 'utf8');

    const result = await inspectEvidence(
      { caseId: 'R_MISSING', path: rel, claimClass: 'historical' },
      { hermesRoot: root, artifactRegistry: registry },
    );
    assert.equal(result.exists, true);
    assert.equal(result.freshness, 'historical_only');
    assert.equal(result.caseId, 'R_MISSING');
    assert.equal(result.path, 'projects/hermes/runtime/evidence/promote-fallback.json');
    assert.match(result.notes.join(' '), /resolved via path fallback/i);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
