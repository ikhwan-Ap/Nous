/**
 * Shell mockup parity — sections, theming, and structure canvas.
 * Sibling of shell-mockup-parity.browser.test.ts.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { after, before, describe } from 'node:test';
import { chromium, type Browser } from 'playwright-core';
import { resolveBrowserExecutable } from './browser-executable';
import {
  GRAPHIFY_VIEW,
  MOCKUP,
  createGraphHelpers,
  createShellMockupHelpers,
  mockupCompactBreakpoint,
  mockupStageHeadHeight,
  requireFreshBuild,
  serve,
} from './shell-mockup-parity.test.fixtures';

describe('the shipped shell renders the approved mockup — sections and theming', () => {
  let browser: Browser;
  let origin: string;
  let shutdown: () => Promise<void>;
  let openApp: ReturnType<typeof createShellMockupHelpers>['openApp'];
  let openMockup: ReturnType<typeof createShellMockupHelpers>['openMockup'];
  let settledWidth: ReturnType<typeof createShellMockupHelpers>['settledWidth'];
  let readGraphPaint: ReturnType<typeof createGraphHelpers>['readGraphPaint'];
  let stampGraphInstance: ReturnType<typeof createGraphHelpers>['stampGraphInstance'];
  let waitForGraph: ReturnType<typeof createGraphHelpers>['waitForGraph'];

  before(async () => {
    const executable = resolveBrowserExecutable();
    requireFreshBuild();
    ({ origin, shutdown } = await serve());
    console.log(`  → mockup parity matrix launched via ${executable}`);
    browser = await chromium.launch({
      executablePath: executable,
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });
    ({ openApp, openMockup, settledWidth } = createShellMockupHelpers(browser, origin));
    ({ readGraphPaint, stampGraphInstance, waitForGraph } = createGraphHelpers(browser, origin));
  });

  after(async () => {
    await browser?.close();
    await shutdown?.();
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
