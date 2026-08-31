import assert from 'node:assert/strict';
import test from 'node:test';
import {
  runLifecycleWorkerOnce,
  type LifecycleWorkerDeps,
} from '../lifecycle-worker.js';

/**
 * `input` is the composer's first argument (identity and connection); `options`
 * is its second (the already-resolved overview and any bound override). Both are
 * recorded because the lane must get BOTH right.
 */
type Call = {
  lane: string;
  input: Record<string, unknown>;
  options?: Record<string, unknown>;
};

const PROJECT_ID = 'life-1';
const SLUG = 'nous';

function compiledProjection() {
  return {
    contractVersion: 'context_mandatory_orientation_projection/v1',
    watermark: '9007199254740993',
    compiled: {
      contractVersion: 'context_orientation/v1',
      projectId: PROJECT_ID,
      purpose: 'orientation',
      sourceStateDigest: 'sha256:' + 'a'.repeat(64),
      compilerVersion: 'orientation-compiler/1.0.0',
      rendererVersion: 'orientation-renderer/1.0.0',
      limits: { maxBytes: 16 * 1024 },
      records: [{
        projectId: PROJECT_ID,
        recordId: 'rec-task',
        version: 1,
        digest: 'b'.repeat(64),
        priority: 'P0',
        authorityClass: 'lifecycle_state',
        inclusionReasons: ['active_task'],
      }],
      digest: 'd'.repeat(64),
      bytes: 220,
      consideredCount: 1,
      uniqueCount: 1,
      selectedCount: 1,
      droppedOptionalCount: 0,
      droppedOptionalPriorities: [],
    },
  };
}

/**
 * Minimal deps. Only the orientation lane and its two providers matter here;
 * every other lane is a no-op because this suite runs `orientation_projection`
 * alone.
 */
function deps(
  calls: Call[],
  overrides: Partial<LifecycleWorkerDeps> = {},
): LifecycleWorkerDeps {
  const unused = async () => { throw new Error('lane must not run in this suite'); };
  return {
    projectLifecycle: unused as never,
    projectInvalidations: unused as never,
    repairWorkspace: unused as never,
    projectMilestones: unused as never,
    projectRetention: unused as never,
    projectPayloadJanitor: unused as never,
    projectGraphifySchedule: unused as never,
    projectGraphifyPublication: unused as never,
    projectMainResume: unused as never,
    projectEvidencePublication: unused as never,
    projectEvidenceRecovery: unused as never,
    projectKnowledge: unused as never,
    projectKnowledgePublication: unused as never,
    projectKnowledgeReconciliation: unused as never,
    projectOrientation: (async (input: Record<string, unknown>) => {
      calls.push({ lane: 'orientation_projection', input });
      return {
        ok: true,
        status: 'published',
        workUnits: 1,
        inputDigest: 'sha256:' + 'a'.repeat(64),
        markdownDigest: 'sha256:' + 'b'.repeat(64),
      };
    }) as never,
    resolveKnowledgeOverview: (async () => {
      calls.push({ lane: 'resolve_knowledge_overview', input: {} });
      return null;
    }) as never,
    composeMandatoryOrientation: (async (
      input: Record<string, unknown>,
      options: Record<string, unknown>,
    ) => {
      calls.push({ lane: 'compose_mandatory_orientation', input, options });
      return null;
    }) as never,
    ...overrides,
  };
}

function run(workerDeps: LifecycleWorkerDeps) {
  return runLifecycleWorkerOnce({
    databaseUrl: 'postgres://isolated-test',
    nousRoot: 'D:/repo',
    projectId: PROJECT_ID,
    registeredProjectSlug: SLUG,
    lane: 'orientation_projection',
    limit: 25,
  }, workerDeps);
}

// ---------------------------------------------------------------------------
// Disabled — ordinary lane behavior, nothing published
// ---------------------------------------------------------------------------

test('a disabled mandatory lane keeps ordinary orientation behavior', async () => {
  const calls: Call[] = [];
  const result = await run(deps(calls));
  assert.deepEqual(result, {
    ok: true,
    lanes: [{ lane: 'orientation_projection', status: 'ok', workUnits: 1 }],
  });
  const orientation = calls.find((call) => call.lane === 'orientation_projection');
  assert.ok(orientation);
  // Null crosses explicitly, so the worker publishes `mandatoryOrientation: null`.
  assert.equal(orientation.input.mandatoryOrientation, null);
});

test('the composer receives the lifecycle TEXT id and the worker database url', async () => {
  const calls: Call[] = [];
  await run(deps(calls));
  const composed = calls.find((call) => call.lane === 'compose_mandatory_orientation');
  assert.ok(composed, 'the composer must be invoked so it can check its own flag');
  // Lifecycle identity is TEXT and stays TEXT; the registered slug is not it.
  assert.equal(composed.input.projectId, PROJECT_ID);
  assert.notEqual(composed.input.projectId, SLUG);
  assert.equal(composed.input.databaseUrl, 'postgres://isolated-test');
});

// ---------------------------------------------------------------------------
// Ordering — the optional K4 overview is resolved BEFORE the composer
// ---------------------------------------------------------------------------

test('the K4 overview resolves before the composer, and is handed to it', async () => {
  const calls: Call[] = [];
  const overview = { contractVersion: 'knowledge_overview/v2' };
  await run(deps(calls, {
    resolveKnowledgeOverview: (async () => {
      calls.push({ lane: 'resolve_knowledge_overview', input: {} });
      return {
        overview,
        knowledgeProjectId: '11111111-2222-3333-4444-555555555555',
        listingTruncated: false,
      };
    }) as never,
  }));
  const overviewIndex = calls.findIndex((call) => call.lane === 'resolve_knowledge_overview');
  const composerIndex = calls.findIndex((call) => call.lane === 'compose_mandatory_orientation');
  assert.notEqual(overviewIndex, -1);
  assert.notEqual(composerIndex, -1);
  // The compiler maps an ALREADY-RESOLVED overview to P2. Resolving it after
  // the composer ran would silently drop the whole P2 tier.
  assert.ok(overviewIndex < composerIndex, 'overview must resolve before composition');
  assert.equal(calls[composerIndex].options?.knowledgeOverview, overview);
});

test('a K4 overview failure stays fail-soft and never fails the lane', async () => {
  const calls: Call[] = [];
  const result = await run(deps(calls, {
    resolveKnowledgeOverview: (async () => {
      calls.push({ lane: 'resolve_knowledge_overview', input: {} });
      throw new Error('knowledge lane unreachable');
    }) as never,
  }));
  // The overview is an OPTIONAL non-authoritative summary; it must not make
  // lifecycle orientation unavailable.
  assert.equal(result.ok, true);
  const composed = calls.find((call) => call.lane === 'compose_mandatory_orientation');
  assert.ok(composed);
  assert.equal(composed.options?.knowledgeOverview, undefined);
});

// ---------------------------------------------------------------------------
// Enabled — the compiled body reaches the projection worker
// ---------------------------------------------------------------------------

test('a compiled projection is handed to the orientation worker whole', async () => {
  const calls: Call[] = [];
  const projection = compiledProjection();
  const result = await run(deps(calls, {
    composeMandatoryOrientation: (async (input: Record<string, unknown>) => {
      calls.push({ lane: 'compose_mandatory_orientation', input });
      return projection;
    }) as never,
  }));
  assert.equal(result.ok, true);
  const orientation = calls.find((call) => call.lane === 'orientation_projection');
  assert.ok(orientation);
  // The WHOLE body, records included — not a digest, not a count.
  assert.equal(orientation.input.mandatoryOrientation, projection);
  const published = orientation.input.mandatoryOrientation as any;
  assert.equal(published.compiled.records.length, 1);
  assert.equal(published.compiled.records[0].recordId, 'rec-task');
});

// ---------------------------------------------------------------------------
// Refusal — the lane fails and orientation is NOT projected
// ---------------------------------------------------------------------------

test('an enabled mandatory refusal fails the lane and never calls projectOrientation', async () => {
  const calls: Call[] = [];
  const result = await run(deps(calls, {
    composeMandatoryOrientation: (async (input: Record<string, unknown>) => {
      calls.push({ lane: 'compose_mandatory_orientation', input });
      // `false` is REFUSAL: the lane was on and could not be satisfied.
      return false;
    }) as never,
  }));
  assert.equal(result.ok, false);
  assert.deepEqual(result.lanes, [{
    lane: 'orientation_projection',
    status: 'failed',
    workUnits: 0,
  }]);
  // Nothing may be published on a refusal: a projection that lost its mandatory
  // floor is exactly the truncated contract this lane must never ship.
  assert.equal(calls.some((call) => call.lane === 'orientation_projection'), false);
});

test('a composer that throws fails the lane rather than publishing without a floor', async () => {
  const calls: Call[] = [];
  const result = await run(deps(calls, {
    composeMandatoryOrientation: (async () => {
      throw new Error('driver exploded');
    }) as never,
  }));
  assert.equal(result.ok, false);
  assert.equal(calls.some((call) => call.lane === 'orientation_projection'), false);
  // No driver detail leaks into the worker report.
  assert.doesNotMatch(JSON.stringify(result), /exploded|driver/i);
});
