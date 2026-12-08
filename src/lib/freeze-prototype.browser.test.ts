// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

/**
 * Frozen `Object.prototype` browser regression suite (US-14).
 *
 * Tauri's `app.security.freezePrototype = true` executes
 * `Object.freeze(Object.prototype)` before application scripts evaluate.
 *
 * This suite serves the real built `dist/` bundle, injects
 * `Object.freeze(Object.prototype)` via `addInitScript` BEFORE any module
 * runs, and proves:
 *  - `/` mounts `#root` non-empty with 0 page errors and never loads Cytoscape;
 *  - theme toggling and fallback 404 routes render cleanly with 0 page errors.
 */

import assert from 'node:assert/strict';
import { createServer, type Server, type ServerResponse } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import test, { after, before, describe } from 'node:test';
import { chromium, type Browser } from 'playwright-core';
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
    ...['index.html', 'vite.config.ts', 'postcss.config.js']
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

  test('startup route / mounts under frozen Object.prototype without loading cytoscape and handles theme toggle with 0 page errors', async () => {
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

      // Exercise live theme toggling under frozen prototype.
      const themeToggle = page.locator('button[aria-label^="Switch to "]').first();
      await themeToggle.click();
      await page.waitForTimeout(200);

      assert.deepEqual(
        pageErrors,
        [],
        `unexpected page errors after theme toggle: ${pageErrors.join('; ')}`,
      );
    } finally {
      await context.close();
    }
  });

  test('direct loads of removed secondary routes and unknown paths render NotFound cleanly under frozen Object.prototype', async () => {
    const { context, page, pageErrors } = await openFrozenPage();
    try {
      for (const route of ['/structure', '/evidence', '/health', '/alerts', '/checks', '/healthz']) {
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
        `unexpected page errors across fallback routes: ${pageErrors.join('; ')}`,
      );
    } finally {
      await context.close();
    }
  });
});
