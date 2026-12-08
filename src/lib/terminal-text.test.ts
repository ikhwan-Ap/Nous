import assert from 'node:assert/strict';
import test from 'node:test';
import { stripTerminalControls } from './terminal-text';

const ESC = '';

test('CSI sequences are removed and the readable text survives', () => {
  assert.equal(stripTerminalControls(`${ESC}[31mred${ESC}[0m text`), 'red text');
  assert.equal(stripTerminalControls(`${ESC}[2J${ESC}[Hcleared`), 'cleared');
});

test('private-mode toggles are removed, including the form that arrives without ESC', () => {
  // Measured live from the packaged desktop: the CLI's mouse-tracking toggle
  // reached the pane as a bare `[?1004h`, with the ESC byte already consumed
  // upstream, and was rendered to the user verbatim.
  assert.equal(stripTerminalControls(`${ESC}[?1004hready`), 'ready');
  assert.equal(stripTerminalControls('[?1004hready'), 'ready');
  assert.equal(stripTerminalControls('[?25l[?25hdone'), 'done');
});

test('OSC sequences are removed with either terminator', () => {
  assert.equal(stripTerminalControls(`${ESC}]0;a window titlebody`), 'body');
  assert.equal(stripTerminalControls(`${ESC}]0;title${ESC}\\body`), 'body');
});

test('ordinary bracketed CLI output is never damaged', () => {
  // The narrow private-mode rule must not become "strip anything bracketed":
  // these are exactly the lines a user needs to read.
  assert.equal(stripTerminalControls('[INFO] starting'), '[INFO] starting');
  assert.equal(stripTerminalControls('[1/4] compiling'), '[1/4] compiling');
  assert.equal(stripTerminalControls('array[0] = 3'), 'array[0] = 3');
  assert.equal(stripTerminalControls('[?] unknown'), '[?] unknown');
});

test('real content is preserved byte for byte', () => {
  assert.equal(stripTerminalControls('line one\nline two\tend'), 'line one\nline two\tend');
  assert.equal(stripTerminalControls('naïve ünïcode ✓'), 'naïve ünïcode ✓');
  assert.equal(stripTerminalControls(''), '');
});

test('the captured desktop banner loses its escapes and keeps its words', () => {
  const captured = '[?1004h   ▐▛███▜▌Claude Codev2.1.224';
  const cleaned = stripTerminalControls(captured);
  assert.doesNotMatch(cleaned, /\[\?1004h/);
  assert.match(cleaned, /Claude Codev2\.1\.224/);
});
