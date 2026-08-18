import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { createArtifactRegistry, type CaseManifest, type RoleOutput } from '../persistence/artifact-registry.js';

test('ArtifactRegistry creates project-scoped cases without projects/.registry', () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-artifact-registry-'));
  try {
    const nousRoot = join(root, 'nous');
    const registry = createArtifactRegistry(nousRoot, join(root, 'repo'));
    assert.equal(existsSync(join(nousRoot, 'projects', '.registry')), false);

    const caseId = registry.createCase('registry boundary', 'test-project');
    const manifestPath = join(nousRoot, 'projects', 'test-project', 'runtime', 'evidence', 'composer', '.registry', caseId, 'manifest.json');
    assert.equal(existsSync(manifestPath), true);
    assert.equal(existsSync(join(nousRoot, 'projects', '.registry')), false);
    assert.equal(registry.getCase(caseId)?.projectSlug, 'test-project');
    assert.equal(registry.listCases().some((item) => item.caseId === caseId), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('ArtifactRegistry resolves legacy cases index as read-only fallback', () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-artifact-registry-legacy-'));
  try {
    const nousRoot = join(root, 'nous');
    const legacyRegistry = join(nousRoot, 'projects', '.registry');
    const legacyCase = join(legacyRegistry, 'R099');
    mkdirSync(legacyCase, { recursive: true });
    const manifest: CaseManifest = {
      caseId: 'R099',
      question: 'legacy boundary',
      projectSlug: 'legacy-project',
      status: 'complete',
      currentRole: null,
      artifacts: [],
      createdAt: new Date(0).toISOString(),
      updatedAt: new Date(0).toISOString(),
    };
    const manifestPath = join(legacyCase, 'manifest.json');
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
    writeFileSync(join(legacyRegistry, 'cases.json'), JSON.stringify({ cases: { R099: manifestPath }, lastCaseNumber: 99, updatedAt: new Date(0).toISOString() }, null, 2), 'utf8');

    const registry = createArtifactRegistry(nousRoot, join(root, 'repo'));
    assert.equal(registry.getCase('R099')?.question, 'legacy boundary');
    const nextCase = registry.createCase('next boundary', 'test-project');
    assert.equal(nextCase, 'R100');
    assert.equal(readFileSync(join(legacyRegistry, 'cases.json'), 'utf8').includes('next boundary'), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function pmApprovalCase(label: string, output: Partial<RoleOutput>): void {
  test(`ArtifactRegistry keeps ${label} awaiting_pm despite needsNextRole:false`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nous-artifact-registry-pm-'));
    try {
      const nousRoot = join(root, 'nous');
      const registry = createArtifactRegistry(nousRoot, join(root, 'repo'));
      const caseId = registry.createCase('pm gate boundary', 'test-project');
      registry.registerArtifact({
        role: 'planner',
        status: 'complete',
        needsNextRole: false,
        requiresPmApproval: true,
        artifactPath: '',
        artifactJson: '{}',
        summary: 'pm gate summary',
        evidenceLinks: [],
        trustLabel: 'candidate',
        createdAt: new Date(0).toISOString(),
        caseId,
        question: 'pm gate boundary',
        ...output,
      } as RoleOutput);

      assert.equal(registry.getCase(caseId)?.status, 'awaiting_pm');
      assert.equal(registry.needsPmApproval(caseId), true);
      assert.equal(await registry.promoteToEvidence(caseId), null);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}

// composer-chain.ts:349-352 (blocked route) and :460-465/:884 (planner completion)
pmApprovalCase('blocked pm-approval artifact', { role: 'architect', status: 'blocked', trustLabel: 'draft' });
pmApprovalCase('complete planner pm-approval artifact', {});

test('ArtifactRegistry registers artifacts using scanned project manifests', () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-artifact-registry-register-'));
  try {
    const nousRoot = join(root, 'nous');
    const registry = createArtifactRegistry(nousRoot, join(root, 'repo'));
    const caseId = registry.createCase('register boundary', 'test-project');
    const output: RoleOutput = {
      role: 'audit',
      status: 'complete',
      needsNextRole: false,
      requiresPmApproval: false,
      artifactPath: '',
      artifactJson: '{}',
      summary: 'registered boundary summary',
      evidenceLinks: [],
      trustLabel: 'candidate',
      createdAt: new Date(0).toISOString(),
      caseId,
      question: 'register boundary',
    };
    registry.registerArtifact(output);
    const caseDir = join(nousRoot, 'projects', 'test-project', 'runtime', 'evidence', 'composer', '.registry', caseId);
    assert.equal(existsSync(join(caseDir, '01_audit.json')), true);
    assert.equal(registry.getCase(caseId)?.status, 'complete');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
