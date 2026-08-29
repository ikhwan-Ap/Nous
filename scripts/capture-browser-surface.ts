/**
 * Captures the Work and Browser surfaces from the real production bundle.
 *
 * Serves dist/ over loopback with the same bounded stubs the shell runtime
 * suite uses, then photographs both canvas modes at the two approved
 * viewports. It starts no adapter, invokes only the bounded digest read, and
 * writes only PNGs under runtime/screenshots/.
 *
 * Usage: tsx scripts/capture-browser-surface.ts
 */

import { createServer, type ServerResponse } from 'node:http';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { chromium } from 'playwright-core';

const root = process.cwd();
const dist = join(root, 'dist');
const outDir = join(root, 'runtime', 'screenshots');

const MIME: Record<string, string> = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.json': 'application/json', '.woff2': 'font/woff2',
};

const VIEWPORTS = [
  { name: 'desktop-1440x900', width: 1440, height: 900 },
  { name: 'compact-1023x768', width: 1023, height: 768 },
] as const;

/**
 * The browser adapter status this capture renders against.
 *
 * `connected: true` with one bound target is a REAL shape from the live
 * contract — it is what the adapter returns when a server-owned target is
 * bound. It is stubbed here because launching a real CDP target requires
 * scoped approval this script deliberately does not request.
 */
const BROWSER_STATUS = {
  ok: true,
  sessions: [{
    sessionId: 'capture-session',
    connected: true,
    connectedAt: new Date().toISOString(),
    targets: [{ targetId: 'target-7f31', url: 'http://127.0.0.1:4501/work' }],
  }],
};

/** A bounded real-shape response from POST /api/browser/read; no raw page text. */
const BROWSER_TEXT_CAPTURE = {
  ok: true,
  textDigest: '4e9a6b7d137c25619fe0628b37f95f4f1b9ec64f12dbb34aeec45602a62bbf31',
  url: 'http://127.0.0.1:4501/work',
  title: 'Nous workspace',
};

const held = new Set<ServerResponse>();

const server = createServer((req, res) => {
  const path = new URL(req.url ?? '/', 'http://localhost').pathname;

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
      : path === '/api/session'
        ? { projectSlug: 'nous', sessionToken: 'capture' }
        : path === '/api/browser/status'
          ? BROWSER_STATUS
          : path === '/api/browser/read' && req.method === 'POST'
            ? BROWSER_TEXT_CAPTURE
          : path === '/api/lifecycle/recent-work'
            ? { state: 'ready', projectSlug: 'nous', projectId: 'nous-nous', entries: [], count: 0 }
            : {};
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
    return;
  }

  const candidate = join(dist, path);
  const file = path !== '/' && candidate.startsWith(dist) && existsSync(candidate)
    ? candidate
    : join(dist, 'index.html');
  readFile(file)
    .then((bytes) => {
      res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
      res.end(bytes);
    })
    .catch(() => { if (!res.headersSent) res.writeHead(404); res.end(); });
});

async function main(): Promise<void> {
  if (!existsSync(join(dist, 'index.html'))) throw new Error('no build in dist/ — run the build first');
  mkdirSync(outDir, { recursive: true });

  const origin = await new Promise<string>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve(`http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`);
    });
  });

  const browser = await chromium.launch();
  try {
    for (const viewport of VIEWPORTS) {
      const page = await browser.newPage({ viewport: { width: viewport.width, height: viewport.height } });
      await page.goto(`${origin}/`, { waitUntil: 'domcontentloaded' });
      await page.locator('nav[aria-label="Sections"]').waitFor({ timeout: 15_000 });

      await page.screenshot({ path: join(outDir, `work-${viewport.name}.png`) });

      // Swap to the Browser surface through the header control itself, so the
      // capture proves the toggle works rather than a URL that bypasses it.
      const toggle = page.locator('button[aria-label="Browser"]');
      await toggle.waitFor({ timeout: 15_000 });
      await toggle.click();
      await page.locator('section[aria-label="Browser"]').waitFor({ timeout: 15_000 });

      // Exercise the real control path against the bounded read-response shape,
      // then photograph the digest result rather than an inert mockup state.
      const captureText = page.getByRole('button', { name: 'Capture text' });
      await captureText.click();
      await page.getByText('Latest text capture').waitFor({ timeout: 15_000 });
      await page.screenshot({ path: join(outDir, `browser-${viewport.name}.png`) });

      // The accessible name stays stable because aria-pressed reports whether
      // the named Browser surface is active; title alone names the next action.
      const pressed = await page.locator('button[aria-label="Browser"]').getAttribute('aria-pressed');
      const text = await page.locator('section[aria-label="Browser"]').innerText();
      console.log(`${viewport.name}: aria-pressed=${pressed}`);
      console.log(text.split('\n').filter(Boolean).map((l) => `    ${l}`).join('\n'));

      await page.close();
    }
  } finally {
    await browser.close();
    for (const response of held) response.destroy();
    held.clear();
    await new Promise<void>((done) => server.close(() => done()));
  }
  console.log(`\nscreenshots → ${outDir}`);
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
