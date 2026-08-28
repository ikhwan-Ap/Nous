import assert from 'node:assert/strict';
import test from 'node:test';
import {
  mapOverviewToTaskRecords,
  TASK_RECORD_MAPPING_CONTRACT,
} from '../task-record-mapping.js';

const LIFECYCLE_PROJECT_ID = 'nous.main';
const KNOWLEDGE_PROJECT_ID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const KNOWLEDGE_ID = `know_${'9'.repeat(32)}`;

function overview(overrides: Record<string, unknown> = {}) {
  return {
    contractVersion: 'knowledge_overview/v2',
    projectId: KNOWLEDGE_PROJECT_ID,
    items: [{
      projectId: KNOWLEDGE_PROJECT_ID,
      knowledgeId: KNOWLEDGE_ID,
      contextId: 'ctx.core',
      knowledgeKind: 'constraint',
      normalizedLocalKey: 'bounded_worktrees',
      outcome: 'answered',
      versionNo: 3,
      tier: 'A',
      reviewerClearance: 'user',
      durableAuthority: true,
      statementDigest: '9'.repeat(64),
      sourceDigest: '8'.repeat(64),
      blocksAcceptance: false,
      authorityClass: 'descriptive_knowledge',
    }],
    degraded: [],
    attention: 'none',
    consideredCount: 1,
    authoritativeCount: 1,
    degradedCount: 0,
    truncated: false,
    truncationReason: null,
    ...overrides,
  };
}

test('task mapping adds only current state to the accepted P2 record', () => {
  const result = mapOverviewToTaskRecords({
    lifecycleProjectId: LIFECYCLE_PROJECT_ID,
    overview: overview() as never,
  });
  assert.equal(result.ok, true);
  if (!result.ok) throw new Error('expected task mapping');
  assert.equal(result.value.contractVersion, TASK_RECORD_MAPPING_CONTRACT);
  assert.deepEqual(result.value.records, [{
    projectId: LIFECYCLE_PROJECT_ID,
    recordId: KNOWLEDGE_ID,
    version: 3,
    digest: '9'.repeat(64),
    priority: 'P2',
    authorityClass: 'descriptive_knowledge',
    inclusionReasons: ['exact_knowledge'],
    state: 'current',
  }]);
  assert.doesNotMatch(JSON.stringify(result), new RegExp(KNOWLEDGE_PROJECT_ID, 'i'));
});

test('task mapping preserves orientation mapper refusals', () => {
  for (const bad of [
    { lifecycleProjectId: KNOWLEDGE_PROJECT_ID, overview: overview() },
    { lifecycleProjectId: LIFECYCLE_PROJECT_ID, overview: { contractVersion: 'knowledge_overview/v2' } },
    { lifecycleProjectId: LIFECYCLE_PROJECT_ID, overview: overview({ projectId: 'foreign' }) },
  ]) {
    assert.deepEqual(mapOverviewToTaskRecords(bad as never), {
      ok: false,
      code: 'mapping_input_invalid',
    });
  }
});
