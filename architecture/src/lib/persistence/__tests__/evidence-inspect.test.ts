import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, mkdirSync, realpathSync, symlinkSync, writeFileSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createArtifactRegistry } from '../artifact-registry.js';
import { mapArtifactDetail } from '../artifact-query.js';
import {
  classifyFreshness,
  computeMaySupportClaim,
  inspectEvidence,
  inferSourceTypeFromPath,
  recommendedCheckOrderFor,
  resolveCanonicalArtifactPointer,
  resolveEvidencePath,
  STALE_MS,
  DUAL_PROMOTE_HINT,
  EVIDENCE_INSPECT_CONTRACT,
} from '../evidence-inspect.js';

test('public evidence guidance uses neutral historical terminology', () => {
  assert.equal(DUAL_PROMOTE_HINT, 'historical cases → promote_to_evidence(caseId)');
});

function tempNousRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'nous-evidence-inspect-'));
  mkdirSync(join(root, 'projects'), { recursive: true });
  return root;
}

function sha256(contents: string | Buffer): string {
  return createHash('sha256').update(contents).digest('hex');
}

function writeCanonicalArtifact(
  root: string,
  slug: string,
  kind: 'runtime' | 'nous-workspace',
  relPath: string,
  contents: string,
): { pointer: string; digest: string; sizeBytes: number; abs: string } {
  const abs = join(root, 'projects', slug, kind, ...relPath.split('/'));
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, contents);
  return {
    pointer: `nous://project/${slug}/${kind}/${encodeURIComponent(relPath)}`,
    digest: sha256(contents),
    sizeBytes: Buffer.byteLength(contents),
    abs,
  };
}

function promotedRow(partial: {
  id?: string;
  path: string;
  digest?: string | null;
  sizeBytes?: number | null;
  digestAlgorithm?: string | null;
  digestAlgorithmVersion?: string | null;
  contentId?: string | null;
  projectSlug?: string | null;
  lifecycleState?: string | null;
  metadata?: Record<string, unknown> | null;
  promotedAt?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
}) {
  const now = new Date().toISOString();
  return {
    id: partial.id ?? 'art-1',
    path: partial.path,
    digest: partial.digest ?? null,
    sizeBytes: partial.sizeBytes ?? null,
    digestAlgorithm: Object.hasOwn(partial, 'digestAlgorithm') ? partial.digestAlgorithm ?? null : 'sha256',
    digestAlgorithmVersion: Object.hasOwn(partial, 'digestAlgorithmVersion') ? partial.digestAlgorithmVersion ?? null : '1',
    contentId: Object.hasOwn(partial, 'contentId') ? partial.contentId ?? null : 'cnt_1',
    projectSlug: partial.projectSlug ?? 'nous',
    lifecycleState: partial.lifecycleState ?? 'promoted',
    promotedAt: partial.promotedAt ?? now,
    createdAt: partial.createdAt ?? now,
    updatedAt: partial.updatedAt ?? now,
    metadata: partial.metadata ?? { trustLabel: 'inspected_pointer', freshness: 'current' },
  };
}

function writeHistoricalCase(
  root: string,
  status: 'draft' | 'complete' = 'draft',
): { caseId: string; caseDir: string } {
  const caseId = 'R001';
  const caseDir = join(
    root,
    'projects',
    'nous',
    'runtime',
    'evidence',
    'composer',
    '.registry',
    caseId,
  );
  mkdirSync(join(caseDir, 'evidence'), { recursive: true });
  writeFileSync(join(caseDir, 'manifest.json'), JSON.stringify({
    caseId,
    questionDigest: `sha256:${'b'.repeat(64)}`,
    projectSlug: 'nous',
    status,
    currentRole: null,
    artifacts: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }), 'utf8');
  return { caseId, caseDir };
}

test('missing caseId yields freshness=missing and maySupportClaim=false', async () => {
  const root = tempNousRoot();
  try {
    const registry = createArtifactRegistry(root, root);
    const result = await inspectEvidence({ caseId: 'R999' }, { nousRoot: root, artifactRegistry: registry });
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
  const root = tempNousRoot();
  try {
    const registry = createArtifactRegistry(root, root);
    const result = await inspectEvidence({}, { nousRoot: root, artifactRegistry: registry });
    assert.equal(result.freshness, 'missing');
    assert.equal(result.maySupportClaim, false);
    assert.match(result.notes.join(' '), /at least one/i);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('non-promoted composer case is historical_only', async () => {
  const root = tempNousRoot();
  try {
    const registry = createArtifactRegistry(root, root);
    const { caseId } = writeHistoricalCase(root);
    const result = await inspectEvidence({ caseId }, { nousRoot: root, artifactRegistry: registry });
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
  const root = tempNousRoot();
  try {
    const registry = createArtifactRegistry(root, root);
    const { caseId } = writeHistoricalCase(root, 'complete');
    const manifest = registry.getCase(caseId)!;
    manifest.status = 'complete';
    manifest.artifacts.push({
      role: 'architect',
      status: 'complete',
      needsNextRole: false,
      requiresPmApproval: false,
      artifactPath: join(root, 'projects', 'nous', 'runtime', 'evidence', 'composer', '.registry', caseId, '01_architect.md'),
      artifactJsonDigest: 'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      summary: 'ok',
      evidenceLinks: [],
      trustLabel: 'candidate',
      createdAt: new Date().toISOString(),
      caseId,
      questionDigest: 'sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    });
    const caseDir = join(root, 'projects', 'nous', 'runtime', 'evidence', 'composer', '.registry', caseId);
    writeFileSync(join(caseDir, 'manifest.json'), JSON.stringify({ ...manifest, status: 'complete' }, null, 2));
    const promoted = await registry.promoteToEvidence(caseId);
    assert.ok(promoted);

    const now = new Date();
    const result = await inspectEvidence(
      { caseId },
      { nousRoot: root, artifactRegistry: registry, now },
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
  const root = tempNousRoot();
  try {
    const registry = createArtifactRegistry(root, root);
    const { caseId } = writeHistoricalCase(root, 'complete');
    const manifest = registry.getCase(caseId)!;
    manifest.status = 'complete';
    manifest.artifacts.push({
      role: 'architect',
      status: 'complete',
      needsNextRole: false,
      requiresPmApproval: false,
      artifactPath: join(root, 'projects', 'nous', 'runtime', 'evidence', 'composer', '.registry', caseId, '01_architect.md'),
      artifactJsonDigest: 'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      summary: 'ok',
      evidenceLinks: [],
      trustLabel: 'candidate',
      createdAt: new Date().toISOString(),
      caseId,
      questionDigest: 'sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    });
    const caseDir = join(root, 'projects', 'nous', 'runtime', 'evidence', 'composer', '.registry', caseId);
    writeFileSync(join(caseDir, 'manifest.json'), JSON.stringify({ ...manifest, status: 'complete' }, null, 2));
    assert.ok(await registry.promoteToEvidence(caseId));

    const result = await inspectEvidence(
      { caseId, claimClass: 'historical' },
      { nousRoot: root, artifactRegistry: registry, now: new Date() },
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
  const root = tempNousRoot();
  try {
    const planDir = join(root, 'projects', 'nous', 'nous-workspace', 'plans');
    mkdirSync(planDir, { recursive: true });
    const planPath = join(planDir, 'SAMPLE.md');
    writeFileSync(planPath, '# sample\n');
    const resolved = resolveEvidencePath(root, 'nous/nous-workspace/plans/SAMPLE.md');
    assert.ok(resolved.absolute);
    assert.equal(inferSourceTypeFromPath(resolved.display), 'plan_md');

    const registry = createArtifactRegistry(root, root);
    const result = await inspectEvidence(
      { path: 'nous/nous-workspace/plans/SAMPLE.md' },
      { nousRoot: root, artifactRegistry: registry },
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

test('persisted_artifact locations are not promoted by location alone', async () => {
  const root = tempNousRoot();
  try {
    const registry = createArtifactRegistry(root, root);

    // Raw generated artifact under runtime/evidence must stay historical_only.
    const evidenceDir = join(root, 'projects', 'nous', 'runtime', 'evidence', 'tool-outputs');
    mkdirSync(evidenceDir, { recursive: true });
    writeFileSync(join(evidenceDir, 'fresh.json'), '{}');
    const evidence = await inspectEvidence(
      { path: 'projects/nous/runtime/evidence/tool-outputs/fresh.json', claimClass: 'historical' },
      { nousRoot: root, artifactRegistry: registry },
    );
    assert.equal(evidence.exists, true);
    assert.equal(evidence.sourceType, 'persisted_artifact');
    assert.equal(evidence.freshness, 'historical_only');
    assert.equal(evidence.maySupportClaim, false);

    // Non-evidence workspace paths stay historical_only.
    const planDir = join(root, 'projects', 'nous', 'nous-workspace', 'plans');
    mkdirSync(planDir, { recursive: true });
    writeFileSync(join(planDir, 'PLAN.md'), '# plan\n');
    const plan = await inspectEvidence(
      { path: 'projects/nous/nous-workspace/plans/PLAN.md', claimClass: 'historical' },
      { nousRoot: root, artifactRegistry: registry },
    );
    assert.equal(plan.sourceType, 'plan_md');
    assert.equal(plan.freshness, 'historical_only');
    assert.equal(plan.maySupportClaim, false);

    // Generated/non-evidence location elsewhere under projects stays unknown.
    const otherDir = join(root, 'projects', 'nous', 'scratch');
    mkdirSync(otherDir, { recursive: true });
    writeFileSync(join(otherDir, 'note.txt'), 'scratch');
    const other = await inspectEvidence(
      { path: 'projects/nous/scratch/note.txt', claimClass: 'historical' },
      { nousRoot: root, artifactRegistry: registry },
    );
    assert.equal(other.sourceType, 'unknown');
    assert.equal(other.freshness, 'historical_only');
    assert.equal(other.maySupportClaim, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('raw generated advisor draft under runtime/evidence is not promoted by location', async () => {
  const root = tempNousRoot();
  try {
    const registry = createArtifactRegistry(root, root);
    const advisorDir = join(root, 'projects', 'nous', 'runtime', 'evidence', 'advisor', 'job-1');
    mkdirSync(advisorDir, { recursive: true });
    writeFileSync(join(advisorDir, 'architect_draft.md'), '# raw draft\n', 'utf8');

    const result = await inspectEvidence(
      { path: 'projects/nous/runtime/evidence/advisor/job-1/architect_draft.md', claimClass: 'historical' },
      { nousRoot: root, artifactRegistry: registry },
    );
    assert.equal(result.exists, true);
    assert.equal(result.sourceType, 'persisted_artifact');
    assert.equal(result.freshness, 'historical_only');
    assert.equal(result.maySupportClaim, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('draft composer case evidence directory is not promoted by location', async () => {
  const root = tempNousRoot();
  try {
    const registry = createArtifactRegistry(root, root);
    const { caseId } = writeHistoricalCase(root);
    const evidenceDir = join(root, 'projects', 'nous', 'runtime', 'evidence', 'composer', '.registry', caseId, 'evidence');
    assert.equal(existsSync(evidenceDir), true);

    const result = await inspectEvidence(
      { path: `projects/nous/runtime/evidence/composer/.registry/${caseId}/evidence`, claimClass: 'historical' },
      { nousRoot: root, artifactRegistry: registry },
    );
    assert.equal(result.exists, true);
    assert.equal(result.freshness, 'historical_only');
    assert.equal(result.maySupportClaim, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('arbitrary file in draft composer evidence directory is not promoted', async () => {
  const root = tempNousRoot();
  try {
    const registry = createArtifactRegistry(root, root);
    const { caseId } = writeHistoricalCase(root);
    const evidenceDir = join(root, 'projects', 'nous', 'runtime', 'evidence', 'composer', '.registry', caseId, 'evidence');
    writeFileSync(join(evidenceDir, 'draft.md'), '# draft\n', 'utf8');

    const result = await inspectEvidence(
      { path: `projects/nous/runtime/evidence/composer/.registry/${caseId}/evidence/draft.md`, claimClass: 'historical' },
      { nousRoot: root, artifactRegistry: registry },
    );
    assert.equal(result.exists, true);
    assert.equal(result.freshness, 'historical_only');
    assert.equal(result.maySupportClaim, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('forged evidence marker without an authoritative promoted case is historical only', async () => {
  const root = tempNousRoot();
  try {
    const marker = join(
      root,
      'projects',
      'nous',
      'runtime',
      'evidence',
      'composer',
      '.registry',
      'R999',
      'evidence',
      'manifest.json',
    );
    mkdirSync(join(marker, '..'), { recursive: true });
    writeFileSync(marker, 'not even json', 'utf8');

    const result = await inspectEvidence(
      {
        path: 'projects/nous/runtime/evidence/composer/.registry/R999/evidence/manifest.json',
        claimClass: 'historical',
      },
      {
        nousRoot: root,
        artifactRegistry: { getCase: () => null },
        now: new Date(),
      },
    );

    assert.equal(result.exists, true);
    assert.equal(result.sourceType, 'composer_artifact');
    assert.equal(result.freshness, 'historical_only');
    assert.equal(result.maySupportClaim, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('genuine promoteToEvidence marker path remains fresh and eligible', async () => {
  const root = tempNousRoot();
  try {
    const registry = createArtifactRegistry(root, root);
    const { caseId } = writeHistoricalCase(root, 'complete');
    const manifest = registry.getCase(caseId)!;
    manifest.status = 'complete';
    manifest.artifacts.push({
      role: 'architect',
      status: 'complete',
      needsNextRole: false,
      requiresPmApproval: false,
      artifactPath: join(root, 'projects', 'nous', 'runtime', 'evidence', 'composer', '.registry', caseId, '01_architect.md'),
      artifactJsonDigest: 'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      summary: 'ok',
      evidenceLinks: [],
      trustLabel: 'candidate',
      createdAt: new Date().toISOString(),
      caseId,
      questionDigest: 'sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    });
    const caseDir = join(root, 'projects', 'nous', 'runtime', 'evidence', 'composer', '.registry', caseId);
    writeFileSync(join(caseDir, 'manifest.json'), JSON.stringify({ ...manifest, status: 'complete' }, null, 2));
    const promoted = await registry.promoteToEvidence(caseId);
    assert.ok(promoted);

    const result = await inspectEvidence(
      {
        path: `projects/nous/runtime/evidence/composer/.registry/${caseId}/evidence/manifest.json`,
        claimClass: 'historical',
      },
      { nousRoot: root, artifactRegistry: registry, now: new Date() },
    );
    assert.equal(result.exists, true);
    assert.equal(result.sourceType, 'evidence');
    assert.equal(result.freshness, 'fresh');
    assert.equal(result.maySupportClaim, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('path outside projects is missing', async () => {
  const root = tempNousRoot();
  try {
    const registry = createArtifactRegistry(root, root);
    const result = await inspectEvidence(
      { path: join(tmpdir(), 'not-under-projects.txt') },
      { nousRoot: root, artifactRegistry: registry },
    );
    assert.equal(result.freshness, 'missing');
    assert.equal(result.maySupportClaim, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('artifactId soft-fails without lookup; promoted stale stays maySupportClaim=false for current_state', async () => {
  const root = tempNousRoot();
  try {
    const registry = createArtifactRegistry(root, root);
    const noLookup = await inspectEvidence(
      { artifactId: 'art-1' },
      { nousRoot: root, artifactRegistry: registry },
    );
    assert.equal(noLookup.freshness, 'missing');
    assert.equal(noLookup.maySupportClaim, false);

    const evidenceFile = join(root, 'projects', 'nous', 'runtime', 'evidence', 'tool-outputs', 'a.json');
    mkdirSync(join(root, 'projects', 'nous', 'runtime', 'evidence', 'tool-outputs'), { recursive: true });
    writeFileSync(evidenceFile, '{}');
    const old = new Date(Date.now() - STALE_MS - 60_000);
    utimesSync(evidenceFile, old, old);
    const pointer = 'nous://project/nous/runtime/evidence%2Ftool-outputs%2Fa.json';
    const digest = sha256('{}');
    const sizeBytes = Buffer.byteLength('{}');

    const withLookup = await inspectEvidence(
      { artifactId: 'art-1', projectSlug: 'nous' },
      {
        nousRoot: root,
        artifactRegistry: registry,
        lookupArtifact: async () => ({
          id: 'art-1',
          path: pointer,
          digest,
          sizeBytes,
          contentId: 'cnt-1',
          digestAlgorithm: 'sha256',
          digestAlgorithmVersion: '1',
          lifecycleState: 'promoted',
          promotedAt: old.toISOString(),
          createdAt: old.toISOString(),
          updatedAt: old.toISOString(),
          projectSlug: 'nous',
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
    assert.doesNotMatch(withLookup.notes.join(' '), /advisor/i);

    const historical = await inspectEvidence(
      { artifactId: 'art-1', projectSlug: 'nous', claimClass: 'historical' },
      {
        nousRoot: root,
        artifactRegistry: registry,
        lookupArtifact: async () => ({
          id: 'art-1',
          path: pointer,
          digest,
          sizeBytes,
          contentId: 'cnt-1',
          digestAlgorithm: 'sha256',
          digestAlgorithmVersion: '1',
          lifecycleState: 'promoted',
          promotedAt: old.toISOString(),
          createdAt: old.toISOString(),
          updatedAt: old.toISOString(),
          projectSlug: 'nous',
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
  const root = tempNousRoot();
  try {
    const registry = createArtifactRegistry(root, root);
    const rel = 'projects/nous/runtime/evidence/promote-fallback.json';
    const abs = join(root, 'projects', 'nous', 'runtime', 'evidence');
    mkdirSync(abs, { recursive: true });
    writeFileSync(join(abs, 'promote-fallback.json'), '{"ok":true}', 'utf8');

    const result = await inspectEvidence(
      { caseId: 'R_MISSING', path: rel, claimClass: 'historical' },
      { nousRoot: root, artifactRegistry: registry },
    );
    assert.equal(result.exists, true);
    // A raw persisted_artifact fallback is NOT promoted by location alone.
    assert.equal(result.freshness, 'historical_only');
    assert.equal(result.caseId, 'R_MISSING');
    assert.equal(result.path, 'projects/nous/runtime/evidence/promote-fallback.json');
    assert.match(result.notes.join(' '), /resolved via path fallback/i);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('artifactId registry row without bytes is missing', async () => {
  const root = tempNousRoot();
  try {
    const file = writeCanonicalArtifact(root, 'nous', 'runtime', 'evidence/final-report.md', 'hello\n');
    rmSync(file.abs);
    const result = await inspectEvidence(
      { artifactId: 'art-1', projectSlug: 'nous', claimClass: 'historical' },
      {
        nousRoot: root,
        artifactRegistry: createArtifactRegistry(root, root),
        lookupArtifact: async () => promotedRow({
          path: file.pointer,
          digest: file.digest,
          sizeBytes: file.sizeBytes,
        }),
      },
    );
    assert.equal(result.exists, false);
    assert.equal(result.freshness, 'missing');
    assert.equal(result.maySupportClaim, false);
    assert.equal(result.mustRevalidate, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('artifactId wrong or omitted projectSlug fails closed', async () => {
  const root = tempNousRoot();
  try {
    const file = writeCanonicalArtifact(root, 'nous', 'runtime', 'evidence/final-report.md', 'hello\n');
    const lookup = async () => promotedRow({
      path: file.pointer,
      digest: file.digest,
      sizeBytes: file.sizeBytes,
      projectSlug: 'nous',
    });
    const deps = {
      nousRoot: root,
      artifactRegistry: createArtifactRegistry(root, root),
      lookupArtifact: lookup,
    };
    const omitted = await inspectEvidence({ artifactId: 'art-1', claimClass: 'historical' }, deps);
    const wrong = await inspectEvidence(
      { artifactId: 'art-1', projectSlug: 'other', claimClass: 'historical' },
      deps,
    );
    assert.equal(omitted.exists, false);
    assert.equal(omitted.freshness, 'missing');
    assert.equal(wrong.exists, false);
    assert.equal(wrong.freshness, 'missing');
    assert.equal(wrong.maySupportClaim, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('artifactId non-canonical, traversal, or escaped pointer fails closed', async () => {
  const root = tempNousRoot();
  try {
    const inside = writeCanonicalArtifact(root, 'nous', 'runtime', 'evidence/final-report.md', 'hello\n');
    const outside = join(tmpdir(), 'nous-artifact-escape.txt');
    writeFileSync(outside, 'secret');
    const registry = createArtifactRegistry(root, root);
    for (const path of [
      'nous/runtime/evidence/final-report.md',
      inside.abs,
      outside,
      'nous://project/nous/runtime/%2E%2E%2F%2E%2E%2Fsecret',
      'nous://project/other/runtime/evidence%2Ffinal-report.md',
      'file:///private/report.md',
    ]) {
      const result = await inspectEvidence(
        { artifactId: 'art-1', projectSlug: 'nous', claimClass: 'historical' },
        {
          nousRoot: root,
          artifactRegistry: registry,
          lookupArtifact: async () => promotedRow({
            path,
            digest: inside.digest,
            sizeBytes: inside.sizeBytes,
          }),
        },
      );
      assert.equal(result.exists, false, path);
      assert.equal(result.freshness, 'missing', path);
      assert.equal(result.maySupportClaim, false, path);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('artifactId digest or size mismatch fails closed', async () => {
  const root = tempNousRoot();
  try {
    const file = writeCanonicalArtifact(root, 'nous', 'runtime', 'evidence/final-report.md', 'hello\n');
    const registry = createArtifactRegistry(root, root);
    const digestMismatch = await inspectEvidence(
      { artifactId: 'art-1', projectSlug: 'nous', claimClass: 'historical' },
      {
        nousRoot: root,
        artifactRegistry: registry,
        lookupArtifact: async () => promotedRow({
          path: file.pointer,
          digest: 'a'.repeat(64),
          sizeBytes: file.sizeBytes,
        }),
      },
    );
    const sizeMismatch = await inspectEvidence(
      { artifactId: 'art-1', projectSlug: 'nous', claimClass: 'historical' },
      {
        nousRoot: root,
        artifactRegistry: registry,
        lookupArtifact: async () => promotedRow({
          path: file.pointer,
          digest: file.digest,
          sizeBytes: file.sizeBytes + 1,
        }),
      },
    );
    assert.equal(digestMismatch.exists, false);
    assert.equal(digestMismatch.freshness, 'missing');
    assert.equal(sizeMismatch.exists, false);
    assert.equal(sizeMismatch.freshness, 'missing');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('artifactId non-promoted lifecycle fails closed even with matching bytes', async () => {
  const root = tempNousRoot();
  try {
    const file = writeCanonicalArtifact(root, 'nous', 'runtime', 'evidence/final-report.md', 'hello\n');
    const result = await inspectEvidence(
      { artifactId: 'art-1', projectSlug: 'nous', claimClass: 'historical' },
      {
        nousRoot: root,
        artifactRegistry: createArtifactRegistry(root, root),
        lookupArtifact: async () => promotedRow({
          path: file.pointer,
          digest: file.digest,
          sizeBytes: file.sizeBytes,
          lifecycleState: 'generated',
          promotedAt: null,
        }),
      },
    );
    assert.equal(result.exists, false);
    assert.equal(result.freshness, 'missing');
    assert.equal(result.maySupportClaim, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('artifactId matching canonical pointer exists but is not current-state proof', async () => {
  const root = tempNousRoot();
  try {
    const file = writeCanonicalArtifact(root, 'nous', 'runtime', 'evidence/final-report.md', 'hello\n');
    const row = promotedRow({
      path: file.pointer,
      digest: file.digest,
      sizeBytes: file.sizeBytes,
      metadata: { trustLabel: 'inspected_pointer', freshness: 'current' },
    });
    const deps = {
      nousRoot: root,
      artifactRegistry: createArtifactRegistry(root, root),
      lookupArtifact: async () => row,
      now: new Date(),
    };
    const current = await inspectEvidence(
      { artifactId: 'art-1', projectSlug: 'nous' },
      deps,
    );
    const historical = await inspectEvidence(
      { artifactId: 'art-1', projectSlug: 'nous', claimClass: 'historical' },
      deps,
    );
    assert.equal(current.exists, true);
    assert.equal(current.path, file.pointer);
    assert.equal(current.sourceType, 'evidence');
    assert.equal(current.mustRevalidate, true);
    assert.equal(current.claimClass, 'current_state');
    assert.equal(current.maySupportClaim, false);
    assert.notEqual(current.freshness, 'missing');
    assert.equal(historical.exists, true);
    assert.equal(historical.maySupportClaim, true);
    assert.equal(historical.mustRevalidate, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('valid path plus forged artifactId fails closed', async () => {
  const root = tempNousRoot();
  try {
    const abs = join(root, 'projects', 'nous', 'runtime', 'evidence');
    mkdirSync(abs, { recursive: true });
    writeFileSync(join(abs, 'x.json'), '{"ok":true}', 'utf8');
    const result = await inspectEvidence(
      {
        path: 'projects/nous/runtime/evidence/x.json',
        artifactId: 'art-forged',
        projectSlug: 'nous',
        claimClass: 'historical',
      },
      {
        nousRoot: root,
        artifactRegistry: createArtifactRegistry(root, root),
        lookupArtifact: async () => null,
      },
    );
    assert.equal(result.exists, false);
    assert.equal(result.freshness, 'missing');
    assert.equal(result.maySupportClaim, false);
    assert.equal(result.artifactId, 'art-forged');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('valid case plus forged artifactId fails closed', async () => {
  const root = tempNousRoot();
  try {
    const { caseId } = writeHistoricalCase(root);
    const result = await inspectEvidence(
      { caseId, artifactId: 'art-forged', projectSlug: 'nous', claimClass: 'historical' },
      {
        nousRoot: root,
        artifactRegistry: createArtifactRegistry(root, root),
        lookupArtifact: async () => null,
      },
    );
    assert.equal(result.exists, false);
    assert.equal(result.freshness, 'missing');
    assert.equal(result.maySupportClaim, false);
    assert.equal(result.artifactId, 'art-forged');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('valid path plus digest-mismatched artifactId fails closed', async () => {
  const root = tempNousRoot();
  try {
    const file = writeCanonicalArtifact(root, 'nous', 'runtime', 'evidence/final-report.md', 'hello\n');
    const result = await inspectEvidence(
      {
        path: 'projects/nous/runtime/evidence/final-report.md',
        artifactId: 'art-1',
        projectSlug: 'nous',
        claimClass: 'historical',
      },
      {
        nousRoot: root,
        artifactRegistry: createArtifactRegistry(root, root),
        lookupArtifact: async () => promotedRow({
          path: file.pointer,
          digest: 'a'.repeat(64),
          sizeBytes: file.sizeBytes,
        }),
      },
    );
    assert.equal(result.exists, false);
    assert.equal(result.freshness, 'missing');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('valid path to a different file than the verified artifact fails closed', async () => {
  const root = tempNousRoot();
  try {
    const file = writeCanonicalArtifact(root, 'nous', 'runtime', 'evidence/final-report.md', 'hello\n');
    const otherDir = join(root, 'projects', 'nous', 'runtime', 'evidence');
    mkdirSync(otherDir, { recursive: true });
    writeFileSync(join(otherDir, 'other.json'), '{"other":true}', 'utf8');
    const result = await inspectEvidence(
      {
        path: 'projects/nous/runtime/evidence/other.json',
        artifactId: 'art-1',
        projectSlug: 'nous',
        claimClass: 'historical',
      },
      {
        nousRoot: root,
        artifactRegistry: createArtifactRegistry(root, root),
        lookupArtifact: async () => promotedRow({
          path: file.pointer,
          digest: file.digest,
          sizeBytes: file.sizeBytes,
        }),
      },
    );
    assert.equal(result.exists, false);
    assert.equal(result.freshness, 'missing');
    assert.equal(result.maySupportClaim, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('promoted case plus unrelated verified artifactId fails closed', async () => {
  const root = tempNousRoot();
  try {
    const registry = createArtifactRegistry(root, root);
    const { caseId } = writeHistoricalCase(root, 'complete');
    const manifest = registry.getCase(caseId)!;
    manifest.status = 'complete';
    manifest.artifacts.push({
      role: 'architect',
      status: 'complete',
      needsNextRole: false,
      requiresPmApproval: false,
      artifactPath: join(root, 'projects', 'nous', 'runtime', 'evidence', 'composer', '.registry', caseId, '01_architect.md'),
      artifactJsonDigest: 'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      summary: 'ok',
      evidenceLinks: [],
      trustLabel: 'candidate',
      createdAt: new Date().toISOString(),
      caseId,
      questionDigest: 'sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    });
    const caseDir = join(root, 'projects', 'nous', 'runtime', 'evidence', 'composer', '.registry', caseId);
    writeFileSync(join(caseDir, 'manifest.json'), JSON.stringify({ ...manifest, status: 'complete' }, null, 2));
    assert.ok(await registry.promoteToEvidence(caseId));
    const file = writeCanonicalArtifact(root, 'nous', 'runtime', 'evidence/final-report.md', 'hello\n');
    const result = await inspectEvidence(
      { caseId, artifactId: 'art-1', projectSlug: 'nous', claimClass: 'historical' },
      {
        nousRoot: root,
        artifactRegistry: registry,
        lookupArtifact: async () => promotedRow({
          path: file.pointer,
          digest: file.digest,
          sizeBytes: file.sizeBytes,
        }),
        now: new Date(),
      },
    );
    assert.equal(result.exists, false);
    assert.equal(result.freshness, 'missing');
    assert.equal(result.maySupportClaim, false);
    assert.equal(result.artifactId, 'art-1');
    assert.equal(result.caseId, caseId);
    assert.match(result.notes.join(' '), /mismatch|cannot combine|caseId.*artifactId/i);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('matching path plus verified artifactId exists and keeps artifactId', async () => {
  const root = tempNousRoot();
  try {
    const file = writeCanonicalArtifact(root, 'nous', 'runtime', 'evidence/final-report.md', 'hello\n');
    const result = await inspectEvidence(
      {
        path: 'projects/nous/runtime/evidence/final-report.md',
        artifactId: 'art-1',
        projectSlug: 'nous',
        claimClass: 'historical',
      },
      {
        nousRoot: root,
        artifactRegistry: createArtifactRegistry(root, root),
        lookupArtifact: async () => promotedRow({
          path: file.pointer,
          digest: file.digest,
          sizeBytes: file.sizeBytes,
        }),
        now: new Date(),
      },
    );
    assert.equal(result.exists, true);
    assert.equal(result.artifactId, 'art-1');
    assert.equal(result.path, file.pointer);
    assert.equal(result.mustRevalidate, true);
    assert.equal(result.claimClass, 'historical');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('resolveCanonicalArtifactPointer returns a lexically contained path for missing bytes', () => {
  const root = tempNousRoot();
  try {
    // Missing bytes must still resolve so inspectEvidence can classify them
    // missing/fail closed rather than throw.
    const pointer = `nous://project/nous/runtime/${encodeURIComponent('evidence/never-written.md')}`;
    const resolved = resolveCanonicalArtifactPointer(root, pointer, 'nous');
    assert.equal(
      resolved?.absolute,
      resolve(root, 'projects', 'nous', 'runtime', 'evidence', 'never-written.md'),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('resolveCanonicalArtifactPointer fails closed when an ancestor junction escapes the project', () => {
  const root = tempNousRoot();
  try {
    const otherRuntime = join(root, 'projects', 'other', 'runtime');
    mkdirSync(join(otherRuntime, 'evidence'), { recursive: true });
    writeFileSync(join(otherRuntime, 'evidence', 'final-report.md'), 'secret\n');
    // `projects/nous/runtime` is a reparse point into another project: the pointer
    // stays lexically contained while its real target is out of scope.
    mkdirSync(join(root, 'projects', 'nous'), { recursive: true });
    symlinkSync(otherRuntime, join(root, 'projects', 'nous', 'runtime'), 'junction');
    const pointer = `nous://project/nous/runtime/${encodeURIComponent('evidence/final-report.md')}`;
    assert.equal(resolveCanonicalArtifactPointer(root, pointer, 'nous'), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('legacy null content_id verifies matching bytes without claiming content identity', async () => {
  const root = tempNousRoot();
  try {
    const file = writeCanonicalArtifact(root, 'nous', 'runtime', 'evidence/final-report.md', 'hello\n');
    const result = await inspectEvidence(
      { artifactId: 'art-1', projectSlug: 'nous', claimClass: 'historical' },
      {
        nousRoot: root,
        artifactRegistry: createArtifactRegistry(root, root),
        lookupArtifact: async () => promotedRow({
          path: file.pointer,
          digest: file.digest,
          sizeBytes: file.sizeBytes,
          contentId: null,
          digestAlgorithm: null,
          digestAlgorithmVersion: null,
        }),
        now: new Date(),
      },
    );
    assert.equal(result.exists, true);
    assert.equal(result.artifactId, 'art-1');
    assert.equal(result.maySupportClaim, true);
    assert.match(result.notes.join(' '), /legacy null content_id: bytes verified without content identity claimed/i);
    assert.doesNotMatch(result.notes.join(' '), /sha256 v1 claimed/i);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('content-backed lookup with missing joined identity fails closed rather than becoming legacy', async () => {
  const root = tempNousRoot();
  try {
    const file = writeCanonicalArtifact(root, 'nous', 'runtime', 'evidence/final-report.md', 'hello\n');
    const mapped = mapArtifactDetail({
      id: 'art-1',
      project_slug: 'nous',
      job_id: null,
      job_type: null,
      artifact_type: 'canonical_pointer',
      lifecycle_state: 'promoted',
      path: file.pointer,
      content_id: 'cnt_missing',
      digest: file.digest,
      size_bytes: file.sizeBytes,
      content_digest: null,
      content_size_bytes: null,
      content_digest_algorithm: null,
      content_digest_algorithm_version: null,
      retention_until: null,
      metadata: { trustLabel: 'inspected_pointer', freshness: 'current' },
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }, []);
    const result = await inspectEvidence(
      { artifactId: 'art-1', projectSlug: 'nous', claimClass: 'historical' },
      {
        nousRoot: root,
        artifactRegistry: createArtifactRegistry(root, root),
        lookupArtifact: async () => mapped,
        now: new Date(),
      },
    );
    assert.equal(result.exists, false);
    assert.equal(result.freshness, 'missing');
    assert.equal(result.maySupportClaim, false);
    assert.doesNotMatch(result.notes.join(' '), /legacy null content_id/i);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('artifactId algorithm comes from content identity, not a hardcoded default', async () => {
  const root = tempNousRoot();
  try {
    const file = writeCanonicalArtifact(root, 'nous', 'runtime', 'evidence/final-report.md', 'hello\n');
    const result = await inspectEvidence(
      { artifactId: 'art-1', projectSlug: 'nous', claimClass: 'historical' },
      {
        nousRoot: root,
        artifactRegistry: createArtifactRegistry(root, root),
        lookupArtifact: async () => promotedRow({
          path: file.pointer,
          digest: file.digest,
          sizeBytes: file.sizeBytes,
          contentId: 'cnt_shared',
          digestAlgorithm: null,
          digestAlgorithmVersion: null,
        }),
      },
    );
    assert.equal(result.exists, false);
    assert.equal(result.freshness, 'missing');
    assert.match(result.notes.join(' '), /algorithm|content identity/i);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('artifactId with a non-sha256 identity fails closed without treating bytes as verified', async () => {
  const root = tempNousRoot();
  try {
    const file = writeCanonicalArtifact(root, 'nous', 'runtime', 'evidence/final-report.md', 'hello\n');
    const wrongAlgo = await inspectEvidence(
      { artifactId: 'art-1', projectSlug: 'nous', claimClass: 'historical' },
      {
        nousRoot: root,
        artifactRegistry: createArtifactRegistry(root, root),
        lookupArtifact: async () => promotedRow({
          path: file.pointer,
          digest: file.digest,
          sizeBytes: file.sizeBytes,
          digestAlgorithm: 'md5',
        }),
      },
    );
    const wrongVersion = await inspectEvidence(
      { artifactId: 'art-1', projectSlug: 'nous', claimClass: 'historical' },
      {
        nousRoot: root,
        artifactRegistry: createArtifactRegistry(root, root),
        lookupArtifact: async () => promotedRow({
          path: file.pointer,
          digest: file.digest,
          sizeBytes: file.sizeBytes,
          digestAlgorithmVersion: '2',
        }),
      },
    );
    assert.equal(wrongAlgo.exists, false);
    assert.equal(wrongAlgo.freshness, 'missing');
    assert.equal(wrongAlgo.maySupportClaim, false);
    assert.equal(wrongVersion.exists, false);
    assert.equal(wrongVersion.freshness, 'missing');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('artifactId keeps content identity separate from artifact identity on verified inspect', async () => {
  const root = tempNousRoot();
  try {
    const file = writeCanonicalArtifact(root, 'nous', 'runtime', 'evidence/final-report.md', 'hello\n');
    const result = await inspectEvidence(
      { artifactId: 'art-1', projectSlug: 'nous', claimClass: 'historical' },
      {
        nousRoot: root,
        artifactRegistry: createArtifactRegistry(root, root),
        lookupArtifact: async () => promotedRow({
          id: 'art-1',
          path: file.pointer,
          digest: file.digest,
          sizeBytes: file.sizeBytes,
          contentId: 'cnt_shared',
          digestAlgorithm: 'sha256',
          digestAlgorithmVersion: '1',
        }),
        now: new Date(),
      },
    );
    assert.equal(result.exists, true);
    assert.equal(result.artifactId, 'art-1');
    assert.notEqual(result.artifactId, 'cnt_shared');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('resolveCanonicalArtifactPointer accepts existing bytes under the real project root', () => {
  const root = tempNousRoot();
  try {
    const file = writeCanonicalArtifact(root, 'nous', 'runtime', 'evidence/final-report.md', 'hello\n');
    const resolved = resolveCanonicalArtifactPointer(root, file.pointer, 'nous');
    assert.ok(resolved);
    assert.equal(realpathSync(resolved.absolute), realpathSync(file.abs));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
