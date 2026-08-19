import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AUTHORIZE_ACTION_TOOL,
  createAuthorizeActionHandler,
} from '../facades/authorize-action.js';
import {
  ROUTE_REQUEST_TOOL,
  createRouteRequestHandler,
} from '../facades/route-request.js';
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
    { verdict: 'allowed', input: 'git status' },
  );
  assert.deepEqual(
    await facade({ mode: 'action', action: 'npm install left-pad' }),
    { verdict: 'needs_pm_review', input: 'npm install left-pad' },
  );
  assert.deepEqual(
    await facade({ mode: 'action', action: 'review repository' }),
    { verdict: 'allowed', input: 'review repository' },
  );
});

test('authorize_action directly supports mission and runtime modes', async () => {
  const facade = createAuthorizeActionHandler(fakeContext());
  const mission = await facade({ mode: 'mission', question: 'review architecture' });
  const runtime = await facade({ mode: 'runtime' });
  assert.equal(typeof mission, 'object');
  assert.equal(typeof runtime, 'object');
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
