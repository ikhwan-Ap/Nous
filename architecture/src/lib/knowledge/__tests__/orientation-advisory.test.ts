/**
 * The production caller that derives a `MissionKnowledgeAdvisory` from the
 * already-published bounded orientation manifest.
 *
 * THE SEAM THIS CLOSES. `classifyMission` has always accepted an optional
 * `knowledge` advisory and has a proven one-way ratchet over it, but no caller
 * in production ever supplied one — so both live consumers (`authorize_action`
 * mission mode and `route_request` detect mode) always classified with
 * `knowledgeAdvisory.effect === 'absent'`. This module is the missing caller.
 *
 * These tests exercise the REAL manifest reader on REAL files. Nothing is
 * stubbed: a test that mocked `loadOrientationManifest` would prove only that a
 * function was called, not that a session's verdict was derived from bytes the
 * orientation projection worker actually published.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  MISSION_KNOWLEDGE_ADVISORY_FLAG,
  isMissionKnowledgeAdvisoryEnabled,
  resolveMissionKnowledgeAdvisory,
} from '../orientation-advisory.js';
import {
  ORIENTATION_KNOWLEDGE_ATTENTION_STATES,
  MAX_AGE_MS,
  type OrientationKnowledgeSummary,
  type OrientationManifest,
} from '../../integrations/session-start-orientation.js';
import {
  MISSION_KNOWLEDGE_RISK_SIGNALS,
  MISSION_KNOWLEDGE_STATES,
  classifyMission,
  missionRestrictionRank,
  type MissionClassification,
  type MissionKnowledgeAdvisory,
} from '../../tools/mission-classifier.js';

const SLUG = 'test-app';
const ENABLED = { [MISSION_KNOWLEDGE_ADVISORY_FLAG]: 'true' } as NodeJS.ProcessEnv;

function sha256(content: string | Buffer): string {
  return 'sha256:' + createHash('sha256').update(content).digest('hex');
}

function knowledgeSummary(
  overrides: Partial<OrientationKnowledgeSummary> = {},
): OrientationKnowledgeSummary {
  return {
    contractVersion: 'knowledge_overview/v2',
    attention: 'none',
    consideredCount: 4,
    authoritativeCount: 4,
    degradedCount: 0,
    truncated: false,
    truncationReason: null,
    listingTruncated: false,
    overviewDigest: 'sha256:' + 'c'.repeat(64),
    ...overrides,
  };
}

function manifest(
  markdown: string,
  overrides: Partial<OrientationManifest> = {},
): OrientationManifest {
  return {
    schemaVersion: 'nous-orientation/v1',
    owner: 'nous:orientation-projection-worker',
    projectId: 'p-123',
    projectSlug: SLUG,
    authorityGeneration: 1,
    checkpointSha: null,
    state: 'active',
    activeLane: null,
    blockerCodes: [],
    nextSafeAction: 'run test',
    mutationAllowed: true,
    evidencePointers: [],
    knowledgeOverview: knowledgeSummary(),
    mandatoryOrientation: null,
    inputDigest: 'sha256:' + 'a'.repeat(64),
    markdownDigest: sha256(Buffer.from(markdown, 'utf8')),
    generatedAt: new Date().toISOString(),
    ...overrides,
  };
}

/**
 * Publishes a real manifest pair under a real nousRoot, then runs `fn`.
 *
 * `publish` writes both files the loader requires; `corrupt` variants let a test
 * express exactly one defect at a time.
 */
function withNousRoot(
  fn: (ctx: {
    nousRoot: string;
    publish: (m: OrientationManifest, markdown: string) => void;
    writeRawJson: (raw: string, markdown: string) => void;
  }) => void,
) {
  const root = join(tmpdir(), `nous-advisory-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const viewsDir = join(root, 'projects', SLUG, 'views', 'orientation');
  mkdirSync(viewsDir, { recursive: true });
  try {
    fn({
      nousRoot: root,
      publish: (m, markdown) => {
        writeFileSync(join(viewsDir, 'current.json'), JSON.stringify(m), 'utf8');
        writeFileSync(join(viewsDir, 'current.md'), markdown, 'utf8');
      },
      writeRawJson: (raw, markdown) => {
        writeFileSync(join(viewsDir, 'current.json'), raw, 'utf8');
        writeFileSync(join(viewsDir, 'current.md'), markdown, 'utf8');
      },
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const MD = '# Orientation\n\nState: active\n';

test('the flag defaults on and accepts only the closed truth-value law', () => {
  for (const on of [undefined, 'true', '1', 'yes', 'TRUE', ' Yes ', '  1  ']) {
    assert.equal(isMissionKnowledgeAdvisoryEnabled(on), true, String(on));
  }
  for (const off of ['', ' ', 'false', '0', 'no', 'on', 'enabled', 'y', 'true1']) {
    assert.equal(isMissionKnowledgeAdvisoryEnabled(off), false, String(off));
  }
  assert.equal(MISSION_KNOWLEDGE_ADVISORY_FLAG, 'NOUS_MISSION_KNOWLEDGE_ADVISORY_ENABLED');
});

test('disabled yields undefined regardless of what the manifest says', () => {
  withNousRoot(({ nousRoot, publish }) => {
    // A manifest whose knowledge is maximally alarming. Disabled must not see it.
    publish(manifest(MD, { knowledgeOverview: knowledgeSummary({ attention: 'blocked' }) }), MD);
    for (const env of [{ [MISSION_KNOWLEDGE_ADVISORY_FLAG]: 'false' }] as NodeJS.ProcessEnv[]) {
      assert.equal(
        resolveMissionKnowledgeAdvisory({ nousRoot, projectSlug: SLUG }, { env }),
        undefined,
      );
    }
  });
});

test('a current calm manifest is current/unspecified and changes no verdict', () => {
  withNousRoot(({ nousRoot, publish }) => {
    publish(manifest(MD, { knowledgeOverview: knowledgeSummary({ attention: 'none' }) }), MD);
    const advisory = resolveMissionKnowledgeAdvisory({ nousRoot, projectSlug: SLUG }, { env: ENABLED });
    assert.deepEqual(advisory, { state: 'current', riskSignal: 'unspecified' });
  });
});

test('every degraded attention word elevates; only "none" does not', () => {
  for (const attention of ORIENTATION_KNOWLEDGE_ATTENTION_STATES) {
    withNousRoot(({ nousRoot, publish }) => {
      publish(manifest(MD, { knowledgeOverview: knowledgeSummary({ attention }) }), MD);
      const advisory = resolveMissionKnowledgeAdvisory({ nousRoot, projectSlug: SLUG }, { env: ENABLED });
      assert.deepEqual(
        advisory,
        {
          state: 'current',
          riskSignal: attention === 'none' ? 'unspecified' : 'elevated',
        },
        attention,
      );
    });
  }
});

test('the advisory carries exactly state and riskSignal — no identity, count, or digest', () => {
  withNousRoot(({ nousRoot, publish }) => {
    publish(
      manifest(MD, {
        projectId: 'p-secret-identity',
        knowledgeOverview: knowledgeSummary({
          attention: 'reconcile',
          consideredCount: 41,
          authoritativeCount: 9,
          degradedCount: 32,
          overviewDigest: 'sha256:' + 'd'.repeat(64),
        }),
      }),
      MD,
    );
    const advisory = resolveMissionKnowledgeAdvisory({ nousRoot, projectSlug: SLUG }, { env: ENABLED });
    assert.ok(advisory);
    assert.deepEqual(Object.keys(advisory).sort(), ['riskSignal', 'state']);
    // Nothing leaks by value either: no count, digest, slug, or project id.
    const serialized = JSON.stringify(advisory);
    for (const leak of ['41', '9', '32', 'd'.repeat(64), 'sha256', SLUG, 'p-secret-identity']) {
      assert.equal(serialized.includes(leak), false, `leaked ${leak}`);
    }
    assert.ok((MISSION_KNOWLEDGE_STATES as readonly string[]).includes(advisory.state));
    assert.ok((MISSION_KNOWLEDGE_RISK_SIGNALS as readonly string[]).includes(advisory.riskSignal));
  });
});

test('an unusable manifest is never "current", so it is ignored rather than trusted', () => {
  const good = manifest(MD);

  const cases: Array<[string, (ctx: {
    publish: (m: OrientationManifest, markdown: string) => void;
    writeRawJson: (raw: string, markdown: string) => void;
  }) => void]> = [
    // Missing: nothing published at all.
    ['missing', () => {}],
    ['stale', ({ publish }) => publish(
      manifest(MD, { generatedAt: new Date(Date.now() - MAX_AGE_MS - 60_000).toISOString() }),
      MD,
    )],
    ['future_skew', ({ publish }) => publish(
      manifest(MD, { generatedAt: new Date(Date.now() + 60 * 60_000).toISOString() }),
      MD,
    )],
    ['corrupt', ({ writeRawJson }) => writeRawJson('{not json', MD)],
    // The manifest is well-formed but the markdown it fingerprints is not the
    // markdown on disk: the published pair does not agree with itself.
    ['digest_mismatch', ({ publish }) => publish(good, MD + 'tampered')],
    ['invalid_schema', ({ publish }) => publish(
      manifest(MD, { knowledgeOverview: { ...knowledgeSummary(), attention: 'panic' } as never }),
      MD,
    )],
    ['project_mismatch', ({ publish }) => publish(manifest(MD, { projectSlug: 'other-app' }), MD)],
    // Oversize: past the loader's markdown byte ceiling.
    ['oversize', ({ publish }) => {
      const huge = 'x'.repeat(11_000);
      publish(manifest(huge), huge);
    }],
    // A summary that smuggles project identity is refused on shape.
    ['identity_smuggled', ({ publish }) => publish(
      manifest(MD, {
        knowledgeOverview: { ...knowledgeSummary(), projectId: 'p-123' } as never,
      }),
      MD,
    )],
    // Counts that do not describe one real scan are a wrong truth, not a smaller one.
    ['inconsistent_counts', ({ publish }) => publish(
      manifest(MD, {
        knowledgeOverview: knowledgeSummary({
          consideredCount: 10, authoritativeCount: 1, degradedCount: 2,
        }),
      }),
      MD,
    )],
  ];

  for (const [label, arrange] of cases) {
    withNousRoot((ctx) => {
      arrange(ctx);
      const advisory = resolveMissionKnowledgeAdvisory(
        { nousRoot: ctx.nousRoot, projectSlug: SLUG },
        { env: ENABLED },
      );
      assert.ok(advisory, `${label}: an unusable manifest still reports a freshness state`);
      assert.notEqual(advisory.state, 'current', `${label}: an unusable manifest was trusted as current`);
      assert.deepEqual(Object.keys(advisory).sort(), ['riskSignal', 'state'], label);

      // The whole point: the deterministic verdict is untouched.
      for (const input of REQUEST_CORPUS) {
        const base = classifyMission(input, { projectSlug: SLUG });
        const advised = classifyMission(input, { projectSlug: SLUG, knowledge: advisory });
        assert.equal(advised.verdict, base.verdict, `${label} / ${input}`);
        assert.equal(advised.pmActivationRequired, base.pmActivationRequired, `${label} / ${input}`);
        assert.equal(advised.knowledgeAdvisory.effect, 'ignored_not_current', `${label} / ${input}`);
      }
    });
  }
});

test('a manifest that projected no overview is not read as calm', () => {
  withNousRoot(({ nousRoot, publish }) => {
    // `null` is a legal manifest value meaning "no overview was projected". That
    // is an absence of knowledge, never evidence that the project is calm.
    publish(manifest(MD, { knowledgeOverview: null }), MD);
    const advisory = resolveMissionKnowledgeAdvisory({ nousRoot, projectSlug: SLUG }, { env: ENABLED });
    assert.ok(advisory);
    assert.notEqual(advisory.state, 'current');
    assert.equal(
      classifyMission('cek project', { projectSlug: SLUG, knowledge: advisory })
        .knowledgeAdvisory.effect,
      'ignored_not_current',
    );
  });
});

test('a hostile slug or root fails soft rather than throwing', () => {
  for (const projectSlug of ['', '   ', '../escape', 'a/b', '-bad']) {
    assert.doesNotThrow(() => {
      const advisory = resolveMissionKnowledgeAdvisory(
        { nousRoot: tmpdir(), projectSlug },
        { env: ENABLED },
      );
      if (advisory) assert.notEqual(advisory.state, 'current');
    }, projectSlug);
  }
  // A root that does not exist is an absence, not a crash.
  assert.doesNotThrow(() => {
    resolveMissionKnowledgeAdvisory(
      { nousRoot: join(tmpdir(), 'nous-absent-' + Math.random().toString(36).slice(2)), projectSlug: SLUG },
      { env: ENABLED },
    );
  });
});

/** Requests spanning every deterministic branch of the classifier. */
const REQUEST_CORPUS = [
  'implement Laravel middleware role permission change',
  'cek Laravel middleware project sekarang',
  'jelaskan mission boundary dan policy matrix nous',
  'ubah policy matrix governance nous',
  'implement Nous Phase 6 decision_candidates migration',
  'apa kabar dunia luar angkasa hari ini',
  'apa strategi memory lifecycle yang bagus',
  'deploy migration seed reset cutover sekarang',
  'apakah worth refactor project ini?',
  '',
] as const;

test('full monotonicity: every derivable advisory can only tighten', () => {
  // Every advisory this module can possibly produce, derived from real files
  // rather than hand-written, so the corpus cannot drift from the derivation.
  const derived: MissionClassification['knowledgeAdvisory'][] = [];
  const advisories: (MissionKnowledgeAdvisory | undefined)[] = [];

  for (const attention of ORIENTATION_KNOWLEDGE_ATTENTION_STATES) {
    withNousRoot(({ nousRoot, publish }) => {
      publish(manifest(MD, { knowledgeOverview: knowledgeSummary({ attention }) }), MD);
      advisories.push(resolveMissionKnowledgeAdvisory({ nousRoot, projectSlug: SLUG }, { env: ENABLED }));
    });
  }
  // Plus the unusable-manifest advisory.
  withNousRoot(({ nousRoot }) => {
    advisories.push(resolveMissionKnowledgeAdvisory({ nousRoot, projectSlug: SLUG }, { env: ENABLED }));
  });

  assert.ok(advisories.length >= 5);

  for (const input of REQUEST_CORPUS) {
    const base = classifyMission(input, { projectSlug: SLUG });
    for (const knowledge of advisories) {
      const advised = classifyMission(input, { projectSlug: SLUG, knowledge });
      const label = `${JSON.stringify(input)} + ${JSON.stringify(knowledge)}`;

      // Verdict never lowers.
      assert.ok(
        missionRestrictionRank(advised.verdict) >= missionRestrictionRank(base.verdict),
        `${label}: verdict loosened ${base.verdict} -> ${advised.verdict}`,
      );
      // Category unchanged.
      assert.equal(advised.category, base.category, `${label}: category rewritten`);
      assert.equal(advised.projectSlug, base.projectSlug, `${label}: project binding rewritten`);
      // Activation never cleared.
      if (base.pmActivationRequired) {
        assert.equal(advised.pmActivationRequired, true, `${label}: activation cleared`);
      }
      // The advisory can never reach BLOCKED on its own.
      if (base.verdict !== 'BLOCKED') {
        assert.notEqual(advised.verdict, 'BLOCKED', `${label}: advisory reached BLOCKED`);
      }
      // Deterministic rationale is appended to, never replaced.
      assert.deepEqual(advised.reasons.slice(0, base.reasons.length), base.reasons, label);
      assert.deepEqual(
        advised.matchedBoundary.slice(0, base.matchedBoundary.length),
        base.matchedBoundary,
        label,
      );
      derived.push(advised.knowledgeAdvisory);
    }
  }
  // No derived advisory was ever rejected as malformed: the module only emits
  // values the closed classifier vocabulary accepts.
  for (const outcome of derived) {
    assert.notEqual(outcome.effect, 'ignored_malformed');
  }
});

test('an elevated current advisory raises the floor to activation and no further', () => {
  withNousRoot(({ nousRoot, publish }) => {
    publish(manifest(MD, { knowledgeOverview: knowledgeSummary({ attention: 'blocked' }) }), MD);
    const knowledge = resolveMissionKnowledgeAdvisory({ nousRoot, projectSlug: SLUG }, { env: ENABLED });
    assert.deepEqual(knowledge, { state: 'current', riskSignal: 'elevated' });

    // A permissive read-only request is raised exactly one step, to activation.
    const raised = classifyMission('cek Laravel middleware project sekarang', {
      projectSlug: SLUG,
      knowledge,
    });
    assert.equal(raised.verdict, 'NEEDS_PM_ACTIVATION');
    assert.equal(raised.pmActivationRequired, true);
    assert.equal(raised.knowledgeAdvisory.effect, 'restricted');

    // An already-BLOCKED request stays BLOCKED, unchanged.
    const blocked = classifyMission('implement Laravel middleware role permission change', {
      projectSlug: SLUG,
      knowledge,
    });
    assert.equal(blocked.verdict, 'BLOCKED');
  });
});
