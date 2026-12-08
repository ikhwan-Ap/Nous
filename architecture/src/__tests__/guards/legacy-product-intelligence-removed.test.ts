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
  'architecture/src/routes/nine-router-routes.ts',
  'architecture/src/lib/integrations/nine-router.ts',
  'architecture/src/lib/integrations/nine-router-http.ts',
  'architecture/src/lib/integrations/nine-router-paths.ts',
  'architecture/src/lib/integrations/nine-router-helpers.ts',
  'architecture/src/lib/integrations/__tests__/nine-router-helpers.test.ts',
  'src/components/workers/AccountGateway.tsx',
  'architecture/src/routes/external-worker-routes.ts',
  'architecture/src/lib/integrations/external-worker.ts',
  'architecture/src/lib/integrations/model-discovery.ts',
  'architecture/src/lib/integrations/__tests__/external-worker.test.ts',
  'architecture/src/lib/integrations/__tests__/model-discovery.test.ts',
  'src/pages/workers/index.tsx',
  'src/components/workers/ExternalWorkerWiring.tsx',
  'config/nous-llm.json',
  'config/hermes-llm.json.bak-20260620-210436',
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
  const server = ['architecture/src/server.ts', 'architecture/src/lib/server/http-app.ts', 'architecture/src/lib/server/route-handlers.ts']
    .map((rel) => readFileSync(join(ROOT, rel), 'utf8'))
    .join('\n');
  const mcpServer = readFileSync(join(ROOT, 'architecture/src/mcp-server.ts'), 'utf8');
  const routeRequest = readFileSync(join(ROOT, 'architecture/src/mcp/facades/route-request.ts'), 'utf8');
  const answerGuard = readFileSync(join(ROOT, 'architecture/src/mcp/facades/answer-guard.ts'), 'utf8');
  const critic = readFileSync(join(ROOT, 'architecture/src/lib/search/critic.ts'), 'utf8');
  const hooks = readFileSync(join(ROOT, 'architecture/src/lib/commands/hooks.ts'), 'utf8');
  const hookBuiltins = readFileSync(join(ROOT, 'architecture/src/lib/commands/hook-builtins.ts'), 'utf8');
  const executorPoolRoutesPath = join(ROOT, 'architecture/src/routes/executor-pool-routes.ts');
  const executorPoolRoutes = existsSync(executorPoolRoutesPath) ? readFileSync(executorPoolRoutesPath, 'utf8') : '';
  for (const source of [server, mcpServer]) {
    assert.doesNotMatch(source, /createLlmClient|routeChat|routeCompose|routeAdvisor|runAdvisorLoop|AdvisorJobManager/);
  }
  assert.doesNotMatch(
    server,
    /\/api\/external-workers|routeExternalWorker|externalWorkerStatusPayload|sanitizeExternalWorkerTools|model-discovery|loadNousLlmRuntimeConfig|modelDiscoverySnapshot|planExternalWorkerBatches/,
  );
  assert.doesNotMatch(executorPoolRoutes, /ExternalWorkerTool|workerTools|normalizeWorkerTools/);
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

test('starter schema and active routes do not advertise gateway residue', () => {
  const envExample = readFileSync(join(ROOT, '.env.example'), 'utf8');
  const schema = readFileSync(join(ROOT, 'architecture/db/schema.sql'), 'utf8');
  const governancePath = join(ROOT, 'architecture/src/routes/governance-data-routes.ts');
  const projectImportPath = join(ROOT, 'architecture/src/routes/project-import-routes.ts');
  const governance = existsSync(governancePath) ? readFileSync(governancePath, 'utf8') : '';
  const projectImport = existsSync(projectImportPath) ? readFileSync(projectImportPath, 'utf8') : '';
  assert.doesNotMatch(envExample, /external-worker|nous-llm|FLOWISE_BASE_URL|FLOWISE_API_KEY|provider\/account vaults/i);
  assert.doesNotMatch(schema, /CREATE TABLE agent_runs|model_name TEXT/);
  assert.doesNotMatch(governance, /2026-06-08_workspace_sessions_llm_metrics\.sql/);
  assert.doesNotMatch(projectImport, /2026-06-08_workspace_sessions_llm_metrics\.sql/);
});

test('dead external-worker gateway residue stays deleted', () => {
  const durable = readFileSync(join(ROOT, 'architecture/src/lib/persistence/durable-executor-result.ts'), 'utf8');
  const jobProgress = readFileSync(join(ROOT, 'architecture/src/lib/persistence/job-progress.ts'), 'utf8');
  const workerContractPath = join(ROOT, 'architecture/src/lib/integrations/worker-contract.ts');
  const workerContract = existsSync(workerContractPath) ? readFileSync(workerContractPath, 'utf8') : '';
  assert.doesNotMatch(durable, /DurableExternalWorkerEvidence|projectDurableExternalWorkerEvidence|external_worker_failed/);
  assert.doesNotMatch(jobProgress, /external_worker|EXTERNAL_WORKER_PROGRESS/);
  assert.doesNotMatch(workerContract, /external-worker/);
  assert.equal(existsSync(join(ROOT, 'test-model-discovery-tmp')), false, 'test-model-discovery-tmp residue must not exist');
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
  // A surface that no longer exists cannot expose the advisor runtime, so an
  // absent file satisfies the guard outright rather than failing to open.
  const gone = (path: string) => (existsSync(join(ROOT, path)) ? readFileSync(join(ROOT, path), 'utf8') : '');
  const artifacts = gone('src/pages/artifacts/index.tsx');
  const smokeVerdict = gone('src/pages/smoke/SmokeJudgeVerdict.tsx');
  const storage = gone('src/pages/storage/index.tsx');
  const controlRoom = gone('src/pages/control-room/index.tsx');
  assert.equal(existsSync(join(ROOT, 'src/pages/artifacts/index.tsx')), false);
  assert.equal(existsSync(join(ROOT, 'src/pages/smoke/SmokeJudgeVerdict.tsx')), false);
  assert.doesNotMatch(types, /AdvisorJobSummary|AdvisorJobsResponse/);
  assert.doesNotMatch(types, /TokenMetricSummary|TokenMetricsResponse/);
  assert.doesNotMatch(artifacts, /['"]advisor['"]/);
  assert.doesNotMatch(smokeVerdict, /composer judge/i);
  assert.doesNotMatch(storage, /Composer\/ask/i);
  assert.doesNotMatch(controlRoom, /metrics\/tokens|Token Calls|Token Metrics/);
});

test('9Router runtime, routes, and UI are completely removed', () => {
  const server = ['architecture/src/server.ts', 'architecture/src/lib/server/http-app.ts', 'architecture/src/lib/server/route-handlers.ts']
    .map((rel) => readFileSync(join(ROOT, rel), 'utf8'))
    .join('\n');
  const types = readFileSync(join(ROOT, 'src/types.ts'), 'utf8');

  assert.doesNotMatch(server, /nine-router|nineRouter|9router|9Router|local9RouterAutoLimitPayload/i);
  assert.doesNotMatch(types, /NineRouter|AccountGateway|9router/);
});

test('frontend does not expose external-worker configuration', () => {
  for (const path of ['src/App.tsx', 'src/config.ts', 'src/types.ts']) {
    const source = readFileSync(join(ROOT, path), 'utf8');
    assert.doesNotMatch(source, /WorkersPage|\/workers|ExternalWorkerWiring|AccountGateway|NineRouter|9router|ExternalWorker|ModelDiscovery|WiringUpdate/);
  }
});

test('Mysterium runtime identity is gone', () => {
  const server = ['architecture/src/server.ts', 'architecture/src/lib/server/http-app.ts', 'architecture/src/lib/server/route-handlers.ts']
    .map((rel) => readFileSync(join(ROOT, rel), 'utf8'))
    .join('\n');
  assert.doesNotMatch(server, /mysterium/i);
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
  ]) {
    const source = readFileSync(join(ROOT, path), 'utf8');
    assert.doesNotMatch(source, /case:\/\/|context-snapshots|composer registry|Nous\/Composer/i, path);
    assert.doesNotMatch(source, /Nous\/Nous/, path);
  }
});
