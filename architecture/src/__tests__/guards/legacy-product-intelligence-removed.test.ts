import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const DELETED_PATHS = [
  'architecture/src/cli/matrix-run.ts',
  'architecture/src/cli/hybrid-test-matrix.ts',
  'architecture/src/cli/registry-build.ts',
  'architecture/src/cli/limited-rag-answer.ts',
  'architecture/src/cli/limited-rag-eval.ts',
  'architecture/src/cli/metadata-scaffold.ts',
  'architecture/src/cli/metadata-seed.ts',
  'architecture/src/cli/metadata-load.ts',
  'architecture/src/cli/metadata-query.ts',
  'architecture/src/cli/project-onboard-check.ts',
  'architecture/src/event-types.ts',
  'architecture/src/mcp/tool-handlers.ts',
  'architecture/src/mcp/tool-schemas.ts',
  'architecture/src/mcp/facades/activation.ts',
  'architecture/src/mcp/__tests__/facade-activation.test.ts',
  'architecture/src/lib/core/llm.ts',
  'architecture/src/lib/server/llm-metrics.ts',
  'architecture/src/lib/server/server-helpers.ts',
  'architecture/src/lib/server/__tests__/llm-metrics.test.ts',
  'architecture/src/lib/composer/feedback-loop.ts',
  'architecture/src/lib/composer/critic.ts',
  'src/pages/llm-metrics/index.tsx',
  'src/pages/bridge/index.tsx',
  'architecture/src/lib/core/constants.ts',
  'architecture/src/lib/search/brief-curated.ts',
  'architecture/src/lib/search/coverage.ts',
  'architecture/src/lib/search/metadata-source.ts',
  'architecture/src/lib/search/rag-format.ts',
  'architecture/src/lib/search/raw-rag.ts',
  'architecture/src/lib/conversation/intent.ts',
  'architecture/src/lib/tools/task-router.ts',
  'architecture/src/lib/tools/__tests__/task-router.test.ts',
  'config/pipeline-presets.json',
  'architecture/src/lib/context/cache-manager.ts',
  'architecture/src/lib/context/compression-cache.ts',
  'architecture/src/lib/context/__tests__/compression-cache.test.ts',
  'architecture/src/lib/reporting/reports.ts',
  'architecture/src/lib/reporting/structured-output.ts',
  'architecture/db/migrations/2026-06-16_compression_cache.sql',
];

test('obsolete product-intelligence leaf modules are gone', () => {
  for (const path of DELETED_PATHS) {
    assert.equal(existsSync(join(ROOT, path)), false, `${path} must not exist`);
  }
});

test('package does not expose removed product-intelligence commands', () => {
  const scripts = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).scripts;
  for (const name of [
    'metadata:scaffold',
    'metadata:seed',
    'metadata:seed:commit',
    'metadata:query',
    'metadata:load',
    'registry:build',
    'nous:matrix',
    'rag:limited:eval',
    'rag:limited:answer',
  ]) {
    assert.equal(name in scripts, false, `${name} must not exist`);
  }
});

test('Nous runtime does not own a model or conversational agent loop', () => {
  const server = readFileSync(join(ROOT, 'architecture/src/server.ts'), 'utf8');
  const mcpServer = readFileSync(join(ROOT, 'architecture/src/mcp-server.ts'), 'utf8');
  const routeRequest = readFileSync(join(ROOT, 'architecture/src/mcp/facades/route-request.ts'), 'utf8');
  const answerGuard = readFileSync(join(ROOT, 'architecture/src/mcp/facades/answer-guard.ts'), 'utf8');
  const critic = readFileSync(join(ROOT, 'architecture/src/lib/search/critic.ts'), 'utf8');
  const hooks = readFileSync(join(ROOT, 'architecture/src/lib/commands/hooks.ts'), 'utf8');
  const hookBuiltins = readFileSync(join(ROOT, 'architecture/src/lib/commands/hook-builtins.ts'), 'utf8');
  for (const source of [server, mcpServer]) {
    assert.doesNotMatch(source, /createLlmClient|routeChat|routeCompose|routeAdvisor|runAdvisorLoop|AdvisorJobManager/);
  }
  assert.doesNotMatch(mcpServer, /deriveToolPolicy|formatPolicyRefusal|enforceSignalToolPolicy|detect_signal|composer_status/);
  assert.doesNotMatch(routeRequest, /routeTask|primaryRole|escalateTo|checklist/);
  assert.doesNotMatch(answerGuard, /post_critic/);
  assert.doesNotMatch(critic, /mapCriticVerdict|generateFinalVerdict|detectChallenge|detectAntiRepeatHints/);
  assert.doesNotMatch(hooks, /pre_context|compose_context/);
  assert.doesNotMatch(hookBuiltins, /post_critic|recordCriticFeedback|rule proposal/i);
});

test('signal diagnostics do not advertise removed model or tool routing', () => {
  const detector = readFileSync(join(ROOT, 'architecture/src/lib/tools/signal-detector.ts'), 'utf8');
  const mission = readFileSync(join(ROOT, 'architecture/src/lib/tools/mission-classifier.ts'), 'utf8');
  assert.doesNotMatch(detector, /handler:|preferredTools|avoidDirectLlm|oneLiner|deriveToolPolicy|formatPolicyRefusal|synthesizeWorkerFirstRefusal/);
  assert.doesNotMatch(
    mission,
    /ResponsePosture|responsePosture|postureReason|derivePosture|pmActivated|pmApproved|composer|rag governance|handoff template/,
  );
});

test('external-worker config contains only live worker routing', () => {
  const config = JSON.parse(
    readFileSync(join(ROOT, 'config/nous-llm.json'), 'utf8'),
  ) as Record<string, unknown> & {
    models: Record<string, string>;
    parallel: { roles: Record<string, string[]> };
  };
  const roles = ['architect', 'planner', 'executor', 'reviewer', 'audit', 'qa', 'general'];
  assert.deepEqual(Object.keys(config.models).sort(), [...roles].sort());
  assert.deepEqual(Object.keys(config.parallel.roles).sort(), [...roles].sort());
  for (const removed of ['modelMetadata', 'limits', 'escalation', 'executionPolicy', 'routing']) {
    assert.equal(removed in config, false, `${removed} must not remain in worker config`);
  }
});

test('historical artifact registry exposes no composer write loop', () => {
  const registry = readFileSync(
    join(ROOT, 'architecture/src/lib/persistence/artifact-registry.ts'),
    'utf8',
  );
  const achievement = readFileSync(
    join(ROOT, 'architecture/src/lib/lifecycle/achievement.ts'),
    'utf8',
  );
  assert.doesNotMatch(
    registry,
    /createCase\(|registerArtifact\(|getNextRole\(|needsPmApproval\(|approveNextRole\(|listCases\(|getArtifactPath\(|linkJobId\(/,
  );
  assert.doesNotMatch(achievement, /artifact\|case\|nous|match\[1\] === 'case'/);
});

test('frontend does not expose the removed advisor runtime', () => {
  const types = readFileSync(join(ROOT, 'src/types.ts'), 'utf8');
  const artifacts = readFileSync(
    join(ROOT, 'src/pages/artifacts/index.tsx'),
    'utf8',
  );
  const smokeVerdict = readFileSync(
    join(ROOT, 'src/pages/smoke/SmokeJudgeVerdict.tsx'),
    'utf8',
  );
  const storage = readFileSync(join(ROOT, 'src/pages/storage/index.tsx'), 'utf8');
  const controlRoom = readFileSync(join(ROOT, 'src/pages/control-room/index.tsx'), 'utf8');
  assert.doesNotMatch(types, /AdvisorJobSummary|AdvisorJobsResponse/);
  assert.doesNotMatch(types, /TokenMetricSummary|TokenMetricsResponse/);
  assert.doesNotMatch(artifacts, /['"]advisor['"]/);
  assert.doesNotMatch(smokeVerdict, /composer judge/i);
  assert.doesNotMatch(storage, /Composer\/ask/i);
  assert.doesNotMatch(controlRoom, /metrics\/tokens|Token Calls|Token Metrics/);
});

test('Mysterium runtime identity is gone', () => {
  const server = readFileSync(join(ROOT, 'architecture/src/server.ts'), 'utf8');
  const nineRouter = readFileSync(
    join(ROOT, 'architecture/src/lib/integrations/nine-router.ts'),
    'utf8',
  );
  assert.doesNotMatch(server, /mysterium/i);
  assert.doesNotMatch(nineRouter, /MYSTERIUM_PROXY_URL/);
});

test('raw context snapshots never regain durable filesystem storage', () => {
  for (const path of [
    'architecture/src/lib/context/context-lock.ts',
    'architecture/src/lib/persistence/durable-executor-result.ts',
    'architecture/src/lib/persistence/project-ensure.ts',
  ]) {
    const source = readFileSync(join(ROOT, path), 'utf8');
    assert.doesNotMatch(source, /context-snapshots|snapshotPath|writeContextSnapshot|loadContextSnapshot/);
  }
});

test('current contracts do not advertise removed product-era storage or pointer schemes', () => {
  for (const path of [
    'docs/architecture/NOUS_LIVING_ARCHITECTURE.md',
    'docs/mcp/MCP_LAYER_FOLDERS.md',
    'docs/plans/contracts/CLAUDE_CODE_HOST_ADAPTER_V1.md',
    'docs/plans/contracts/NOUS_ARTIFACT_POINTER_V1.md',
    'docs/plans/contracts/OMNI_EXPERIMENT_CONTRACT_V1.md',
  ]) {
    const source = readFileSync(join(ROOT, path), 'utf8');
    assert.doesNotMatch(source, /case:\/\/|context-snapshots|composer registry|Nous\/Composer/i, path);
    assert.doesNotMatch(source, /Nous\/Nous/, path);
  }
});
