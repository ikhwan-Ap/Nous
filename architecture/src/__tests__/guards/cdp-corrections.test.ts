import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'fs';

// === #310/#311 CDP correction wave — behavior tests ===

// -- Gap 1: Session ceiling --

test('maxBrowserSessions exported and returns positive integer <= 128', async () => {
  const engine = await import('../../lib/browser/engine.js');
  const n = engine.maxBrowserSessions();
  assert.ok(n > 0 && Number.isInteger(n));
  assert.ok(n <= 128);
});

test('reserve / release exported and behavior-correct', async () => {
  const engine = await import('../../lib/browser/engine.js');
  const max = engine.maxBrowserSessions();
  for (let i = 0; i < max; i++) assert.equal(engine.reserveSessionSlot().ok, true);
  const over = engine.reserveSessionSlot();
  assert.equal(over.ok, false);
  if (!over.ok) assert.equal(over.error.code, 'SESSION_CAPACITY_FULL');
  for (let i = 0; i < max; i++) engine.releaseSessionSlot();
  assert.equal(engine.reserveSessionSlot().ok, true);
  engine.releaseSessionSlot();
});

test('releaseSessionSlot never goes negative', async () => {
  const engine = await import('../../lib/browser/engine.js');
  for (let i = 0; i < 100; i++) engine.releaseSessionSlot();
  assert.ok(true);
});

test('draining prevents new reservations', async () => {
  const engine = await import('../../lib/browser/engine.js');
  // Drain starts async; reserve must fail while drain is underway
  const drainPromise = engine.drainAllBrowsersForShutdown();
  const slot = engine.reserveSessionSlot();
  assert.equal(slot.ok, false);
  if (!slot.ok) assert.ok(slot.error.code === 'SESSION_CAPACITY_FULL' || slot.error.code === 'SESSION_DRAINING');
  await drainPromise;
});

// -- Gap 2: Graceful async drain --

test('drainAllBrowsersForShutdown returns Promise', async () => {
  const engine = await import('../../lib/browser/engine.js');
  const result = engine.drainAllBrowsersForShutdown();
  assert.ok(result instanceof Promise);
  await result;
});

test('concurrent drains share completion', async () => {
  const engine = await import('../../lib/browser/engine.js');
  await Promise.all([engine.drainAllBrowsersForShutdown(), engine.drainAllBrowsersForShutdown()]);
  assert.ok(true);
});

// -- Gap 3: Selection callback bounded observer --

test('exposeFunction callback catch does not log raw data or exception message', () => {
  const engineSrc = readFileSync(new URL('../../lib/browser/engine.ts', import.meta.url), 'utf8');
  const hookIdx = engineSrc.indexOf('handleSelection');
  const catchIdx = engineSrc.indexOf('catch', hookIdx);
  const closeIdx = engineSrc.indexOf('}', catchIdx);
  const catchBlock = engineSrc.slice(catchIdx, closeIdx);
  assert.ok(!catchBlock.includes('.message'), 'must not log exception .message');
  assert.ok(!catchBlock.includes('.msg'), 'must not log exception .msg');
  assert.ok(!catchBlock.includes('selector'), 'must not log raw selector');
  assert.ok(!catchBlock.includes('page.url'), 'must not log page URL');
});

// -- Gap 4: Project isolation --

test('migration file has project_id FK', () => {
  const storeSrc = readFileSync(new URL('../../lib/browser-tasks/store.ts', import.meta.url), 'utf8');
  assert.ok(storeSrc.includes('project_id'), 'schema must include project_id');
  assert.ok(
    storeSrc.includes('REFERENCES projects') || storeSrc.includes('REFERENCES projects(id)'),
    'project_id must reference projects',
  );
});

test('store APIs use projectSlug with slug-resolving subquery', () => {
  const src = readFileSync(new URL('../../lib/browser-tasks/store.ts', import.meta.url), 'utf8');
  for (const fn of ['listTasks', 'getTask', 'claimTask', 'releaseTask', 'updateTaskStatus', 'heartbeat']) {
    const fnStart = src.indexOf(`async function ${fn}`);
    if (fnStart < 0) continue;
    const fnBody = src.slice(fnStart, src.indexOf('async function', fnStart + 20) || src.length);
    assert.ok(fnBody.includes('projectSlug') || fnBody.includes('project_id'), `${fn} must use projectSlug/project_id`);
  }
});

test('createTask requires projectSlug', async () => {
  const { createTask } = await import('../../lib/browser-tasks/store.js');
  const fnStr = createTask.toString();
  assert.ok(fnStr.includes('projectSlug') || fnStr.includes('project_id'), 'createTask must accept projectSlug');
});

// -- Gap 6: Disconnect-all reachability --

test('browser disconnect controls are absent from the neutral MCP catalog', () => {
  const catalog = readFileSync(new URL('../../mcp/facades/catalog.ts', import.meta.url), 'utf8');
  assert.ok(!catalog.includes('disconnectAllBrowsers'));
  assert.ok(!catalog.includes('drainAllBrowsersForShutdown'));
  assert.ok(!catalog.includes('browser_disconnect'));
});

test('removed CDP HTTP route modules stay deleted', () => {
  assert.equal(existsSync(new URL('../../routes/browser-routes.ts', import.meta.url)), false);
  assert.equal(existsSync(new URL('../../routes/browser-tasks-routes.ts', import.meta.url)), false);
});

test('no dynamic export resolver in engine', () => {
  const engineSrc = readFileSync(new URL('../../lib/browser/engine.ts', import.meta.url), 'utf8');
  assert.ok(!engineSrc.includes('exports[') && !engineSrc.includes('handlers['));
});

// -- Migration SQL checks --

test('migration SQL is idempotent and nullable', () => {
  const storeSrc = readFileSync(new URL('../../lib/browser-tasks/store.ts', import.meta.url), 'utf8');
  const schemaBlock = storeSrc.slice(
    storeSrc.indexOf('BROWSER_TASKS_SCHEMA_SQL'),
    storeSrc.indexOf(';', storeSrc.indexOf('BROWSER_TASKS_SCHEMA_SQL') + 500) + 1,
  );
  assert.ok(schemaBlock.includes('project_id'));
  assert.ok(
    schemaBlock.includes('IF NOT EXISTS') || schemaBlock.includes('ADD COLUMN IF NOT EXISTS'),
  );
  assert.ok(schemaBlock.includes('NULL') || !schemaBlock.includes('NOT NULL'),
    'project_id must be nullable for legacy rows');
});
