import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { buildContextPack, summarizeContextPack, type ContextPackRole } from '../context/context-pack.js';
import { routeTask } from '../tools/task-router.js';

function fakeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'hermes-compose-'));
  mkdirSync(join(root, 'projects', 'my-monorepo', 'business_flow_briefs'), { recursive: true });
  writeFileSync(
    join(root, 'projects', 'my-monorepo', 'business_flow_briefs', 'rbac.md'),
    '# RBAC\nRole cashier permission policy scope tenant branch.\n',
  );
  writeFileSync(join(root, 'TASK_LEDGER.md'), '## Project Tasks\n');
  writeFileSync(join(root, 'FINAL_DECISIONS.md'), '## Decisions\n');
  return root;
}

function composeContext(root: string, question: string, role: ContextPackRole = 'planner') {
  const pack = buildContextPack({ hermesRoot: root, projectSlug: 'my-monorepo', userInput: question, role });
  const route = routeTask({
    userInput: question,
    mission: pack.mission.classification,
    evidence: pack.evidence.hits,
    memoryHit: false,
  });
  return {
    summary: summarizeContextPack(pack),
    mission: pack.mission.classification,
    posture: pack.mission.classification.responsePosture,
    authority: pack.authority,
    scope: pack.mission.scope.mode,
    evidenceCount: pack.evidence.hits.length,
    confidenceBase: pack.evidence.confidenceBase,
    route: {
      complexity: route.complexity,
      primaryRole: route.primaryRole,
      escalateTo: route.escalateTo,
      maxIterations: route.maxIterations,
      verdict: route.verdict,
      reason: route.reason,
    },
  };
}

test('compose_context: read-only RBAC question returns a routing plan with summary', () => {
  const root = fakeRoot();
  const out = composeContext(root, 'cek rbac cashier role permissions');
  assert.match(out.summary, /Mission:/);
  assert.equal(out.mission.verdict, 'ALLOW_READ_ONLY');
  assert.ok(out.route.complexity);
  assert.notEqual(out.route.verdict, 'blocked');
  assert.equal(typeof out.evidenceCount, 'number');
});

test('compose_context: execution intent yields blocked verdict + architect route', () => {
  const root = fakeRoot();
  const out = composeContext(root, 'kerjakan C-016 sekarang implement role.seed.js');
  assert.equal(out.mission.verdict, 'BLOCKED');
  assert.equal(out.route.complexity, 'execution');
  assert.equal(out.route.verdict, 'blocked');
  assert.equal(out.authority.pmActivationRequired, true);
});

test('compose_context: deep reasoning question routes to architect (high complexity)', () => {
  const root = fakeRoot();
  const out = composeContext(root, 'brainstorm rancang ulang arsitektur multi-tenant SmartPOS');
  assert.equal(out.route.complexity, 'high');
  assert.equal(out.route.primaryRole, 'architect');
});

test('compose_context: authority always carries forbidden actions (safety contract)', () => {
  const root = fakeRoot();
  const out = composeContext(root, 'review notifikasi');
  assert.ok(out.authority.forbiddenActions.includes('autonomous_execution'));
  assert.ok(out.authority.forbiddenActions.includes('enable_runtime'));
});
