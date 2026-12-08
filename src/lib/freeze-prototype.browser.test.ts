// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

/**
 * Frozen `Object.prototype` browser regression suite (US-14).
 *
 * Tauri's `app.security.freezePrototype = true` executes
 * `Object.freeze(Object.prototype)` before application scripts evaluate.
 * Previously, Playwright tests never injected that freeze and missed the
 * `TypeError: Attempted to assign to readonly property` crash triggered by
 * Cytoscape's eager import on boot.
 *
 * This suite serves the real built `dist/` bundle, injects
 * `Object.freeze(Object.prototype)` via `addInitScript` BEFORE any module
 * runs, and proves:
 *  - `/` mounts `#root` non-empty with 0 page errors and never loads the lazy
 *    Cytoscape chunk on boot;
 *  - `/structure` (both via client-side rail navigation and direct URL load)
 *    mounts Cytoscape onto a real `<canvas>`, runs selectors & theme restyle,
 *    and produces 0 page errors;
 *  - every remaining secondary route (`/evidence`, `/health`, `/alerts`,
 *    `/checks`, `/healthz`) renders cleanly with 0 page errors.
 */

import assert from 'node:assert/strict';
import { createServer, type Server, type ServerResponse } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import test, { after, before, describe } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright-core';
import { resolveBrowserExecutable } from './browser-executable';
import {
  collectBuildInputs,
  describeBuildFreshness,
  hashSources,
  isContainedPath,
} from './build-freshness';

const root = process.cwd();
const dist = join(root, 'dist');
const STAMP = join(dist, '.source-stamp');

function currentSourceHash(): string {
  const inputs = [
    ...collectBuildInputs(root, join(root, 'src')),
    ...['index.html', 'vite.config.ts', 'tailwind.config.js', 'postcss.config.js']
      .filter((file) => existsSync(join(root, file))),
  ];
  return hashSources(inputs.map((path) => ({
    path,
    content: readFileSync(join(root, path), 'utf8'),
  })));
}

const BUILD_PRESENT = existsSync(join(dist, 'index.html'));
const SOURCE_HASH = currentSourceHash();
const freshness = describeBuildFreshness({
  buildPresent: BUILD_PRESENT,
  stampHash: existsSync(STAMP) ? readFileSync(STAMP, 'utf8').trim() : null,
  sourceHash: SOURCE_HASH,
});

function requireFreshBuild(): void {
  if (!BUILD_PRESENT || freshness.state === 'absent') {
    assert.fail('no production build in dist/ — run `npm run build` first');
  }
  if (freshness.state !== 'fresh') {
    assert.fail(
      `dist/ is ${freshness.state}: ${freshness.reason}. `
      + 'Run `npm run build` and re-run.',
    );
  }
}

const MIME: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
};

/** Bounded published structure DTO so `/structure` exercises real Cytoscape canvas rendering. */
const GRAPHIFY_VIEW_FIXTURE = {
  state: 'live',
  projectSlug: 'nous',
  digest: 'sha256:freezeprototype1234567890abcdef',
  builtAt: '2026-12-08T08:00:00.000Z',
  freshness: 'fresh',
  nodes: [
    { id: 'entry:main', label: 'main.tsx', kind: 'entry', path: 'src/main.tsx', community: 1 },
    { id: 'mod:app', label: 'App.tsx', kind: 'module', path: 'src/App.tsx', community: 1 },
    { id: 'mod:graph', label: 'GraphView.tsx', kind: 'module', path: 'src/pages/graphify/GraphView.tsx', community: 1 },
  ],
  edges: [
    { id: 'e:main-app', source: 'entry:main', target: 'mod:app', kind: 'imports' },
    { id: 'e:app-graph', source: 'mod:app', target: 'mod:graph', kind: 'lazy-imports' },
  ],
  truncated: { nodes: 0, edges: 0 },
  communities: {
    total: 1,
    items: [{ id: 1, label: 'frontend-shell', size: 3, present: 3 }],
    truncated: 0,
    omitted: 0,
    membershipComplete: true,
  },
  mayTreatAsPassProof: false,
};

interface TestServer {
  server: Server;
  origin: string;
  shutdown: () => Promise<void>;
}

function serveDist(): Promise<TestServer> {
  const inFlight = new Set<Promise<void>>();
  const held = new Set<ServerResponse>();
  let acceptingWork = true;

  const server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;

    if (!acceptingWork) {
      res.writeHead(503).end();
      return;
    }

    if (path.startsWith('/api/')) {
      if (path.startsWith('/api/events')) {
        res.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
        });
        res.write(': connected\n\n');
        held.add(res);
        res.on('close', () => held.delete(res));
        return;
      }

      const body = path === '/api/project'
        ? { activeProject: 'nous', known: [{ slug: 'nous', label: 'nous' }] }
        : path === '/api/projects'
          ? { activeProject: 'nous', projects: [{ slug: 'nous', label: 'nous' }] }
          : path === '/api/session'
            ? { projectSlug: 'nous', sessionToken: 'freeze-browser-test' }
            : path === '/api/lifecycle/recent-work'
              ? { state: 'ready', projectSlug: 'nous', projectId: 'nous-nous', entries: [], count: 0 }
              : path === '/api/graphify/status'
                ? {
                  projectSlug: 'nous',
                  freshness: 'fresh',
                  nodeCount: GRAPHIFY_VIEW_FIXTURE.nodes.length,
                  edgeCount: GRAPHIFY_VIEW_FIXTURE.edges.length,
                  builtAt: GRAPHIFY_VIEW_FIXTURE.builtAt,
                  version: '0.17.1',
                }
                : path === '/api/graphify/view'
                  ? GRAPHIFY_VIEW_FIXTURE
                  : path === '/api/artifacts'
                    ? { artifacts: [], count: 0 }
                    : path === '/api/alerts'
                      ? { alerts: [], count: 0 }
                      : path === '/api/knowledge/overview'
                        ? {
                          state: 'ready',
                          contractVersion: 'knowledge_k3_overview/v1',
                          projectSlug: 'nous',
                          projectId: '00000000-0000-4000-8000-000000000001',
                          publishedCount: 0,
                          publishedByTier: { A: 0, B: 0, C: 0 },
                          heldCount: 0,
                          discussionRequiredCount: 0,
                          heldCandidates: [],
                          limit: 50,
                          truncated: false,
                        }
                        : {};

      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
      return;
    }

    const candidate = join(dist, path);
    const file = isContainedPath(dist, candidate) && path !== '/' && existsSync(candidate)
      ? candidate
      : join(dist, 'index.html');

    const pending = readFile(file)
      .then((bytes) => {
        res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
        res.end(bytes);
      })
      .catch(() => {
        if (!res.headersSent) res.writeHead(404);
        res.end();
      })
      .finally(() => {
        inFlight.delete(pending);
      });
    inFlight.add(pending);
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      resolve({
        server,
        origin: `http://127.0.0.1:${port}`,
        shutdown: async () => {
          while (inFlight.size > 0) await Promise.all([...inFlight]);
          acceptingWork = false;
          for (const response of held) response.destroy();
          held.clear();
          await new Promise<void>((done) => server.close(() => done()));
        },
      });
    });
  });
}

describe('frozen Object.prototype browser runtime (Tauri freezePrototype parity)', () => {
  let browser: Browser;
  let origin: string;
  let shutdown: () => Promise<void>;

  before(async () => {
    const executable = resolveBrowserExecutable();
    requireFreshBuild();
    ({ origin, shutdown } = await serveDist());
    browser = await chromium.launch({
      executablePath: executable,
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });
  });

  after(async () => {
    await browser?.close();
    await shutdown?.();
  });

  async function openFrozenPage() {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    // Mirror Tauri's `app.security.freezePrototype = true` BEFORE any bundle executes.
    await context.addInitScript(() => {
      Object.freeze(Object.prototype);
    });
    const page = await context.newPage();
    const pageErrors: string[] = [];
    const requestedAssets: string[] = [];

    page.on('pageerror', (err) => {
      pageErrors.push(`${err.name}: ${err.message}`);
    });
    page.on('request', (req) => {
      const pathname = new URL(req.url()).pathname;
      if (pathname.startsWith('/assets/') && pathname.endsWith('.js')) {
        requestedAssets.push(pathname);
      }
    });

    return { context, page, pageErrors, requestedAssets };
  }

  async function assertCytoscapeCanvasMounted(page: Page): Promise<void> {
    const container = page.locator('div[role="img"][aria-label^="Structure graph"]');
    await container.waitFor({ state: 'visible', timeout: 10_000 });

    await page.waitForFunction(() => {
      const el = document.querySelector('div[role="img"][aria-label^="Structure graph"]') as
        | (HTMLDivElement & { _cyreg?: { cy?: { nodes: () => { length: number } } } })
        | null;
      return Boolean(el?._cyreg?.cy && el._cyreg.cy.nodes().length === 3 && el.querySelector('canvas'));
    }, undefined, { timeout: 10_000 });

    const stats = await page.evaluate(() => {
      const el = document.querySelector('div[role="img"][aria-label^="Structure graph"]') as
        | (HTMLDivElement & {
          _cyreg: {
            cy: {
              nodes: () => { length: number };
              edges: () => { length: number };
              $: (selector: string) => { length: number };
              style: () => { json: () => Array<{ selector: string }> };
            };
          };
        });
      const cy = el._cyreg.cy;
      return {
        frozen: Object.isFrozen(Object.prototype),
        canvases: el.querySelectorAll('canvas').length,
        nodes: cy.nodes().length,
        edges: cy.edges().length,
        moduleNodes: cy.$('node[kind = "module"]').length,
        styleBlocks: cy.style().json().length,
      };
    });

    assert.equal(stats.frozen, true, 'Object.prototype must stay frozen on /structure');
    assert.ok(stats.canvases >= 1, 'Cytoscape must mount at least one <canvas>');
    assert.equal(stats.nodes, 3, 'Cytoscape must render all 3 fixture nodes');
    assert.equal(stats.edges, 2, 'Cytoscape must render both fixture edges');
    assert.equal(stats.moduleNodes, 2, 'Cytoscape selector matching must work under frozen prototype');
    assert.ok(stats.styleBlocks >= 4, 'Cytoscape stylesheet serialization (Selector.prototype.toString) must work');
  }

  test('startup route / mounts under frozen Object.prototype without loading cytoscape, then /structure renders with 0 page errors', async () => {
    const { context, page, pageErrors, requestedAssets } = await openFrozenPage();
    try {
      await page.goto(`${origin}/`, { waitUntil: 'domcontentloaded' });
      await page.locator('nav[aria-label="Sections"]').waitFor({ state: 'attached', timeout: 10_000 });
      await page.locator('h1').first().waitFor({ state: 'attached', timeout: 10_000 });

      const rootState = await page.evaluate(() => ({
        frozen: Object.isFrozen(Object.prototype),
        rootChildren: document.getElementById('root')?.childElementCount ?? 0,
      }));
      assert.equal(rootState.frozen, true, 'Object.prototype must be frozen before app scripts run');
      assert.ok(rootState.rootChildren > 0, '#root must not be blank on /');
      assert.deepEqual(pageErrors, [], `unexpected page errors on /: ${pageErrors.join('; ')}`);

      // Confirm no chunk loaded on `/` contains Cytoscape.
      assert.ok(requestedAssets.length >= 1, 'startup must load at least the entry JS bundle');
      for (const assetPath of requestedAssets) {
        const assetFile = join(dist, assetPath.replace(/^\//, ''));
        const bytes = readFileSync(assetFile, 'utf8');
        assert.equal(
          bytes.includes('A headless instance can not render images'),
          false,
          `startup asset ${assetPath} must not contain Cytoscape`,
        );
      }

      // Navigate client-side to /structure via the rail link.
      const beforeStructureCount = requestedAssets.length;
      await page.locator('nav[aria-label="Sections"] a[href="/structure"]').click();
      await assertCytoscapeCanvasMounted(page);

      assert.ok(
        requestedAssets.length > beforeStructureCount,
        'navigating to /structure must lazy-load its chunk on demand',
      );

      // Exercise live theme restyling on the mounted Cytoscape instance.
      const themeToggle = page.locator('button[aria-label^="Switch to "]').first();
      await themeToggle.click();
      await page.waitForTimeout(200);

      assert.deepEqual(
        pageErrors,
        [],
        `unexpected page errors after /structure render & restyle: ${pageErrors.join('; ')}`,
      );
    } finally {
      await context.close();
    }
  });

  test('direct loads of /structure and all other secondary routes succeed under frozen Object.prototype with 0 page errors', async () => {
    const { context, page, pageErrors } = await openFrozenPage();
    try {
      await page.goto(`${origin}/structure`, { waitUntil: 'domcontentloaded' });
      await assertCytoscapeCanvasMounted(page);

      for (const route of ['/evidence', '/health', '/alerts', '/checks', '/healthz']) {
        await page.goto(`${origin}${route}`, { waitUntil: 'domcontentloaded' });
        await page.locator('h1').first().waitFor({ state: 'attached', timeout: 10_000 });
        const children = await page.evaluate(
          () => document.getElementById('root')?.childElementCount ?? 0,
        );
        assert.ok(children > 0, `#root must render on ${route}`);
      }

      assert.deepEqual(
        pageErrors,
        [],
        `unexpected page errors across secondary routes: ${pageErrors.join('; ')}`,
      );
    } finally {
      await context.close();
    }
  });
});
