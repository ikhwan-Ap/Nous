import assert from 'node:assert/strict';
import test from 'node:test';
import { runLifecycleWorkerOnce, type LifecycleWorkerDeps } from '../lifecycle-worker.js';

type Call = { lane: string; input: Record<string, unknown> };
function deps(calls: Call[], overview: unknown = null): LifecycleWorkerDeps {
  const unused = async () => { throw new Error('unrelated lane must not run'); };
  return {
    projectLifecycle: unused, projectInvalidations: unused, repairWorkspace: unused,
    projectMilestones: unused, projectRetention: unused, projectPayloadJanitor: unused,
    projectCompiledContextJanitor: unused,
    projectGraphifySchedule: unused, projectGraphifyPublication: unused, projectMainResume: unused,
    projectEvidencePublication: unused, projectEvidenceRecovery: unused,
    projectKnowledge: unused, projectKnowledgePublication: unused, projectKnowledgeReconciliation: unused,
    resolveKnowledgeOverview: (async () => {
      calls.push({ lane: 'overview', input: {} });
      if (overview instanceof Error) throw overview;
      return overview;
    }) as never,
    projectOrientation: (async (input: Record<string, unknown>) => {
      calls.push({ lane: 'publish', input });
      return { ok: true, status: 'published', workUnits: 1 };
    }) as never,
    // Regression trap: the old project-only lane calls this and fails. After
    // separation it is not a dependency and must never be consulted.
    ...{ composeMandatoryOrientation: async () => { throw new Error('unbound project has no task'); } },
  };
}
const run = (workerDeps: LifecycleWorkerDeps) => runLifecycleWorkerOnce({
  databaseUrl: 'postgres://isolated-test', nousRoot: 'D:/repo',
  projectId: 'life-1', registeredProjectSlug: 'nous', lane: 'orientation_projection', limit: 25,
}, workerDeps);

test('project-only orientation publishes navigation without compiling an unselected task', async () => {
  const calls: Call[] = [];
  const result = await run(deps(calls));
  assert.equal(result.ok, true);
  assert.deepEqual(calls.map((call) => call.lane), ['overview', 'publish']);
  assert.equal(calls[1].input.mandatoryOrientation, null);
  assert.equal(calls[1].input.projectId, 'life-1');
  assert.equal(calls[1].input.registeredProjectSlug, 'nous');
});

test('project overview preserves precomputed K4 metadata without making it a task floor', async () => {
  const calls: Call[] = [];
  const overview = { contractVersion: 'knowledge_overview/v2' };
  assert.equal((await run(deps(calls, {
    overview, knowledgeProjectId: '11111111-2222-3333-4444-555555555555', listingTruncated: true,
  }))).ok, true);
  assert.equal(calls[1].input.knowledgeOverview, overview);
  assert.equal(calls[1].input.knowledgeListingTruncated, true);
  assert.equal(calls[1].input.mandatoryOrientation, null);
});

test('optional knowledge outage does not hide project navigation', async () => {
  const calls: Call[] = [];
  assert.equal((await run(deps(calls, new Error('unavailable')))).ok, true);
  assert.equal(calls[1].input.knowledgeOverview, undefined);
  assert.equal(calls[1].input.mandatoryOrientation, null);
});
