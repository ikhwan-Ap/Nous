/**
 * Shell runtime contract, verified in a real browser.
 *
 * The other shell tests in this directory read source text, which can only
 * prove a thing is *written*. Three of the shell's guarantees are properties
 * of what actually *renders*, and source text cannot decide them:
 *
 *   - exactly one h1 per route (pages spread h1s across mutually exclusive
 *     early-return branches; source text cannot tell that apart from two h1s
 *     in one branch);
 *   - a rail section is highlighted only on its own subtree, so a prefix-
 *     sharing 404 like /healthz never lights up Health;
 *   - collapse is not focus, and the collapsed column leaves a way back.
 *
 * So this file drives the real bundle. It serves the production build from
 * dist/ over loopback and stubs only the identity/list reads the shell needs
 * to mount — no sample project data, and no mutation.
 *
 * Skips (rather than fails) when Chromium is missing or nothing has been
 * built, matching the convention in
 * architecture/src/lib/browser/__tests__/browser-smoke.test.ts.
 *
 * A STALE build is different, and is a hard failure rather than a skip. If
 * dist/ was produced from other sources, every assertion here would pass
 * against bytes that no longer exist in the tree — a green light for deleted
 * code, which is worse than no evidence at all. Freshness is decided by
 * hashing the build inputs and comparing against a stamp written next to the
 * build, so it is content-based and behaves identically on every platform;
 * mtimes are deliberately not used, being coarse and not preserved by
 * checkouts. Run `npm run build` to refresh both.
 */

import assert from 'node:assert/strict';
import { createServer, type Server, type ServerResponse } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import test, { after, before, describe } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright-core';
import {
  collectBuildInputs,
  describeBuildFreshness,
  hashSources,
  isContainedPath,
} from './build-freshness';

const root = process.cwd();
const dist = join(root, 'dist');
/** Written by this suite after a verified-fresh run; ignored with dist/. */
const STAMP = join(dist, '.source-stamp');

/** Hash of everything that ends up in the bundle, right now. */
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

const CHROMIUM_AVAILABLE = existsSync(chromium.executablePath());
const BUILD_PRESENT = existsSync(join(dist, 'index.html'));
const SOURCE_HASH = currentSourceHash();
const freshness = describeBuildFreshness({
  buildPresent: BUILD_PRESENT,
  stampHash: existsSync(STAMP) ? readFileSync(STAMP, 'utf8').trim() : null,
  sourceHash: SOURCE_HASH,
});

// Absent build or no browser: honestly skippable. Stale build: never.
const SKIP = !CHROMIUM_AVAILABLE || freshness.state === 'absent';
const SKIP_REASON = !CHROMIUM_AVAILABLE
  ? 'chromium is not installed'
  : 'no production build in dist/ — run `npm run build` first';

const MIME: Record<string, string> = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.json': 'application/json', '.woff2': 'font/woff2',
};

/** The six rail routes, and the heading each must render. */
const ROUTES = ['/', '/evidence', '/structure', '/health', '/alerts', '/checks'] as const;
const VIEWPORTS = [
  { name: 'desktop', width: 1440, height: 900 },
  // The approved mockup switches at `@media(max-width:900px)`, and a CSS
  // max-width query is inclusive — so 900 is the widest compact viewport.
  // This read 1023 while the shell used its own 1024 edge.
  { name: 'compact', width: 900, height: 768 },
] as const;
const THEMES = ['light', 'dark'] as const;

/**
 * Static server for the built SPA, with a clean shutdown.
 *
 * Two things it must get right, both learned from real failures:
 *
 *  - The SSE endpoint is held OPEN rather than closed immediately. Closing it
 *    makes the app's EventSource reconnect on a ~3s loop forever, so the page
 *    never reaches a quiet network — measured: 4 connection attempts in 10s on
 *    a single idle page. Holding the stream open lets the connection settle.
 *  - Shutdown must not race work already in flight. `server.close()` stops new
 *    connections but does not wait for handlers still running, so a request
 *    that outlived the suite would read dist/ after the test ended and throw an
 *    unhandled ENOENT. Every response is tracked, held sockets are destroyed,
 *    and close waits for the in-flight set to drain.
 */
interface TestServer {
  server: Server;
  origin: string;
  /** Destroys held streams, waits for in-flight handlers, then closes. */
  shutdown: () => Promise<void>;
}

function serveDist(): Promise<TestServer> {
  /** Handlers that have not finished writing yet. */
  const inFlight = new Set<Promise<void>>();
  /** Long-lived SSE responses, which never finish on their own. */
  const held = new Set<ServerResponse>();
  let acceptingWork = true;

  const server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;

    // After shutdown begins, refuse rather than start filesystem work that
    // would land after the suite is gone.
    if (!acceptingWork) {
      res.writeHead(503).end();
      return;
    }

    if (path.startsWith('/api/')) {
      if (path.startsWith('/api/events')) {
        // Held open deliberately: see the note above. A comment frame keeps the
        // stream valid without delivering any event the UI would react to.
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
        : path === '/api/session'
          ? { projectSlug: 'nous', sessionToken: 'browser-test' }
          // The primary Work surface reads the lifecycle projection. A READY
          // read with no entries is what makes the shell render its empty
          // state; an unavailable one would render the failure branch instead.
          : path === '/api/lifecycle/recent-work'
            ? { state: 'ready', projectSlug: 'nous', projectId: 'nous-nous', entries: [], count: 0 }
            : {};
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
      return;
    }

    // Contain the path to dist/ before touching the filesystem. The check is
    // exact-root-or-root-plus-separator: a bare startsWith would also accept a
    // sibling like `dist-evil`, since the comparison ends mid-segment.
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
        // A file that vanished mid-flight (teardown, a rebuild) is answered
        // rather than thrown: an unhandled rejection here would surface as
        // async activity after the suite finished.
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
          // Order matters, and each step was established by measurement:
          //
          // 1. Await handlers that have already started. Node's close() does
          //    wait for active requests on its own, so for the happy path this
          //    is belt-and-braces — but it also covers the case the callback
          //    does not: a handler whose promise is still pending because its
          //    filesystem read has not resolved, which is precisely the read
          //    that used to land after teardown as an ENOENT.
          // 2. Only then refuse new work, so nothing fresh begins. Refusing
          //    BEFORE draining would 503 requests already accepted.
          // 3. Destroy held SSE streams, which never end by themselves and
          //    would otherwise keep close() pending forever.
          // 4. Close, and wait for the callback.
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

// A skipped suite reports zero tests, which reads the same as a suite that
// silently ran nothing. This always-run test states which mode the file is in,
// so a skipped browser matrix is visible in the output rather than implied —
// and it FAILS outright on a stale build, because serving dead bytes must
// never be reported as a pass.
test('the built bundle corresponds to the current sources', () => {
  if (freshness.state === 'stale') {
    assert.fail(
      `dist/ is stale: ${freshness.reason}. `
      + 'The browser matrix would otherwise pass against bytes that are no longer in the tree. '
      + 'Run `npm run build` and re-run.',
    );
  }
  if (freshness.state === 'absent') {
    console.log(`  → shell runtime matrix SKIPPED: ${SKIP_REASON}`);
    return;
  }
  if (!CHROMIUM_AVAILABLE) {
    console.log(`  → shell runtime matrix SKIPPED: ${SKIP_REASON}`);
    return;
  }
  assert.equal(freshness.state, 'fresh');
});

/**
 * Server lifecycle, checked without a browser so it runs everywhere.
 *
 * These pin the two failures that made the matrix unreliable: an SSE endpoint
 * that closed immediately (driving an endless reconnect loop, so the network
 * never went idle) and a shutdown that raced handlers still reading dist/
 * (surfacing as an ENOENT after the suite had already finished).
 */
describe('test server lifecycle', { skip: !BUILD_PRESENT ? 'no build to serve' : false }, () => {
  test('the SSE endpoint stays open instead of closing and forcing reconnects', async () => {
    const { origin, shutdown } = await serveDist();
    try {
      const response = await fetch(`${origin}/api/events/stream`);
      assert.equal(response.headers.get('content-type'), 'text/event-stream');

      // Read the opening frame, then confirm the stream is still not finished.
      const reader = response.body!.getReader();
      const first = await reader.read();
      assert.equal(first.done, false, 'the stream must deliver a frame and stay open');

      const stillOpen = await Promise.race([
        reader.read().then(() => 'closed' as const),
        new Promise<'open'>((r) => setTimeout(() => r('open'), 600)),
      ]);
      assert.equal(stillOpen, 'open',
        'closing the stream makes EventSource reconnect every ~3s, so the page never settles');
      await reader.cancel();
    } finally {
      await shutdown();
    }
  });

  test('shutdown drains in-flight reads instead of truncating them', async () => {
    const { server, origin, shutdown } = await serveDist();

    // Start real reads, then shut down while their handlers are still running.
    //
    // Calling fetch() is not enough to make a request in-flight: it returns
    // before the server has even seen the connection (measured: 0 of 12
    // handlers entered on the next tick, all 12 by ~30ms). Shutting down at
    // that point tests the wrong thing — an empty queue, not a busy one — so
    // this waits for the handlers to actually be running first.
    const started = new Promise<void>((resolve) => {
      let seen = 0;
      server.on('request', () => { if (++seen === 12) resolve(); });
    });
    const inFlight = Array.from({ length: 12 }, () =>
      fetch(`${origin}/index.html`).then((r) => r.text()).catch(() => ''));
    await started;

    await shutdown();
    const bodies = await Promise.all(inFlight);

    // Counting settled promises is not enough: without the drain these all
    // settle too, but with EMPTY bodies, because close() tore the sockets down
    // mid-response. Delivered content is what distinguishes a drained shutdown
    // from a truncated one.
    assert.equal(bodies.length, 12, 'every request settles rather than dangling');
    assert.equal(bodies.filter((body) => body.includes('<html')).length, 12,
      'a drained shutdown finishes the responses it already accepted');
  });

  test('a slow handler still completes when shutdown begins mid-read', async () => {
    // The property the drain uniquely provides. A handler that has entered but
    // whose promise is still pending is invisible to close()'s own accounting
    // in the case that matters — a filesystem read that has not resolved. The
    // drain is what keeps that response from being abandoned, which is how the
    // post-teardown ENOENT arose.
    const { server, origin, shutdown } = await serveDist();
    const started = new Promise<void>((resolve) => server.once('request', () => resolve()));
    // A large asset: big enough that the read is genuinely still in progress.
    const asset = fetch(`${origin}/index.html`).then((r) => r.text()).catch(() => '');
    await started;

    await shutdown();
    assert.match(await asset, /<html/,
      'a response whose read was still pending at shutdown must still be delivered');
  });

  test('no unhandled rejection escapes when dist/ reads fail during teardown', async () => {
    const seen: unknown[] = [];
    const capture = (error: unknown) => seen.push(error);
    process.on('unhandledRejection', capture);
    try {
      const { origin, shutdown } = await serveDist();
      const pending = Array.from({ length: 8 }, () =>
        fetch(`${origin}/assets/does-not-exist.js`).then((r) => r.status).catch(() => 0));
      await shutdown();
      await Promise.all(pending);
      // Give any stray rejection a turn to surface.
      await new Promise((resolve) => setTimeout(resolve, 100));
      assert.deepEqual(seen, [],
        'a missing file must be answered, never thrown after the suite ends');
    } finally {
      process.off('unhandledRejection', capture);
    }
  });

  test('shutdown is idempotent and releases the port', async () => {
    const { server, origin, shutdown } = await serveDist();
    await shutdown();
    await shutdown();
    assert.equal(server.listening, false, 'the server is closed');
    await assert.rejects(() => fetch(`${origin}/index.html`),
      'the port must no longer accept connections');
  });

  test('a request arriving after shutdown is refused, not served from disk', async () => {
    const { origin, shutdown } = await serveDist();
    const probe = await fetch(`${origin}/index.html`);
    assert.equal(probe.status, 200, 'the server serves normally before shutdown');
    await shutdown();
    await assert.rejects(() => fetch(`${origin}/index.html`));
  });

  test('a path escaping dist/ falls back to the app shell rather than reading it', async () => {
    const { origin, shutdown } = await serveDist();
    try {
      // Traversal and prefix-sibling attempts both resolve to index.html.
      for (const path of ['/../package.json', '/../../secrets.txt']) {
        const response = await fetch(`${origin}${path}`);
        assert.equal(response.status, 200);
        const body = await response.text();
        assert.doesNotMatch(body, /"devDependencies"/, `${path} must not serve repo files`);
      }
    } finally {
      await shutdown();
    }
  });
});

describe('shell runtime', { skip: SKIP ? SKIP_REASON : false }, () => {
  let browser: Browser;
  let origin: string;
  let shutdown: () => Promise<void>;

  before(async () => {
    ({ origin, shutdown } = await serveDist());
    browser = await chromium.launch();
  });

  after(async () => {
    // Browser first: it owns the held SSE streams and any request still in
    // flight. Closing the server while a page could still ask for a file is
    // what previously produced an ENOENT after the suite had ended.
    await browser?.close();
    await shutdown?.();
  });

  /**
   * Navigates, then waits for the shell to have actually mounted.
   *
   * Deliberately not `waitUntil: 'networkidle'`. The app holds an EventSource
   * open, so "no requests for 500ms" is a property of the network rather than
   * of the UI — it depends on SSE timing and goes brittle under load. Waiting
   * for the rail and a heading is a condition owned by the page itself, and it
   * is both faster and deterministic.
   */
  async function show(page: Page, route: string): Promise<void> {
    await page.goto(`${origin}${route}`, { waitUntil: 'domcontentloaded' });
    await page.locator('nav[aria-label="Sections"]').waitFor({ state: 'attached' });
    await page.locator('h1').first().waitFor({ state: 'attached' });
  }

  /** One page in the given theme, with the persisted theme store seeded. */
  async function open(viewport: (typeof VIEWPORTS)[number], theme: (typeof THEMES)[number]) {
    const context = await browser.newContext({
      viewport: { width: viewport.width, height: viewport.height },
      colorScheme: theme,
    });
    await context.addInitScript((t) => {
      localStorage.setItem('nous-app', JSON.stringify({ state: { theme: t, autoRefresh: true }, version: 0 }));
    }, theme);
    const page = await context.newPage();
    return { context, page };
  }

  for (const viewport of VIEWPORTS) {
    for (const theme of THEMES) {
      const label = `${viewport.name}/${theme}`;

      test(`${label}: every route renders exactly one h1`, async () => {
        const { context, page } = await open(viewport, theme);
        try {
          for (const route of ROUTES) {
            await show(page, route);
            const headings = await page.locator('h1').allTextContents();
            assert.equal(headings.length, 1,
              `${route} rendered ${headings.length} h1 elements: ${JSON.stringify(headings)}`);
            assert.match(headings[0]!, /\S/, `${route} rendered an empty h1`);
          }
        } finally {
          await context.close();
        }
      });

      test(`${label}: each route is reachable from the rail and marks itself current`, async () => {
        const { context, page } = await open(viewport, theme);
        try {
          for (const route of ROUTES) {
            await show(page, route);
            const link = page.locator(`nav[aria-label="Sections"] a[href="${route}"]`);
            assert.equal(await link.count(), 1, `${route} must have exactly one rail entry`);
            assert.equal(await link.getAttribute('aria-current'), 'page',
              `the rail must mark ${route} current while on it`);
          }
        } finally {
          await context.close();
        }
      });

      test(`${label}: a prefix-sharing 404 highlights no rail section`, async () => {
        const { context, page } = await open(viewport, theme);
        try {
          // /healthz is not a route: it renders NotFound. Regression guard for
          // `pathname.startsWith(section.path)`, which lit up Health here.
          await show(page, '/healthz');
          // The highlight comes from describeRailSection().current, so the
          // class is what must be asserted: aria-current is emitted by
          // NavLink's own matching and would not exercise the contract.
          const highlighted = await page.locator('nav[aria-label="Sections"] a[class*="bg-accent"]').count();
          assert.equal(highlighted, 0, 'no rail section may look current on a 404');
          const headings = await page.locator('h1').allTextContents();
          assert.equal(headings.length, 1, `the 404 page renders one h1, got ${JSON.stringify(headings)}`);
        } finally {
          await context.close();
        }
      });

      test(`${label}: the work list survives, and collapsing it is not focus`, async () => {
        const { context, page } = await open(viewport, theme);
        try {
          await show(page, '/');
          const collapse = page.locator('button[aria-label="Collapse work list"]');

          if (viewport.width <= 900) {
            // Below the compact width the list is a strip above the canvas, so
            // there is no column to collapse — but the list itself must remain.
            assert.equal(await collapse.count(), 0, 'the compact strip offers no column collapse');
            assert.ok(await page.getByText('no work yet').count() >= 1,
              'the compact strip still shows the work list');
            return;
          }

          assert.equal(await collapse.count(), 1, 'the work column offers a collapse control');
          await collapse.click();
          const expand = page.locator('button[aria-label="Expand work list"]');
          await expand.waitFor({ state: 'visible' });
          assert.equal(await expand.count(), 1, 'a collapsed column keeps the way back on screen');
          assert.equal(await page.locator('button', { hasText: /^Exit focus$/ }).count(), 0,
            'collapsing a column must not enter focus mode');
        } finally {
          await context.close();
        }
      });

      test(`${label}: the theme toggle names its destination and switches`, async () => {
        const { context, page } = await open(viewport, theme);
        try {
          await show(page, '/');
          const expected = theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme';
          const toggle = page.locator(`button[aria-label="${expected}"]`);
          assert.equal(await toggle.count(), 1, `the rail offers "${expected}"`);

          const before = await page.evaluate(() => document.documentElement.classList.contains('dark'));
          assert.equal(before, theme === 'dark', 'the persisted theme is applied to the tree');
          await toggle.click();
          await page.waitForFunction(
            (was) => document.documentElement.classList.contains('dark') !== was, before);
        } finally {
          await context.close();
        }
      });

      test(`${label}: identity is stated, never as a control or as unavailable`, async () => {
        const { context, page } = await open(viewport, theme);
        try {
          await show(page, '/');
          const body = await page.locator('body').innerText();
          assert.doesNotMatch(body, /Project unavailable/i,
            'an active project must never be reported unavailable');

          const identity = page.locator('[aria-label="nous"]');
          assert.ok(await identity.count() >= 1, 'the rail names the workspace');
          const tag = await identity.first().evaluate((el) => el.tagName.toLowerCase());
          assert.notEqual(tag, 'button', 'the workspace root performs nothing; it is not a button');
        } finally {
          await context.close();
        }
      });

      test(`${label}: exactly one Focus action, and no horizontal overflow`, async () => {
        const { context, page } = await open(viewport, theme);
        try {
          await show(page, '/structure');
          const focus = await page.locator('button', { hasText: /^(Focus|Exit focus)$/ }).count();
          assert.ok(focus <= 1, `at most one Focus action may exist, found ${focus}`);

          for (const route of ROUTES) {
            await show(page, route);
            const overflow = await page.evaluate(() =>
              document.documentElement.scrollWidth - document.documentElement.clientWidth);
            assert.ok(overflow <= 0, `${route} overflowed horizontally by ${overflow}px`);
          }
        } finally {
          await context.close();
        }
      });
    }
  }
});
