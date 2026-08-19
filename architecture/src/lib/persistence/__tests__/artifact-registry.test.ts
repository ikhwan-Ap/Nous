import test from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createArtifactRegistry, type CaseManifest } from '../artifact-registry.js';

const DIGEST_A = `sha256:${'a'.repeat(64)}`;
const DIGEST_B = `sha256:${'b'.repeat(64)}`;

function writeCase(
  nousRoot: string,
  status: CaseManifest['status'],
  caseId = 'R001',
): string {
  const caseDir = join(
    nousRoot,
    'projects',
    'test-project',
    'runtime',
    'evidence',
    'composer',
    '.registry',
    caseId,
  );
  mkdirSync(caseDir, { recursive: true });
  const manifest: CaseManifest = {
    caseId,
    questionDigest: DIGEST_A,
    projectSlug: 'test-project',
    status,
    currentRole: 'audit',
    artifacts: [{
      role: 'audit',
      status: 'complete',
      needsNextRole: false,
      requiresPmApproval: false,
      artifactPath: join(caseDir, '01_audit.md'),
      summary: 'bounded summary',
      evidenceLinks: [],
      trustLabel: 'candidate',
      createdAt: new Date(0).toISOString(),
      caseId,
      questionDigest: DIGEST_A,
      artifactJsonDigest: DIGEST_B,
    }],
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
  };
  writeFileSync(join(caseDir, 'manifest.json'), JSON.stringify(manifest), 'utf8');
  return caseDir;
}

test('ArtifactRegistry reads scanned project manifests', () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-artifact-registry-'));
  try {
    writeCase(root, 'complete');
    const registry = createArtifactRegistry(root, join(root, 'repo'));
    assert.equal(registry.getCase('R001')?.projectSlug, 'test-project');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('ArtifactRegistry reads legacy index while projecting raw fields to digests', () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-artifact-registry-legacy-'));
  try {
    const registryDir = join(root, 'projects', '.registry');
    const caseDir = join(registryDir, 'R099');
    mkdirSync(caseDir, { recursive: true });
    const manifestPath = join(caseDir, 'manifest.json');
    writeFileSync(manifestPath, JSON.stringify({
      caseId: 'R099',
      question: 'legacy raw question',
      projectSlug: 'legacy-project',
      status: 'complete',
      currentRole: 'audit',
      artifacts: [{
        role: 'audit',
        artifactJson: '{"legacy":"raw"}',
        summary: 'legacy summary',
      }],
      createdAt: new Date(0).toISOString(),
      updatedAt: new Date(0).toISOString(),
    }), 'utf8');
    writeFileSync(join(registryDir, 'cases.json'), JSON.stringify({
      cases: { R099: manifestPath },
      lastCaseNumber: 99,
      updatedAt: new Date(0).toISOString(),
    }), 'utf8');

    const manifest = createArtifactRegistry(root, root).getCase('R099');
    assert.match(manifest?.questionDigest ?? '', /^sha256:[a-f0-9]{64}$/);
    assert.match(manifest?.artifacts[0]?.artifactJsonDigest ?? '', /^sha256:[a-f0-9]{64}$/);
    assert.equal('question' in (manifest ?? {}), false);
    assert.equal('artifactJson' in (manifest?.artifacts[0] ?? {}), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('ArtifactRegistry promotes only bounded metadata from complete historical cases', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-artifact-registry-promote-'));
  try {
    const caseDir = writeCase(root, 'complete');
    const raw = 'RAW_ROLE_BODY_MUST_NOT_BE_PROMOTED';
    writeFileSync(join(caseDir, '01_audit.json'), raw, 'utf8');
    writeFileSync(join(caseDir, '01_audit.md'), raw, 'utf8');
    const registry = createArtifactRegistry(root, root);

    const promoted = await registry.promoteToEvidence('R001');
    assert.ok(promoted);
    const evidenceDir = join(caseDir, 'evidence');
    const evidence = readFileSync(join(evidenceDir, 'manifest.json'), 'utf8');
    assert.doesNotMatch(evidence, new RegExp(raw));
    assert.match(evidence, /bounded summary/);
    assert.equal(existsSync(join(evidenceDir, '01_audit.json')), false);
    assert.equal(existsSync(join(evidenceDir, '01_audit.md')), false);
    assert.equal(registry.getCase('R001')?.status, 'promoted');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('ArtifactRegistry refuses promotion for non-complete cases', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-artifact-registry-draft-'));
  try {
    writeCase(root, 'draft');
    assert.equal(await createArtifactRegistry(root, root).promoteToEvidence('R001'), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
