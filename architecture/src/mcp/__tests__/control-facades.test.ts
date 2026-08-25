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
import { classifyMission } from '../../lib/tools/mission-classifier.js';
import type { McpHandlerContext } from '../handler-context.js';
import { createToolRegistry } from '../tool-registry.js';

function fakeContext() {
  return {
    nousRoot: '.',
    monorepoRoot: '.',
    projectSlug: 'nous',
    artifactRegistry: {} as McpHandlerContext['artifactRegistry'],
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
