import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  deriveOrientationContent,
  projectPendingOrientation,
  ORIENTATION_KNOWLEDGE_SUMMARY_KEYS,
} from '../orientation-projection-worker.js';
import {
  buildKnowledgeOverview,
  OVERVIEW_ANSWER_MAX,
  OVERVIEW_MAX_BYTES,
} from '../../knowledge/knowledge-overview.js';
import type { LifecycleProjectionState } from '../../events/subscribers/host-event-projector.js';
import {
  createMockClient,
  sampleProjection,
} from './orientation-projection-worker.fixtures.js';
// ---------------------------------------------------------------------------
// K4 — a precomputed bounded knowledge overview reaches the orientation
// projection as a SUMMARY, and never as a second authority.
//
// NOUS_DEFINITION_OF_DONE.md K4 requires that adapter startup delivery inject
// "only a precomputed bounded orientation projection" performing "no evidence
// scan, Graphify build, distillation, or model call". The overview is BUILT
// elsewhere by the pure K4 projection and handed to this worker already
// finished; the worker folds a bounded, metadata-only summary of it into the
// manifest, the input digest, and the markdown a SessionStart hook delivers.
// ---------------------------------------------------------------------------

/**
 * The knowledge lane keys by the lifecycle project UUID, so overview fixtures
 * use one. The worker requires the overview's own project identity to equal the
 * manifest's: an orientation built from another project's knowledge is exactly
 * the cross-project leak the binding exists to refuse.
 */
const KNOWLEDGE_PROJECT_ID = '11111111-2222-3333-4444-555555555555';
const FOREIGN_PROJECT_ID = '99999999-8888-7777-6666-555555555555';

/** A TruthAnswer in the exact shape resolveProjectTruth returns. */
function truthAnswer(overrides: {
  outcome?: string;
  localKey?: string;
  statement?: string;
  displayLabel?: string;
  projectId?: string;
  governingDecisionId?: string | null;
  n?: number;
} = {}): any {
  const outcome = overrides.outcome ?? 'answered';
  const n = overrides.n ?? 1;
  const key = overrides.localKey ?? ('record-' + n);
  const projectId = overrides.projectId ?? KNOWLEDGE_PROJECT_ID;
  return {
    contractVersion: 'knowledge_truth_resolution/v1',
    outcome,
    target: {
      projectId,
      knowledgeId: 'know_' + String(n).padStart(32, '0'),
      contextId: 'procurement',
      knowledgeKind: 'glossary_term',
      normalizedLocalKey: key,
      displayLabel: overrides.displayLabel ?? key,
      normalizedStatement: overrides.statement ?? ('the project states ' + key),
      assertionClass: 'explicit_fact',
    },
    provenance: {
      publicationId: 'kpub_' + String(n).padStart(32, '0'),
      versionNo: 3,
      tier: 'B',
      reviewerId: 'reviewer-1',
      reviewerClearance: 'user',
      durableAuthority: true,
      governingDecisionId: overrides.governingDecisionId ?? null,
      batchId: 'batch-1',
      statementDigest: 'a'.repeat(64),
      sourceDigest: 'b'.repeat(64),
      unpublishedVersionsAhead: 0,
      conflictRelationsDeclared: 0,
    },
    freshnessState: outcome === 'answered' ? 'current' : 'stale',
    resolverReason: 'publication_authority_active',
    nextAction: outcome === 'answered' ? 'none' : 'schedule_review',
    blocksAcceptance: outcome !== 'answered',
    refusal: null,
  };
}

/** A genuine overview from the real K4 producer, not a hand-built stand-in. */
function realOverview(answers: any[], projectId = KNOWLEDGE_PROJECT_ID): any {
  const result = buildKnowledgeOverview({ projectId, answers });
  assert.ok(result.ok, 'overview fixture must build: ' + JSON.stringify((result as any).errors));
  return (result as any).value;
}

/** The same lifecycle state, bound to the knowledge lane's UUID identity. */
const knowledgeProjection: LifecycleProjectionState = {
  ...sampleProjection,
  projectId: KNOWLEDGE_PROJECT_ID,
};

const knowledgeBase = {
  projectId: KNOWLEDGE_PROJECT_ID,
  projectSlug: 'test-slug',
  projectionState: sampleProjection,
  decisions: [] as Array<Record<string, unknown>>,
  checkpoints: [] as Array<Record<string, unknown>>,
  generatedAt: '2026-08-22T00:00:00.000Z',
  // The private durable binding the scheduled caller resolves from the slug.
  // Supplied by default so each test below exercises its own subject rather
  // than re-proving the binding; the tests that mean to probe the binding
  // override it explicitly.
  knowledgeProjectId: KNOWLEDGE_PROJECT_ID,
};
test('the orientation manifest declares a null knowledge overview when none is supplied, and says so in the markdown', () => {
  const derived = deriveOrientationContent({ ...knowledgeBase });

  assert.equal(derived.manifest.knowledgeOverview, null);
  assert.equal(derived.canonicalInputs.knowledgeOverview, null);
  // A manifest field nothing renders is not continuity: absence must be stated,
  // not silently identical to "everything is fine".
  assert.match(derived.markdown, /## Project Knowledge Overview/);
  assert.match(derived.markdown, /No bounded knowledge overview projected/);
});

test('a precomputed bounded overview reaches the manifest as counts, attention, and a digest', () => {
  const overview = realOverview([
    truthAnswer({ n: 1 }),
    truthAnswer({ n: 2, outcome: 'drift' }),
    truthAnswer({ n: 3, outcome: 'conflict' }),
  ]);

  const derived = deriveOrientationContent({ ...knowledgeBase, knowledgeOverview: overview });
  const summary = derived.manifest.knowledgeOverview;
  assert.ok(summary);

  // The EXACT serialized surface, asserted both ways.
  assert.deepEqual(Object.keys(summary!).sort(), [...ORIENTATION_KNOWLEDGE_SUMMARY_KEYS].sort());
  assert.equal(summary!.contractVersion, 'knowledge_overview/v2');
  // Worst state present wins: a conflict is blocked, and blocked outranks the
  // drift's reconcile.
  assert.equal(summary!.attention, 'blocked');
  assert.equal(summary!.consideredCount, 3);
  assert.equal(summary!.authoritativeCount, 1);
  assert.equal(summary!.degradedCount, 2);
  assert.equal(summary!.truncated, false);
  assert.match(summary!.overviewDigest, /^sha256:[0-9a-f]{64}$/);

  // The markdown a SessionStart hook delivers renders the same summary.
  assert.match(derived.markdown, /## Project Knowledge Overview/);
  assert.match(derived.markdown, /Attention.*blocked/);
  assert.match(derived.markdown, /Considered.*3/);
  assert.match(derived.markdown, /Authoritative.*1/);
  assert.match(derived.markdown, /Degraded.*2/);
  assert.ok(derived.markdown.includes(summary!.overviewDigest));
  // It is a projection, and the delivered bytes must say so.
  assert.match(derived.markdown, /non-authoritative/i);
});

test('no statement, label, local key, or item identity from the overview reaches the manifest or the markdown', () => {
  const overview = realOverview([
    truthAnswer({
      n: 7,
      localKey: 'supplier onboarding clause',
      displayLabel: 'Supplier Onboarding Clause',
      statement: 'suppliers must be onboarded within fourteen days of contract signature',
    }),
  ]);
  // The producer really did carry that metadata; the orientation surface must not.
  assert.equal(overview.items.length, 1);
  assert.equal(overview.items[0].normalizedLocalKey, 'supplier onboarding clause');

  const derived = deriveOrientationContent({ ...knowledgeBase, knowledgeOverview: overview });
  const serialized = JSON.stringify(derived.manifest) + derived.markdown;

  for (const forbidden of [
    'supplier onboarding clause',
    'Supplier Onboarding Clause',
    'suppliers must be onboarded',
    overview.items[0].knowledgeId,
    overview.items[0].statementDigest,
    'glossary_term',
    'procurement',
  ]) {
    assert.equal(serialized.includes(forbidden), false, 'orientation surface leaked ' + forbidden);
  }
});

test('the input digest covers the knowledge overview so a changed overview cannot dedupe as unchanged', () => {
  const calm = realOverview([truthAnswer({ n: 1 })]);
  const alarmed = realOverview([truthAnswer({ n: 1 }), truthAnswer({ n: 2, outcome: 'conflict' })]);

  const withNone = deriveOrientationContent({ ...knowledgeBase });
  const withCalm = deriveOrientationContent({ ...knowledgeBase, knowledgeOverview: calm });
  const withAlarm = deriveOrientationContent({ ...knowledgeBase, knowledgeOverview: alarmed });

  assert.notEqual(withNone.manifest.inputDigest, withCalm.manifest.inputDigest);
  assert.notEqual(withCalm.manifest.inputDigest, withAlarm.manifest.inputDigest);
  assert.notEqual(withCalm.manifest.markdownDigest, withAlarm.manifest.markdownDigest);

  // Deterministic: the identical overview reproduces the identical digest even
  // when generatedAt moves, exactly as every other canonical input does.
  const repeat = deriveOrientationContent({
    ...knowledgeBase,
    generatedAt: '2026-08-22T09:00:00.000Z',
    knowledgeOverview: realOverview([truthAnswer({ n: 1 })]),
  });
  assert.equal(withCalm.manifest.inputDigest, repeat.manifest.inputDigest);
});

test('a blocked knowledge overview never becomes lifecycle authority', () => {
  const blocked = realOverview([truthAnswer({ n: 1, outcome: 'conflict' })]);

  const without = deriveOrientationContent({ ...knowledgeBase });
  const withOverview = deriveOrientationContent({ ...knowledgeBase, knowledgeOverview: blocked });

  assert.equal(withOverview.manifest.knowledgeOverview?.attention, 'blocked');
  // The projection reports; it does not decide. Lifecycle state, mutation
  // authority, blockers, lane, and next safe action are E5's verdicts and must
  // be identical with and without the overview.
  assert.equal(withOverview.manifest.state, without.manifest.state);
  assert.equal(withOverview.manifest.mutationAllowed, without.manifest.mutationAllowed);
  assert.equal(withOverview.manifest.activeLane, without.manifest.activeLane);
  assert.equal(withOverview.manifest.nextSafeAction, without.manifest.nextSafeAction);
  assert.deepEqual(withOverview.manifest.blockerCodes, without.manifest.blockerCodes);
  assert.equal(withOverview.manifest.authorityGeneration, without.manifest.authorityGeneration);
  // The lifecycle verdict here is blocked on its own evidence (task-2), and a
  // calm overview must not improve it either.
  const calm = deriveOrientationContent({
    ...knowledgeBase,
    knowledgeOverview: realOverview([truthAnswer({ n: 1 })]),
  });
  assert.equal(calm.manifest.state, without.manifest.state);
});

test('a lifecycle TEXT manifest publishes a slug-resolved UUID overview only through a private matching binding', () => {
  const lifecycleProjectId = 'life-1';
  const overview = realOverview([truthAnswer({ n: 1 })]);

  const derived = deriveOrientationContent({
    ...knowledgeBase,
    projectId: lifecycleProjectId,
    knowledgeOverview: overview,
    // This binding is scheduler-to-worker input. It proves that the UUID in the
    // body came from the same registered project as the lifecycle TEXT id; it
    // MUST NOT reach the manifest or SessionStart markdown.
    knowledgeProjectId: KNOWLEDGE_PROJECT_ID,
  } as any);

  assert.equal(derived.manifest.projectId, lifecycleProjectId);
  assert.ok(derived.manifest.knowledgeOverview);
  const delivered = JSON.stringify(derived.manifest) + derived.markdown;
  assert.equal(delivered.includes(KNOWLEDGE_PROJECT_ID), false, 'durable UUID must remain private');
  assert.equal(Object.hasOwn(derived.manifest.knowledgeOverview!, 'projectId'), false, 'summary must not expose an identity');

  for (const binding of [undefined, FOREIGN_PROJECT_ID]) {
    assert.throws(
      () => deriveOrientationContent({
        ...knowledgeBase,
        projectId: lifecycleProjectId,
        knowledgeOverview: overview,
        knowledgeProjectId: binding,
      } as any),
      /orientation_knowledge_overview_invalid/,
      'missing or foreign durable binding must fail closed before publication',
    );
  }
});

test('a candidate-cap sentinel is disclosed without changing the builder body', () => {
  const overview = realOverview(Array.from({ length: 64 }, (_, n) => truthAnswer({ n: n + 1 })));
  // The REAL builder has already made its own item-cap decision. The listing
  // sentinel is separate scheduler metadata: the worker must disclose that the
  // candidate scan was bounded while neither adding a 65th answer nor mutating
  // the producer body or its own truncation reason.
  const before = JSON.stringify(overview);
  const derived = deriveOrientationContent({
    ...knowledgeBase,
    knowledgeOverview: overview,
    knowledgeProjectId: KNOWLEDGE_PROJECT_ID,
    knowledgeListingTruncated: true,
  } as any);

  assert.equal(JSON.stringify(overview), before, 'the accepted builder body must stay untouched');
  assert.equal(derived.manifest.knowledgeOverview?.listingTruncated, true);
  assert.match(derived.markdown, /Candidate listing truncated: `true`/);
});

test('an overview bound to another project is refused rather than published', () => {
  const foreign = realOverview([truthAnswer({ n: 1, projectId: FOREIGN_PROJECT_ID })], FOREIGN_PROJECT_ID);

  assert.throws(
    () => deriveOrientationContent({
      ...knowledgeBase,
      knowledgeOverview: foreign,
      knowledgeProjectId: KNOWLEDGE_PROJECT_ID,
    } as any),
    /orientation_knowledge_overview_invalid/,
  );
});

test('a malformed, oversized, or internally inconsistent overview is refused, never coerced', () => {
  const good = realOverview([truthAnswer({ n: 1 })]);
  const withoutTruncated: any = { ...good };
  delete withoutTruncated.truncated;

  const cases: Array<[string, unknown]> = [
    ['wrong contract version', { ...good, contractVersion: 'knowledge_overview/v1' }],
    ['extra key', { ...good, extra: 'value' }],
    ['missing key', withoutTruncated],
    ['off-vocabulary attention', { ...good, attention: 'fine' }],
    ['negative count', { ...good, degradedCount: -1 }],
    ['counts that do not reconcile', { ...good, degradedCount: 5 }],
    [
      'considered beyond the answer cap',
      {
        ...good,
        consideredCount: OVERVIEW_ANSWER_MAX + 1,
        authoritativeCount: OVERVIEW_ANSWER_MAX + 1,
        degradedCount: 0,
      },
    ],
    ['non-boolean truncated', { ...good, truncated: 'no' }],
    ['non-array items', { ...good, items: 'nope' }],
    ['beyond the overview byte cap', { ...good, items: [{ pad: 'x'.repeat(OVERVIEW_MAX_BYTES + 64) }] }],
    ['not an object', 'overview'],
    ['an array', []],
    ['a prototype-backed object', Object.create({ ...good })],
  ];

  for (const [label, value] of cases) {
    assert.throws(
      () => deriveOrientationContent({ ...knowledgeBase, knowledgeOverview: value }),
      /orientation_knowledge_overview_invalid/,
      'expected refusal for ' + label,
    );
  }
});

test('the overview digest is a fingerprint of the overview alone and moves with it', () => {
  const one = deriveOrientationContent({
    ...knowledgeBase,
    knowledgeOverview: realOverview([truthAnswer({ n: 1 })]),
  });
  // Same overview, different lifecycle inputs: the overview digest is unchanged.
  const otherLifecycle = deriveOrientationContent({
    ...knowledgeBase,
    checkpoints: [{ id: 'cp-1', evidence_ref: { gitRevision: 'd'.repeat(40) } }],
    knowledgeOverview: realOverview([truthAnswer({ n: 1 })]),
  });
  assert.equal(
    one.manifest.knowledgeOverview!.overviewDigest,
    otherLifecycle.manifest.knowledgeOverview!.overviewDigest,
  );
  // Different overview: the digest moves.
  const changed = deriveOrientationContent({
    ...knowledgeBase,
    knowledgeOverview: realOverview([truthAnswer({ n: 1 }), truthAnswer({ n: 2, outcome: 'drift' })]),
  });
  assert.notEqual(
    one.manifest.knowledgeOverview!.overviewDigest,
    changed.manifest.knowledgeOverview!.overviewDigest,
  );
});

test('the orientation worker publishes a supplied overview summary and refuses a foreign one', async () => {
  const tmpRoot = join(tmpdir(), 'nous-test-orient-knowledge-' + Date.now() + '-' + Math.random().toString(36).slice(2));
  mkdirSync(tmpRoot, { recursive: true });

  try {
    const overview = realOverview([truthAnswer({ n: 1 }), truthAnswer({ n: 2, outcome: 'qualified' })]);
    // The stored projection is validated against the lifecycle project id, so a
    // knowledge-lane UUID fixture needs a projection bound to that same id.
    const client = createMockClient({
      projection: { state: knowledgeProjection, last_event_id: '42' },
    });

    const result = await projectPendingOrientation({
      projectId: KNOWLEDGE_PROJECT_ID,
      registeredProjectSlug: 'test-app',
      nousRoot: tmpRoot,
      client,
      knowledgeOverview: overview,
      knowledgeProjectId: KNOWLEDGE_PROJECT_ID,
    });
    assert.equal(result.ok, true);

    const viewsDir = join(tmpRoot, 'projects', 'test-app', 'views', 'orientation');
    const manifest = JSON.parse(readFileSync(join(viewsDir, 'current.json'), 'utf8'));
    assert.equal(manifest.knowledgeOverview.attention, 'review');
    assert.equal(manifest.knowledgeOverview.consideredCount, 2);
    assert.equal(manifest.knowledgeOverview.authoritativeCount, 1);
    assert.equal(manifest.knowledgeOverview.degradedCount, 1);

    // The delivered bytes carry it too: the hook injects the markdown, not the manifest.
    const markdown = readFileSync(join(viewsDir, 'current.md'), 'utf8');
    assert.match(markdown, /## Project Knowledge Overview/);
    assert.match(markdown, /Attention.*review/);

    // A foreign overview refuses the whole publication rather than degrading it:
    // orientation built from another project's knowledge must never reach disk.
    const foreignRoot = join(tmpdir(), 'nous-test-orient-foreign-' + Date.now() + '-' + Math.random().toString(36).slice(2));
    mkdirSync(foreignRoot, { recursive: true });
    try {
      const foreignClient = createMockClient({
        projection: { state: knowledgeProjection, last_event_id: '42' },
      });
      const foreign = await projectPendingOrientation({
        projectId: KNOWLEDGE_PROJECT_ID,
        registeredProjectSlug: 'test-app',
        nousRoot: foreignRoot,
        client: foreignClient,
        // A body built under a DIFFERENT durable project than the binding the
        // scheduler resolved for this slug. The mismatch is the whole point.
        knowledgeOverview: realOverview([truthAnswer({ n: 1, projectId: FOREIGN_PROJECT_ID })], FOREIGN_PROJECT_ID),
        knowledgeProjectId: KNOWLEDGE_PROJECT_ID,
      });
      assert.equal(foreign.ok, false);
      if (!foreign.ok) assert.match(foreign.error, /orientation_knowledge_overview_invalid/);
      // Nothing was published, and the advisory lock was still released.
      const foreignViews = join(foreignRoot, 'projects', 'test-app', 'views', 'orientation');
      assert.equal(existsSync(join(foreignViews, 'current.json')), false);
      assert.equal(foreignClient.calls.filter((c) => /pg_advisory_unlock/.test(c.sql)).length, 1);
    } finally {
      try { rmSync(foreignRoot, { recursive: true, force: true }); } catch {}
    }
  } finally {
    try { rmSync(tmpRoot, { recursive: true, force: true }); } catch {}
  }
});

test('the orientation worker publishes a null overview summary when no overview is supplied', async () => {
  const tmpRoot = join(tmpdir(), 'nous-test-orient-noknowledge-' + Date.now() + '-' + Math.random().toString(36).slice(2));
  mkdirSync(tmpRoot, { recursive: true });

  try {
    const client = createMockClient({ projection: { state: sampleProjection, last_event_id: '42' } });
    const result = await projectPendingOrientation({
      projectId: 'test-project-1',
      registeredProjectSlug: 'test-app',
      nousRoot: tmpRoot,
      client,
    });
    assert.equal(result.ok, true);

    const viewsDir = join(tmpRoot, 'projects', 'test-app', 'views', 'orientation');
    const manifest = JSON.parse(readFileSync(join(viewsDir, 'current.json'), 'utf8'));
    // Present and explicitly null — never absent, so a consumer can tell
    // "no overview" from "field stripped".
    assert.ok(Object.hasOwn(manifest, 'knowledgeOverview'));
    assert.equal(manifest.knowledgeOverview, null);
  } finally {
    try { rmSync(tmpRoot, { recursive: true, force: true }); } catch {}
  }
});

test('the orientation worker performs no knowledge scan, resolution, or model call of its own', () => {
  const source = readFileSync(fileURLToPath(new URL('../orientation-projection-worker.ts', import.meta.url)), 'utf8');
  // The overview arrives PRECOMPUTED. A worker that resolved or built one here
  // would be doing the scan K4 forbids on the startup path.
  for (const banned of [
    'resolveProjectTruth',
    'buildKnowledgeOverview',
    'resolveCurrentKnowledge',
    'knowledge_publications',
  ]) {
    assert.equal(source.includes(banned), false, 'orientation worker must not reference ' + banned);
  }
});