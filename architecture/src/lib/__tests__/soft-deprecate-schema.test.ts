import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ANTI_HALU_CORE_TOOLS,
  REGISTERED_TOOL_COUNT,
  SOFT_DEPRECATED_TOOLS,
  TOOLS,
} from '../../mcp/tool-schemas.js';

test('soft-deprecated tools expose hermes/softDeprecated metadata', () => {
  for (const name of SOFT_DEPRECATED_TOOLS) {
    const tool = TOOLS.find((t) => t.name === name);
    assert.ok(tool, `missing tool ${name}`);
    assert.equal(tool._meta?.['hermes/softDeprecated'], true, `${name} missing softDeprecated meta`);
    assert.match(tool.description, /^\[SOFT-DEPRECATED/);
  }
});

test('anti-halu core tools are never soft-deprecated', () => {
  for (const name of ANTI_HALU_CORE_TOOLS) {
    assert.equal(SOFT_DEPRECATED_TOOLS.has(name), false);
    const tool = TOOLS.find((t) => t.name === name);
    assert.ok(tool, `missing ${name}`);
    assert.notEqual(tool._meta?.['hermes/softDeprecated'], true);
  }
});

test('job_status, evidence_inspect, project_ensure, graphify_*, and memory_* are registered with contract hints', () => {
  const job = TOOLS.find((t) => t.name === 'job_status');
  const inspect = TOOLS.find((t) => t.name === 'evidence_inspect');
  const ensure = TOOLS.find((t) => t.name === 'project_ensure');
  const gStatus = TOOLS.find((t) => t.name === 'graphify_status');
  const gQuery = TOOLS.find((t) => t.name === 'graphify_query');
  assert.ok(job);
  assert.ok(inspect);
  assert.ok(ensure);
  assert.ok(gStatus);
  assert.ok(gQuery);
  assert.match(job.description, /job_status\/v1/);
  assert.match(inspect.description, /evidence_inspect\/v1/);
  assert.match(ensure.description, /project_ensure\/v1/);
  assert.match(gStatus.description, /graphify_status\/v1/);
  assert.match(gQuery.description, /graphify_query\/v1/);
  assert.equal(gStatus._meta?.['hermes/category'], 'structure');
  assert.equal(gQuery._meta?.['hermes/category'], 'structure');
  assert.notEqual(gStatus._meta?.['hermes/softDeprecated'], true);
  assert.notEqual(gQuery._meta?.['hermes/softDeprecated'], true);
  assert.match(gStatus.description, /repo_\* live > graphify_query structure > evidence_inspect > memory_\*/);
  assert.equal(REGISTERED_TOOL_COUNT, TOOLS.length);
  assert.ok(REGISTERED_TOOL_COUNT >= 74);

  const memoryTools = [
    'memory_retain',
    'memory_checkpoint',
    'memory_recall',
    'memory_status',
    'memory_forget_plan',
    'memory_forget_apply',
  ];
  for (const name of memoryTools) {
    const tool = TOOLS.find((t) => t.name === name);
    assert.ok(tool, `missing ${name}`);
    assert.equal(tool._meta?.['hermes/category'], 'memory');
    assert.match(tool.description, new RegExp(`${name}/v1`));
    assert.notEqual(tool._meta?.['hermes/softDeprecated'], true);
  }

  const gms = TOOLS.find((t) => t.name === 'governance_memory_search');
  assert.ok(gms);
  const props = (gms.inputSchema as { properties?: Record<string, unknown> }).properties ?? {};
  assert.ok('includeMemoryTurns' in props);
});
