import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { stripSensitiveQueryParams, isUrlAllowed } from '../browser/url-policy.js';
import { normalizeSelectionRow, writeEvidenceFile } from '../browser/store.js';
import { browserStatus, disconnectBrowser } from '../browser/engine.js';
import { createToolHandlers } from '../../mcp/tool-handlers.js';

test('stripSensitiveQueryParams redacts auth-like query params', () => {
  const url = stripSensitiveQueryParams('http://localhost:3000/path?token=abc&safe=ok&api_key=secret');
  assert.equal(url, 'http://localhost:3000/path?token=%5BREDACTED%5D&safe=ok&api_key=%5BREDACTED%5D');
});

test('isUrlAllowed defaults to localhost only', () => {
  assert.equal(isUrlAllowed('http://localhost:3000'), true);
  assert.equal(isUrlAllowed('http://127.0.0.1:5173'), true);
  assert.equal(isUrlAllowed('https://example.com'), false);
});

test('normalizeSelectionRow maps DB snake_case to browser selection', () => {
  const created = new Date('2026-07-08T00:00:00.000Z');
  const selection = normalizeSelectionRow({
    id: 7,
    selector: '#submit',
    text_content: 'Submit',
    outer_html: '<button>Submit</button>',
    bounding_rect: { x: 1 },
    page_url: 'http://localhost:3000',
    page_title: 'Checkout',
    viewport: { width: 1280 },
    source_file_candidates: [{ path: 'src/App.tsx' }],
    evidence_paths: { page_screenshot: 'page.png' },
    task_id: '00000000-0000-0000-0000-000000000001',
    job_id: 'job-1',
    created_at: created,
    consumed_by: null,
  });

  assert.equal(selection.id, '7');
  assert.equal(selection.selector, '#submit');
  assert.equal(selection.taskId, '00000000-0000-0000-0000-000000000001');
  assert.equal(selection.jobId, 'job-1');
  assert.equal(selection.createdAt, created.toISOString());
  assert.deepEqual(selection.evidencePaths, { page_screenshot: 'page.png' });
});

test('writeEvidenceFile writes browser artifacts under project runtime evidence', () => {
  const root = mkdtempSync(join(tmpdir(), 'hermes-browser-'));
  try {
    const path = writeEvidenceFile(root, 'hermes', 'sel-1', 'page-text.txt', 'hello');
    assert.equal(existsSync(path), true);
    assert.equal(readFileSync(path, 'utf8'), 'hello');
    assert.match(path.replace(/\\/g, '/'), /projects\/hermes\/runtime\/evidence\/browser\/sel-1\/page-text\.txt$/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('browserStatus is safe when not connected', async () => {
  await disconnectBrowser().catch(() => undefined);
  assert.deepEqual(browserStatus(), { ok: true, connected: false, connectedAt: null, url: null });
});

function dummyHandlers() {
  return createToolHandlers({
    hermesRoot: process.cwd(),
    monorepoRoot: process.cwd(),
    projectSlug: 'hermes',
    llm: { hasConfig: () => false, modelFor: () => 'test', chat: async () => '' },
    llmRoles: [],
    artifactRegistry: {},
    flowBriefs: {},
    flowFromText: () => null,
    flowAliases: {},
  } as any);
}

test('browser_navigate rejects without pmApproved', async () => {
  const handlers = dummyHandlers();
  const result = await handlers.browser_navigate({ url: 'http://localhost:3000' }) as any;
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'BROWSER_INVALID_ARGUMENT');
  assert.match(result.error.message, /pmApproved/);
});

test('browser_click rejects without pmApproved', async () => {
  const handlers = dummyHandlers();
  const result = await handlers.browser_click({ selector: '#btn' }) as any;
  assert.equal(result.ok, false);
  assert.match(result.error.message, /pmApproved/);
});

test('browser_type rejects without pmApproved', async () => {
  const handlers = dummyHandlers();
  const result = await handlers.browser_type({ selector: '#input', text: 'hello' }) as any;
  assert.equal(result.ok, false);
  assert.match(result.error.message, /pmApproved/);
});

test('browser_navigate rejects non-localhost URL even with pmApproved', async () => {
  const handlers = dummyHandlers();
  const result = await handlers.browser_navigate({ url: 'https://example.com', pmApproved: true }) as any;
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'BROWSER_URL_BLOCKED');
});

test('browser_get_selected returns clear error when DB unavailable', async () => {
  const handlers = dummyHandlers();
  const result = await handlers.browser_get_selected({}) as any;
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'BROWSER_DB_UNAVAILABLE');
});
