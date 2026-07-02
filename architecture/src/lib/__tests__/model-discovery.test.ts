import { test, describe } from 'node:test';
import assert from 'node:assert';
import { existsSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import {
  loadConfiguredModels,
  reconcileModelAvailability,
  modelDiscoverySnapshot,
  clearDiscoveryCache,
  isAliasOrCombo,
  type ConfiguredModel,
  type LiveModelResult,
} from '../integrations/model-discovery.js';

const TEST_ROOT = join(process.cwd(), 'test-model-discovery-tmp');

function createTestConfig(config: object): void {
  if (existsSync(TEST_ROOT)) rmSync(TEST_ROOT, { recursive: true });
  mkdirSync(join(TEST_ROOT, 'config'), { recursive: true });
  writeFileSync(
    join(TEST_ROOT, 'config', 'hermes-llm.json'),
    JSON.stringify(config, null, 2),
  );
}

function cleanup(): void {
  if (existsSync(TEST_ROOT)) rmSync(TEST_ROOT, { recursive: true });
}

describe('model-discovery', () => {
  test('loadConfiguredModels - returns primary and parallel models', () => {
    createTestConfig({
      models: {
        planner: 'cx/gpt-5.5',
        executor: 'ocg/glm-5',
      },
      parallel: {
        enabled: true,
        roles: {
          planner: ['ag/gemini-pro-agent', 'kmc/minimax-m3'],
          executor: ['cx/gpt-5.5'],
        },
      },
    });

    const plannerModels = loadConfiguredModels(TEST_ROOT, 'planner');
    assert.strictEqual(plannerModels.length, 3);
    assert.strictEqual(plannerModels[0].model, 'cx/gpt-5.5');
    assert.strictEqual(plannerModels[0].source, 'primary');
    assert.strictEqual(plannerModels[0].role, 'planner');
    assert.strictEqual(plannerModels[1].model, 'ag/gemini-pro-agent');
    assert.strictEqual(plannerModels[1].source, 'parallel');

    const executorModels = loadConfiguredModels(TEST_ROOT, 'executor');
    assert.strictEqual(executorModels.length, 2);
    assert.strictEqual(executorModels[0].model, 'ocg/glm-5');
    assert.strictEqual(executorModels[1].model, 'cx/gpt-5.5');

    cleanup();
  });

  test('loadConfiguredModels - returns empty array if config missing', () => {
    const models = loadConfiguredModels('/nonexistent/path', 'planner');
    assert.strictEqual(models.length, 0);
  });

  test('loadConfiguredModels - handles role not in config', () => {
    createTestConfig({
      models: { planner: 'cx/gpt-5.5' },
      parallel: { roles: { planner: [] } },
    });

    const models = loadConfiguredModels(TEST_ROOT, 'nonexistent');
    assert.strictEqual(models.length, 0);

    cleanup();
  });

  test('loadConfiguredModels - deduplicates models', () => {
    createTestConfig({
      models: { planner: 'cx/gpt-5.5' },
      parallel: {
        roles: {
          planner: ['cx/gpt-5.5', 'ag/gemini-pro-agent', 'cx/gpt-5.5'],
        },
      },
    });

    const models = loadConfiguredModels(TEST_ROOT, 'planner');
    assert.strictEqual(models.length, 2);
    const modelNames = models.map((m) => m.model);
    assert.ok(modelNames.includes('cx/gpt-5.5'));
    assert.ok(modelNames.includes('ag/gemini-pro-agent'));

    cleanup();
  });

  test('reconcileModelAvailability - marks available models', () => {
    const configured: ConfiguredModel[] = [
      { model: 'cx/gpt-5.5', source: 'primary', role: 'planner', availability: 'unknown' },
      { model: 'ag/gemini-pro-agent', source: 'parallel', role: 'planner', availability: 'unknown' },
    ];
    const live: LiveModelResult = {
      models: [{ id: 'cx/gpt-5.5' }, { id: 'ag/gemini-pro-agent' }],
    };

    const reconciled = reconcileModelAvailability(configured, live);
    assert.strictEqual(reconciled[0].availability, 'available');
    assert.strictEqual(reconciled[1].availability, 'available');
  });

  test('reconcileModelAvailability - marks missing models', () => {
    const configured: ConfiguredModel[] = [
      { model: 'cx/gpt-5.5', source: 'primary', role: 'planner', availability: 'unknown' },
      { model: 'ag/gemini-pro-agent', source: 'parallel', role: 'planner', availability: 'unknown' },
    ];
    const live: LiveModelResult = {
      models: [{ id: 'cx/gpt-5.5' }],
    };

    const reconciled = reconcileModelAvailability(configured, live);
    assert.strictEqual(reconciled[0].availability, 'available');
    assert.strictEqual(reconciled[1].availability, 'missing');
  });

  test('reconcileModelAvailability - marks alias_or_combo models', () => {
    const configured: ConfiguredModel[] = [
      { model: 'Executor', source: 'parallel', role: 'executor', availability: 'unknown' },
      { model: '9router/Planner', source: 'parallel', role: 'planner', availability: 'unknown' },
    ];
    const live: LiveModelResult = {
      models: [],
    };

    const reconciled = reconcileModelAvailability(configured, live);
    assert.strictEqual(reconciled[0].availability, 'alias_or_combo');
    assert.strictEqual(reconciled[1].availability, 'alias_or_combo');
  });

  test('reconcileModelAvailability - marks all as unknown if live has error', () => {
    const configured: ConfiguredModel[] = [
      { model: 'cx/gpt-5.5', source: 'primary', role: 'planner', availability: 'unknown' },
    ];
    const live: LiveModelResult = {
      models: [],
      error: 'Connection failed',
    };

    const reconciled = reconcileModelAvailability(configured, live);
    assert.strictEqual(reconciled[0].availability, 'unknown');
  });

  test('isAliasOrCombo - detects combo names', () => {
    assert.strictEqual(isAliasOrCombo('Executor'), true);
    assert.strictEqual(isAliasOrCombo('Planner'), true);
    assert.strictEqual(isAliasOrCombo('Reviewer'), true);
    assert.strictEqual(isAliasOrCombo('9router/Executor'), true);
    assert.strictEqual(isAliasOrCombo('cx/Planner'), true);
  });

  test('isAliasOrCombo - detects non-slash models', () => {
    assert.strictEqual(isAliasOrCombo('local-model'), true);
    assert.strictEqual(isAliasOrCombo('mymodel'), true);
  });

  test('isAliasOrCombo - returns false for full model IDs', () => {
    assert.strictEqual(isAliasOrCombo('cx/gpt-5.5'), false);
    assert.strictEqual(isAliasOrCombo('ag/gemini-pro-agent'), false);
    assert.strictEqual(isAliasOrCombo('kmc/minimax-m3'), false);
  });

  test('modelDiscoverySnapshot - returns snapshot with reconciled models', async () => {
    clearDiscoveryCache();
    createTestConfig({
      models: { planner: 'cx/gpt-5.5' },
      parallel: {
        enabled: true,
        roles: {
          planner: ['ag/gemini-pro-agent'],
        },
      },
      providers: {
        '9router_local': {
          baseUrl: 'http://localhost:20128/v1',
          apiKeyEnv: 'HERMES_9ROUTER_LOCAL_KEY',
        },
      },
    });

    const snapshot = await modelDiscoverySnapshot(TEST_ROOT, 'planner');
    
    assert.ok(snapshot.generatedAt);
    assert.strictEqual(snapshot.role, 'planner');
    assert.strictEqual(snapshot.lineup.length, 2);
    assert.ok(snapshot.live.online !== undefined);
    assert.ok(snapshot.cacheAgeSeconds >= 0);

    cleanup();
  });

  test('modelDiscoverySnapshot - uses cache on second call', async () => {
    clearDiscoveryCache();
    createTestConfig({
      models: { planner: 'cx/gpt-5.5' },
      parallel: { enabled: true, roles: { planner: [] } },
      providers: {
        '9router_local': {
          baseUrl: 'http://localhost:20128/v1',
          apiKeyEnv: 'HERMES_9ROUTER_LOCAL_KEY',
        },
      },
    });

    const snapshot1 = await modelDiscoverySnapshot(TEST_ROOT, 'planner');
    const snapshot2 = await modelDiscoverySnapshot(TEST_ROOT, 'planner');
    
    assert.strictEqual(snapshot1.generatedAt, snapshot2.generatedAt);
    assert.ok(snapshot2.cacheAgeSeconds >= 0);

    cleanup();
  });

  test('modelDiscoverySnapshot - handles missing config', async () => {
    clearDiscoveryCache();
    const snapshot = await modelDiscoverySnapshot('/nonexistent/path', 'planner');
    
    assert.ok(snapshot.generatedAt);
    assert.strictEqual(snapshot.role, 'planner');
    assert.strictEqual(snapshot.lineup.length, 0);
  });

  test('modelDiscoverySnapshot - handles no provider configured', async () => {
    clearDiscoveryCache();
    createTestConfig({
      models: { planner: 'cx/gpt-5.5' },
      parallel: { enabled: true, roles: { planner: [] } },
    });

    const snapshot = await modelDiscoverySnapshot(TEST_ROOT, 'planner');
    
    assert.ok(snapshot.generatedAt);
    assert.strictEqual(snapshot.lineup.length, 1);
    assert.strictEqual(snapshot.live.error, 'no_9router_configured');

    cleanup();
  });

  test('clearDiscoveryCache - clears cached snapshots', async () => {
    clearDiscoveryCache();
    createTestConfig({
      models: { planner: 'cx/gpt-5.5' },
      parallel: { enabled: true, roles: { planner: [] } },
      providers: {
        '9router_local': {
          baseUrl: 'http://localhost:20128/v1',
          apiKeyEnv: 'HERMES_9ROUTER_LOCAL_KEY',
        },
      },
    });

    const snapshot1 = await modelDiscoverySnapshot(TEST_ROOT, 'planner');
    clearDiscoveryCache();
    
    await new Promise((resolve) => setTimeout(resolve, 10));
    
    const snapshot2 = await modelDiscoverySnapshot(TEST_ROOT, 'planner');
    
    assert.notStrictEqual(snapshot1.generatedAt, snapshot2.generatedAt);

    cleanup();
  });
});
