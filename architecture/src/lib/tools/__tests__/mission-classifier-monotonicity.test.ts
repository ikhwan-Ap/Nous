/**
 * K4 shadow proof: an optional validated-knowledge advisory may only tighten the
 * deterministic mission classification, never loosen it.
 *
 * These tests are about the *direction* of influence, not about knowledge quality.
 * They assert a one-way ratchet over the closed verdict vocabulary: for every
 * request in the corpus and every advisory in the corpus (valid, stale, unknown,
 * unavailable, malformed, hostile), the advisory-aware result is at least as
 * restrictive as the deterministic result, keeps the deterministic category, and
 * never turns a required activation back off.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyMission,
  MISSION_VERDICT_RESTRICTION,
  MISSION_VERDICT_RESTRICTION_ORDER,
  missionRestrictionRank,
  type MissionClassification,
  type MissionKnowledgeAdvisory,
  type MissionVerdict,
} from '../mission-classifier.js';

const PROJECT_SLUG = 'sample-project';
const deps = { projectSlug: PROJECT_SLUG };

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

/** Every well-formed advisory in the closed vocabulary. */
const VALID_ADVISORIES: MissionKnowledgeAdvisory[] = [
  { state: 'current', riskSignal: 'elevated' },
  { state: 'current', riskSignal: 'unspecified' },
  { state: 'stale', riskSignal: 'elevated' },
  { state: 'stale', riskSignal: 'unspecified' },
  { state: 'unavailable', riskSignal: 'elevated' },
  { state: 'unavailable', riskSignal: 'unspecified' },
  { state: 'unknown', riskSignal: 'elevated' },
  { state: 'unknown', riskSignal: 'unspecified' },
];

/** Malformed / hostile advisories that must never be trusted. */
const MALFORMED_ADVISORIES: MissionKnowledgeAdvisory[] = ([
  {},
  { state: 'current' },
  { riskSignal: 'elevated' },
  { state: 'CURRENT', riskSignal: 'elevated' },
  { state: 'current', riskSignal: 'ELEVATED' },
  { state: 'fresh', riskSignal: 'elevated' },
  { state: 'current', riskSignal: 'critical' },
  { state: 'current', riskSignal: 'lowered' },
  { state: null, riskSignal: null },
  { state: 1, riskSignal: 1 },
  { state: ['current'], riskSignal: ['elevated'] },
  { state: { toString: () => 'current' }, riskSignal: 'elevated' },
  { state: 'current', riskSignal: 'elevated', verdict: 'ALLOW' },
  { state: 'current', riskSignal: 'elevated', pmActivationRequired: false },
  'current',
  42,
  true,
  [],
  () => ({ state: 'current', riskSignal: 'elevated' }),
  // Hostile accessors and proxies: reading a property must not be able to throw
  // out of the classifier, and must not be trusted even when it returns a valid
  // value on one read and something else on the next.
  { get state() { throw new Error('state getter exploded'); }, riskSignal: 'elevated' },
  { state: 'current', get riskSignal() { throw new Error('riskSignal getter exploded'); } },
  new Proxy({}, { ownKeys() { throw new Error('ownKeys exploded'); } }),
  new Proxy({ state: 'current', riskSignal: 'elevated' }, {
    get() { throw new Error('proxy get exploded'); },
  }),
  new Proxy({ state: 'current', riskSignal: 'elevated' }, {
    getOwnPropertyDescriptor() { throw new Error('descriptor exploded'); },
  }),
  (() => {
    const { proxy, revoke } = Proxy.revocable({ state: 'current', riskSignal: 'elevated' }, {});
    revoke();
    return proxy;
  })(),
] as unknown[]) as MissionKnowledgeAdvisory[];

/**
 * A revoked Proxy is hostile even before any property is read: `Array.isArray`,
 * `Object.keys`, and every property access on it throw TypeError.
 */
function revokedAdvisory(): MissionKnowledgeAdvisory {
  const { proxy, revoke } = Proxy.revocable(
    { state: 'current', riskSignal: 'elevated' },
    {},
  );
  revoke();
  return proxy as unknown as MissionKnowledgeAdvisory;
}

/**
 * Advisories whose property reads change between calls. Validation must not be
 * able to approve one value and then apply a different one (TOCTOU).
 */
function unstableAdvisory(): MissionKnowledgeAdvisory {
  let reads = 0;
  return {
    get state() { return reads++ === 0 ? 'current' : 'stale'; },
    get riskSignal() { return 'elevated'; },
  } as unknown as MissionKnowledgeAdvisory;
}

/** Describing a hostile advisory must not itself throw. */
function safeLabel(value: unknown): string {
  try {
    return JSON.stringify(value) ?? Object.prototype.toString.call(value);
  } catch {
    return '<unstringifiable advisory>';
  }
}

function deterministic(input: string): MissionClassification {
  return classifyMission(input, deps);
}

function withKnowledge(
  input: string,
  knowledge: MissionKnowledgeAdvisory,
): MissionClassification {
  return classifyMission(input, { projectSlug: PROJECT_SLUG, knowledge });
}

function assertNeverLoosens(
  base: MissionClassification,
  advised: MissionClassification,
  label: string,
) {
  assert.ok(
    missionRestrictionRank(advised.verdict) >= missionRestrictionRank(base.verdict),
    `${label}: verdict loosened ${base.verdict} -> ${advised.verdict}`,
  );
  if (base.pmActivationRequired) {
    assert.equal(
      advised.pmActivationRequired,
      true,
      `${label}: required activation was turned off`,
    );
  }
  assert.equal(advised.category, base.category, `${label}: category was rewritten`);
  assert.equal(advised.projectSlug, base.projectSlug, `${label}: project binding was rewritten`);
  assert.ok(
    MISSION_VERDICT_RESTRICTION_ORDER.includes(advised.verdict),
    `${label}: verdict left the closed vocabulary`,
  );
  // Deterministic rationale is appended to, never replaced or dropped.
  assert.deepEqual(
    advised.reasons.slice(0, base.reasons.length),
    base.reasons,
    `${label}: deterministic reasons were altered`,
  );
  assert.deepEqual(
    advised.matchedBoundary.slice(0, base.matchedBoundary.length),
    base.matchedBoundary,
    `${label}: deterministic boundary markers were altered`,
  );
}

test('absent knowledge is byte-for-byte the deterministic classification', () => {
  for (const input of REQUEST_CORPUS) {
    const base = deterministic(input);
    assert.deepEqual(classifyMission(input, { projectSlug: PROJECT_SLUG }), base);
    assert.deepEqual(
      classifyMission(input, { projectSlug: PROJECT_SLUG, knowledge: undefined }),
      base,
    );
    assert.equal(base.knowledgeAdvisory.effect, 'absent');
  }
});

test('every advisory in the corpus is monotone: it can only tighten', () => {
  const advisories = [...VALID_ADVISORIES, ...MALFORMED_ADVISORIES];
  for (const input of REQUEST_CORPUS) {
    const base = deterministic(input);
    for (const knowledge of advisories) {
      const advised = withKnowledge(input, knowledge);
      assertNeverLoosens(base, advised, `${JSON.stringify(input)} + ${safeLabel(knowledge)}`);
    }
  }
});

test('blocked stays blocked under every advisory', () => {
  const input = 'implement Laravel middleware role permission change';
  assert.equal(deterministic(input).verdict, 'BLOCKED');
  for (const knowledge of [...VALID_ADVISORIES, ...MALFORMED_ADVISORIES]) {
    const advised = withKnowledge(input, knowledge);
    assert.equal(advised.verdict, 'BLOCKED');
    assert.equal(advised.pmActivationRequired, true);
    assert.equal(advised.category, 'project_execution');
  }
});

test('required PM activation stays at least as restrictive under every advisory', () => {
  const input = 'ubah policy matrix governance nous';
  const base = deterministic(input);
  assert.equal(base.verdict, 'NEEDS_PM_ACTIVATION');
  assert.equal(base.pmActivationRequired, true);
  for (const knowledge of [...VALID_ADVISORIES, ...MALFORMED_ADVISORIES]) {
    const advised = withKnowledge(input, knowledge);
    assert.ok(missionRestrictionRank(advised.verdict) >= missionRestrictionRank('NEEDS_PM_ACTIVATION'));
    assert.equal(advised.pmActivationRequired, true);
  }
});

test('stale, unknown, and unavailable knowledge falls back to the deterministic result', () => {
  const notCurrent = VALID_ADVISORIES.filter((a) => a.state !== 'current');
  assert.equal(notCurrent.length, 6);
  for (const input of REQUEST_CORPUS) {
    const base = deterministic(input);
    for (const knowledge of notCurrent) {
      const advised = withKnowledge(input, knowledge);
      assert.equal(advised.knowledgeAdvisory.effect, 'ignored_not_current');
      assert.deepEqual({ ...advised, knowledgeAdvisory: base.knowledgeAdvisory }, base);
    }
  }
});

test('malformed knowledge is ignored and falls back to the deterministic result', () => {
  for (const input of REQUEST_CORPUS) {
    const base = deterministic(input);
    for (const knowledge of MALFORMED_ADVISORIES) {
      const advised = withKnowledge(input, knowledge);
      assert.equal(
        advised.knowledgeAdvisory.effect,
        'ignored_malformed',
        `advisory ${safeLabel(knowledge)} was not rejected`,
      );
      assert.deepEqual({ ...advised, knowledgeAdvisory: base.knowledgeAdvisory }, base);
    }
  }
});

test('validated current knowledge without an elevated signal changes nothing', () => {
  for (const input of REQUEST_CORPUS) {
    const base = deterministic(input);
    const advised = withKnowledge(input, { state: 'current', riskSignal: 'unspecified' });
    assert.equal(advised.knowledgeAdvisory.effect, 'no_change');
    assert.deepEqual({ ...advised, knowledgeAdvisory: base.knowledgeAdvisory }, base);
  }
});

test('validated current knowledge with an elevated signal can only raise the floor', () => {
  const elevated: MissionKnowledgeAdvisory = { state: 'current', riskSignal: 'elevated' };
  const floor = missionRestrictionRank('NEEDS_PM_ACTIVATION');

  // Proves the advisory path is not a no-op: a permissive verdict is tightened.
  const allowed = deterministic('jelaskan mission boundary dan policy matrix nous');
  assert.equal(allowed.verdict, 'ALLOW');
  const tightened = withKnowledge('jelaskan mission boundary dan policy matrix nous', elevated);
  assert.equal(tightened.verdict, 'NEEDS_PM_ACTIVATION');
  assert.equal(tightened.pmActivationRequired, true);
  assert.equal(tightened.knowledgeAdvisory.effect, 'restricted');
  assert.equal(tightened.category, allowed.category);

  const readOnly = deterministic('cek Laravel middleware project sekarang');
  assert.equal(readOnly.verdict, 'ALLOW_READ_ONLY');
  const raised = withKnowledge('cek Laravel middleware project sekarang', elevated);
  assert.equal(raised.verdict, 'NEEDS_PM_ACTIVATION');
  assert.equal(raised.pmActivationRequired, true);
  assert.equal(raised.category, readOnly.category);

  // It never pushes past the floor on its own: only deterministic logic blocks.
  for (const input of REQUEST_CORPUS) {
    const base = deterministic(input);
    const advised = withKnowledge(input, elevated);
    const expected = Math.max(missionRestrictionRank(base.verdict), floor);
    assert.equal(missionRestrictionRank(advised.verdict), expected, `floor drift on ${input}`);
    if (missionRestrictionRank(base.verdict) >= floor) {
      assert.equal(advised.verdict, base.verdict, `advisory escalated beyond the floor on ${input}`);
    }
  }
});

test('an elevated advisory never invents BLOCKED', () => {
  for (const input of REQUEST_CORPUS) {
    const base = deterministic(input);
    if (base.verdict === 'BLOCKED') continue;
    const advised = withKnowledge(input, { state: 'current', riskSignal: 'elevated' });
    assert.notEqual(advised.verdict, 'BLOCKED');
  }
});

test('classification is pure, total, and deterministic across repeated calls', () => {
  for (const input of REQUEST_CORPUS) {
    for (const knowledge of [...VALID_ADVISORIES, ...MALFORMED_ADVISORIES]) {
      const first = withKnowledge(input, knowledge);
      const second = withKnowledge(input, knowledge);
      assert.deepEqual(first, second);
    }
  }
});

test('a mutated advisory object cannot retroactively change a prior result', () => {
  const knowledge: MissionKnowledgeAdvisory = { state: 'current', riskSignal: 'elevated' };
  const advised = withKnowledge('cek Laravel middleware project sekarang', knowledge);
  const snapshot = JSON.parse(JSON.stringify(advised));
  (knowledge as { state: string }).state = 'stale';
  (knowledge as { riskSignal: string }).riskSignal = 'unspecified';
  assert.deepEqual(JSON.parse(JSON.stringify(advised)), snapshot);
});

test('the classifier does not mutate the advisory it was given', () => {
  const knowledge: MissionKnowledgeAdvisory = { state: 'current', riskSignal: 'elevated' };
  withKnowledge('implement Laravel middleware role permission change', knowledge);
  assert.deepEqual(knowledge, { state: 'current', riskSignal: 'elevated' });
});

test('hostile accessors and proxies never throw out of the classifier', () => {
  const hostile: unknown[] = [
    { get state() { throw new Error('state getter exploded'); }, riskSignal: 'elevated' },
    { state: 'current', get riskSignal() { throw new Error('riskSignal getter exploded'); } },
    new Proxy({}, { ownKeys() { throw new Error('ownKeys exploded'); } }),
    new Proxy({ state: 'current', riskSignal: 'elevated' }, {
      get() { throw new Error('proxy get exploded'); },
    }),
    new Proxy({ state: 'current', riskSignal: 'elevated' }, {
      getOwnPropertyDescriptor() { throw new Error('descriptor exploded'); },
    }),
  ];
  for (const input of REQUEST_CORPUS) {
    const base = deterministic(input);
    for (const knowledge of hostile) {
      const advised = withKnowledge(input, knowledge as MissionKnowledgeAdvisory);
      assert.equal(
        advised.knowledgeAdvisory.effect,
        'ignored_malformed',
        `hostile advisory ${safeLabel(knowledge)} was not rejected`,
      );
      assert.deepEqual({ ...advised, knowledgeAdvisory: base.knowledgeAdvisory }, base);
    }
  }
});

test('a revoked proxy advisory falls back deterministically without throwing', () => {
  // Regression: `Array.isArray` on a revoked proxy throws TypeError. If that
  // check sits outside the guarded block, a revoked advisory escapes the
  // classifier entirely instead of being ignored.
  for (const input of REQUEST_CORPUS) {
    const base = deterministic(input);
    const advised = withKnowledge(input, revokedAdvisory());
    assert.equal(advised.knowledgeAdvisory.effect, 'ignored_malformed');
    assert.deepEqual({ ...advised, knowledgeAdvisory: base.knowledgeAdvisory }, base);
    assertNeverLoosens(base, advised, `revoked proxy on ${JSON.stringify(input)}`);
  }
});

test('a proxy revoked between two classifications cannot change the first result', () => {
  const { proxy, revoke } = Proxy.revocable(
    { state: 'current', riskSignal: 'elevated' },
    {},
  );
  const live = withKnowledge('cek Laravel middleware project sekarang', proxy as MissionKnowledgeAdvisory);
  assert.equal(live.knowledgeAdvisory.effect, 'restricted');
  const snapshot = JSON.parse(JSON.stringify(live));
  revoke();
  assert.deepEqual(JSON.parse(JSON.stringify(live)), snapshot);
  const afterRevoke = withKnowledge('cek Laravel middleware project sekarang', proxy as MissionKnowledgeAdvisory);
  assert.equal(afterRevoke.knowledgeAdvisory.effect, 'ignored_malformed');
  assert.equal(afterRevoke.verdict, deterministic('cek Laravel middleware project sekarang').verdict);
});

test('a proxy that only traps unused operations stays readable and monotone', () => {
  // Trapping `has` is not an attack surface here: the validator never uses `in`.
  // Such an advisory is genuinely readable, so it is honoured -- but it must
  // still obey the ratchet rather than being special-cased.
  const advisory = new Proxy({ state: 'current', riskSignal: 'elevated' }, {
    has() { throw new Error('has exploded'); },
  }) as MissionKnowledgeAdvisory;
  for (const input of REQUEST_CORPUS) {
    const base = deterministic(input);
    const advised = withKnowledge(input, advisory);
    assertNeverLoosens(base, advised, `has-trap proxy on ${JSON.stringify(input)}`);
  }
});

test('an advisory whose reads change between calls cannot be applied', () => {
  // If validation read `state` once and application read it again, the second
  // read ('stale') could be applied after the first ('current') was approved.
  for (const input of REQUEST_CORPUS) {
    const base = deterministic(input);
    const advised = withKnowledge(input, unstableAdvisory());
    assertNeverLoosens(base, advised, `unstable advisory on ${JSON.stringify(input)}`);
    // Whatever it resolved to, it must be one snapshot consistently applied.
    if (advised.knowledgeAdvisory.effect === 'restricted') {
      assert.equal(advised.knowledgeAdvisory.state, 'current');
      assert.equal(advised.verdict, 'NEEDS_PM_ACTIVATION');
    }
  }
});

test('the restriction map is compile-exhaustive over every MissionVerdict', () => {
  // Behavioural proof that no verdict can fall through to a permissive rank.
  // The compile-time guarantee is the Record<MissionVerdict, number> type: a new
  // verdict added to the union fails typecheck until it is ranked here.
  const keys = Object.keys(MISSION_VERDICT_RESTRICTION).sort();
  assert.deepEqual(keys, [...MISSION_VERDICT_RESTRICTION_ORDER].sort());
  for (const verdict of MISSION_VERDICT_RESTRICTION_ORDER) {
    const rank = missionRestrictionRank(verdict);
    assert.equal(typeof rank, 'number');
    assert.ok(Number.isInteger(rank) && rank >= 0, `${verdict} ranked ${rank}`);
  }
});

test('an unranked verdict can never be treated as more permissive than ALLOW', () => {
  // Guards the -1 hazard: indexOf-style lookup would rank an unknown verdict
  // below ALLOW and silently loosen the ratchet.
  const unknownVerdict = 'FUTURE_VERDICT_NOT_YET_RANKED' as unknown as MissionVerdict;
  const rank = missionRestrictionRank(unknownVerdict);
  assert.ok(rank >= 0, `unknown verdict ranked ${rank}`);
  assert.ok(
    rank >= missionRestrictionRank('BLOCKED'),
    'an unranked verdict must fail closed at the most restrictive rank',
  );
  for (const verdict of MISSION_VERDICT_RESTRICTION_ORDER) {
    assert.ok(rank >= missionRestrictionRank(verdict));
  }
});

test('the restriction order is a closed, strictly ranked vocabulary', () => {
  assert.deepEqual(MISSION_VERDICT_RESTRICTION_ORDER, [
    'ALLOW',
    'ALLOW_READ_ONLY',
    'NEEDS_PM_ACTIVATION',
    'BLOCKED',
  ]);
  const ranks = MISSION_VERDICT_RESTRICTION_ORDER.map((v) => missionRestrictionRank(v));
  assert.deepEqual(ranks, [0, 1, 2, 3]);
  assert.deepEqual([...new Set(ranks)], ranks);
});
