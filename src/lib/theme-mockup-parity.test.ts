/**
 * The shipped theme must be the approved mockup's theme.
 *
 * Measured live from the packaged desktop: the app rendered a warm amber
 * palette (hue 26-60) while the approved mockup —
 * `docs/design/mockups/nous-product-workspace.html`, whose earlier
 * iteration-labelled filename was renamed with zero content changes in
 * 199c02b — is cool blue-violet (hue 224-248). Not a shade apart: a different
 * palette entirely, on every page.
 *
 * These tests read the mockup itself rather than restating its values, so the
 * mockup stays the single authority. If the mockup's palette changes, this
 * fails until the app follows, which is the direction the dependency should
 * run.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { describe } from 'node:test';

const root = process.cwd();
const mockup = () => readFileSync(join(root, 'docs', 'design', 'mockups', 'nous-product-workspace.html'), 'utf8');
const theme = () => readFileSync(join(root, 'src', 'index.css'), 'utf8');

/** `--name:hsl(H S% L%)` in the mockup → the bare `H S% L%` triple. */
function mockupToken(block: string, name: string): string {
  const found = new RegExp(`--${name}\\s*:\\s*hsl\\(([^)]+)\\)`).exec(block);
  assert.ok(found, `the mockup must define --${name}`);
  return found[1].trim();
}

function mockupBlock(selector: 'root' | 'dark'): string {
  const source = mockup();
  if (selector === 'root') {
    const found = /:root\s*\{([^}]*--bg[^}]*)\}/.exec(source);
    assert.ok(found, 'the mockup must define a :root palette');
    return found[1];
  }
  const found = /\[data-theme=dark\]\s*\{([^}]*)\}/.exec(source);
  assert.ok(found, 'the mockup must define a dark palette');
  return found[1];
}

/** `--name: H S% L%;` in the stylesheet, within one selector block. */
function themeToken(block: string, name: string): string {
  const found = new RegExp(`--${name}\\s*:\\s*([^;]+);`).exec(block);
  assert.ok(found, `the theme must define --${name}`);
  return found[1].trim();
}

function themeBlock(selector: ':root' | '.dark'): string {
  const source = theme();
  const at = source.indexOf(`${selector} {`);
  assert.notEqual(at, -1, `the theme must define ${selector}`);
  const end = source.indexOf('}', at);
  return source.slice(at, end);
}

describe('the shipped palette is the approved mockup palette', () => {
  test('the light theme carries the mockup ground, ink and line', () => {
    const design = mockupBlock('root');
    const shipped = themeBlock(':root');
    assert.equal(themeToken(shipped, 'background'), mockupToken(design, 'bg'));
    assert.equal(themeToken(shipped, 'foreground'), mockupToken(design, 'fg'));
    assert.equal(themeToken(shipped, 'border'), mockupToken(design, 'line'));
    assert.equal(themeToken(shipped, 'muted-foreground'), mockupToken(design, 'muted'));
  });

  test('the accent colour is the mockup blue, not an invented warm hue', () => {
    // The single most visible difference: every primary action, focus ring and
    // active rail item was amber where the mockup is blue.
    const design = mockupBlock('root');
    const shipped = themeBlock(':root');
    const blue = mockupToken(design, 'blue');
    assert.equal(themeToken(shipped, 'primary'), blue);
    assert.equal(themeToken(shipped, 'ring'), blue);
    assert.equal(themeToken(shipped, 'accent'), mockupToken(design, 'blue-soft'));
  });

  test('the dark theme follows the mockup dark palette too', () => {
    // A themed app that matches in light and diverges in dark is still the
    // wrong product for anyone running dark.
    const design = mockupBlock('dark');
    const shipped = themeBlock('.dark');
    assert.equal(themeToken(shipped, 'background'), mockupToken(design, 'bg'));
    assert.equal(themeToken(shipped, 'foreground'), mockupToken(design, 'fg'));
    assert.equal(themeToken(shipped, 'border'), mockupToken(design, 'line'));
    assert.equal(themeToken(shipped, 'primary'), mockupToken(design, 'blue'));
    assert.equal(themeToken(shipped, 'ring'), mockupToken(design, 'blue'));
  });

  test('no warm amber survives anywhere in the theme', () => {
    // The old palette lived in many tokens (sidebar, accent-foreground,
    // secondary). Checking only the few above would leave amber edges behind.
    const source = theme();
    for (const stale of ['26 90%', '38 92%', '30 39%', '60 11%', '45 18%', '45 12%', '60 3%', '33 18%']) {
      assert.equal(source.includes(stale), false, `${stale} is the replaced amber palette`);
    }
  });
});
