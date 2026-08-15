import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  computeResumeCapsuleDigest,
  computeResumeDigest,
  loadContextSnapshot,
  writeContextSnapshot,
  RESUME_CAPSULE_INTEGRITY_KIND,
  RESUME_CAPSULE_VERSION,
  RESUME_DEPENDENCY_KINDS,
  RESUME_OBSERVABLE_KINDS,
  type ContextSnapshotV1,
  type ResumeCapsuleV1,
  type ResumeDependencyKind,
  type ResumeObservableKind,
} from '../context/context-lock.js';
import { verifyResumeCapsule, type ResumeProbes } from '../context/resume-verifier.js';

const CONTEXT = '## Case Packet\nresume verification\n## Evidence\nbody-v1';
const OBSERVED_AT = '2026-08-15T00:00:00.000Z';
/** All ratified coverage kinds, including the capsule-integrity marker. */
const ALL_KINDS = [...RESUME_DEPENDENCY_KINDS];
/** Only these carry fingerprints and take probes; capsule_digest never does. */
const PROBED_KINDS = [...RESUME_OBSERVABLE_KINDS];

const ROOT = mkdtempSync(join(tmpdir(), 'hermes-resume-'));
after(() => rmSync(ROOT, { recursive: true, force: true }));

/** Digest every probe agrees with, unless a test deliberately drifts one. */
const digestFor = (kind: string): string => computeResumeDigest(`${kind}-1`);

function fullCapsule(overrides: Partial<ResumeCapsuleV1> = {}): ResumeCapsuleV1 {
  return {
    capsuleVersion: RESUME_CAPSULE_VERSION,
    coverage: [...ALL_KINDS],
    dependencies: PROBED_KINDS.map((kind) => ({ kind, ref: `${kind}-ref`, digest: digestFor(kind), observedAt: OBSERVED_AT })),
    ...overrides,
  };
}

let caseCounter = 0;
function writeSnap(resume: ResumeCapsuleV1 | undefined, context = CONTEXT): ContextSnapshotV1 {
  caseCounter += 1;
  return writeContextSnapshot(ROOT, 'hermes', {
    caseId: `case-resume-${caseCounter}`,
    projectSlug: 'hermes',
    intentDigest: 'abcd1234abcd1234',
    context,
    contextTruncated: false,
    resume,
  }).snapshot;
}

/** Probe map that records calls, so "no probe ran" is provable rather than assumed. */
function probesFor(observed: Partial<Record<string, string | null>>): { probes: ResumeProbes; calls: string[] } {
  const calls: string[] = [];
  const probes: ResumeProbes = {};
  for (const [kind, digest] of Object.entries(observed)) {
    probes[kind as ResumeObservableKind] = () => {
      calls.push(kind);
      return digest ?? null;
    };
  }
  return { probes, calls };
}

const matchingDigests = (): Record<string, string> =>
  Object.fromEntries(PROBED_KINDS.map((kind) => [kind, digestFor(kind)]));

const allMatching = (): { probes: ResumeProbes; calls: string[] } => probesFor(matchingDigests());

// ---------------------------------------------------------------- happy path

test('resume-verifier: all eight ratified kinds covered and matching is valid', async () => {
  const { probes, calls } = allMatching();
  const result = await verifyResumeCapsule(writeSnap(fullCapsule()), probes);
  assert.equal(result.status, 'valid');
  assert.equal(result.cleanPass, true);
  assert.deepEqual(result.affected, []);
  // capsule_digest is covered but never probed — it is satisfied by recomputation.
  assert.equal(calls.length, PROBED_KINDS.length);
  assert.equal(calls.includes(RESUME_CAPSULE_INTEGRITY_KIND), false);
});

test('resume-verifier: capsule_digest is a coverage marker, never a probe or fingerprint', async () => {
  // A capsule that tries to fingerprint itself is rejected outright: no recursive hash.
  const selfReferential = fullCapsule({
    dependencies: [
      ...fullCapsule().dependencies,
      { kind: RESUME_CAPSULE_INTEGRITY_KIND as unknown as ResumeObservableKind, ref: 'self', digest: digestFor('self'), observedAt: OBSERVED_AT },
    ],
  });
  const { probes, calls } = allMatching();
  const result = await verifyResumeCapsule(writeSnap(selfReferential), probes);
  assert.equal(result.status, 'missing');
  assert.match(result.reason, /coverage marker, not a fingerprint/i);
  assert.deepEqual(calls, []);

  // Omitting capsule_digest from coverage leaves integrity unclaimed -> degraded.
  const uncovered = fullCapsule({ coverage: [...PROBED_KINDS] });
  const partial = await verifyResumeCapsule(writeSnap(uncovered), allMatching().probes);
  assert.equal(partial.status, 'degraded');
  assert.deepEqual(partial.affected.map((item) => item.kind), [RESUME_CAPSULE_INTEGRITY_KIND]);
});

test('resume-verifier: probes run in ratified authority order', async () => {
  const shuffled = fullCapsule({
    dependencies: [...PROBED_KINDS].reverse().map((kind) => ({ kind, ref: `${kind}-ref`, digest: digestFor(kind), observedAt: OBSERVED_AT })),
  });
  const { probes, calls } = allMatching();
  const result = await verifyResumeCapsule(writeSnap(shuffled), probes);
  assert.equal(result.status, 'valid');
  assert.deepEqual(calls, ['plan_version', 'decision_authority', 'git_head', 'worktree', 'files', 'evidence', 'graphify']);
});

test('resume-verifier: valid hex digests compare case-insensitively', async () => {
  const { probes } = probesFor(Object.fromEntries(PROBED_KINDS.map((kind) => [kind, digestFor(kind).toUpperCase()])));
  const result = await verifyResumeCapsule(writeSnap(fullCapsule()), probes);
  assert.equal(result.status, 'valid');
});

// ------------------------------------------------- capsule byte authentication

test('resume-verifier: dependency swapped to a different valid sha256 fails capsule digest after probes', async () => {
  const snapshot = writeSnap(fullCapsule());
  const storedDigest = snapshot.resumeDigest;
  assert.ok(storedDigest, 'writer must persist a capsule digest');

  // Forge a dependency to a DIFFERENT valid 64-hex value and have its probe agree,
  // while the stored resumeDigest stays untouched.
  const forged = computeResumeDigest('git_head-FORGED');
  assert.notEqual(forged, digestFor('git_head'));
  snapshot.resume!.dependencies.find((d) => d.kind === 'git_head')!.digest = forged;
  assert.equal(snapshot.resumeDigest, storedDigest);

  const { probes, calls } = probesFor({ ...matchingDigests(), git_head: forged });
  const result = await verifyResumeCapsule(snapshot, probes);

  assert.equal(result.status, 'missing');
  assert.equal(result.cleanPass, false);
  assert.match(result.reason, /capsule digest/i);
  // Ratified order: capsule authentication happens AFTER the live probes.
  assert.equal(calls.length, PROBED_KINDS.length);
});

test('resume-verifier: capsule present without a stored digest is missing', async () => {
  const snapshot = writeSnap(fullCapsule());
  delete snapshot.resumeDigest;
  const result = await verifyResumeCapsule(snapshot, allMatching().probes);
  assert.equal(result.status, 'missing');
  assert.equal(result.cleanPass, false);
  assert.match(result.reason, /capsule digest/i);
});

test('resume-verifier: capsule digest is canonical across key and element order', () => {
  const capsule = fullCapsule();
  const reordered: ResumeCapsuleV1 = {
    dependencies: [...capsule.dependencies].reverse(),
    coverage: [...capsule.coverage].reverse(),
    capsuleVersion: capsule.capsuleVersion,
  };
  assert.equal(computeResumeCapsuleDigest(reordered), computeResumeCapsuleDigest(capsule));
  assert.match(computeResumeCapsuleDigest(capsule), /^[0-9a-f]{64}$/);
});

// ------------------------------------------------------- zero-probe fail-closed

test('resume-verifier: unknown capsule version fails without calling probes', async () => {
  const { probes, calls } = allMatching();
  const result = await verifyResumeCapsule(writeSnap(fullCapsule({ capsuleVersion: 2 as 1 })), probes);
  assert.equal(result.status, 'missing');
  assert.match(result.reason, /version/);
  assert.deepEqual(calls, []);
  assert.equal(result.cleanPass, false);
});

test('resume-verifier: tampered snapshot bytes fail before any probe', async () => {
  const snapshot = writeSnap(fullCapsule());
  const { probes, calls } = allMatching();
  const result = await verifyResumeCapsule({ ...snapshot, context: `${snapshot.context}\ninjected` }, probes);
  assert.equal(result.status, 'missing');
  assert.match(result.reason, /digest/);
  assert.deepEqual(calls, []);
});

test('resume-verifier: absent capsule is missing', async () => {
  const { probes } = allMatching();
  assert.equal((await verifyResumeCapsule(writeSnap(undefined), probes)).status, 'missing');
  assert.equal((await verifyResumeCapsule(null, probes)).status, 'missing');
});

// ------------------------------------------------------ semantic fail-closed (#4)

const SEMANTIC_CASES: Array<[string, ResumeCapsuleV1, RegExp]> = [
  ['duplicate coverage kind', fullCapsule({ coverage: [...ALL_KINDS, 'git_head'] }), /duplicate coverage/i],
  [
    'duplicate (kind,ref) fingerprint',
    fullCapsule({ dependencies: [...fullCapsule().dependencies, { kind: 'git_head', ref: 'git_head-ref', digest: digestFor('other'), observedAt: OBSERVED_AT }] }),
    /duplicate/i,
  ],
  [
    'invalid observedAt',
    fullCapsule({ dependencies: fullCapsule().dependencies.map((d) => (d.kind === 'files' ? { ...d, observedAt: 'not-a-date' } : d)) }),
    /observedAt/i,
  ],
  [
    'empty ref',
    fullCapsule({ dependencies: fullCapsule().dependencies.map((d) => (d.kind === 'files' ? { ...d, ref: '' } : d)) }),
    /ref/i,
  ],
  [
    'unknown dependency kind',
    fullCapsule({ dependencies: [...fullCapsule().dependencies, { kind: 'wormhole' as ResumeObservableKind, ref: 'x', digest: digestFor('x'), observedAt: OBSERVED_AT }] }),
    /kind/i,
  ],
  ['unknown coverage kind', fullCapsule({ coverage: [...ALL_KINDS, 'wormhole' as ResumeDependencyKind] }), /kind/i],
];

for (const [label, capsule, pattern] of SEMANTIC_CASES) {
  test(`resume-verifier: ${label} fails closed without probes`, async () => {
    const { probes, calls } = allMatching();
    const result = await verifyResumeCapsule(writeSnap(capsule), probes);
    assert.equal(result.status, 'missing');
    assert.equal(result.cleanPass, false);
    assert.match(result.reason, pattern);
    assert.deepEqual(calls, []);
  });
}

test('resume-verifier: malformed digest format is reported after live probes', async () => {
  const weak = fullCapsule();
  weak.dependencies.find((d) => d.kind === 'git_head')!.digest = 'deadbeefdeadbeef'; // 16-hex, not sha256
  const { probes, calls } = allMatching();
  const result = await verifyResumeCapsule(writeSnap(weak), probes);
  assert.equal(result.status, 'missing');
  assert.match(result.reason, /sha256/);
  assert.equal(result.cleanPass, false);
  assert.equal(calls.length, PROBED_KINDS.length);
});

// ------------------------------------------------------- coverage completeness (#3)

test('resume-verifier: partial-kind capsule cannot be valid even when everything matches', async () => {
  const threeKinds: ResumeObservableKind[] = ['plan_version', 'git_head', 'graphify'];
  const capsule = fullCapsule({
    coverage: [...threeKinds, RESUME_CAPSULE_INTEGRITY_KIND],
    dependencies: threeKinds.map((kind) => ({ kind, ref: `${kind}-ref`, digest: digestFor(kind), observedAt: OBSERVED_AT })),
  });
  const result = await verifyResumeCapsule(writeSnap(capsule), allMatching().probes);
  assert.equal(result.status, 'degraded');
  assert.equal(result.cleanPass, false);
  const uncovered = result.affected.map((item) => item.kind).sort();
  assert.deepEqual(uncovered, ['decision_authority', 'evidence', 'files', 'worktree']);
});

test('resume-verifier: coverage missing exactly one kind is degraded', async () => {
  const kinds = PROBED_KINDS.filter((kind) => kind !== 'evidence');
  const capsule = fullCapsule({
    coverage: [...kinds, RESUME_CAPSULE_INTEGRITY_KIND],
    dependencies: kinds.map((kind) => ({ kind, ref: `${kind}-ref`, digest: digestFor(kind), observedAt: OBSERVED_AT })),
  });
  const result = await verifyResumeCapsule(writeSnap(capsule), allMatching().probes);
  assert.equal(result.status, 'degraded');
  assert.deepEqual(result.affected.map((item) => item.kind), ['evidence']);
  assert.equal(result.affected[0].status, 'unverified');
});

test('resume-verifier: covered kind with no fingerprint is degraded', async () => {
  const capsule = fullCapsule({ dependencies: fullCapsule().dependencies.filter((d) => d.kind !== 'evidence') });
  const result = await verifyResumeCapsule(writeSnap(capsule), allMatching().probes);
  assert.equal(result.status, 'degraded');
  assert.deepEqual(result.affected.map((item) => item.kind), ['evidence']);
});

test('resume-verifier: covered kind with no probe is degraded', async () => {
  const { probes } = probesFor(Object.fromEntries(PROBED_KINDS.filter((k) => k !== 'evidence').map((k) => [k, digestFor(k)])));
  const result = await verifyResumeCapsule(writeSnap(fullCapsule()), probes);
  assert.equal(result.status, 'degraded');
  assert.deepEqual(result.affected.map((item) => item.kind), ['evidence']);
  assert.equal(result.affected[0].reason, 'no probe supplied');
});

test('resume-verifier: capsule without dependency coverage is degraded', async () => {
  const result = await verifyResumeCapsule(writeSnap(fullCapsule({ coverage: [], dependencies: [] })), allMatching().probes);
  assert.equal(result.status, 'degraded');
  assert.equal(result.cleanPass, false);
});

// -------------------------------------------------------------- drift verdicts

test('resume-verifier: changed HEAD is stale and names the affected dependency', async () => {
  const { probes } = probesFor({ ...matchingDigests(), git_head: computeResumeDigest('head-2') });
  const result = await verifyResumeCapsule(writeSnap(fullCapsule()), probes);
  assert.equal(result.status, 'stale');
  assert.deepEqual(result.affected.map((item) => item.kind), ['git_head']);
  assert.equal(result.affected[0].status, 'mismatch');
  assert.equal(result.cleanPass, false);
});

test('resume-verifier: changed plan version and superseded decision are stale', async () => {
  const { probes } = probesFor({
    ...matchingDigests(),
    plan_version: computeResumeDigest('plan-1@v2'),
    decision_authority: computeResumeDigest('DEC-002@active'),
  });
  const result = await verifyResumeCapsule(writeSnap(fullCapsule()), probes);
  assert.equal(result.status, 'stale');
  assert.deepEqual(result.affected.map((item) => item.kind).sort(), ['decision_authority', 'plan_version']);
});

test('resume-verifier: graphify mismatch alone is degraded, never stale-PASS', async () => {
  const { probes } = probesFor({ ...matchingDigests(), graphify: computeResumeDigest('graph-2') });
  const result = await verifyResumeCapsule(writeSnap(fullCapsule()), probes);
  assert.equal(result.status, 'degraded');
  assert.deepEqual(result.affected.map((item) => item.kind), ['graphify']);
  assert.equal(result.cleanPass, false);
});

test('resume-verifier: live mismatch outranks stale graphify structure signal', async () => {
  const { probes } = probesFor({
    ...matchingDigests(),
    git_head: computeResumeDigest('head-2'),
    graphify: computeResumeDigest('graph-2'),
  });
  const result = await verifyResumeCapsule(writeSnap(fullCapsule()), probes);
  assert.equal(result.status, 'stale');
  assert.deepEqual(result.affected.map((item) => item.kind), ['git_head', 'graphify']);
});

test('resume-verifier: unresolved probe is degraded, not a mismatch', async () => {
  const { probes } = probesFor({ ...matchingDigests(), evidence: null });
  const result = await verifyResumeCapsule(writeSnap(fullCapsule()), probes);
  assert.equal(result.status, 'degraded');
  assert.equal(result.affected[0].kind, 'evidence');
  assert.equal(result.affected[0].status, 'unverified');
});

test('resume-verifier: throwing probe degrades instead of crashing resume', async () => {
  const result = await verifyResumeCapsule(writeSnap(fullCapsule()), {
    ...allMatching().probes,
    git_head: () => {
      throw new Error('git unavailable');
    },
  });
  assert.equal(result.status, 'degraded');
  assert.equal(result.affected[0].kind, 'git_head');
  assert.match(String(result.affected[0].reason), /git unavailable/);
});

// -------------------------------------------------------------- persistence

test('resume-verifier: capsule and digest survive snapshot write/load round trip', async () => {
  const written = writeContextSnapshot(ROOT, 'hermes', {
    caseId: 'case-round-trip',
    projectSlug: 'hermes',
    intentDigest: 'abcd1234abcd1234',
    context: CONTEXT,
    contextTruncated: false,
    resume: fullCapsule(),
  });
  const loaded = loadContextSnapshot(written.snapshotPath);
  assert.ok(loaded);
  assert.equal(loaded.resume?.capsuleVersion, RESUME_CAPSULE_VERSION);
  assert.equal(loaded.resume?.coverage.length, ALL_KINDS.length);
  assert.equal(loaded.resume?.dependencies.length, PROBED_KINDS.length);
  assert.equal(loaded.resumeDigest, computeResumeCapsuleDigest(fullCapsule()));
  assert.equal((await verifyResumeCapsule(loaded, allMatching().probes)).status, 'valid');

  writeFileSync(written.snapshotPath, JSON.stringify({ ...written.snapshot, context: 'rewritten' }, null, 2), 'utf8');
  assert.equal(loadContextSnapshot(written.snapshotPath), null);
});

test('resume-verifier: snapshot without a capsule stays loadable and compatible', async () => {
  const written = writeContextSnapshot(ROOT, 'hermes', {
    caseId: 'case-no-capsule',
    projectSlug: 'hermes',
    intentDigest: 'abcd1234abcd1234',
    context: CONTEXT,
    contextTruncated: false,
  });
  const loaded = loadContextSnapshot(written.snapshotPath);
  assert.ok(loaded);
  assert.equal(loaded.resume, undefined);
  assert.equal(loaded.resumeDigest, undefined);
  assert.equal((await verifyResumeCapsule(loaded, allMatching().probes)).status, 'missing');
});
