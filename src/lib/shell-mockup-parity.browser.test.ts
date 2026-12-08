/**
 * Rendered parity between the approved mockup and the shipped shell.
 *
 * `theme-mockup-parity.test.ts` already proves the *palette* follows
 * `docs/design/mockups/nous-product-workspace.html`. It reads two stylesheets
 * as text, so it cannot see a single pixel. The PM's rejection was explicitly
 * about everything that file cannot reach: icon shapes, placement, density,
 * compact behaviour, and whether the stage controls do anything at all.
 *
 * So this suite renders BOTH — the mockup and the built app — in the same
 * browser at the same viewport, and compares measured geometry and real
 * interaction. The mockup is loaded, never restated: if the approved design
 * changes, these tests follow it rather than pinning a number someone has to
 * remember to update.
 *
 * Boundary and its limit, stated honestly:
 *   - IN: the shipped `dist/` bundle driven through real clicks and keys.
 *   - OUT: the packaged Tauri desktop. `isTauri()` is false here, so the host
 *     pane does not mount and NOTHING in this file can close native start,
 *     input, readiness or resume acceptance. Those are proven elsewhere or
 *     remain open; a pass here must never be read as covering them.
 *
 * Stale builds fail rather than skip, for the reason `shell-runtime.browser`
 * gives: serving dead bytes as evidence is worse than having none.
 */

import assert from 'node:assert/strict';
import { createServer, type Server, type ServerResponse } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import test, { after, before, describe } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright-core';
import { resolveBrowserExecutable } from './browser-executable';
import { collectBuildInputs, describeBuildFreshness, hashSources, isContainedPath } from './build-freshness';

const root = process.cwd();
const dist = join(root, 'dist');
const STAMP = join(dist, '.source-stamp');
const MOCKUP = join(root, 'docs', 'design', 'mockups', 'nous-product-workspace.html');

function currentSourceHash(): string {
  const inputs = [
    ...collectBuildInputs(root, join(root, 'src')),
    ...['index.html', 'vite.config.ts', 'tailwind.config.js', 'postcss.config.js']
      .filter((file) => existsSync(join(root, file))),
  ];
  return hashSources(inputs.map((path) => ({ path, content: readFileSync(join(root, path), 'utf8') })));
}

const BUILD_PRESENT = existsSync(join(dist, 'index.html'));
const freshness = describeBuildFreshness({
  buildPresent: BUILD_PRESENT,
  stampHash: existsSync(STAMP) ? readFileSync(STAMP, 'utf8').trim() : null,
  sourceHash: currentSourceHash(),
});

function requireFreshBuild(): void {
  if (freshness.state !== 'fresh') {
    assert.fail(`dist/ is ${freshness.state}: ${freshness.reason}. Run \`npm run build\` and re-run.`);
  }
}

const MIME: Record<string, string> = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.json': 'application/json', '.woff2': 'font/woff2',
};

/**
 * The mockup's own declared geometry, read from the file rather than copied.
 * These are the numbers the approved design commits to; the app must match
 * them, and when the design moves, this moves with it.
 */
function mockupToken(name: string): number {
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
function mockupStageHeadHeight(): number {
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
function mockupCompactBreakpoint(): number {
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
const RECENT_WORK_ENTRIES = [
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
const WORKSPACE_PROJECTION = {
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
const GRAPHIFY_VIEW = {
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
const ALERTS = [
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
const GRAPHIFY_STATUS = {
  available: true,
  version: '0.15.0',
  nodes: GRAPHIFY_VIEW.nodes.length,
  edges: GRAPHIFY_VIEW.edges.length,
  communities: 0,
  builtAt: GRAPHIFY_VIEW.builtAt,
  ageHours: 1,
  freshness: 'fresh',
};

interface TestServer {
  server: Server;
  origin: string;
  shutdown: () => Promise<void>;
}

/** Serves dist/ plus the approved mockup at /mockup, so both render same-origin. */
function serve(): Promise<TestServer> {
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

test('the built bundle corresponds to current sources', () => {
  const executable = resolveBrowserExecutable();
  assert.equal(executable.length > 0, true);
  requireFreshBuild();
  console.log(`  → mockup parity matrix launched via ${executable}`);
});

describe('the shipped shell renders the approved mockup', () => {
  let browser: Browser;
  let origin: string;
  let shutdown: () => Promise<void>;

  before(async () => {
    const executable = resolveBrowserExecutable();
    requireFreshBuild();
    ({ origin, shutdown } = await serve());
    console.log(`  → mockup parity matrix launched via ${executable}`);
    browser = await chromium.launch({
      executablePath: executable,
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });
  });

  after(async () => {
    await browser?.close();
    await shutdown?.();
  });

  /** The app at a given viewport, mounted. */
  async function openApp(width = 1440, height = 900) {
    const context = await browser.newContext({ viewport: { width, height }, colorScheme: 'light' });
    await context.addInitScript(() => {
      localStorage.setItem('nous-app', JSON.stringify({ state: { theme: 'light', autoRefresh: true }, version: 0 }));
    });
    const page = await context.newPage();
    // Not `networkidle`: the app holds an EventSource open, so quiet network is
    // a property of SSE timing rather than of the UI. Waiting for the rail and a
    // heading is a condition the page itself owns.
    await page.goto(`${origin}/`, { waitUntil: 'domcontentloaded' });
    await page.locator('nav[aria-label="Sections"]').first().waitFor({ state: 'attached' });
    await page.locator('h1').first().waitFor({ state: 'attached' });
    return { context, page };
  }

  /** The approved mockup at the same viewport. */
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

  /**
   * The width after the column has finished moving.
   *
   * The work column animates its width (`transition:width .18s`), so a reading
   * taken the moment a label flips lands mid-transition and compares an
   * animation frame against a layout decision. This waits for two consecutive
   * equal readings, so what is asserted is the arrangement itself.
   */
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

  test('the Details panel is the mockup width, measured in both', async () => {
    // The shipped inspector docks at its own width; the approved design opens a
    // 320px surface. A palette port cannot fix a column that is the wrong size.
    const declared = mockupToken('details');
    const mockup = await openMockup();
    try {
      await mockup.page.locator('#details-toggle').click();
      const designWidth = await widthOf(mockup.page, '#details');
      assert.equal(Math.round(designWidth), declared,
        'the mockup must render its own declared --details width');

      const app = await openApp();
      try {
        const details = app.page.getByRole('button', { name: /details/i }).first();
        assert.equal(await details.isDisabled(), false,
          'Details is a control in the approved design, not a label');
        await details.click();
        const panel = app.page.locator('[data-shell-details]');
        await panel.waitFor({ state: 'visible' });
        const shippedWidth = await widthOf(app.page, '[data-shell-details]');
        assert.equal(Math.round(shippedWidth), declared,
          `Details rendered ${Math.round(shippedWidth)}px; the approved design is ${declared}px`);
      } finally {
        await app.context.close();
      }
    } finally {
      await mockup.context.close();
    }
  });

  test('opening Details overlays the canvas instead of shrinking it', async () => {
    // The mockup's Details is `position:absolute; top:44; right:0; bottom:0`
    // with `translateX(100%)` when closed — it slides OVER the canvas. The
    // shell docked it as a flex column instead, so asking for details silently
    // took width away from the work the operator was reading.
    //
    // Width parity alone could not catch that: a 320px column and a 320px
    // overlay measure identically. What separates them is what happens to the
    // canvas, so that is what is measured here — in both.
    const mockup = await openMockup();
    try {
      const designBefore = await widthOf(mockup.page, '.stage');
      await mockup.page.locator('#details-toggle').click();
      const designAfter = await widthOf(mockup.page, '.stage');
      assert.equal(designAfter, designBefore,
        'the approved design does not resize its canvas to show details');

      const app = await openApp();
      try {
        const canvas = '[data-shell-scroll-pane]';
        const before = await widthOf(app.page, canvas);
        await app.page.getByRole('button', { name: /open details/i }).first().click();
        await app.page.locator('[data-shell-details]').waitFor({ state: 'visible' });
        const after = await widthOf(app.page, canvas);
        assert.equal(after, before,
          `opening Details took ${Math.round(before - after)}px from the canvas`);

        // And it is anchored where the design anchors it: below the stage
        // header, flush to the right edge, full height beneath.
        const box = await boxOf(app.page, '[data-shell-details]');
        assert.equal(box.position, 'absolute', 'Details is an overlay, not a column');
        assert.equal(box.right, 1440, 'it sits flush against the right edge');
      } finally {
        await app.context.close();
      }
    } finally {
      await mockup.context.close();
    }
  });

  test('Focus hides the work column and exiting restores it, as the mockup does', async () => {
    // `.app[data-focus=on] .work-list{display:none}` is the design's whole
    // definition of focus. A disabled button cannot express it.
    const { context, page } = await openApp();
    try {
      const workColumn = page.locator('[data-shell-work]');
      await workColumn.waitFor({ state: 'visible' });

      const focus = page.getByRole('button', { name: /^focus/i }).first();
      assert.equal(await focus.isDisabled(), false, 'Focus must be operable');
      await focus.click();
      await workColumn.waitFor({ state: 'hidden' });

      const exit = page.getByRole('button', { name: /exit focus/i }).first();
      assert.equal(await exit.count(), 1, 'focus must offer a reachable exit');
      await exit.click();
      await workColumn.waitFor({ state: 'visible' });
    } finally {
      await context.close();
    }
  });

  test('exiting focus restores the operator’s arrangement, not a default one', async () => {
    // The test above proves the column comes BACK. It does not prove it comes
    // back the way the operator left it, which is the stronger claim the shell
    // contract makes: focus is a temporary override held apart from the
    // collapse flags precisely so that leaving it cannot overwrite the
    // arrangement the operator chose.
    //
    // Measured, not inferred: collapse the column by hand, focus, exit, and
    // compare the width against what the operator had — not against the
    // expanded default.
    const { context, page } = await openApp();
    try {
      const column = page.locator('[data-shell-work]');
      await column.waitFor({ state: 'visible' });

      await page.getByRole('button', { name: /collapse work list/i }).first().click();
      await page.getByRole('button', { name: /expand work list/i }).first().waitFor({ state: 'visible' });
      // The column animates its width, so a reading taken the moment the label
      // flips lands mid-transition (228px of a 232→44 move). Settle first:
      // this measures the arrangement, not the animation.
      const chosen = await settledWidth(page, '[data-shell-work]');

      await page.getByRole('button', { name: /^focus/i }).first().click();
      await column.waitFor({ state: 'hidden' });
      await page.getByRole('button', { name: /exit focus/i }).first().click();
      await column.waitFor({ state: 'visible' });

      assert.equal(await settledWidth(page, '[data-shell-work]'), chosen,
        'leaving focus must return the operator’s own width, not re-expand the column');
      assert.equal(await page.getByRole('button', { name: /expand work list/i }).count(), 1,
        'and the toggle must still offer the move the operator has left to make');
    } finally {
      await context.close();
    }
  });

  test('focus closes Details, and leaving focus does not reopen it', async () => {
    // The inventory row names both halves of focus: the mockup "hides the work
    // column / closes details". The column half is covered above; this is the
    // Details half, and the shell's own rule (`toggleFocus` clears
    // `detailsOpen`) has never been exercised through the controls.
    //
    // The second assertion is the one that matters for honesty: Details is
    // something the operator ASKS for, so leaving focus must not re-open a
    // surface they did not ask for again. Restoring the work arrangement and
    // re-opening a panel are different promises.
    const { context, page } = await openApp();
    try {
      await page.goto(`${origin}/evidence`, { waitUntil: 'domcontentloaded' });
      await page.getByRole('button', { name: /open details/i }).first().click();
      const panel = page.locator('[data-shell-details]');
      await panel.waitFor({ state: 'visible' });

      await page.getByRole('button', { name: /^focus/i }).first().click();
      await panel.waitFor({ state: 'hidden', timeout: 3000 });
      await page.locator('[data-shell-work]').waitFor({ state: 'hidden' });

      await page.getByRole('button', { name: /exit focus/i }).first().click();
      await page.locator('[data-shell-work]').waitFor({ state: 'visible' });
      assert.equal(await panel.count() > 0 && await panel.isVisible(), false,
        'Details is asked for; leaving focus must not reopen it unasked');
      assert.equal(await page.getByRole('button', { name: /open details/i }).count(), 1,
        'and the control must offer to open it again');
    } finally {
      await context.close();
    }
  });

  test('the collapse control points the way it will move', async () => {
    // The PM's report: open uses `>` and close still uses `>`. A toggle whose
    // icon never changes tells the user nothing about what the click will do.
    const { context, page } = await openApp();
    try {
      const collapse = page.getByRole('button', { name: /collapse work list/i }).first();
      const before = await collapse.locator('svg').first().innerHTML();
      await collapse.click();

      const expand = page.getByRole('button', { name: /expand work list/i }).first();
      await expand.waitFor({ state: 'visible' });
      const after = await expand.locator('svg').first().innerHTML();

      assert.notEqual(after, before,
        'the chevron must flip with the panel state, not stay pointing one way');
    } finally {
      await context.close();
    }
  });

  test('the composer submits on its send control and on Enter, but not on Shift+Enter', async () => {
    // One composer, one action: the send icon or Enter. Shift+Enter is a
    // newline, and an IME composition must never submit.
    const { context, page } = await openApp();
    try {
      const field = page.locator('#work-composer');
      await field.waitFor({ state: 'visible' });
      assert.equal(await field.isDisabled(), false,
        'the composer must accept a draft; refusal belongs to the send action');

      const send = page.getByRole('button', { name: /send/i }).first();
      assert.equal(await send.count(), 1, 'send is a real control with an accessible name');

      await field.fill('bounded safe probe');
      await field.press('Shift+Enter');
      assert.match(await field.inputValue(), /^bounded safe probe\s*$/,
        'Shift+Enter inserts a newline; it must never submit');

      // Enter reaches the one send action. In this harness `isTauri()` is
      // false, so nothing can carry the draft — and the honest outcome is ONE
      // refusal with the draft kept. Asserting a cleared field here would be
      // asserting success at the very seam that is not connected.
      await field.fill('bounded safe probe');
      await field.press('Enter');
      const refusal = page.getByRole('status');
      await refusal.first().waitFor({ state: 'visible', timeout: 2000 });
      assert.equal(await refusal.count(), 1, 'exactly one reason is stated, never a stack');
      assert.equal(await field.inputValue(), 'bounded safe probe',
        'a refused send keeps the draft; clearing it would imply delivery');
    } finally {
      await context.close();
    }
  });

  test('opening other work shows that work, not the whole project log', async () => {
    // The canvas passed EVERY entry to the timeline for every selection, so
    // ALPHA and BETA rendered the same list. Remounting on selection changed
    // nothing: it re-rendered the same project-wide log.
    //
    // This is the plan's own acceptance scenario — select work A, then B, and
    // prove no cross-work timeline — driven through the real read contract.
    const { context, page } = await openApp();
    try {
      const log = page.locator('[aria-label="Work activity"]');
      await log.waitFor({ state: 'visible' });

      await page.getByRole('button', { name: /ALPHA planned the audit/i }).first().click();
      const alpha = await log.innerText();
      assert.match(alpha, /ALPHA read the session module/, 'ALPHA shows its own activity');
      assert.doesNotMatch(alpha, /BETA migrated the config/,
        'BETA belongs to other work and must not appear under ALPHA');

      await page.getByRole('button', { name: /BETA migrated the config/i }).first().click();
      const beta = await log.innerText();
      assert.match(beta, /BETA migrated the config/, 'BETA shows its own activity');
      assert.doesNotMatch(beta, /ALPHA planned the audit/,
        'opening other work must replace the log, not add to it');

      // An entry with no binding is not silently adopted by whatever happens to
      // be selected. Inferring its membership would invent a relationship the
      // projection never carried.
      assert.doesNotMatch(alpha, /ORPHAN has no work binding/);
      assert.doesNotMatch(beta, /ORPHAN has no work binding/);
    } finally {
      await context.close();
    }
  });

  test('Details reads the work its own evidence, not a browser task', async () => {
    // `lifecycleWorkSelection` carries the lifecycle EVENT id, and the panel
    // handed that id to `TaskEvidence`, which calls
    // `/api/browser-tasks/:id/evidence` — a route that resolves a browser-task
    // identity. A lifecycle event is not a browser task, so the request either
    // finds nothing or finds somebody else's rows under this work's name.
    //
    // The canonical pointers are already in hand: the same recent-work read
    // carries them, and the Work canvas renders them inline. So the test is
    // twofold — the right evidence appears, and the wrong owner is never asked.
    const { context, page } = await openApp();
    try {
      const asked: string[] = [];
      page.on('request', (request) => {
        const path = new URL(request.url()).pathname;
        if (path.startsWith('/api/')) asked.push(path);
      });

      await page.getByRole('button', { name: /ALPHA planned the audit/i }).first().click();
      await page.getByRole('button', { name: /open details/i }).first().click();
      const details = page.locator('[data-shell-details]');
      await details.waitFor({ state: 'visible' });

      await details.getByRole('tab', { name: /evidence/i }).click();
      await details.getByText('artifact://run-alpha/auth-boundary-review.json')
        .waitFor({ state: 'visible' });

      assert.deepEqual(asked.filter((path) => path.includes('browser-tasks')), [],
        'lifecycle work must never be resolved through the browser-task route');
    } finally {
      await context.close();
    }
  });

  test('Checks reads the canonical projection, and candidate is not a pass', async () => {
    // `/api/lifecycle/workspace-projection` reads the lifecycle model from
    // PostgreSQL and has been mounted with NO frontend caller, while the Checks
    // page projected smoke files — diagnostics and hand-edited operator claims.
    //
    // The read tops out at `closure: 'candidate'`: evidence recorded, not
    // verified. So the acceptance test is twofold — the canonical criteria
    // appear at all, and the candidate one is not dressed up as a pass.
    const { context, page } = await openApp();
    try {
      await page.goto(`${origin}/checks`, { waitUntil: 'domcontentloaded' });
      const section = page.locator('[aria-label="Canonical acceptance"]');
      await section.waitFor({ state: 'visible', timeout: 10_000 });

      await section.getByText('CANONICAL-TYPECHECK').waitFor({ state: 'visible' });
      await section.getByText('CANONICAL-SIGNOFF').waitFor({ state: 'visible' });

      const text = await section.innerText();
      assert.match(text, /not verified/i,
        'a candidate criterion must state the ceiling of this read model');
      for (const verdict of [/\bpassed\b/i, /\baccepted\b/i, /\bachieved\b/i]) {
        assert.doesNotMatch(text, verdict,
          `the canonical section rendered "${verdict}", which this read never proves`);
      }
      // The operator-owned criterion stays operator-owned.
      assert.match(text, /\bYou\b/, 'an operator-required criterion names its owner');
    } finally {
      await context.close();
    }
  });

  test('the work column is shell chrome, so it survives leaving Work', async () => {
    // The mockup keeps the work list on every section —
    // `.app[data-section]:not([data-section=work]) .work-list{display:flex}` —
    // and removes it only under focus. The shipped column lived inside
    // WorkPage, so every other route lost the list AND the way back to other
    // work, and the shell visibly changed shape between sections.
    const { context, page } = await openApp();
    try {
      const column = page.locator('[data-shell-work]');
      await column.waitFor({ state: 'visible' });
      // Settled, not instantaneous: the column animates its width, and an
      // in-flight frame compared against a layout decision reports a
      // difference that does not exist.
      const onWork = await settledWidth(page, '[data-shell-work]');

      for (const route of ['/evidence', '/structure', '/health', '/alerts', '/checks']) {
        await page.goto(`${origin}${route}`, { waitUntil: 'domcontentloaded' });
        await page.locator('nav[aria-label="Sections"]').first().waitFor({ state: 'attached' });
        await column.waitFor({ state: 'visible', timeout: 5000 });
        assert.equal(await settledWidth(page, '[data-shell-work]'), onWork,
          `${route} must keep the same work column, not a differently sized one`);
        // It is the same list, not a per-page reimplementation of one.
        assert.match(await column.innerText(), /ALPHA planned the audit/,
          `${route} must show the same work the shell holds`);
      }
    } finally {
      await context.close();
    }
  });

  test('focus removes the shared column away from Work too', async () => {
    // The mockup carries a SECOND, combined rule for the sections that now
    // keep the column:
    //   .app[data-section]:not([data-section=work])[data-focus=on]
    //     .work-list{display:none}
    // Slice 7 proved the column survives leaving Work, and proved focus
    // removes it ON Work. This is the case neither covered: once the column
    // is chrome, focus must still be able to clear it from a section that is
    // not Work, or focus means one thing on Work and another everywhere else.
    const { context, page } = await openApp();
    try {
      await page.goto(`${origin}/structure`, { waitUntil: 'domcontentloaded' });
      const column = page.locator('[data-shell-work]');
      await column.waitFor({ state: 'visible' });

      const focus = page.getByRole('button', { name: /^focus/i }).first();
      assert.equal(await focus.count(), 1, '/structure must offer the same focus control');
      await focus.click();
      await column.waitFor({ state: 'hidden', timeout: 5000 });

      const exit = page.getByRole('button', { name: /exit focus/i }).first();
      assert.equal(await exit.count(), 1, 'focus must offer a reachable exit here too');
      await exit.click();
      await column.waitFor({ state: 'visible', timeout: 5000 });
    } finally {
      await context.close();
    }
  });

  test('every section that can open Details has the header it anchors to', async () => {
    // The mockup has ONE `.stage-head` inside `.stage`, above every surface,
    // and anchors the Details overlay to it: `.details{top:44px}`. It even
    // names each section in that header — `{evidence:'Evidence ledger',
    // graphify:'Project structure', …}` — so the row is shared chrome, not a
    // Work decoration.
    //
    // The shipped header lives only in WorkPage, while Details opens on
    // `/evidence` and `/structure` too. So on those routes the overlay starts
    // 44px down from a header that is not there, and the gap shows the canvas
    // behind it.
    const headerHeight = mockupStageHeadHeight();
    const { context, page } = await openApp();
    try {
      for (const route of ['/evidence', '/structure']) {
        await page.goto(`${origin}${route}`, { waitUntil: 'domcontentloaded' });
        await page.locator('nav[aria-label="Sections"]').first().waitFor({ state: 'attached' });

        const actions = page.locator('[aria-label="Stage actions"]');
        assert.equal(await actions.count(), 1,
          `${route} must carry the same stage actions the shell anchors to`);

        const header = page.locator('[aria-label="Stage actions"]').first();
        const box = await header.boundingBox();
        assert.ok(box, `${route} stage actions must be on screen`);
        assert.ok(box.y < headerHeight,
          `${route} header must sit in the ${headerHeight}px band Details anchors to, not at y=${Math.round(box.y)}`);

        // And the overlay must meet it with no seam.
        await page.getByRole('button', { name: /open details/i }).first().click();
        const details = page.locator('[data-shell-details]');
        await details.waitFor({ state: 'visible' });
        const overlay = await details.boundingBox();
        assert.ok(overlay, 'the Details overlay must be measurable');
        assert.equal(Math.round(overlay.y), headerHeight,
          `${route} Details must start where the header ends`);
      }
    } finally {
      await context.close();
    }
  });

  test('the shared header offers no permanently dead control', async () => {
    // The shell can only describe three canvases, so on `/health`, `/alerts`
    // and `/checks` Details has nothing to open — not "later", but by the
    // shell's own contract. A control that can never act is the pattern the
    // stage already had removed once: it reads as a promise the surface does
    // not keep. Absent is honest; disabled-forever is not.
    const { context, page } = await openApp();
    try {
      for (const route of ['/health', '/alerts', '/checks']) {
        await page.goto(`${origin}${route}`, { waitUntil: 'domcontentloaded' });
        await page.locator('[aria-label="Stage actions"]').first().waitFor({ state: 'visible' });

        // Scoped to the stage actions: these pages have their own row-level
        // "details" buttons, and this rule is about the shell's control.
        const actions = page.locator('[aria-label="Stage actions"]').first();
        const details = actions.getByRole('button', { name: /details/i });
        assert.equal(await details.count(), 0,
          `${route} cannot open Details, so it must not draw the control`);

        // Focus still works everywhere, so it stays — and stays operable.
        const focus = actions.getByRole('button', { name: /focus/i }).first();
        assert.equal(await focus.count(), 1, `${route} keeps focus`);
        assert.equal(await focus.isDisabled(), false, `${route} focus must be operable`);
      }
    } finally {
      await context.close();
    }
  });

  test('the canvas carries no standing explanatory paragraph', async () => {
    // "teks teks deskripsi di halaman utama": routine prose belongs in detail
    // or help on demand. A refusal is stated once, where the action is.
    const { context, page } = await openApp();
    try {
      const stale = page.locator('#stage-action-reason');
      assert.equal(await stale.count(), 0,
        'the stage must not paint a standing reason paragraph under its controls');
    } finally {
      await context.close();
    }
  });

  test('compact mode engages exactly at the mockup breakpoint', async () => {
    // The shell used to switch at 1024 while the approved design switches at
    // `@media(max-width:900px)`. A CSS max-width query is inclusive, so 900 is
    // already compact and 901 is not — this pins both sides of that edge.
    //
    // This asserts WHEN compact engages. What it looks like is pinned by the
    // test below, which reads the mockup's own compact rule.
    const breakpoint = mockupCompactBreakpoint();

    const wide = await openApp(breakpoint + 1, 900);
    try {
      const collapse = wide.page.getByRole('button', { name: /collapse work list/i });
      assert.equal(await collapse.count(), 1,
        `at ${breakpoint + 1}px the work column is still a column with its own collapse`);
    } finally {
      await wide.context.close();
    }

    const narrow = await openApp(breakpoint, 900);
    try {
      // At compact the design pins the column to its rail, so the operator has
      // no width left to choose and the toggle is absent rather than inert.
      const collapse = narrow.page.getByRole('button', { name: /(collapse|expand) work list/i });
      assert.equal(await collapse.count(), 0,
        `at ${breakpoint}px the viewport decides the width, so no toggle may claim to change it`);
      // Compact reclaims chrome; it must never drop the only route to other work.
      assert.equal(await narrow.page.locator('[data-shell-work]').count(), 1,
        'the work list survives compact mode');
    } finally {
      await narrow.context.close();
    }
  });

  test('a failed read is stated once, not as a banner plus a restatement', async () => {
    // "Use one brief relevant status/refusal rather than duplicated reasons."
    // Evidence sets a dismissible banner from the caught error AND renders its
    // own in-view sentence from the same failed status, so one unreachable
    // registry is announced twice at once — the operator reads two failures
    // where there is one.
    //
    // The failure is produced at the transport, not by stubbing the component:
    // the real route answers 500 and the page's real error path runs.
    const { context, page } = await openApp();
    try {
      await page.route('**/api/artifacts**', (route) =>
        route.fulfill({ status: 500, contentType: 'application/json', body: '{}' }));
      await page.goto(`${origin}/evidence`, { waitUntil: 'domcontentloaded' });
      await page.locator('#stage-identity').first().waitFor({ state: 'visible' });

      // Counted as PLACES, not paragraphs. A heading plus its explanation in
      // one block is one statement; the same failure announced in a banner AND
      // again where the rows would be is two. So matching elements nested
      // inside another match are folded into it, and what must be 1 is the
      // number of independent places on screen that report the failure.
      const places = await page.evaluate(() => {
        const matches = [...document.querySelectorAll('p, [role="alert"], [role="status"]')]
          .filter((el) => /could not be read|unavailable|failed/i.test(el.textContent ?? ''));
        const outermost = matches.filter((el) => !matches.some((other) => other !== el && other.contains(el)));
        // Siblings inside one empty-state block share a parent: group by it.
        return [...new Set(outermost.map((el) => el.parentElement))]
          .map((parent) => (parent?.textContent ?? '').trim().slice(0, 120));
      });
      assert.equal(places.length, 1,
        `one failed read must be reported in one place, got ${JSON.stringify(places)}`);
    } finally {
      await context.close();
    }
  });

  test('every section states its own failed read once', async () => {
    // The same rule as above, applied where it was not yet checked. Each entry
    // names ONE section and the read that section owns, so a failure here is
    // one failure — not several independent feeds failing at once, which would
    // legitimately be several statements.
    const SECTIONS: readonly { route: string; read: string }[] = [
      { route: '/alerts', read: '**/api/alerts**' },
      { route: '/structure', read: '**/api/graphify/status**' },
      { route: '/checks', read: '**/api/smoke/summary**' },
    ];

    for (const { route, read } of SECTIONS) {
      const { context, page } = await openApp();
      try {
        await page.route(read, (r) =>
          r.fulfill({ status: 500, contentType: 'application/json', body: '{}' }));
        await page.goto(`${origin}${route}`, { waitUntil: 'domcontentloaded' });
        await page.locator('#stage-identity').first().waitFor({ state: 'visible' });

        const places = await page.evaluate(() => {
          const matches = [...document.querySelectorAll('p, [role="alert"], [role="status"]')]
            .filter((el) => /could not be read|unavailable|failed/i.test(el.textContent ?? ''));
          const outermost = matches.filter((el) => !matches.some((other) => other !== el && other.contains(el)));
          return [...new Set(outermost.map((el) => el.parentElement))]
            .map((parent) => (parent?.textContent ?? '').trim().slice(0, 120));
        });
        assert.ok(places.length <= 1,
          `${route} reports one failed read in ${places.length} places: ${JSON.stringify(places)}`);
      } finally {
        await context.close();
      }
    }
  });

  test('Attention detail is the mockup’s dismissible overlay, without inventing a blocker', async () => {
    // The approved surface keeps the queue at full width and opens one
    // absolutely positioned drawer over it. The shipped page permanently
    // reserves a second grid column for detail instead, even before an issue is
    // selected, and offers no close control once one is selected.
    //
    // The alert fixture carries generic `detail` text. It is a real DTO field,
    // but the contract assigns it no causal meaning, so the drawer may call it
    // Detail and must not relabel it "Blocked by".
    const mockup = await openMockup();
    try {
      await mockup.page.getByRole('button', { name: /^Alerts$/ }).click();
      await mockup.page.locator('[data-attention="stale"]').click();
      const designDrawer = mockup.page.locator('#attention-drawer');
      await designDrawer.waitFor({ state: 'visible' });
      const designPosition = await designDrawer.evaluate((el) => getComputedStyle(el).position);
      assert.equal(designPosition, 'absolute', 'the approved Attention detail is an overlay');

      const app = await openApp();
      try {
        await app.page.goto(`${origin}/alerts`, { waitUntil: 'domcontentloaded' });
        const row = app.page.getByRole('button', { name: /open attention detail for Evidence anchor stale/i });
        await row.waitFor({ state: 'visible' });
        assert.equal(await row.getAttribute('aria-controls'), 'attention-drawer');
        const drawer = app.page.locator('#attention-drawer');
        assert.equal(await drawer.count(), 1,
          'the drawer region must exist before selection because the queue control names it');
        assert.equal(await drawer.isVisible(), false,
          'the drawer starts closed rather than reserving a permanent detail column');

        await row.click();

        await drawer.getByText('Current source digest differs from the recorded run.').waitFor({ state: 'visible' });
        const position = await drawer.evaluate((el) => getComputedStyle(el).position);
        assert.equal(position, designPosition,
          `Attention detail is positioned ${position}; the approved drawer is ${designPosition}`);

        const labels = await drawer.locator('dt').allTextContents();
        assert.ok(labels.includes('Detail'), 'generic alert text keeps its contract label');
        assert.ok(!labels.includes('Blocked by'), 'generic detail must not be promoted into a causal blocker');

        const close = drawer.getByRole('button', { name: /close attention detail/i });
        assert.equal(await close.count(), 1, 'an opened Attention drawer must be dismissible');
        await close.click();
        await drawer.waitFor({ state: 'hidden' });
      } finally {
        await app.context.close();
      }
    } finally {
      await mockup.context.close();
    }
  });

  test('the section is named once, by the shell, not again by the page', async () => {
    // Slice 8 gave the shell a header that names each section. The pages kept
    // their own <h1> saying the same thing, so the identity now appears twice
    // on one screen — the shell's "Evidence ledger" directly above the page's
    // "Evidence". Two headings for one thing is not density, and the duplicate
    // is the one the shell did not author.
    const { context, page } = await openApp();
    try {
      for (const route of ['/evidence', '/structure', '/health', '/alerts', '/checks']) {
        await page.goto(`${origin}${route}`, { waitUntil: 'domcontentloaded' });
        const shellTitle = (await page.locator('#stage-identity').first().innerText()).trim();
        assert.ok(shellTitle, `${route} must carry a shell identity`);

        // Exactly one heading, and it is the shell's. This is the guarantee the
        // per-page "exactly one h1" rule was protecting — a route is never an
        // unnamed grey block — now checked where it is actually true or not.
        const headings = await page.evaluate(() =>
          [...document.querySelectorAll('h1')].map((el) => ({
            text: (el.textContent ?? '').trim(),
            id: el.id,
          })));
        assert.equal(headings.length, 1,
          `${route} must carry exactly one heading, got ${JSON.stringify(headings)}`);
        assert.equal(headings[0].id, 'stage-identity',
          `${route} heading must be the shell's stage identity`);
        assert.equal(headings[0].text, shellTitle);
      }
    } finally {
      await context.close();
    }
  });

  test('Details is offered only where it can actually open', async () => {
    // The shell omits the docked inspector at compact widths
    // (`inspectorVisible = !compact && inspectorAvailable`), but the header's
    // `available` flag only asks whether the route is a known canvas. So at
    // compact the control is drawn and clickable and opens NOTHING — the third
    // instance of the dead-control pattern, this time created by making the
    // header shared chrome.
    //
    // The plan's own acceptance line for this row: prove open/close/focus/
    // restore through the controls "at supported widths", plural.
    const { context, page } = await openApp(mockupCompactBreakpoint(), 900);
    try {
      await page.goto(`${origin}/evidence`, { waitUntil: 'domcontentloaded' });
      const actions = page.locator('[aria-label="Stage actions"]').first();
      await actions.waitFor({ state: 'visible' });

      const details = actions.getByRole('button', { name: /details/i });
      if (await details.count() > 0) {
        // If it is offered here, it must work here.
        await details.first().click();
        await page.locator('[data-shell-details]').waitFor({ state: 'visible', timeout: 3000 });
      }
    } finally {
      await context.close();
    }

    // And the converse, so the fix cannot be "hide the control everywhere":
    // at a supported wide width it is offered, it opens, and it closes again.
    const wide = await openApp();
    try {
      await wide.page.goto(`${origin}/evidence`, { waitUntil: 'domcontentloaded' });
      const open = wide.page.getByRole('button', { name: /open details/i }).first();
      await open.waitFor({ state: 'visible' });
      await open.click();
      const panel = wide.page.locator('[data-shell-details]');
      await panel.waitFor({ state: 'visible' });
      await wide.page.getByRole('button', { name: /close details/i }).first().click();
      await panel.waitFor({ state: 'hidden' });
    } finally {
      await wide.context.close();
    }
  });

  test('no control announces a region the page is not rendering', async () => {
    // `aria-controls` is a promise about the live DOM, so it is checked in the
    // live DOM. A dangling reference is worse than none: the screen reader
    // announces a control over a region that is not there. This held once by
    // omitting the attribute in the branch that lacked the region; it now
    // holds because every branch renders it — and only the rendered page can
    // tell the difference between those two.
    for (const width of [1440, mockupCompactBreakpoint()]) {
      const { context, page } = await openApp(width, 900);
      try {
        const dangling = await page.evaluate(() =>
          [...document.querySelectorAll('[aria-controls]')]
            .map((el) => el.getAttribute('aria-controls') ?? '')
            .filter((id) => id && !document.getElementById(id)));
        assert.deepEqual(dangling, [],
          `at ${width}px these controls name regions that are not on the page`);
      } finally {
        await context.close();
      }
    }
  });

  /**
   * The Structure canvas, once Cytoscape has actually drawn it.
   *
   * Cytoscape renders to `<canvas>`, so the painted colours are not in the DOM.
   * They are read back from the live instance the renderer itself draws from —
   * `ele.style(name)` is the same computed value `pstyle(name).value` gives the
   * canvas renderer — rather than restated from source, so a wrong colour on
   * the canvas is a wrong value here.
   */
  async function readGraphPaint(page: Page) {
    // No named local functions inside the evaluated body: the TypeScript loader
    // compiles this file with `keepNames`, which rewrites a named arrow into a
    // `__name(...)` call that does not exist in the page.
    return page.evaluate(() => {
      const container = document.querySelector('div[role="img"][aria-label^="Structure graph"]');
      const cy = (container as unknown as { _cyreg?: { cy?: any } } | null)?._cyreg?.cy;
      if (!cy || cy.destroyed?.()) return null;

      // The same colour a DOM consumer would get from the token, resolved by
      // the browser so it can be compared with what Cytoscape reports.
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
        // Set once and re-read after the theme switch: a graph that only picks
        // up a theme by remounting would lose this, and that is not acceptable.
        sameInstance: cy.__parityStamp === true,
        nodeCount: cy.nodes().length,
      };
    });
  }

  /** Stamps the live instance so a later read can tell a restyle from a remount. */
  async function stampGraphInstance(page: Page) {
    await page.evaluate(() => {
      const container = document.querySelector('div[role="img"][aria-label^="Structure graph"]');
      const cy = (container as unknown as { _cyreg?: { cy?: any } } | null)?._cyreg?.cy;
      if (cy) cy.__parityStamp = true;
    });
  }

  /** Waits until Cytoscape has drawn a graph with elements in it. */
  async function waitForGraph(page: Page) {
    await page.waitForFunction(() => {
      const container = document.querySelector('div[role="img"][aria-label^="Structure graph"]');
      const cy = (container as unknown as { _cyreg?: { cy?: any } } | null)?._cyreg?.cy;
      return Boolean(cy && !cy.destroyed?.() && cy.nodes().length > 0);
    }, undefined, { timeout: 15_000 });
  }

  test('the Structure canvas paints from the theme, and follows a live theme switch', async () => {
    // The mockup paints its own graph entirely from tokens —
    //   .edge{stroke:var(--line)} .node rect{fill:var(--panel);stroke:var(--line)}
    //   .node text{fill:var(--fg)} .node[data-rank=focus] rect{fill:var(--blue)}
    // — while the shipped canvas hardcoded ten literal hex values. So switching
    // light/dark left the graph painted the same, and in dark mode the canvas
    // disagreed with everything around it.
    //
    // This is measured at the rendered boundary: the graph is drawn, a node is
    // focused by a REAL click on the canvas, the painted colours are read back
    // from the live instance, the theme is switched through the real control,
    // and the same colours are read again. Each is compared against the app's
    // own computed token for that theme — so a canvas that keeps the old
    // palette, or paints a colour the theme does not name, fails here.
    const { context, page } = await openApp();
    try {
      await page.goto(`${origin}/structure`, { waitUntil: 'domcontentloaded' });
      await waitForGraph(page);

      // A real click on the canvas, at the position the graph itself reports.
      const spot = await page.evaluate(() => {
        const container = document.querySelector('div[role="img"][aria-label^="Structure graph"]')!;
        const cy = (container as unknown as { _cyreg: { cy: any } })._cyreg.cy;
        const node = cy.nodes()[0];
        const box = container.getBoundingClientRect();
        const at = node.renderedPosition();
        return { x: box.left + at.x, y: box.top + at.y };
      });
      await page.mouse.click(spot.x, spot.y);
      await page.waitForFunction(() => {
        const container = document.querySelector('div[role="img"][aria-label^="Structure graph"]')!;
        const cy = (container as unknown as { _cyreg: { cy: any } })._cyreg.cy;
        return cy.nodes('.focused').length === 1;
      }, undefined, { timeout: 5000 });

      await stampGraphInstance(page);
      const light = await readGraphPaint(page);
      assert.ok(light, 'the Structure canvas must actually draw a graph');
      assert.equal(light.nodeCount, GRAPHIFY_VIEW.nodes.length,
        'the whole published payload must be on the canvas');

      // Light: every painted colour is a colour the theme names.
      assert.equal(light.label, light.tokens.foreground,
        `node labels painted ${light.label}; the theme's ink is ${light.tokens.foreground}`);
      assert.equal(light.outline, light.tokens.background,
        `the label outline painted ${light.outline}; the theme's ground is ${light.tokens.background}`);
      assert.equal(light.edge, light.tokens.border,
        `edges painted ${light.edge}; the design draws them with the hairline ${light.tokens.border}`);
      assert.equal(light.arrow, light.tokens.border, 'the arrow follows its own edge');
      assert.equal(light.focusedBorder, light.tokens.primary,
        `the focused border painted ${light.focusedBorder}; the design's focus is ${light.tokens.primary}`);
      assert.equal(light.kinds.module, light.tokens.primary,
        `module nodes painted ${light.kinds.module}, not the theme's accent`);
      assert.equal(light.kinds['prose-not-in-the-palette'], light.tokens.mutedForeground,
        'an unknown kind takes the theme\'s neutral, not an invented grey');

      // Switch the theme through the real control, with the graph on screen.
      await page.getByRole('button', { name: /switch to dark theme/i }).first().click();
      await page.waitForFunction(() => document.documentElement.classList.contains('dark'),
        undefined, { timeout: 5000 });
      // The restyle is applied in an effect; give it the frame it needs.
      await page.waitForTimeout(200);

      const dark = await readGraphPaint(page);
      assert.ok(dark, 'the graph must survive a theme switch');
      assert.equal(dark.sameInstance, true,
        'the canvas must restyle in place; a graph that only follows the theme by remounting is not acceptable');

      // The tokens really did change, so "same colours" below means something.
      assert.notEqual(dark.tokens.background, light.tokens.background,
        'the theme switch must actually change the palette');

      assert.notEqual(dark.label, light.label,
        `node labels stayed ${dark.label} across a theme switch`);
      assert.notEqual(dark.outline, light.outline,
        `the label outline stayed ${dark.outline} across a theme switch`);
      assert.notEqual(dark.edge, light.edge,
        `edges stayed ${dark.edge} across a theme switch`);
      assert.notEqual(dark.focusedBorder, light.focusedBorder,
        `the focused border stayed ${dark.focusedBorder} across a theme switch`);
      assert.notEqual(dark.kinds.module, light.kinds.module,
        `module nodes stayed ${dark.kinds.module} across a theme switch`);

      // And they changed TO the new theme's values, not to something else.
      assert.equal(dark.label, dark.tokens.foreground);
      assert.equal(dark.outline, dark.tokens.background);
      assert.equal(dark.edge, dark.tokens.border);
      assert.equal(dark.arrow, dark.tokens.border);
      assert.equal(dark.focusedBorder, dark.tokens.primary);
      assert.equal(dark.kinds.module, dark.tokens.primary);
      assert.equal(dark.kinds['prose-not-in-the-palette'], dark.tokens.mutedForeground);
    } finally {
      await context.close();
    }
  });

  test('the Structure legend swatches paint the same colours the canvas does', async () => {
    // `GraphView` paints the legend swatch from `entry.color` and the canvas
    // from the same palette. If one follows the theme and the other does not,
    // the legend stops describing the graph it sits under.
    const { context, page } = await openApp();
    try {
      await page.goto(`${origin}/structure`, { waitUntil: 'domcontentloaded' });
      await waitForGraph(page);

      const agreement = async () => page.evaluate(() => {
        const container = document.querySelector('div[role="img"][aria-label^="Structure graph"]')!;
        const cy = (container as unknown as { _cyreg: { cy: any } })._cyreg.cy;
        const painted: Record<string, string> = {};
        cy.nodes().forEach((n: any) => {
          painted[n.data('kind')] = String(n.style('background-color')).replace(/\s+/g, '');
        });
        // The legend is the list beside the canvas: each row is a kind and its swatch.
        const rows = [...document.querySelectorAll('li')]
          .filter((li) => li.querySelector('span[aria-hidden="true"]') && /\(\d+\)/.test(li.textContent ?? ''));
        return rows.map((li) => {
          const kind = (li.textContent ?? '').replace(/\s*\(\d+\)\s*$/, '').trim();
          const swatch = li.querySelector('span[aria-hidden="true"]')!;
          return {
            kind,
            swatch: getComputedStyle(swatch).backgroundColor.replace(/\s+/g, ''),
            canvas: painted[kind] ?? null,
          };
        });
      });

      for (const theme of ['light', 'dark'] as const) {
        if (theme === 'dark') {
          await page.getByRole('button', { name: /switch to dark theme/i }).first().click();
          await page.waitForFunction(() => document.documentElement.classList.contains('dark'));
          await page.waitForTimeout(200);
        }
        const rows = await agreement();
        assert.ok(rows.length > 0, 'the legend must describe the kinds on the canvas');
        for (const row of rows) {
          assert.equal(row.swatch, row.canvas,
            `in ${theme}, the legend swatch for ${row.kind} is ${row.swatch} but the canvas paints ${row.canvas}`);
        }
      }
    } finally {
      await context.close();
    }
  });

  test('compact keeps the mockup’s rail column, not a strip above the canvas', async () => {
    // The approved compact state is a narrower COLUMN, still beside the canvas:
    //   @media(max-width:900px){.work-list{width:44px}.work-copy{display:none}}
    // The shell instead moved the list above the canvas as a full-width strip,
    // which is a different layout, not a narrower one: it takes height from
    // the canvas at exactly the width where height is scarcest, and it moves
    // the only route to other work away from where it sits at every other
    // width. The plan's direction is to port the mockup's compact state.
    const source = readFileSync(MOCKUP, 'utf8');
    const rule = /@media\(max-width:\d+px\)\{\.work-list\{width:(\d+)px\}/.exec(source);
    assert.ok(rule, 'the mockup must declare its compact work-list width');
    const railWidth = Number(rule[1]);

    const { context, page } = await openApp(mockupCompactBreakpoint(), 900);
    try {
      const column = page.locator('[data-shell-work]');
      await column.waitFor({ state: 'visible' });
      // Settle before measuring: the column animates its width, so a first
      // paint can report a frame of the transition rather than the layout.
      await settledWidth(page, '[data-shell-work]');
      const box = await column.boundingBox();
      assert.ok(box, 'the compact work column must be on screen');

      assert.equal(Math.round(box.width), railWidth,
        `compact must narrow the column to ${railWidth}px, not restyle it as a strip`);
      // Beside the canvas, not above it: a strip starts at the left edge and
      // spans the viewport, and the canvas begins below it.
      const canvas = await page.locator('[data-shell-scroll-pane]').boundingBox();
      assert.ok(canvas, 'the canvas must be on screen');
      assert.ok(canvas.x >= box.x + box.width - 1,
        `the canvas must sit beside the column, not below it (column ends ${Math.round(box.x + box.width)}, canvas starts ${Math.round(canvas.x)})`);
    } finally {
      await context.close();
    }
  });
});
