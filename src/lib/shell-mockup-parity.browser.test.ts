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

import { resolveBrowserExecutable } from './browser-executable';
import assert from 'node:assert/strict';
import test, { after, before, describe } from 'node:test';
import { chromium, type Browser } from 'playwright-core';
import {
  createShellMockupHelpers,
  mockupToken,
  requireFreshBuild,
  serve,
} from './shell-mockup-parity.test.fixtures';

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
  let openApp: ReturnType<typeof createShellMockupHelpers>['openApp'];
  let openMockup: ReturnType<typeof createShellMockupHelpers>['openMockup'];
  let widthOf: ReturnType<typeof createShellMockupHelpers>['widthOf'];
  let settledWidth: ReturnType<typeof createShellMockupHelpers>['settledWidth'];
  let boxOf: ReturnType<typeof createShellMockupHelpers>['boxOf'];

  before(async () => {
    const executable = resolveBrowserExecutable();
    requireFreshBuild();
    ({ origin, shutdown } = await serve());
    console.log(`  → mockup parity matrix launched via ${executable}`);
    browser = await chromium.launch({
      executablePath: executable,
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });
    ({ openApp, openMockup, widthOf, settledWidth, boxOf } = createShellMockupHelpers(browser, origin));
  });

  after(async () => {
    await browser?.close();
    await shutdown?.();
  });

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
});
