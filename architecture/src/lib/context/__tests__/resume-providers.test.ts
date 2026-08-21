import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  RESUME_CAPSULE_INTEGRITY_KIND,
  RESUME_DEPENDENCY_KINDS,
  buildContextSnapshot,
} from '../context-lock.js';
import {
  buildResumeProbes,
  captureResumeCapsule,
  hasExplicitDecisionAuthoritySource,
  MAX_RESUME_ACTIVE_DECISIONS,
  MAX_RESUME_EVIDENCE_SOURCES,
  MAX_RESUME_FILE_BYTES,
  type ResumeProviderInput,
} from '../resume-providers.js';
import { verifyResumeCapsule } from '../resume-verifier.js';
import type { CaseManifest } from '../../persistence/artifact-registry.js';

const OBSERVED_AT = '2026-08-15T00:00:00.000Z';

function setup(): {
  root: string;
  repo: string;
  input: ResumeProviderInput;
  decisionRows: Array<Record<string, unknown>>;
} {
  const root = mkdtempSync(join(tmpdir(), 'nous-resume-providers-'));
  const repo = join(root, 'repo');
  mkdirSync(repo);
  execFileSync('git', ['init', '--quiet'], { cwd: repo });
  execFileSync('git', ['config', 'user.email', 'resume@example.invalid'], { cwd: repo });
  execFileSync('git', ['config', 'user.name', 'Resume Test'], { cwd: repo });
  writeFileSync(join(repo, 'a.txt'), 'alpha', 'utf8');
  writeFileSync(join(repo, 'b.txt'), 'beta', 'utf8');
  execFileSync('git', ['add', '--', 'a.txt', 'b.txt'], { cwd: repo });
  execFileSync('git', ['commit', '--quiet', '-m', 'fixture'], { cwd: repo });

  const evidenceDir = join(root, 'projects', 'nous', 'runtime', 'evidence', 'composer', '.registry', 'R001', 'evidence');
  mkdirSync(evidenceDir, { recursive: true });
  writeFileSync(join(evidenceDir, 'manifest.json'), '{"caseId":"R001","result":"PASS"}', 'utf8');
  writeFileSync(join(evidenceDir, '01_review.json'), '{"verdict":"PASS"}', 'utf8');
  const manifest: CaseManifest = {
    caseId: 'R001',
    questionDigest: 'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    projectSlug: 'nous',
    status: 'promoted',
    currentRole: null,
    artifacts: [],
    createdAt: OBSERVED_AT,
    updatedAt: OBSERVED_AT,
    promotedAt: OBSERVED_AT,
    evidencePath: evidenceDir,
  };

  const graphDir = join(root, 'projects', 'nous', 'runtime', 'graphify');
  mkdirSync(graphDir, { recursive: true });
  writeFileSync(join(graphDir, 'graph.json'), '{"nodes":[],"links":[]}', 'utf8');

  const decisionRows: Array<Record<string, unknown>> = [{
    project_id: 'project-1',
    decision_id: 'DEC-001',
    event_id: '1',
    idempotency_key: 'decision-ratified:project-1:DEC-001',
    state: 'active',
    supersedes_decision_id: null,
    superseded_by_decision_id: null,
    rationale: 'ratified authority',
  }];
  const decisionClient = {
    async query(_sql: string, params?: unknown[]) {
      assert.deepEqual(params, ['project-1']);
      return { rows: decisionRows.map((row) => ({ ...row })) };
    },
  };

  return {
    root,
    repo,
    decisionRows,
    input: {
      observedAt: OBSERVED_AT,
      plan: { planId: 'plan-1', planVersion: 'v1' },
      decisionAuthority: { projectId: 'project-1', client: decisionClient },
      repo: { cwd: repo, files: ['b.txt', 'a.txt'] },
      worktreeIdentity: 'host-worktree-1',
      evidence: [{
        input: { caseId: 'R001', projectSlug: 'nous' },
        deps: {
          nousRoot: root,
          artifactRegistry: { getCase: (caseId: string) => caseId === 'R001' ? manifest : null },
          now: new Date(OBSERVED_AT),
        },
      }],
      graphify: { nousRoot: root, projectSlug: 'nous' },
    },
  };
}

function snapshot(resume: Awaited<ReturnType<typeof captureResumeCapsule>>) {
  return buildContextSnapshot({
    caseId: 'case-provider',
    projectSlug: 'nous',
    intentDigest: 'abcd1234abcd1234',
    context: 'bounded context',
    contextTruncated: false,
    resume,
  });
}

test('live resume providers capture every ratified dependency and verify cleanly', async () => {
  const fixture = setup();
  try {
    const capsule = await captureResumeCapsule(fixture.input);
    assert.deepEqual(capsule.coverage, [...RESUME_DEPENDENCY_KINDS]);
    assert.equal(capsule.dependencies.length, RESUME_DEPENDENCY_KINDS.length);
    assert.equal(capsule.dependencies.some((item) => item.kind === RESUME_CAPSULE_INTEGRITY_KIND as never), false);
    assert.deepEqual(capsule.dependencies.filter((item) => item.kind === 'files').map((item) => item.ref), ['a.txt', 'b.txt']);

    const verdict = await verifyResumeCapsule(snapshot(capsule), buildResumeProbes(fixture.input));
    assert.equal(verdict.status, 'valid');
    assert.equal(verdict.cleanPass, true);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('file, evidence, and decision changes become stale while graph-only drift stays degraded', async () => {
  const fixture = setup();
  try {
    const capsule = await captureResumeCapsule(fixture.input);
    const snap = snapshot(capsule);

    writeFileSync(join(fixture.repo, 'a.txt'), Buffer.from([0xff, 0x00, 0x61]));
    const fileVerdict = await verifyResumeCapsule(snap, buildResumeProbes(fixture.input));
    assert.equal(fileVerdict.status, 'stale');
    assert.deepEqual(fileVerdict.affected.map((item) => `${item.kind}:${item.ref}`), ['files:a.txt']);

    writeFileSync(join(fixture.repo, 'a.txt'), 'alpha', 'utf8');
    writeFileSync(
      join(fixture.root, 'projects', 'nous', 'runtime', 'evidence', 'composer', '.registry', 'R001', 'evidence', '01_review.json'),
      '{"verdict":"FAIL"}',
      'utf8',
    );
    const evidenceVerdict = await verifyResumeCapsule(snap, buildResumeProbes(fixture.input));
    assert.equal(evidenceVerdict.status, 'stale');
    assert.deepEqual(evidenceVerdict.affected.map((item) => item.kind), ['evidence']);

    writeFileSync(
      join(fixture.root, 'projects', 'nous', 'runtime', 'evidence', 'composer', '.registry', 'R001', 'evidence', '01_review.json'),
      '{"verdict":"PASS"}',
      'utf8',
    );
    fixture.decisionRows[0].rationale = 'changed authority';
    const decisionVerdict = await verifyResumeCapsule(snap, buildResumeProbes(fixture.input));
    assert.equal(decisionVerdict.status, 'stale');
    assert.deepEqual(decisionVerdict.affected.map((item) => item.kind), ['decision_authority']);

    fixture.decisionRows[0].rationale = 'ratified authority';
    writeFileSync(join(fixture.root, 'projects', 'nous', 'runtime', 'graphify', 'graph.json'), '{"nodes":[{}],"links":[]}', 'utf8');
    const graphVerdict = await verifyResumeCapsule(snap, buildResumeProbes(fixture.input));
    assert.equal(graphVerdict.status, 'degraded');
    assert.deepEqual(graphVerdict.affected.map((item) => item.kind), ['graphify']);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('evidence bundle rejects a symlinked artifact that escapes projects', async () => {
  const fixture = setup();
  try {
    const outside = join(fixture.root, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'marker.txt'), 'benign outside marker', 'utf8');
    const evidenceDir = join(fixture.root, 'projects', 'nous', 'runtime', 'evidence', 'composer', '.registry', 'R001', 'evidence');
    symlinkSync(outside, join(evidenceDir, 'linked-outside'), 'junction');
    const capsule = await captureResumeCapsule(fixture.input);
    assert.equal(capsule.coverage.includes('evidence'), false);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('missing trusted plan/worktree input is omitted rather than inferred from git', async () => {
  const fixture = setup();
  try {
    const input = { ...fixture.input, plan: undefined, worktreeIdentity: undefined };
    const capsule = await captureResumeCapsule(input);
    assert.equal(capsule.coverage.includes('plan_version'), false);
    assert.equal(capsule.coverage.includes('worktree'), false);
    assert.equal(capsule.dependencies.some((item) => item.kind === 'plan_version' || item.kind === 'worktree'), false);

    const verdict = await verifyResumeCapsule(snapshot(capsule), buildResumeProbes(input));
    assert.equal(verdict.status, 'degraded');
    assert.deepEqual(verdict.affected.map((item) => item.kind), ['plan_version', 'git_head', 'worktree']);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('unresolved or oversized explicit files omit the entire files claim', async () => {
  const fixture = setup();
  try {
    writeFileSync(join(fixture.repo, 'large.txt'), 'x'.repeat(MAX_RESUME_FILE_BYTES + 1), 'utf8');
    for (const files of [['missing.txt'], ['../outside.txt'], ['large.txt']]) {
      const capsule = await captureResumeCapsule({
        ...fixture.input,
        repo: { cwd: fixture.repo, files },
      });
      assert.equal(capsule.coverage.includes('files'), false);
      assert.equal(capsule.dependencies.some((item) => item.kind === 'files'), false);
    }
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('file fingerprints hash exact bytes rather than lossy UTF-8 decoding', async () => {
  const fixture = setup();
  try {
    writeFileSync(join(fixture.repo, 'binary.dat'), Buffer.from([0xff]));
    const input = { ...fixture.input, repo: { cwd: fixture.repo, files: ['binary.dat'] } };
    const capsule = await captureResumeCapsule(input);
    const snap = snapshot(capsule);

    writeFileSync(join(fixture.repo, 'binary.dat'), Buffer.from([0xfe]));
    const verdict = await verifyResumeCapsule(snap, buildResumeProbes(input));
    assert.equal(verdict.status, 'stale');
    assert.deepEqual(verdict.affected.map((item) => item.kind), ['files']);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('cross-project evidence is omitted rather than accepted from a scope hint', async () => {
  const fixture = setup();
  try {
    const capsule = await captureResumeCapsule({
      ...fixture.input,
      evidence: fixture.input.evidence?.map((item) => ({
        ...item,
        input: { ...item.input, projectSlug: 'other-project' },
      })),
    });
    assert.equal(capsule.coverage.includes('evidence'), false);
    assert.equal(capsule.dependencies.some((item) => item.kind === 'evidence'), false);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('an evidence bundle that grows past its bounds is stale rather than unresolved', async () => {
  const fixture = setup();
  try {
    const capsule = await captureResumeCapsule(fixture.input);
    const snap = snapshot(capsule);
    const evidenceDir = join(
      fixture.root,
      'projects',
      'nous',
      'runtime',
      'evidence',
      'composer',
      '.registry',
      'R001',
      'evidence',
    );
    writeFileSync(join(evidenceDir, 'oversized.bin'), 'x'.repeat(MAX_RESUME_FILE_BYTES + 1), 'utf8');

    const verdict = await verifyResumeCapsule(snap, buildResumeProbes(fixture.input));
    assert.equal(verdict.status, 'stale');
    assert.deepEqual(
      verdict.affected.map((item) => `${item.kind}:${item.status}`),
      ['evidence:mismatch'],
    );
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('an unresolved evidence source cannot mask another source bounds mismatch', async () => {
  const fixture = setup();
  try {
    const manifests = new Map<string, CaseManifest>();
    for (const caseId of ['CASE-A', 'CASE-B']) {
      const evidencePath = join(
        fixture.root,
        'projects',
        'nous',
        'runtime',
        'evidence',
        caseId,
      );
      mkdirSync(evidencePath, { recursive: true });
      writeFileSync(join(evidencePath, 'result.json'), '{"result":"PASS"}', 'utf8');
      manifests.set(caseId, {
        caseId,
        questionDigest: 'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        projectSlug: 'nous',
        status: 'promoted',
        currentRole: null,
        artifacts: [],
        createdAt: OBSERVED_AT,
        updatedAt: OBSERVED_AT,
        promotedAt: OBSERVED_AT,
        evidencePath,
      });
    }
    const input: ResumeProviderInput = {
      ...fixture.input,
      evidence: [...manifests.keys()].map((caseId) => ({
        input: { caseId, projectSlug: 'nous' },
        deps: {
          nousRoot: fixture.root,
          artifactRegistry: { getCase: (id: string) => manifests.get(id) ?? null },
          now: new Date(OBSERVED_AT),
        },
      })),
    };
    const capsule = await captureResumeCapsule(input);
    const snap = snapshot(capsule);
    writeFileSync(
      join(manifests.get('CASE-A')!.evidencePath!, 'oversized.bin'),
      'x'.repeat(MAX_RESUME_FILE_BYTES + 1),
      'utf8',
    );
    rmSync(manifests.get('CASE-B')!.evidencePath!, { recursive: true });

    const verdict = await verifyResumeCapsule(snap, buildResumeProbes(input));
    assert.equal(verdict.status, 'stale');
    assert.deepEqual(
      verdict.affected.map((item) => `${item.ref}:${item.status}`).sort(),
      ['case:CASE-A:mismatch', 'case:CASE-B:unverified'],
    );
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('path-only evidence remains verifiable when inspection resolves a case ref', async () => {
  const fixture = setup();
  try {
    const caseId = 'PATH-ONLY';
    const evidenceDir = join(
      fixture.root,
      'projects',
      'nous',
      'runtime',
      'evidence',
      'composer',
      '.registry',
      caseId,
      'evidence',
    );
    mkdirSync(evidenceDir, { recursive: true });
    const manifestPath = join(evidenceDir, 'manifest.json');
    writeFileSync(manifestPath, JSON.stringify({ caseId, result: 'PASS' }), 'utf8');
    const manifest: CaseManifest = {
      caseId,
      questionDigest: 'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      projectSlug: 'nous',
      status: 'promoted',
      currentRole: null,
      artifacts: [],
      createdAt: OBSERVED_AT,
      updatedAt: OBSERVED_AT,
      promotedAt: OBSERVED_AT,
      evidencePath: evidenceDir,
    };
    const input: ResumeProviderInput = {
      ...fixture.input,
      evidence: [{
        input: { path: manifestPath, projectSlug: 'nous' },
        deps: {
          nousRoot: fixture.root,
          artifactRegistry: { getCase: (id: string) => id === caseId ? manifest : null },
          now: new Date(OBSERVED_AT),
        },
      }],
    };
    const capsule = await captureResumeCapsule(input);
    assert.deepEqual(
      capsule.dependencies.filter((item) => item.kind === 'evidence').map((item) => item.ref),
      [`case:${caseId}`],
    );

    const verdict = await verifyResumeCapsule(snapshot(capsule), buildResumeProbes(input));
    assert.equal(verdict.status, 'valid');
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('artifact evidence uses one project-scoped authoritative lookup and detects digest drift', async () => {
  const fixture = setup();
  try {
    const path = join(fixture.root, 'projects', 'nous', 'runtime', 'evidence', 'artifact.json');
    // artifactId rows carry a canonical contained pointer, never a raw filesystem path.
    const pointer = `nous://project/nous/runtime/${encodeURIComponent('evidence/artifact.json')}`;
    const write = (contents: string) => {
      writeFileSync(path, contents, 'utf8');
      digest = createHash('sha256').update(contents).digest('hex');
      sizeBytes = Buffer.byteLength(contents);
    };
    let digest = '';
    let sizeBytes = 0;
    write('{"result":"PASS"}');

    let calls = 0;
    const lookupArtifact = async () => {
      calls += 1;
      return {
        id: 'artifact-1',
        projectSlug: 'nous',
        path: pointer,
        digest,
        sizeBytes,
        lifecycleState: 'promoted',
        promotedAt: OBSERVED_AT,
        createdAt: OBSERVED_AT,
        updatedAt: OBSERVED_AT,
      };
    };
    const input: ResumeProviderInput = {
      ...fixture.input,
      evidence: [{
        input: { artifactId: 'artifact-1', projectSlug: 'nous' },
        deps: {
          nousRoot: fixture.root,
          artifactRegistry: { getCase: () => null },
          lookupArtifact,
          now: new Date(OBSERVED_AT),
        },
      }],
    };

    // Exactly one authoritative lookup per pass: the row is read once and reused for
    // project scope, containment, and the durable digest — no second racing read.
    const capsule = await captureResumeCapsule(input);
    assert.equal(calls, 1);
    assert.equal(capsule.coverage.includes('evidence'), true);
    assert.deepEqual(
      capsule.dependencies.filter((item) => item.kind === 'evidence').map((item) => item.ref),
      ['artifact:artifact-1'],
    );
    const snap = snapshot(capsule);

    // Re-promoted bytes: registry and disk agree, so the artifact still authenticates
    // and the recomputed content digest proves drift instead of hiding it.
    write('{"result":"FAIL"}');
    const contentVerdict = await verifyResumeCapsule(snap, buildResumeProbes(input));
    assert.equal(calls, 2);
    assert.equal(contentVerdict.status, 'stale');
    assert.deepEqual(contentVerdict.affected.map((item) => item.kind), ['evidence']);

    // Registry digest disagrees with the bytes on disk: the artifact cannot be
    // authenticated at all, so it fails closed as unresolved rather than asserting live state.
    write('{"result":"PASS"}');
    digest = 'b'.repeat(64);
    const registryVerdict = await verifyResumeCapsule(snap, buildResumeProbes(input));
    assert.equal(calls, 3);
    assert.equal(registryVerdict.cleanPass, false);
    assert.deepEqual(
      registryVerdict.affected.filter((item) => item.kind === 'evidence').map((item) => item.status),
      ['unverified'],
    );

    // Restoring the capture-time state re-authenticates and matches again.
    write('{"result":"PASS"}');
    const restoredVerdict = await verifyResumeCapsule(snap, buildResumeProbes(input));
    assert.equal(calls, 4);
    assert.equal(restoredVerdict.status, 'valid');
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('a verify pass resolves each evidence source once, not once per dependency', async () => {
  const fixture = setup();
  try {
    const slugs = ['alpha', 'beta', 'gamma'];
    const state = new Map(slugs.map((slug) => {
      const contents = `{"result":"PASS","id":"${slug}"}`;
      const abs = join(fixture.root, 'projects', 'nous', 'runtime', 'evidence', `${slug}.json`);
      writeFileSync(abs, contents, 'utf8');
      return [slug, { contents, abs }];
    }));
    const calls = new Map(slugs.map((slug) => [slug, 0]));
    const row = (slug: string) => {
      calls.set(slug, calls.get(slug)! + 1);
      const contents = state.get(slug)!.contents;
      return {
        id: `artifact-${slug}`,
        projectSlug: 'nous',
        path: `nous://project/nous/runtime/${encodeURIComponent(`evidence/${slug}.json`)}`,
        digest: createHash('sha256').update(contents).digest('hex'),
        sizeBytes: Buffer.byteLength(contents),
        lifecycleState: 'promoted',
        promotedAt: OBSERVED_AT,
        createdAt: OBSERVED_AT,
        updatedAt: OBSERVED_AT,
      };
    };
    const input: ResumeProviderInput = {
      ...fixture.input,
      evidence: slugs.map((slug) => ({
        input: { artifactId: `artifact-${slug}`, projectSlug: 'nous' },
        deps: {
          nousRoot: fixture.root,
          artifactRegistry: { getCase: () => null },
          lookupArtifact: async () => row(slug),
          now: new Date(OBSERVED_AT),
        },
      })),
    };

    const capsule = await captureResumeCapsule(input);
    // Capture: exactly one authoritative lookup per source, never N per source.
    assert.deepEqual([...calls.values()], [1, 1, 1]);
    assert.equal(capsule.dependencies.filter((item) => item.kind === 'evidence').length, slugs.length);
    const snap = snapshot(capsule);

    // Verify with every dependency matching: N sources probed by N dependencies must
    // still cost N lookups per pass, not N².
    const cleanVerdict = await verifyResumeCapsule(snap, buildResumeProbes(input));
    assert.equal(cleanVerdict.status, 'valid');
    assert.deepEqual([...calls.values()], [2, 2, 2]);

    // A live row re-read between passes still detects drift on exactly one source.
    state.get('beta')!.contents = '{"result":"FAIL","id":"beta"}';
    writeFileSync(state.get('beta')!.abs, state.get('beta')!.contents, 'utf8');
    const staleVerdict = await verifyResumeCapsule(snap, buildResumeProbes(input));
    assert.equal(staleVerdict.status, 'stale');
    assert.deepEqual(
      staleVerdict.affected.map((item) => `${item.ref}:${item.status}`),
      ['artifact:artifact-beta:mismatch'],
    );
    assert.deepEqual([...calls.values()], [3, 3, 3]);

    // Restoring capture-time bytes re-authenticates; authority is never cached across passes.
    state.get('beta')!.contents = '{"result":"PASS","id":"beta"}';
    writeFileSync(state.get('beta')!.abs, state.get('beta')!.contents, 'utf8');
    const restoredVerdict = await verifyResumeCapsule(snap, buildResumeProbes(input));
    assert.equal(restoredVerdict.status, 'valid');
    assert.deepEqual([...calls.values()], [4, 4, 4]);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('canonical artifact evidence without bytes is omitted despite a registry digest', async () => {
  const fixture = setup();
  try {
    // Canonical, contained pointer — the row is well-formed and promoted, but the
    // bytes it names were never written. Absent bytes are never fabricated.
    const pointer = `nous://project/nous/runtime/${encodeURIComponent('evidence/missing.json')}`;
    const capsule = await captureResumeCapsule({
      ...fixture.input,
      evidence: [{
        input: { artifactId: 'artifact-missing', projectSlug: 'nous' },
        deps: {
          nousRoot: fixture.root,
          artifactRegistry: { getCase: () => null },
          lookupArtifact: async () => ({
            id: 'artifact-missing',
            projectSlug: 'nous',
            path: pointer,
            digest: 'a'.repeat(64),
            sizeBytes: 17,
            lifecycleState: 'promoted',
            promotedAt: OBSERVED_AT,
            createdAt: OBSERVED_AT,
            updatedAt: OBSERVED_AT,
          }),
          now: new Date(OBSERVED_AT),
        },
      }],
    });
    assert.equal(capsule.coverage.includes('evidence'), false);
    assert.equal(capsule.dependencies.some((item) => item.kind === 'evidence'), false);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('canonical artifact pointer cannot cross project scope through an ancestor junction', async () => {
  const fixture = setup();
  try {
    // The pointer is canonical and lexically contained in `nous`, but an ancestor
    // reparse point redirects it into another project's runtime.
    const otherRuntime = join(fixture.root, 'projects', 'other-project', 'runtime');
    mkdirSync(join(otherRuntime, 'evidence'), { recursive: true });
    const contents = '{"result":"PASS"}';
    writeFileSync(join(otherRuntime, 'evidence', 'artifact.json'), contents, 'utf8');
    const nousProject = join(fixture.root, 'projects', 'nous');
    rmSync(join(nousProject, 'runtime'), { recursive: true, force: true });
    symlinkSync(otherRuntime, join(nousProject, 'runtime'), 'junction');
    const pointer = `nous://project/nous/runtime/${encodeURIComponent('evidence/artifact.json')}`;

    const capsule = await captureResumeCapsule({
      ...fixture.input,
      graphify: undefined,
      evidence: [{
        input: { artifactId: 'artifact-cross-project', projectSlug: 'nous' },
        deps: {
          nousRoot: fixture.root,
          artifactRegistry: { getCase: () => null },
          lookupArtifact: async () => ({
            id: 'artifact-cross-project',
            projectSlug: 'nous',
            path: pointer,
            digest: createHash('sha256').update(contents).digest('hex'),
            sizeBytes: Buffer.byteLength(contents),
            lifecycleState: 'promoted',
            promotedAt: OBSERVED_AT,
            createdAt: OBSERVED_AT,
            updatedAt: OBSERVED_AT,
          }),
          now: new Date(OBSERVED_AT),
        },
      }],
    });

    assert.equal(capsule.coverage.includes('evidence'), false);
    assert.equal(capsule.dependencies.some((item) => item.kind === 'evidence'), false);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('canonical evidence path cannot cross project scope through an ancestor junction', async () => {
  const fixture = setup();
  try {
    const otherRuntime = join(fixture.root, 'projects', 'other-project', 'runtime');
    const otherEvidence = join(otherRuntime, 'evidence', 'cross-project');
    mkdirSync(otherEvidence, { recursive: true });
    writeFileSync(join(otherEvidence, 'result.json'), '{"result":"PASS"}', 'utf8');
    const nousProject = join(fixture.root, 'projects', 'nous');
    rmSync(join(nousProject, 'runtime'), { recursive: true, force: true });
    symlinkSync(otherRuntime, join(nousProject, 'runtime'), 'junction');
    const manifest: CaseManifest = {
      caseId: 'CASE-JUNCTION',
      questionDigest: 'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      projectSlug: 'nous',
      status: 'promoted',
      currentRole: null,
      artifacts: [],
      createdAt: OBSERVED_AT,
      updatedAt: OBSERVED_AT,
      promotedAt: OBSERVED_AT,
      evidencePath: join(nousProject, 'runtime', 'evidence', 'cross-project'),
    };

    const capsule = await captureResumeCapsule({
      ...fixture.input,
      graphify: undefined,
      evidence: [{
        input: { caseId: manifest.caseId, projectSlug: 'nous' },
        deps: {
          nousRoot: fixture.root,
          artifactRegistry: { getCase: (id: string) => id === manifest.caseId ? manifest : null },
          now: new Date(OBSERVED_AT),
        },
      }],
    });

    assert.equal(capsule.coverage.includes('evidence'), false);
    assert.equal(capsule.dependencies.some((item) => item.kind === 'evidence'), false);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('HEAD fingerprint is cross-bound to the canonical repo and host worktree identity', async () => {
  const first = setup();
  const second = setup();
  try {
    const capsule = await captureResumeCapsule(first.input);
    const snap = snapshot(capsule);
    const git = capsule.dependencies.find((item) => item.kind === 'git_head');
    assert.ok(git?.ref.includes('host-worktree-1'));
    assert.notEqual(git?.ref, 'HEAD');

    const verdict = await verifyResumeCapsule(snap, buildResumeProbes({
      ...first.input,
      repo: second.input.repo,
    }));
    assert.notEqual(verdict.status, 'valid');
  } finally {
    rmSync(first.root, { recursive: true, force: true });
    rmSync(second.root, { recursive: true, force: true });
  }
});

test('a mismatching file remains stale when another pinned file is missing', async () => {
  const fixture = setup();
  try {
    const capsule = await captureResumeCapsule(fixture.input);
    const snap = snapshot(capsule);
    writeFileSync(join(fixture.repo, 'b.txt'), 'changed', 'utf8');
    rmSync(join(fixture.repo, 'a.txt'));

    const verdict = await verifyResumeCapsule(snap, buildResumeProbes(fixture.input));
    assert.equal(verdict.status, 'stale');
    assert.deepEqual(
      verdict.affected.map((item) => `${item.ref}:${item.status}`).sort(),
      ['a.txt:unverified', 'b.txt:mismatch'],
    );
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('a pinned file that grows past the read bound is stale rather than unresolved', async () => {
  const fixture = setup();
  try {
    const capsule = await captureResumeCapsule(fixture.input);
    const snap = snapshot(capsule);
    writeFileSync(join(fixture.repo, 'a.txt'), 'x'.repeat(MAX_RESUME_FILE_BYTES + 1), 'utf8');

    const verdict = await verifyResumeCapsule(snap, buildResumeProbes(fixture.input));
    assert.equal(verdict.status, 'stale');
    assert.deepEqual(
      verdict.affected.map((item) => `${item.ref}:${item.status}`),
      ['a.txt:mismatch'],
    );
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('a bounds sentinel cannot collide with captured file content', async () => {
  const fixture = setup();
  try {
    const sentinelPreimage = JSON.stringify(['bound_exceeded', MAX_RESUME_FILE_BYTES + 1]);
    writeFileSync(join(fixture.repo, 'a.txt'), sentinelPreimage, 'utf8');
    const capsule = await captureResumeCapsule(fixture.input);
    const snap = snapshot(capsule);
    writeFileSync(join(fixture.repo, 'a.txt'), 'x'.repeat(MAX_RESUME_FILE_BYTES + 1), 'utf8');

    const verdict = await verifyResumeCapsule(snap, buildResumeProbes(fixture.input));
    assert.equal(verdict.status, 'stale');
    assert.deepEqual(
      verdict.affected.map((item) => `${item.ref}:${item.status}`),
      ['a.txt:mismatch'],
    );
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('decision authority requires an explicitly supplied client or database URL', async () => {
  assert.equal(hasExplicitDecisionAuthoritySource({ projectId: 'project-1' }), false);
  assert.equal(hasExplicitDecisionAuthoritySource({ projectId: 'project-1', databaseUrl: '' }), false);
  assert.equal(hasExplicitDecisionAuthoritySource({ projectId: 'project-1', databaseUrl: 'postgres://explicit' }), true);
  assert.equal(hasExplicitDecisionAuthoritySource({ projectId: 'project-1', client: { query: async () => ({ rows: [] }) } }), true);
});

test('malformed runtime provider fields are omitted without throwing', async () => {
  const fixture = setup();
  try {
    const malformed = [
      { ...fixture.input, plan: { planId: 7, planVersion: 'v1' } },
      { ...fixture.input, plan: { planId: 'plan-1', planVersion: null } },
      { ...fixture.input, decisionAuthority: { projectId: 7, client: fixture.input.decisionAuthority!.client } },
      { ...fixture.input, repo: { cwd: fixture.repo, files: [123] } },
      { ...fixture.input, worktreeIdentity: 42 },
      { ...fixture.input, observedAt: 'not-a-date' },
    ] as unknown as ResumeProviderInput[];
    for (const input of malformed) {
      const capsule = await captureResumeCapsule(input);
      await assert.doesNotReject(() => captureResumeCapsule(input));
      if (input.observedAt === 'not-a-date') {
        assert.deepEqual(capsule.coverage, [RESUME_CAPSULE_INTEGRITY_KIND]);
        assert.deepEqual(capsule.dependencies, []);
      }
    }
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('stale evidence and missing graph are omitted instead of fabricated', async () => {
  const fixture = setup();
  try {
    const staleInput: ResumeProviderInput = {
      ...fixture.input,
      evidence: fixture.input.evidence?.map((item) => ({
        ...item,
        deps: { ...item.deps, now: new Date('2026-09-01T00:00:00.000Z') },
      })),
      graphify: { nousRoot: fixture.root, projectSlug: 'missing-project' },
    };
    const capsule = await captureResumeCapsule(staleInput);
    assert.equal(capsule.coverage.includes('evidence'), false);
    assert.equal(capsule.coverage.includes('graphify'), false);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('unbounded or duplicate evidence and decision sets fail closed without partial coverage', async () => {
  const fixture = setup();
  try {
    const evidence = Array.from({ length: MAX_RESUME_EVIDENCE_SOURCES + 1 }, () => fixture.input.evidence![0]);
    const evidenceCapsule = await captureResumeCapsule({ ...fixture.input, evidence });
    assert.equal(evidenceCapsule.coverage.includes('evidence'), false);

    const duplicateCapsule = await captureResumeCapsule({
      ...fixture.input,
      evidence: [fixture.input.evidence![0], fixture.input.evidence![0]],
    });
    assert.equal(duplicateCapsule.coverage.includes('evidence'), false);
    assert.equal(duplicateCapsule.dependencies.some((item) => item.kind === 'evidence'), false);

    fixture.decisionRows.push(...Array.from({ length: MAX_RESUME_ACTIVE_DECISIONS }, (_, index) => ({
      ...fixture.decisionRows[0],
      decision_id: `DEC-${String(index + 2).padStart(3, '0')}`,
      event_id: String(index + 2),
      idempotency_key: `decision-ratified:project-1:DEC-${String(index + 2).padStart(3, '0')}`,
    })));
    const decisionCapsule = await captureResumeCapsule(fixture.input);
    assert.equal(decisionCapsule.coverage.includes('decision_authority'), false);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});
