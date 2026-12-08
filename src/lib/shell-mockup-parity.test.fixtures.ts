/**
 * Shared HTTP server and page helpers for shell mockup parity browser suites.
 */
import assert from 'node:assert/strict';
import { createServer, type Server, type ServerResponse } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { collectBuildInputs, describeBuildFreshness, hashSources, isContainedPath } from './build-freshness';

export const root = process.cwd();
export const dist = join(root, 'dist');
export const STAMP = join(dist, '.source-stamp');
export const MOCKUP = join(root, 'docs', 'design', 'mockups', 'nous-product-workspace.html');

export function currentSourceHash(): string {
  const inputs = [
    ...collectBuildInputs(root, join(root, 'src')),
    ...['index.html', 'vite.config.ts', 'tailwind.config.js', 'postcss.config.js']
      .filter((file) => existsSync(join(root, file))),
  ];
  return hashSources(inputs.map((path) => ({ path, content: readFileSync(join(root, path), 'utf8') })));
}

export const BUILD_PRESENT = existsSync(join(dist, 'index.html'));
export const freshness = describeBuildFreshness({
  buildPresent: BUILD_PRESENT,
  stampHash: existsSync(STAMP) ? readFileSync(STAMP, 'utf8').trim() : null,
  sourceHash: currentSourceHash(),
});

export function requireFreshBuild(): void {
  if (freshness.state !== 'fresh') {
    assert.fail(`dist/ is ${freshness.state}: ${freshness.reason}. Run \`npm run build\` and re-run.`);
  }
}

export const MIME: Record<string, string> = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.json': 'application/json', '.woff2': 'font/woff2',
};

/**
 * The mockup's own declared geometry, read from the file rather than copied.
 * These are the numbers the approved design commits to; the app must match
 * them, and when the design moves, this moves with it.
 */
export function mockupToken(name: string): number {
  const source = readFileSync(MOCKUP, 'utf8');
  const found = new RegExp(`--${name}\\s*:\\s*(\\d+(?:\\.\\d+)?)px`).exec(source);
  assert.ok(found, `the mockup must declare --${name} in px`);
  return Number(found[1]);
}

/**
 * The stage header height the mockup declares, and the top edge it anchors the
 * Details overlay to. Read from the design so the two can never drift apart
 * here without the design moving first.
 */
export function mockupStageHeadHeight(): number {
  const source = readFileSync(MOCKUP, 'utf8');
  const head = /\.work-list-head,\.stage-head\{height:(\d+)px/.exec(source);
  assert.ok(head, 'the mockup must declare .stage-head height in px');
  const anchor = /\.details\{position:absolute;[^}]*top:(\d+)px/.exec(source);
  assert.ok(anchor, 'the mockup must anchor .details to a declared top offset');
  assert.equal(anchor[1], head[1],
    'the design anchors Details to the stage header; if these differ, read the design again');
  return Number(head[1]);
}

/** The width at which the mockup's own stylesheet starts collapsing the work column. */
export function mockupCompactBreakpoint(): number {
  const source = readFileSync(MOCKUP, 'utf8');
  // The first max-width query that collapses .work-list to the rail strip.
  const found = /@media\(max-width:(\d+)px\)\{\.work-list\{width:44px\}/.exec(source);
  assert.ok(found, 'the mockup must collapse .work-list at a declared max-width');
  return Number(found[1]);
}

/**
 * Two pieces of work, each with its own activity, served through the real
 * `/api/lifecycle/recent-work` contract.
 *
 * This is controlled DATA, not a mocked component: the app parses it with
 * `readLifecycleWork` and renders it through the same path production uses. The
 * identities are explicit — each row names the task it belongs to — because the
 * projection is only allowed to group on identities it was actually given.
 *
 * The last row deliberately carries NO task binding. An uncorrelated event must
 * stay uncorrelated: guessing which work it belongs to is exactly the inference
 * the contract forbids.
 */
export const RECENT_WORK_ENTRIES = [
  {
    id: 'ev-a1', time: '2026-09-11T10:00:00.000Z', label: 'ALPHA planned the audit',
    taskId: 'task-alpha', runId: 'run-alpha', sessionId: null, status: 'running',
    // `scheme://…` is what the contract's own pointer shape requires; a bare
    // `artifact:review:v3` is rejected as malformed by `describeEvidencePointer`
    // and would never reach the panel. The fixture follows the contract rather
    // than the contract being widened to accept the fixture.
    evidence: [{
      uri: 'artifact://run-alpha/auth-boundary-review.json',
      trust: 'verified', freshness: 'fresh', durable: true, maySupportCurrentState: true,
    }],
  },
  {
    id: 'ev-a2', time: '2026-09-11T10:01:00.000Z', label: 'ALPHA read the session module',
    taskId: 'task-alpha', runId: 'run-alpha', sessionId: null, status: 'running',
  },
  {
    id: 'ev-b1', time: '2026-09-11T10:02:00.000Z', label: 'BETA migrated the config',
    taskId: 'task-beta', runId: 'run-beta', sessionId: null, status: 'running',
  },
  {
    id: 'ev-orphan', time: '2026-09-11T10:03:00.000Z', label: 'ORPHAN has no work binding',
    taskId: null, runId: null, sessionId: null, status: 'running',
  },
];

/**
 * The canonical acceptance projection, served through its real route.
 *
 * One criterion is `candidate` — the highest this read model can honestly go —
 * and one is `open` and operator-owned. The `candidate` row is the one that
 * matters: it must never render as passed.
 */
export const WORKSPACE_PROJECTION = {
  state: 'ready',
  workspace: {
    project: { slug: 'nous', id: 'nous-nous' },
    cursor: { lastEventId: '1842', updatedAt: '2026-09-11T10:00:00.000Z' },
    tasks: [],
    dependsOn: [],
    checklist: [
      {
        planId: 'plan-d0', planVersion: '1', acceptanceId: 'acc-typecheck',
        requirementId: 'CANONICAL-TYPECHECK', required: true,
        verificationOwner: 'agent_verifiable', status: 'completed',
        closure: 'candidate', closureReason: 'evidence recorded',
        candidateEvidenceRefs: ['artifact://run-1/typecheck.json'],
      },
      {
        planId: 'plan-d0', planVersion: '1', acceptanceId: 'acc-signoff',
        requirementId: 'CANONICAL-SIGNOFF', required: true,
        verificationOwner: 'operator_required', status: 'pending',
        closure: 'open', closureReason: null, candidateEvidenceRefs: [],
      },
    ],
    truncation: { plans: {}, tasks: {}, dependsOn: {}, checklist: { truncated: false } },
    capabilities: {
      orchestrationSubmission: { state: 'ready', plans: [] },
      evidenceExistence: { state: 'unavailable', reason: 'evidence_body_existence_not_persisted' },
    },
  },
};

/**
 * A small published structure, served through the real `/api/graphify/view`
 * contract so the Structure canvas actually draws.
 *
 * Without this the stub answered `{}` for that route, the pane rendered its
 * "unavailable" sentence, and no graph was ever drawn in any test here — so
 * nothing could observe how the canvas paints. The shape is `GraphifyViewDto`
 * exactly as `graphify-view.ts` emits it: every field is present, the omission
 * counts are real numbers, and `mayTreatAsPassProof` stays false. The fixture
 * follows the contract; the contract is not widened to accept the fixture.
 *
 * The kinds are deliberately every kind the palette names plus one it does not,
 * so the canvas exercises both the mapped styles and the fallback.
 */
export const GRAPHIFY_VIEW = {
  state: 'live',
  projectSlug: 'nous',
  digest: 'a'.repeat(64),
  builtAt: '2026-09-11T09:00:00.000Z',
  freshness: 'fresh',
  nodes: [
    { id: 'src/index.ts', label: 'index.ts', kind: 'entry', path: 'src/index.ts' },
    { id: 'src/session.ts', label: 'session.ts', kind: 'module', path: 'src/session.ts' },
    { id: 'src/session.test.ts', label: 'session.test.ts', kind: 'test', path: 'src/session.test.ts' },
    { id: 'tsconfig.json', label: 'tsconfig.json', kind: 'config', path: 'tsconfig.json' },
    { id: 'docs/notes.md', label: 'notes.md', kind: 'prose-not-in-the-palette', path: 'docs/notes.md' },
  ],
  edges: [
    { id: 'e1', source: 'src/index.ts', target: 'src/session.ts', kind: 'imports' },
    { id: 'e2', source: 'src/session.test.ts', target: 'src/session.ts', kind: 'imports' },
    { id: 'e3', source: 'src/index.ts', target: 'tsconfig.json', kind: 'reads' },
  ],
  truncated: { nodes: 0, edges: 0 },
  communities: { total: 0, items: [], truncated: 0, omitted: 0, membershipComplete: true },
  mayTreatAsPassProof: false,
};

/**
 * Two attention records served through the real `/api/alerts` contract.
 * Generic `detail` text is intentionally present: the UI may label it Detail,
 * but must not relabel it as a causal blocker the DTO never declared.
 */
export const ALERTS = [
  {
    id: 'alert-stale', severity: 'high', status: 'open', source: 'projection',
    event_type: 'evidence.stale', summary: 'Evidence anchor stale',
    detail: 'Current source digest differs from the recorded run.',
    created_at: '2026-09-11T09:55:00.000Z',
  },
  {
    id: 'alert-worker', severity: 'low', status: 'open', source: 'worker',
    event_type: 'worker.paused', summary: 'Worker paused',
    detail: 'The milestone lane has no current observation.',
    created_at: '2026-09-11T09:50:00.000Z',
  },
];

/** The status feed for the same published index, in its own vocabulary. */
export const GRAPHIFY_STATUS = {
  available: true,
  version: '0.15.0',
  nodes: GRAPHIFY_VIEW.nodes.length,
  edges: GRAPHIFY_VIEW.edges.length,
  communities: 0,
  builtAt: GRAPHIFY_VIEW.builtAt,
  ageHours: 1,
  freshness: 'fresh',
};

export interface TestServer {
  server: Server;
  origin: string;
  shutdown: () => Promise<void>;
}

/** Serves dist/ plus the approved mockup at /mockup, so both render same-origin. */
export function serve(): Promise<TestServer> {
  const inFlight = new Set<Promise<void>>();
  const held = new Set<ServerResponse>();
  let acceptingWork = true;

  const server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;

    if (!acceptingWork) {
      res.writeHead(503).end();
      return;
    }

    if (path === '/mockup') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(readFileSync(MOCKUP));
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
      // Same identity/list reads the proven shell-runtime harness stubs. The
      // shapes are the contract: `known` (not `projects`) is what the store
      // reads, and without `/api/session` the shell never finishes mounting.
      const body = path === '/api/project'
        ? { activeProject: 'nous', known: [{ slug: 'nous', label: 'nous' }] }
        : path === '/api/session'
          ? { projectSlug: 'nous', sessionToken: 'browser-test' }
          : path === '/api/lifecycle/workspace-projection'
            ? WORKSPACE_PROJECTION
            : path === '/api/alerts'
              ? { alerts: ALERTS, count: ALERTS.length }
            : path === '/api/lifecycle/recent-work'
            ? {
              state: 'ready',
              projectSlug: 'nous',
              projectId: 'nous-nous',
              entries: RECENT_WORK_ENTRIES,
              count: RECENT_WORK_ENTRIES.length,
            }
            : path === '/api/graphify/view'
              ? GRAPHIFY_VIEW
              : path === '/api/graphify/status'
                ? GRAPHIFY_STATUS
                : path === '/api/projects'
                  ? { projects: [{ slug: 'nous', label: 'nous' }] }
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

export function createShellMockupHelpers(browser: Browser, origin: string) {
  async function openApp(width = 1440, height = 900) {
    const context = await browser.newContext({ viewport: { width, height }, colorScheme: 'light' });
    await context.addInitScript(() => {
      localStorage.setItem('nous-app', JSON.stringify({ state: { theme: 'light', autoRefresh: true }, version: 0 }));
    });
    const page = await context.newPage();
    await page.goto(`${origin}/`, { waitUntil: 'domcontentloaded' });
    await page.locator('nav[aria-label="Sections"]').first().waitFor({ state: 'attached' });
    await page.locator('h1').first().waitFor({ state: 'attached' });
    return { context, page };
  }

  async function openMockup(width = 1440, height = 900) {
    const context = await browser.newContext({ viewport: { width, height }, colorScheme: 'light' });
    const page = await context.newPage();
    await page.goto(`${origin}/mockup`);
    await page.locator('#app').waitFor({ state: 'visible' });
    return { context, page };
  }

  async function widthOf(page: Page, selector: string): Promise<number> {
    return page.locator(selector).first().evaluate((el) => el.getBoundingClientRect().width);
  }

  async function settledWidth(page: Page, selector: string): Promise<number> {
    let previous = -1;
    for (let i = 0; i < 40; i++) {
      const current = Math.round(await widthOf(page, selector));
      if (current === previous) return current;
      previous = current;
      await page.waitForTimeout(50);
    }
    return previous;
  }

  async function boxOf(page: Page, selector: string) {
    return page.locator(selector).first().evaluate((el) => {
      const rect = el.getBoundingClientRect();
      return {
        top: Math.round(rect.top),
        right: Math.round(rect.right),
        bottom: Math.round(rect.bottom),
        width: Math.round(rect.width),
        position: getComputedStyle(el).position,
      };
    });
  }

  return { openApp, openMockup, widthOf, settledWidth, boxOf };
}

export function createGraphHelpers(browser: Browser, origin: string) {
  const { openApp } = createShellMockupHelpers(browser, origin);

  async function readGraphPaint(page: Page) {
    return page.evaluate(() => {
      const container = document.querySelector('div[role="img"][aria-label^="Structure graph"]');
      const cy = (container as unknown as { _cyreg?: { cy?: any } } | null)?._cyreg?.cy;
      if (!cy || cy.destroyed?.()) return null;

      const probe = document.createElement('span');
      probe.style.display = 'none';
      document.body.appendChild(probe);
      const tokens: Record<string, string> = {};
      for (const token of ['background', 'foreground', 'border', 'primary', 'muted-foreground']) {
        probe.style.color = '';
        probe.style.color = `hsl(var(--${token}))`;
        tokens[token] = getComputedStyle(probe).color.replace(/\s+/g, '');
      }
      probe.remove();

      const kinds: Record<string, string> = {};
      cy.nodes().forEach((n: any) => {
        kinds[n.data('kind')] = String(n.style('background-color')).replace(/\s+/g, '');
      });
      const first = cy.nodes()[0];
      const edge = cy.edges()[0];
      const focused = cy.nodes('.focused');

      return {
        kinds,
        label: String(first.style('color')).replace(/\s+/g, ''),
        outline: String(first.style('text-outline-color')).replace(/\s+/g, ''),
        edge: String(edge.style('line-color')).replace(/\s+/g, ''),
        arrow: String(edge.style('target-arrow-color')).replace(/\s+/g, ''),
        focusedBorder: focused.length > 0
          ? String(focused[0].style('border-color')).replace(/\s+/g, '')
          : null,
        tokens: {
          background: tokens.background,
          foreground: tokens.foreground,
          border: tokens.border,
          primary: tokens.primary,
          mutedForeground: tokens['muted-foreground'],
        },
        sameInstance: cy.__parityStamp === true,
        nodeCount: cy.nodes().length,
      };
    });
  }

  async function stampGraphInstance(page: Page) {
    await page.evaluate(() => {
      const container = document.querySelector('div[role="img"][aria-label^="Structure graph"]');
      const cy = (container as unknown as { _cyreg?: { cy?: any } } | null)?._cyreg?.cy;
      if (cy) cy.__parityStamp = true;
    });
  }

  async function waitForGraph(page: Page) {
    await page.waitForFunction(() => {
      const container = document.querySelector('div[role="img"][aria-label^="Structure graph"]');
      const cy = (container as unknown as { _cyreg?: { cy?: any } } | null)?._cyreg?.cy;
      return Boolean(cy && !cy.destroyed?.() && cy.nodes().length > 0);
    }, undefined, { timeout: 15_000 });
  }

  return { openApp, readGraphPaint, stampGraphInstance, waitForGraph };
}
