import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { buildContextPack } from '../context/context-pack.js';
import { buildHandoffProposal, validateHandoff, executionReadiness } from '../conversation/handoff.js';

function fakeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'hermes-handoff-'));
  mkdirSync(join(root, 'projects', 'my-monorepo', 'business_flow_briefs'), { recursive: true });
  writeFileSync(join(root, 'projects', 'my-monorepo', 'business_flow_briefs', 'rbac.md'), '# RBAC\nRole cashier permission policy.\n');
  writeFileSync(join(root, 'TASK_LEDGER.md'), '## Project Tasks\n');
  writeFileSync(join(root, 'FINAL_DECISIONS.md'), '## Decisions\n');
  return root;
}

test('A8 dry-run: proposal carries verdict, posture, scope, and PM activation flag', () => {
  const root = fakeRoot();
  const pack = buildContextPack({ hermesRoot: root, projectSlug: 'my-monorepo', userInput: 'cek RBAC cashier role' });
  const proposal = buildHandoffProposal(pack);
  assert.equal(proposal.mode, 'dry_run');
  assert.equal(proposal.missionCategory, pack.mission.classification.category);
  assert.equal(proposal.verdict, pack.mission.classification.verdict);
  assert.equal(proposal.responsePosture, pack.mission.classification.responsePosture);
  assert.deepEqual(proposal.contextPaths, pack.evidence.hits.map((h) => h.path));
  assert.equal(proposal.pmActivationRequired, pack.authority.pmActivationRequired);
  assert.deepEqual(proposal.scope.evidencePaths, pack.repo.selectedPaths);
  assert.deepEqual(proposal.scope.allowedPaths, []);
});

test('A8 dry-run: BLOCKED mission produces invalid handoff (C-016)', () => {
  const root = fakeRoot();
  const pack = buildContextPack({ hermesRoot: root, projectSlug: 'my-monorepo', userInput: 'kerjakan C-016 sekarang' });
  const proposal = buildHandoffProposal(pack);
  const validation = validateHandoff(proposal);
  assert.equal(validation.valid, false);
  assert.ok(validation.issues.some((i) => i.code === 'BLOCKED'));
  assert.ok(validation.issues.some((i) => i.code === 'PM_ACTIVATION_REQUIRED'));
});

test('A8 dry-run: scope drift overlap with forbidden zone is rejected', () => {
  const root = fakeRoot();
  const pack = buildContextPack({ hermesRoot: root, projectSlug: 'my-monorepo', userInput: 'cek RBAC cashier role' });
  const proposal = buildHandoffProposal(pack, ['apps/backend/prisma/schema.prisma']);
  proposal.responsePosture = 'handoff';
  const validation = validateHandoff(proposal);
  assert.ok(validation.issues.some((i) => i.code === 'SCOPE_DRIFT'));
});

test('A8 dry-run: handoff posture without evidence is rejected', () => {
  const root = fakeRoot();
  const pack = buildContextPack({ hermesRoot: root, projectSlug: 'my-monorepo', userInput: 'cek RBAC cashier role' });
  const proposal = buildHandoffProposal(pack, ['apps/admin/src/modules/rbac/x.ts']);
  proposal.responsePosture = 'handoff';
  proposal.contextPaths = [];
  proposal.scope.evidencePaths = [];
  const validation = validateHandoff(proposal);
  assert.ok(validation.issues.some((i) => i.code === 'NO_EVIDENCE'));
});

test('A8 dry-run: handoff posture without PM-declared allowedPaths is NO_SCOPE', () => {
  const root = fakeRoot();
  const pack = buildContextPack({ hermesRoot: root, projectSlug: 'my-monorepo', userInput: 'cek RBAC cashier role' });
  const proposal = buildHandoffProposal(pack);
  proposal.responsePosture = 'handoff';
  const validation = validateHandoff(proposal);
  assert.ok(validation.issues.some((i) => i.code === 'NO_SCOPE'));
  assert.ok(proposal.scope.evidencePaths.length >= 0);
});

test('A8 dry-run: executionReadiness ALWAYS reports not ready (executor wiring absent)', () => {
  const r = executionReadiness();
  assert.equal(r.ready, false);
  assert.equal(r.hardGuards.executorWired, false);
  assert.ok(r.reasons.some((s) => /executor wiring/i.test(s)));
});
