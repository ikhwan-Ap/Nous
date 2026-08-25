import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AUTHORIZE_ACTION_ADVISORY,
  AUTHORIZE_ACTION_TOOL,
  createAuthorizeActionHandler,
} from '../facades/authorize-action.js';
import {
  ROUTE_REQUEST_TOOL,
  createRouteRequestHandler,
} from '../facades/route-request.js';
import { cliGate } from '../../lib/tools/action-gate.js';
import {
  classifyMission,
  missionRestrictionRank,
  type MissionKnowledgeAdvisory,
  type MissionVerdict,
} from '../../lib/tools/mission-classifier.js';
import { detectSignal } from '../../lib/tools/signal-detector.js';
import type { McpHandlerContext } from '../handler-context.js';
import { createToolRegistry } from '../tool-registry.js';

/** A well-formed advisory that the classifier's ratchet accepts and acts on. */
const ELEVATED: MissionKnowledgeAdvisory = { state: 'current', riskSignal: 'elevated' };

function fakeContext() {
  return {
    nousRoot: '.',
    monorepoRoot: '.',
    projectSlug: 'nous',
    artifactRegistry: {} as McpHandlerContext['artifactRegistry'],
    resolveMissionKnowledgeAdvisory: () => undefined,
  };
}

test('route_request directly supports detect, classify, and reconcile', async () => {
  const facade = createRouteRequestHandler(fakeContext());
  const detected = await facade({
    mode: 'detect',
    question: 'review the lifecycle architecture',
  }) as Record<string, unknown>;
  assert.equal(typeof detected.timestamp, 'number');

  const classified = await facade({
    mode: 'classify',
    question: 'cek nous lifecycle',
    manualOverride: 'nous',
  }) as Record<string, unknown>;
  assert.equal(typeof classified, 'object');

  const reconciled = await facade({
    mode: 'reconcile',
    question: 'audit authorization',
    evidenceHits: [],
  }) as Record<string, unknown>;
  assert.equal(typeof reconciled, 'object');
});

test('authorize_action evaluates actions without project-specific flow maps', async () => {
  const facade = createAuthorizeActionHandler(fakeContext());

  assert.deepEqual(
    await facade({ mode: 'action', action: 'git status' }),
    {
      verdict: 'allowed',
      input: 'git status',
      advisory: AUTHORIZE_ACTION_ADVISORY,
    },
  );
  assert.deepEqual(
    await facade({ mode: 'action', action: 'npm install left-pad' }),
    {
      verdict: 'needs_pm_review',
      input: 'npm install left-pad',
      advisory: AUTHORIZE_ACTION_ADVISORY,
    },
  );
  assert.deepEqual(
    await facade({ mode: 'action', action: 'review repository' }),
    {
      verdict: 'allowed',
      input: 'review repository',
      advisory: AUTHORIZE_ACTION_ADVISORY,
    },
  );
});

// A verdict string alone reads like an enforcement decision. Per AGENTS.md the
// host permission system owns enforcement and PM owns approval, so both
// classifying modes must carry that fact in-band rather than by convention.
test('authorize_action marks action and mission verdicts advisory, unenforced, and host-owned', async () => {
  const facade = createAuthorizeActionHandler(fakeContext());

  assert.deepEqual(AUTHORIZE_ACTION_ADVISORY, {
    authoritative: false,
    enforced: false,
    enforcementAuthority: 'host_permission_system',
    approvalAuthority: 'pm',
  });

  const action = await facade({
    mode: 'action',
    action: 'update RBAC role mapping',
  }) as Record<string, unknown>;
  assert.deepEqual(action.advisory, AUTHORIZE_ACTION_ADVISORY);

  const mission = await facade({
    mode: 'mission',
    question: 'execute the Nous framework migration',
  }) as Record<string, unknown>;
  assert.deepEqual(mission.advisory, AUTHORIZE_ACTION_ADVISORY);
});

// The advisory block is metadata only: stripping it must reproduce byte-for-byte
// what the underlying deterministic classifiers return, so verdict semantics are
// provably unchanged rather than merely asserted against hand-picked values.
test('authorize_action advisory metadata leaves verdict semantics unchanged', async () => {
  const ctx = fakeContext();
  const facade = createAuthorizeActionHandler(ctx);

  for (const action of [
    'git status',
    'npm install left-pad',
    'rm -rf /',
    'update RBAC role mapping',
  ]) {
    const { advisory, ...rest } = await facade({
      mode: 'action',
      action,
    }) as Record<string, unknown>;
    assert.deepEqual(rest, { verdict: cliGate(action), input: action }, action);
    assert.deepEqual(advisory, AUTHORIZE_ACTION_ADVISORY, action);
  }

  for (const question of [
    'review architecture',
    'execute the Nous framework migration',
    'implement Laravel middleware role permission change',
    'apply the tenant isolation schema migration',
  ]) {
    const { advisory, ...rest } = await facade({
      mode: 'mission',
      question,
    }) as Record<string, unknown>;
    assert.deepEqual(
      rest,
      classifyMission(question, { projectSlug: ctx.projectSlug }),
      question,
    );
    assert.deepEqual(advisory, AUTHORIZE_ACTION_ADVISORY, question);
  }
});

// The advisory block is shared by reference with every classifying response, so
// a single consumer mutation would silently rewrite the enforcement/approval
// framing of every later verdict. It must be immutable at runtime.
test('authorize_action advisory is frozen and one consumer cannot poison later responses', async () => {
  const facade = createAuthorizeActionHandler(fakeContext());
  const baseline = {
    authoritative: false,
    enforced: false,
    enforcementAuthority: 'host_permission_system',
    approvalAuthority: 'pm',
  };

  const first = await facade({
    mode: 'action',
    action: 'git status',
  }) as Record<string, unknown>;
  // Bind the mutation target before asserting: `assert.deepEqual` narrows its
  // operand, and a narrowed advisory type would hide the delete/new-key cases.
  const received = first.advisory as Record<string, unknown>;
  assert.deepEqual(first.advisory, baseline);

  // A consumer tries to rewrite the advisory it was handed. The dangerous
  // rewrites are the ones that would make an advisory verdict read as enforced
  // or move approval authority away from PM.
  assert.equal(Object.isFrozen(AUTHORIZE_ACTION_ADVISORY), true);
  assert.throws(() => { received.enforced = true; }, TypeError);
  assert.throws(() => { received.authoritative = true; }, TypeError);
  assert.throws(() => { received.approvalAuthority = 'caller'; }, TypeError);
  assert.throws(() => { received.enforcementAuthority = 'nous'; }, TypeError);
  assert.throws(() => { delete received.enforced; }, TypeError);
  assert.throws(() => { received.injected = 'value'; }, TypeError);

  // The canonical export and every subsequent response stay untouched.
  assert.deepEqual(AUTHORIZE_ACTION_ADVISORY, baseline);
  const laterAction = await facade({
    mode: 'action',
    action: 'npm install left-pad',
  }) as Record<string, unknown>;
  assert.deepEqual(laterAction.advisory, baseline);
  const laterMission = await facade({
    mode: 'mission',
    question: 'execute the Nous framework migration',
  }) as Record<string, unknown>;
  assert.deepEqual(laterMission.advisory, baseline);
});

test('authorize_action directly supports mission and runtime modes', async () => {
  const facade = createAuthorizeActionHandler(fakeContext());
  const mission = await facade({ mode: 'mission', question: 'review architecture' });
  const runtime = await facade({ mode: 'runtime' });
  assert.equal(typeof mission, 'object');
  assert.equal(typeof runtime, 'object');
});

// Runtime state is a state report, not a classification verdict, so it must not
// grow the advisory block.
test('authorize_action leaves runtime state reporting untouched', async () => {
  const facade = createAuthorizeActionHandler(fakeContext());
  const runtime = await facade({ mode: 'runtime' }) as Record<string, unknown>;
  assert.equal('advisory' in runtime, false);
  assert.equal(typeof runtime.runtime, 'string');
});

test('authorize_action ignores caller-controlled PM approval', async () => {
  const facade = createAuthorizeActionHandler(fakeContext());
  const question = 'execute the Nous framework migration';

  assert.deepEqual(
    await facade({ mode: 'mission', question, pmApproved: true }),
    await facade({ mode: 'mission', question, pmApproved: false }),
  );
  assert.equal(
    'pmApproved' in AUTHORIZE_ACTION_TOOL.inputSchema.properties,
    false,
  );
});

test('control facades reject unknown modes and remain runtime-inert', () => {
  const ctx = fakeContext();
  assert.throws(
    () => createRouteRequestHandler(ctx)({ mode: 'unknown' }),
    /mode must be one of detect, classify, reconcile/,
  );
  assert.throws(
    () => createAuthorizeActionHandler(ctx)({ mode: 'unknown' }),
    /mode must be one of action, mission, runtime/,
  );

  const registry = createToolRegistry(
    [ROUTE_REQUEST_TOOL, AUTHORIZE_ACTION_TOOL],
    {
      route_request: createRouteRequestHandler(ctx),
      authorize_action: createAuthorizeActionHandler(ctx),
    },
  );
  assert.deepEqual(
    Object.keys(registry),
    ['route_request', 'authorize_action'],
  );
});

// Both live `classifyMission` consumers must be able to receive the bounded
// advisory. Without an injectable seam the production caller could only be
// wired by reaching into module state, which no test could pin.
test('both classifying consumers accept an injected mission knowledge advisory', async () => {
  const ctx = {
    ...fakeContext(),
    // Non-optional in production; injected here so the test pins the seam rather
    // than the environment.
    resolveMissionKnowledgeAdvisory: () => ELEVATED,
  };

  // authorize_action mission mode: the floor is raised, and the deterministic
  // result is exactly what the classifier returns for the same advisory.
  const mission = await createAuthorizeActionHandler(ctx)({
    mode: 'mission',
    question: 'cek Laravel middleware project sekarang',
  }) as Record<string, unknown>;
  const { advisory, ...rest } = mission;
  assert.deepEqual(
    rest,
    classifyMission('cek Laravel middleware project sekarang', {
      projectSlug: ctx.projectSlug,
      knowledge: ELEVATED,
    }),
  );
  assert.equal(rest.verdict, 'NEEDS_PM_ACTIVATION');
  assert.deepEqual(advisory, AUTHORIZE_ACTION_ADVISORY);

  // route_request detect mode: the raised verdict reaches the signal detector,
  // which is the only way the advisory can affect routing.
  const detected = await createRouteRequestHandler(ctx)({
    mode: 'detect',
    question: 'cek Laravel middleware project sekarang',
  }) as Record<string, unknown>;
  assert.equal(detected.tier, 'SIGNAL_CRITICAL');
});

// Default-off is the contract: with no resolver and no flag, every byte of both
// consumers' output must equal what they return today.
test('absent advisory leaves both consumers byte-identical to deterministic output', async () => {
  const ctx = fakeContext();
  const authorize = createAuthorizeActionHandler(ctx);
  const route = createRouteRequestHandler(ctx);

  for (const question of [
    'review architecture',
    'execute the Nous framework migration',
    'cek Laravel middleware project sekarang',
    'implement Laravel middleware role permission change',
  ]) {
    const { advisory, ...rest } = await authorize({
      mode: 'mission',
      question,
    }) as Record<string, unknown>;
    assert.deepEqual(rest, classifyMission(question, { projectSlug: ctx.projectSlug }), question);
    assert.deepEqual(advisory, AUTHORIZE_ACTION_ADVISORY, question);
    // No advisory was even sought.
    assert.equal(
      (rest.knowledgeAdvisory as Record<string, unknown>).effect,
      'absent',
      question,
    );

    const detected = await route({ mode: 'detect', question }) as Record<string, unknown>;
    const expected = detectSignal({
      question,
      inputSize: question.length,
      mission: classifyMission(question, { projectSlug: ctx.projectSlug }),
      projectSlug: ctx.projectSlug,
      sessionToken: 'mcp',
    });
    assert.equal(detected.tier, expected.tier, question);
    assert.equal(detected.lane, expected.lane, question);
    assert.equal(detected.shouldCompress, expected.shouldCompress, question);
  }
});

// A resolver that throws, or returns something outside the closed vocabulary,
// must not be able to crash a verdict surface or loosen a verdict.
test('a hostile advisory resolver cannot break or loosen either consumer', async () => {
  const hostile = [
    () => { throw new Error('resolver exploded'); },
    () => ({ state: 'current', riskSignal: 'lowered' }),
    () => ({ state: 'current', riskSignal: 'elevated', verdict: 'ALLOW' }),
    () => 'current',
    () => null,
  ];

  for (const resolveMissionKnowledgeAdvisory of hostile) {
    const ctx = { ...fakeContext(), resolveMissionKnowledgeAdvisory: resolveMissionKnowledgeAdvisory as never };
    for (const question of ['review architecture', 'cek Laravel middleware project sekarang']) {
      const base = classifyMission(question, { projectSlug: ctx.projectSlug });
      const { advisory: _a, ...rest } = await createAuthorizeActionHandler(ctx)({
        mode: 'mission',
        question,
      }) as Record<string, unknown>;
      assert.ok(
        missionRestrictionRank(rest.verdict as MissionVerdict)
          >= missionRestrictionRank(base.verdict),
        `${question}: verdict loosened`,
      );
      assert.equal(rest.category, base.category, question);
      // The detect consumer survives the same resolver.
      const detected = await createRouteRequestHandler(ctx)({
        mode: 'detect',
        question,
      }) as Record<string, unknown>;
      assert.equal(typeof detected.tier, 'string', question);
    }
  }
});

// The advisory belongs to mission classification only. The two modes that never
// classified a mission must not gain a knowledge read.
test('route classify and reconcile modes never consult the advisory', async () => {
  let calls = 0;
  const ctx = {
    ...fakeContext(),
    resolveMissionKnowledgeAdvisory: () => { calls++; return ELEVATED; },
  };
  const route = createRouteRequestHandler(ctx);

  await route({ mode: 'classify', question: 'cek nous lifecycle', manualOverride: 'nous' });
  await route({ mode: 'reconcile', question: 'audit authorization', evidenceHits: [] });
  assert.equal(calls, 0, 'classify/reconcile consulted the knowledge advisory');

  await route({ mode: 'detect', question: 'cek nous lifecycle' });
  assert.equal(calls, 1, 'detect mode must consult it exactly once');
});

// authorize_action's non-classifying modes are equally out of scope.
test('authorize_action action and runtime modes never consult the advisory', async () => {
  let calls = 0;
  const ctx = {
    ...fakeContext(),
    resolveMissionKnowledgeAdvisory: () => { calls++; return ELEVATED; },
  };
  const facade = createAuthorizeActionHandler(ctx);

  await facade({ mode: 'action', action: 'git status' });
  await facade({ mode: 'runtime' });
  assert.equal(calls, 0, 'a non-classifying mode consulted the knowledge advisory');

  await facade({ mode: 'mission', question: 'review architecture' });
  assert.equal(calls, 1, 'mission mode must consult it exactly once');
});
