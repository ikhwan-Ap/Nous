/**
 * Browser surface wiring (product workspace mockup).
 *
 * The mockup gives the work stage a stable header with a mode toggle that swaps
 * the canvas between the chat surface and the Browser surface. The header does
 * not move or re-render into something else when the mode changes: only the
 * surface beneath it swaps.
 *
 * These assertions cover the wiring the model tests cannot see — that the
 * rendered surface reads the live status contract, that both capture controls
 * reach the screen, and that the removed screenshot route is still not called
 * from anything on this path.
 *
 * Source-text assertions in the established convention (node:test +
 * readFileSync), because the repo runner has no DOM library.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { describe } from 'node:test';

const root = process.cwd();
const readSrc = (...parts: string[]) => readFileSync(join(root, 'src', ...parts), 'utf8');

const workCanvas = () => readSrc('pages', 'WorkPage.tsx');
const browserSurface = () => readSrc('components', 'workspace', 'BrowserSurface.tsx');
const captureHarness = () => readFileSync(join(root, 'scripts', 'capture-browser-surface.ts'), 'utf8');

describe('the header swap is stable', () => {
  test('the canvas offers one Browser mode toggle with a stable accessible name', () => {
    const source = workCanvas();
    assert.match(source, /aria-label=['"]Browser['"]/, 'the toggle names the surface it controls');
    assert.match(source, /title=\{canvas === 'browser'[^}]*Open Work[^}]*Open Browser[^}]*\}/,
      'its visual tooltip may still name the action that follows');
  });

  test('the toggle keeps one accessible name while its pressed state reports Browser', () => {
    // RED: a destination label that changed to "Open Work" while aria-pressed
    // stayed true announced "Open Work, pressed" — the opposite of the visible
    // Browser state. A toggle's accessible name must stay stable.
    const source = workCanvas();
    assert.match(source, /aria-label=['"]Browser['"]/, 'the toggled surface has one stable name');
    assert.match(source, /aria-pressed=\{canvas === 'browser'\}/,
      'pressed reports whether Browser is the active surface');
    assert.doesNotMatch(source, /aria-label=\{canvas === 'browser'/,
      'the accessible name must not rename itself to the next destination');
  });

  test('the header identity is rendered once', () => {
    const heads = workCanvas().match(/The work<\/p>/g) ?? [];
    assert.ok(heads.length <= 1, `the identity row is not duplicated per surface, found ${heads.length}`);
  });
});

describe('the browser surface is wired to the live read', () => {
  test('the canvas reads the browser status contract', () => {
    assert.match(workCanvas(), /\/api\/browser\/status/,
      'the surface projects the live adapter status');
  });

  test('the status body goes through the fail-closed reader', () => {
    const source = workCanvas();
    assert.match(source, /readBrowserStatus/, 'a raw body is never rendered directly');
    assert.match(source, /BrowserSurface/, 'the surface component is mounted');
  });

  test('both capture controls reach the screen', () => {
    const source = browserSurface();
    assert.match(source, /describeCaptureActions/, 'the choices come from the contract');
    assert.match(source, /PenLine/, 'Pen draws the text capture');
    assert.match(source, /Zap/, 'Lightning draws the screenshot flash');
  });

  test('a disabled control always renders its reason', () => {
    const source = browserSurface();
    assert.match(source, /aria-describedby/, 'the reason is announced, not only shown');
    assert.match(source, /action\.reason/, 'the reason text is rendered');
  });

  test('the enabled Pen control dispatches the bounded text read', () => {
    const canvas = workCanvas();
    const surface = browserSurface();
    assert.match(canvas, /useMutation/, 'the live text read has explicit pending and error state');
    assert.match(canvas, /\/api\/browser\/read/, 'Pen calls the accepted digest-only route');
    assert.match(canvas, /sessionId[\s\S]{0,200}targetId/, 'the request carries both server-reported identities');
    assert.match(surface, /onCaptureText/, 'the enabled button receives a real handler');
    assert.match(surface, /onClick=\{[^}]*onCaptureText/, 'clicking Pen dispatches instead of silently doing nothing');
  });

  test('a capture result is visible only for the project snapshot that requested it', () => {
    const source = workCanvas();
    assert.match(source, /projectSlug:\s*activeProject/, 'the mutation snapshots the active project');
    assert.match(source, /data\?\.projectSlug === activeProject/, 'a late old-project result is not rendered');
    assert.match(source, /data\?\.sessionId === browserSurface\.sessionId/, 'a late old-session result is not rendered');
    assert.match(source, /data\?\.targetId === browserSurface\.targetId/, 'a late old-target result is not rendered');
    assert.match(source, /variables\?\.projectSlug === activeProject/, 'old-project pending and error state do not block the new project');
    assert.match(source, /variables\?\.sessionId === browserSurface\.sessionId/, 'old-session pending and error state do not block the new session');
    assert.match(source, /variables\?\.targetId === browserSurface\.targetId/, 'old-target pending and error state do not block the new target');
  });

  test('a capture is reset when Browser closes or its reported page identity changes', () => {
    const source = workCanvas();
    assert.match(source, /useEffect/, 'capture lifecycle reset is explicit');
    assert.match(source, /textCapture\.reset\(\)/, 'an old digest is not relabelled as the latest page state');
    assert.match(source, /\[canvas,\s*browserSurface\.sessionId,\s*browserSurface\.targetId,\s*browserSurface\.url\]/,
      'canvas and complete bound-page identity fence the result generation');
  });
});

describe('the rendered capture harness exercises the live UI path', () => {
  test('it stubs the bounded read response and clicks Pen before capture', () => {
    const source = captureHarness();
    assert.match(source, /\/api\/browser\/read/, 'the visual fixture serves the accepted digest route');
    assert.match(source, /getByRole\(['"]button['"],\s*\{\s*name:\s*['"]Capture text['"]/, 'the real button is clicked');
    assert.match(source, /Latest text capture/, 'the harness waits for the digest result before photographing it');
  });
});

describe('the chat composer belongs to the chat surface only', () => {
  test('it is not rendered at all while the Browser surface is open', () => {
    // RED: `hidden` alone did not hide it. A `display:flex` utility class on
    // the same element overrides the [hidden] attribute's display:none, so the
    // disabled composer stayed visible over the Browser surface — caught in a
    // real 1440x900 screenshot, not by source text.
    const source = workCanvas();
    assert.doesNotMatch(source, /hidden=\{canvas === 'browser'\}/,
      'a hidden attribute is overridden by the flex utility on the same element');
    assert.match(source, /canvas !== 'browser' && \(/,
      'the composer is conditionally rendered, not merely hidden');
  });
});

describe('the removed endpoint stays removed on this path', () => {
  test('neither the canvas nor the surface names the 410 route', () => {
    for (const [name, source] of [['WorkPage', workCanvas()], ['BrowserSurface', browserSurface()]] as const) {
      assert.equal(source.includes('/api/browser/screenshot'), false,
        `${name} must not call the removed screenshot route`);
      assert.equal(source.includes('/api/browser/evidence'), false,
        `${name} must not call the removed evidence-file route`);
    }
  });

  test('the browser surface never calls removed or privileged mutations directly', () => {
    assert.doesNotMatch(browserSurface(), /method:\s*['"](?:POST|PUT|PATCH|DELETE)['"]/,
      'the presentational surface delegates its one bounded read to the canvas');
  });

  test('no raw page content is projected', () => {
    // The adapter stores digest-only evidence; pixels and page bodies never
    // reach the screen.
    assert.doesNotMatch(browserSurface(), /dangerouslySetInnerHTML/);
  });
});
