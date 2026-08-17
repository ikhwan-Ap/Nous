import assert from 'node:assert/strict';
import test from 'node:test';
import {
  composeSandwich,
  deriveGroupMarker,
  extractPreservedSignals,
  PRESERVED_SIGNALS_DELIMITER,
  SIGNAL_PROOF_VERSION,
  verifyNoRequiredSignalLoss,
} from '../integrations/omni-signal-sandwich.js';

function countOccurrences(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

test('extracts mid-stream error markers that head/tail would drop', () => {
  const raw = [
    'ok 1 - head',
    'ok 2 - head',
    'Error: mid-stream boom',
    'not ok 3 - FAILED assertion',
    'gagal: koneksi database terputus',
    'kesalahan fatal di tengah',
    'warning: low memory',
    'ok 7 - tail',
    'ok 8 - tail',
  ];
  const result = extractPreservedSignals(raw, { headLines: 2, tailLines: 2 });
  assert.equal(result.truncated, false);
  const required = result.lines.filter((entry) => entry.required);
  assert.equal(required.length, 5);
  assert.deepEqual(required.map((entry) => entry.line), [
    'Error: mid-stream boom',
    'not ok 3 - FAILED assertion',
    'gagal: koneksi database terputus',
    'kesalahan fatal di tengah',
    'warning: low memory',
  ]);
  assert.equal(required[0].lineNo, 3);
  assert.equal(required[4].lineNo, 7);
  assert.equal(required.every((entry) => entry.required), true);
});

test('extracts Indonesian destructive-error lines', () => {
  const raw = [
    'head-1',
    'gagal: tabel users tidak ditemukan',
    'kesalahan: perintah dibatalkan',
    'peringatan: memori hampir penuh',
    'tail-1',
  ];
  const result = extractPreservedSignals(raw, { headLines: 1, tailLines: 1 });
  const required = result.lines.filter((entry) => entry.required);
  assert.equal(required.length, 3);
  assert.equal(result.truncated, false);
  assert.deepEqual(required.map((entry) => entry.line), [
    'gagal: tabel users tidak ditemukan',
    'kesalahan: perintah dibatalkan',
    'peringatan: memori hampir penuh',
  ]);
});

test('reports truncation honestly when matched lines exceed the bound', () => {
  const raw = Array.from({ length: 60 }, (_, index) => `Error: line ${index}`);
  const truncated = extractPreservedSignals(raw, {
    headLines: 0,
    tailLines: 0,
    maxLines: 10,
  });
  assert.equal(truncated.lines.length, 10);
  assert.equal(truncated.truncated, true);

  const untruncated = extractPreservedSignals(raw, {
    headLines: 0,
    tailLines: 0,
    maxLines: 100,
  });
  assert.equal(untruncated.lines.length, 60);
  assert.equal(untruncated.truncated, false);
});

test('excludes TAP summary success lines from required signals', () => {
  const raw = [
    '# fail 0',
    '# tests 42',
    '# pass 42',
    '0 failed',
    'no failures',
    'not ok 3 - real FAILED assertion',
    'Error: real failure',
  ];
  const result = extractPreservedSignals(raw);
  const required = result.lines.filter((entry) => entry.required);
  assert.equal(result.truncated, false);
  assert.equal(required.length, 2);
  assert.deepEqual(required.map((entry) => entry.line), [
    'not ok 3 - real FAILED assertion',
    'Error: real failure',
  ]);
});

test('extracts context blocks around failures but marks them as non-required', () => {
  const raw = [
    'ok 1 - head',
    'ok 2 - head',
    '# Subtest: cashier delete role is blocked',
    'Error: cashier delete role is blocked',
    '  expected: 1',
    '  actual: 0',
    'ok 7 - tail',
    'ok 8 - tail',
  ];
  const result = extractPreservedSignals(raw, { headLines: 2, tailLines: 2 });
  assert.equal(result.truncated, false);
  const required = result.lines.filter((entry) => entry.required);
  assert.equal(required.length, 1);
  assert.equal(required[0].line, 'Error: cashier delete role is blocked');

  const context = result.lines.filter((entry) => !entry.required);
  assert.equal(context.length > 0, true);
  assert.ok(context.some((entry) => entry.line === '# Subtest: cashier delete role is blocked'));
  assert.ok(context.some((entry) => entry.line === '  expected: 1'));
  assert.ok(context.some((entry) => entry.line === '  actual: 0'));
  assert.ok(context.every((entry) => entry.required === false));

  const stackRaw = [
    'ok 1 - head',
    'ok 2 - head',
    'Error: boom',
    '  at first stack frame',
    'ok 5 - tail',
  ];
  const stackResult = extractPreservedSignals(stackRaw, { headLines: 2, tailLines: 1 });
  assert.ok(
    stackResult.lines.some(
      (entry) => !entry.required && entry.line === '  at first stack frame',
    ),
  );
});

test('composeSandwich returns structured result with grouping and no duplicate errors', () => {
  const headLines = ['head-1', 'Error: in head'];
  const tailLines = ['warning: in tail', 'tail-2'];
  const rawLines = [
    ...headLines,
    'middle-noise-1',
    'Error: in head',
    'Error: mid-stream',
    'FAILED mid-stream',
    'middle-noise-2',
    ...tailLines,
  ];
  const head = headLines.join('\n');
  const tail = tailLines.join('\n');
  const result = composeSandwich({ head, tail, raw: rawLines.join('\n') });

  assert.equal(typeof result.text, 'string');
  assert.equal(result.truncated, false);
  assert.equal(result.text.includes(PRESERVED_SIGNALS_DELIMITER), true);
  assert.equal(
    result.text.indexOf(head) < result.text.indexOf(PRESERVED_SIGNALS_DELIMITER),
    true,
  );
  assert.equal(
    result.text.indexOf(tail) > result.text.indexOf(PRESERVED_SIGNALS_DELIMITER),
    true,
  );
  assert.equal(countOccurrences(result.text, 'Error: in head'), 2);
  assert.equal(countOccurrences(result.text, 'Error: mid-stream'), 1);
  assert.equal(countOccurrences(result.text, 'FAILED mid-stream'), 1);
  assert.equal(countOccurrences(result.text, 'warning: in tail'), 1);
});

test('groups exact repeated warning lines with an explicit count marker', () => {
  const raw = [
    'head-1',
    'warning: low memory',
    'warning: low memory',
    'warning: low memory',
    'warning: unique one',
    'tail-1',
  ];
  const result = composeSandwich({ head: 'head-1', tail: 'tail-1', raw: raw.join('\n') });
  assert.equal(result.truncated, false);
  assert.equal(result.text.includes(result.proof.groups[0].marker), true);
  assert.equal(result.text.includes('warning: unique one'), true);
  assert.equal(countOccurrences(result.text, 'warning: low memory'), 1);
  assert.equal(result.preservedCount, 4);
});

test('omits the preserved section when the middle has no signal lines', () => {
  const result = composeSandwich({
    head: 'line-1',
    tail: 'line-3',
    raw: ['line-1', 'line-2', 'line-3'].join('\n'),
  });
  assert.equal(result.truncated, false);
  assert.equal(result.text.includes(PRESERVED_SIGNALS_DELIMITER), false);
  assert.equal(result.text, 'line-1\nline-3');
});

test('composeSandwich flags truncation and the verifier rejects the lost remainder', () => {
  const raw = Array.from({ length: 250 }, (_, index) => `Error: signal ${index}`);
  const head = 'head';
  const tail = 'tail';
  const result = composeSandwich({
    head,
    tail,
    raw: [head, ...raw, tail].join('\n'),
    options: { maxLines: 200 },
  });
  assert.equal(result.truncated, true);
  assert.equal(result.preservedCount, 200);

  const verification = verifyNoRequiredSignalLoss({
    raw: [head, ...raw, tail].join('\n'),
    distilled: result.text,
    signalProof: result.proof,
  });
  assert.equal(verification.ok, false);
  assert.equal(verification.missingCount, 50);
  assert.equal(verification.missingTruncated, false);
});

test('verifyNoRequiredSignalLoss is RED when a middle-only signal is dropped', () => {
  const totalLines = 250;
  const signalLine = 'Error: mid-stream signal';
  const rawLines: string[] = [];
  for (let index = 0; index < totalLines; index += 1) {
    rawLines.push(index === 149 ? signalLine : `ok ${index + 1} - routine middle line`);
  }
  const raw = rawLines.join('\n');
  const head = rawLines.slice(0, 100).join('\n');
  const tail = rawLines.slice(-100).join('\n');
  const dropped = `${head}\n${tail}`;

  const result = verifyNoRequiredSignalLoss({ raw, distilled: dropped });
  assert.equal(result.ok, false);
  assert.equal(result.missingCount, 1);
  assert.equal(result.missing.length, 1);
  assert.equal(result.missing[0].line, signalLine);
  assert.equal(result.missing[0].lineNo, 150);
});

test('verifyNoRequiredSignalLoss is GREEN once the sandwich is applied (proof carried)', () => {
  const totalLines = 250;
  const signalLine = 'Error: mid-stream signal';
  const rawLines: string[] = [];
  for (let index = 0; index < totalLines; index += 1) {
    rawLines.push(index === 149 ? signalLine : `ok ${index + 1} - routine middle line`);
  }
  const raw = rawLines.join('\n');
  const head = rawLines.slice(0, 100).join('\n');
  const tail = rawLines.slice(-100).join('\n');
  const composed = composeSandwich({ head, tail, raw });
  const distilled = composed.text;

  const result = verifyNoRequiredSignalLoss({
    raw,
    distilled,
    signalProof: composed.proof,
  });
  assert.equal(result.ok, true);
  assert.equal(result.missingCount, 0);
  assert.equal(result.missing.length, 0);
});

test('verifyNoRequiredSignalLoss is complete beyond the extractor output bound', () => {
  const raw = Array.from({ length: 250 }, (_, index) => `Error: signal ${index}`).join('\n');
  const distilled = Array.from({ length: 200 }, (_, index) => `Error: signal ${index}`).join('\n');

  const result = verifyNoRequiredSignalLoss({ raw, distilled });
  assert.equal(result.ok, false);
  assert.equal(result.missingCount, 50);
  assert.equal(result.missingTruncated, false);
  assert.equal(result.missing.length, 50);
});

test('verifier accepts grouped warning markers only when the compose proof re-binds', () => {
  const raw = [
    'head',
    'warning: low memory',
    'warning: low memory',
    'warning: low memory',
    'tail',
  ].join('\n');
  const composed = composeSandwich({ head: 'head', tail: 'tail', raw });
  const result = verifyNoRequiredSignalLoss({
    raw,
    distilled: composed.text,
    signalProof: composed.proof,
  });
  assert.equal(result.ok, true);
  assert.equal(result.missingCount, 0);

  // Same distilled marker text WITHOUT the proof counts exact-1 only → missing 3.
  const noProof = verifyNoRequiredSignalLoss({ raw, distilled: composed.text });
  assert.equal(noProof.ok, false);
  assert.equal(noProof.missingCount, 3);
});

test('verifier rejects grouped warning markers that under-count occurrences', () => {
  const raw = [
    'head',
    'warning: low memory',
    'warning: low memory',
    'warning: low memory',
    'tail',
  ].join('\n');
  const under = composeSandwich({
    head: 'head',
    tail: 'tail',
    raw: ['head', 'warning: low memory', 'warning: low memory', 'tail'].join('\n'),
  });
  const result = verifyNoRequiredSignalLoss({
    raw,
    distilled: under.text,
    signalProof: under.proof,
  });
  // Proof raw digest (2 occurrences) does not re-bind against raw (3), so the
  // under-counted marker earns no credit and all three raw warnings are missing.
  assert.equal(result.ok, false);
  assert.equal(result.missingCount, 3);
  assert.equal(result.overcountCount, 0);
});

test('verifier requires error multiplicity and does not accept single occurrence for duplicates', () => {
  const raw = ['Error: same', 'Error: same'].join('\n');
  const distilled = ['Error: same'].join('\n');
  const result = verifyNoRequiredSignalLoss({ raw, distilled });
  assert.equal(result.ok, false);
  assert.equal(result.missingCount, 1);
});

test('TAP not-ok lines are required signals even with a benign name', () => {
  const raw = ['not ok 1 - benign subtest name', 'ok 2 - pass'];
  const result = extractPreservedSignals(raw);
  const required = result.lines.filter((entry) => entry.required);
  assert.equal(required.length, 1);
  assert.equal(required[0].line, 'not ok 1 - benign subtest name');
});

test('TAP Bail out! is a required signal', () => {
  const raw = ['Bail out! suite aborted'];
  const result = extractPreservedSignals(raw);
  const required = result.lines.filter((entry) => entry.required);
  assert.equal(required.length, 1);
  assert.equal(required[0].line, 'Bail out! suite aborted');
});

test('indented and tabbed TAP not-ok / Bail out! lines are required', () => {
  const raw = [
    '  not ok 1 - indented benign subtest',
    '\tnot ok 2 - tabbed benign subtest',
    '    Bail out! indented bail',
    '\tBail out! tabbed bail',
  ];
  const result = extractPreservedSignals(raw);
  const required = result.lines.filter((entry) => entry.required);
  assert.equal(required.length, 4);
  assert.deepEqual(required.map((entry) => entry.line), raw);
});

test('dropping indented/tabbed TAP failures cannot PASS verification', () => {
  const raw = ['  not ok 1 - indented benign', '\tBail out! tabbed abort'].join('\n');
  const distilled = 'all clear';
  const result = verifyNoRequiredSignalLoss({ raw, distilled });
  assert.equal(result.ok, false);
  assert.equal(result.missingCount, 2);
});

test('composeSandwich never duplicates raw occurrences across head/tail overlap (matrix)', () => {
  const cases = [
    { name: 'len1-head1-tail1', head: 'Error: only', tail: 'Error: only', raw: ['Error: only'] },
    { name: 'len4-head3-tail3-overlap', head: 'a\nb\nc', tail: 'b\nc\nd', raw: ['a', 'b', 'c', 'd'] },
    { name: 'repeated-identical-in-overlap', head: 'Error: x\nError: x', tail: 'Error: x\nError: x', raw: ['Error: x', 'Error: x'] },
    { name: 'default-empty-head-tail', head: '', tail: '', raw: ['Error: a', 'Error: b', 'Error: b'] },
    { name: 'options-head3-tail2', head: 'a\nb\nc', tail: 'c\nd', raw: ['a', 'b', 'c', 'd', 'Error: mid'] },
  ];
  for (const c of cases) {
    const result = composeSandwich({ head: c.head, tail: c.tail, raw: c.raw.join('\n') });
    assert.equal(result.truncated, false, c.name);
    const verification = verifyNoRequiredSignalLoss({
      raw: c.raw.join('\n'),
      distilled: result.text,
      signalProof: result.proof,
    });
    assert.equal(verification.ok, true, `${c.name}: ${JSON.stringify(verification)}`);
    assert.equal(verification.missingCount, 0, c.name);
    assert.equal(verification.overcountCount, 0, c.name);
  }
});

test('composeSandwich deterministic n/h/t matrix: compose → verify ok for every valid input', () => {
  for (let n = 1; n <= 6; n += 1) {
    for (let h = 0; h <= n; h += 1) {
      for (let t = 0; t <= n; t += 1) {
        const raw: string[] = [];
        for (let i = 0; i < n; i += 1) {
          raw.push(i % 2 === 0 ? `Error: line ${i}` : `ok ${i}`);
        }
        const head = raw.slice(0, h).join('\n');
        const tail = t === 0 ? '' : raw.slice(Math.max(h, n - t)).join('\n');
        const result = composeSandwich({ head, tail, raw: raw.join('\n') });
        assert.equal(result.truncated, false, `n=${n} h=${h} t=${t}`);
        const verification = verifyNoRequiredSignalLoss({
          raw: raw.join('\n'),
          distilled: result.text,
          signalProof: result.proof,
        });
        assert.equal(verification.ok, true, `n=${n} h=${h} t=${t}: ${JSON.stringify(verification)}`);
        assert.equal(verification.overcountCount, 0, `n=${n} h=${h} t=${t}`);
      }
    }
  }
});

test('TAP # fail N is excluded only when N is zero', () => {
  const zero = extractPreservedSignals(['# fail 0']);
  assert.equal(zero.lines.length, 0);

  const nonzero = extractPreservedSignals(['# fail 1']);
  const required = nonzero.lines.filter((entry) => entry.required);
  assert.equal(required.length, 1);
  assert.equal(required[0].line, '# fail 1');
});

test('dropping ordinary not-ok and # fail>0 lines cannot PASS verification', () => {
  const raw = ['not ok 1 - benign name', '# fail 1', '# tests 2', '# pass 1'].join('\n');
  const distilled = ['# tests 2', '# pass 1'].join('\n');
  const result = verifyNoRequiredSignalLoss({ raw, distilled });
  assert.equal(result.ok, false);
  assert.equal(result.missingCount, 2);
});

test('verifier rejects warning group markers that over-count occurrences', () => {
  const raw = ['warning: low memory', 'warning: low memory'].join('\n');
  const composed = composeSandwich({
    head: '',
    tail: '',
    raw: ['warning: low memory', 'warning: low memory', 'warning: low memory'].join('\n'),
  });
  const result = verifyNoRequiredSignalLoss({
    raw,
    distilled: composed.text,
    signalProof: composed.proof,
  });
  // Proof raw digest (3 occurrences) does not re-bind against raw (2), so no
  // group credit is granted; both raw warnings are missing (no overcount path).
  assert.equal(result.ok, false);
  assert.equal(result.missingCount, 2);
  assert.equal(result.overcountCount, 0);
});

test('verifier rejects mixed exact and grouped warning double counting', () => {
  const raw = ['warning: low memory', 'warning: low memory'].join('\n');
  const composed = composeSandwich({
    head: '',
    tail: '',
    raw: ['warning: low memory', 'warning: low memory'].join('\n'),
  });
  const distilled = ['warning: low memory', 'warning: low memory [nous x2]'].join('\n');
  const result = verifyNoRequiredSignalLoss({
    raw,
    distilled,
    signalProof: composed.proof,
  });
  assert.equal(result.ok, false);
  assert.equal(result.missingCount, 1);
  assert.equal(result.overcountCount, 0);
});

test('compose preserves exact multiplicity of non-warning signals across head and middle', () => {
  const head = 'Error: dup';
  const tail = 'tail';
  const rawLines = [head, 'Error: dup', 'Error: dup', tail];
  const result = composeSandwich({ head, tail, raw: rawLines.join('\n') });
  assert.equal(result.truncated, false);
  assert.equal(countOccurrences(result.text, 'Error: dup'), 3);
  const verification = verifyNoRequiredSignalLoss({
    raw: rawLines.join('\n'),
    distilled: result.text,
    signalProof: result.proof,
  });
  assert.equal(verification.ok, true);
  assert.equal(verification.missingCount, 0);
  assert.equal(verification.overcountCount, 0);
});

test('C1: natural raw `warning: foo [x2]` lines stay verbatim, not grouping credit', () => {
  const raw = ['warning: foo [x2]', 'warning: foo [x2]'].join('\n');
  const distilled = ['warning: foo [x2]'].join('\n');
  const result = verifyNoRequiredSignalLoss({ raw, distilled });
  assert.equal(result.ok, false);
  assert.equal(result.missingCount, 1);
  assert.equal(result.overcountCount, 0);
});

test('C1: full verbatim natural `warning: foo [x2]` verifies green without surplus/shortfall', () => {
  const raw = ['warning: foo [x2]', 'warning: foo [x2]'].join('\n');
  const distilled = raw;
  const result = verifyNoRequiredSignalLoss({ raw, distilled });
  assert.equal(result.ok, true);
  assert.equal(result.missingCount, 0);
  assert.equal(result.overcountCount, 0);
});

test('C1: composer-emitted grouping marker is credited only for its exact canonical warning group', () => {
  const raw = ['warning: foo', 'warning: foo', 'warning: bar'].join('\n');
  const composed = composeSandwich({ head: '', tail: '', raw });
  const result = verifyNoRequiredSignalLoss({
    raw,
    distilled: composed.text,
    signalProof: composed.proof,
  });
  assert.equal(result.ok, true);
  assert.equal(result.missingCount, 0);
  assert.equal(result.overcountCount, 0);
});

test('C1: non-composer plain `warning: foo [x2]` never satisfies two plain raw occurrences', () => {
  const raw = ['warning: foo', 'warning: foo'].join('\n');
  const distilled = ['warning: foo [x2]'].join('\n');
  const result = verifyNoRequiredSignalLoss({ raw, distilled });
  assert.equal(result.ok, false);
  assert.equal(result.missingCount, 2);
  assert.equal(result.overcountCount, 0);
});

test('I1: recognizes canonical AssertionError and assertion-error forms', () => {
  const raw = [
    'AssertionError: expected 1 to equal 2',
    'assertion-error: mismatch',
    'Assertion failed: x',
    'assertion_failure',
  ];
  const result = extractPreservedSignals(raw);
  const required = result.lines.filter((entry) => entry.required);
  assert.equal(required.length, 4);
});

test('I2: recognizes bounded terminal/security and Jest/Mocha failure markers', () => {
  const raw = [
    'SIGKILL received',
    'SIGTERM received',
    'process exited with code 1',
    'exit status 2',
    'exit code nonzero',
    '10 failing',
    '✕ failing test name',
    '1 failing',
  ];
  const result = extractPreservedSignals(raw);
  const required = result.lines.filter((entry) => entry.required);
  assert.equal(required.length, 8);
});

test('I2: `0 failing` and `0 failed` are NOT required signals', () => {
  const raw = ['0 failing', '0 failed', 'no failures'];
  const result = extractPreservedSignals(raw);
  assert.equal(result.lines.length, 0);
});

test('I2: ANSI SGR / BOM-prefixed TAP markers are recognized without changing signal text', () => {
  const raw = [
    '[31mnot ok 1 - ansi failure[0m',
    '﻿Bail out! bom bail',
  ];
  const result = extractPreservedSignals(raw);
  const required = result.lines.filter((entry) => entry.required);
  assert.equal(required.length, 2);
  assert.equal(required[0].line, '[31mnot ok 1 - ansi failure[0m');
  assert.equal(required[1].line, '﻿Bail out! bom bail');
});

test('rev6 C1: false-PASS repro — one distilled marker cannot cover plain + natural-marker raw siblings', () => {
  const raw = ['warning: foo', 'warning: foo', 'warning: foo [nous x2]'].join('\n');
  const distilled = ['warning: foo [nous x2]'].join('\n');
  const result = verifyNoRequiredSignalLoss({ raw, distilled });
  assert.equal(result.ok, false);
  assert.equal(result.missingCount, 2);
  assert.equal(result.overcountCount, 0);
});

test('rev6 C1: natural `[nous x2]` raw line stays a verbatim sibling, not credit', () => {
  const raw = ['warning: foo', 'warning: foo [nous x2]'].join('\n');
  const distilled = ['warning: foo [nous x2]'].join('\n');
  const result = verifyNoRequiredSignalLoss({ raw, distilled });
  assert.equal(result.ok, false);
  assert.equal(result.missingCount, 1);
  assert.equal(result.overcountCount, 0);
});

test('rev6 C1: compose proof carries canonical base with exact count', () => {
  const raw = ['head-1', 'warning: low memory', 'warning: low memory', 'warning: low memory', 'tail-1'].join('\n');
  const composed = composeSandwich({ head: 'head-1', tail: 'tail-1', raw });
  assert.equal(composed.proof.groups.length, 1);
  assert.equal(composed.proof.groups[0].base, 'warning: low memory');
  assert.equal(composed.proof.groups[0].multiplicity, 3);
  assert.match(composed.proof.groups[0].marker, /^warning: low memory \[nous g[0-9a-f]{16}\]$/);
  assert.equal(composed.text.includes(composed.proof.groups[0].marker), true);
});

// --- rev8: marker syntax alone NEVER grants multiplicity; proof re-binds ---

test('rev8 A1: arbitrary forged marker xN fails without proof', () => {
  const raw = ['warning: foo', 'warning: foo', 'warning: foo'].join('\n');
  const distilled = ['warning: foo [nous x3]'].join('\n');
  const result = verifyNoRequiredSignalLoss({ raw, distilled });
  assert.equal(result.ok, false);
  assert.equal(result.missingCount, 3);
  assert.equal(result.overcountCount, 0);
});

test('rev8 A1b: arbitrary forged marker xN fails even with a forged caller map', () => {
  const raw = ['warning: foo', 'warning: foo', 'warning: foo'].join('\n');
  const distilled = ['warning: foo [nous x3]'].join('\n');
  const forged = new Map([['warning: foo', 3]]);
  const result = verifyNoRequiredSignalLoss({ raw, distilled, warningGroupCredits: forged });
  assert.equal(result.ok, false);
  assert.equal(result.missingCount, 3);
  assert.equal(result.overcountCount, 0);
});

test('rev8 A2: understated forged marker x2 for raw x3 fails without proof', () => {
  const raw = ['warning: foo', 'warning: foo', 'warning: foo'].join('\n');
  const result = verifyNoRequiredSignalLoss({ raw, distilled: 'warning: foo [nous x2]' });
  assert.equal(result.ok, false);
  assert.equal(result.missingCount, 3);
});

test('rev8 A3: correct compose proof verifies green', () => {
  const raw = ['warning: foo', 'warning: foo', 'warning: foo'].join('\n');
  const composed = composeSandwich({ head: '', tail: '', raw });
  const result = verifyNoRequiredSignalLoss({
    raw,
    distilled: composed.text,
    signalProof: composed.proof,
  });
  assert.equal(result.ok, true);
  assert.equal(result.missingCount, 0);
  assert.equal(result.overcountCount, 0);
});

test('rev8 A4: missing proof downgrades a correct marker to exact-1 and fails', () => {
  const raw = ['warning: foo', 'warning: foo', 'warning: foo'].join('\n');
  const composed = composeSandwich({ head: '', tail: '', raw });
  const result = verifyNoRequiredSignalLoss({ raw, distilled: composed.text });
  assert.equal(result.ok, false);
  assert.equal(result.missingCount, 3);
});

test('rev8 A5: proof reused across different raw cannot pass (raw digest re-bind)', () => {
  const rawA = ['warning: foo', 'warning: foo', 'warning: foo'].join('\n');
  const composedA = composeSandwich({ head: '', tail: '', raw: rawA });

  const rawB = ['warning: bar', 'warning: bar', 'warning: bar'].join('\n');
  const result = verifyNoRequiredSignalLoss({
    raw: rawB,
    distilled: composedA.text,
    signalProof: composedA.proof,
  });
  assert.equal(result.ok, false);
  assert.ok(result.missingCount >= 3);
});

test('rev8 A6: proof reused across different distilled cannot pass (distilled digest re-bind)', () => {
  const raw = ['warning: foo', 'warning: foo', 'warning: foo'].join('\n');
  const composed = composeSandwich({ head: '', tail: '', raw });
  const tamperedDistilled = `${composed.text}\nnoise line`;
  const result = verifyNoRequiredSignalLoss({
    raw,
    distilled: tamperedDistilled,
    signalProof: composed.proof,
  });
  // Distilled digest mismatch denies all group credit → 3 missing, 0 overcount.
  assert.equal(result.ok, false);
  assert.equal(result.missingCount, 3);
  assert.equal(result.overcountCount, 0);
});

test('rev8 A7: proof multiplicity mutation fails (marker/binding recompute)', () => {
  const raw = ['warning: foo', 'warning: foo', 'warning: foo'].join('\n');
  const composed = composeSandwich({ head: '', tail: '', raw });
  const tampered = {
    version: composed.proof.version,
    rawDigest: composed.proof.rawDigest,
    distilledDigest: composed.proof.distilledDigest,
    groups: [{
      version: composed.proof.groups[0].version,
      base: composed.proof.groups[0].base,
      multiplicity: 9,
      marker: composed.proof.groups[0].marker,
      binding: composed.proof.groups[0].binding,
    }],
  };
  const result = verifyNoRequiredSignalLoss({
    raw,
    distilled: composed.text,
    signalProof: tampered,
  });
  assert.equal(result.ok, false);
  assert.equal(result.missingCount, 3);
});

test('rev8 A8: proof marker mutation fails (marker claim vs recomputed marker)', () => {
  const raw = ['warning: foo', 'warning: foo', 'warning: foo'].join('\n');
  const composed = composeSandwich({ head: '', tail: '', raw });
  const group = composed.proof.groups[0];
  const tampered = {
    ...composed.proof,
    groups: [{ ...group, marker: deriveGroupMarker('warning: bar', 99) }],
  };
  const result = verifyNoRequiredSignalLoss({
    raw,
    distilled: composed.text,
    signalProof: tampered,
  });
  assert.equal(result.ok, false);
  assert.equal(result.missingCount, 3);
});

test('rev8 A9: proof binding mutation fails (recomputed binding mismatch)', () => {
  const raw = ['warning: foo', 'warning: foo', 'warning: foo'].join('\n');
  const composed = composeSandwich({ head: '', tail: '', raw });
  const group = composed.proof.groups[0];
  const tampered = {
    ...composed.proof,
    groups: [{ ...group, binding: '0'.repeat(64) }],
  };
  const result = verifyNoRequiredSignalLoss({
    raw,
    distilled: composed.text,
    signalProof: tampered,
  });
  assert.equal(result.ok, false);
  assert.equal(result.missingCount, 3);
});

test('rev8 A10: proof groups are deep-frozen and reject mutation', () => {
  const raw = ['warning: foo', 'warning: foo', 'warning: foo'].join('\n');
  const composed = composeSandwich({ head: '', tail: '', raw });
  assert.equal(Object.isFrozen(composed.proof), true);
  assert.equal(Object.isFrozen(composed.proof.groups), true);
  assert.equal(Object.isFrozen(composed.proof.groups[0]), true);
  assert.throws(() => {
    (composed.proof as { rawDigest: string }).rawDigest = '0'.repeat(64);
  }, TypeError);
  assert.throws(() => {
    (composed.proof.groups as unknown as Array<{ base: string }>)[0].base = 'warning: bar';
  }, TypeError);
});

test('rev8 A11: verifier is mutation-blind even when strict mode is bypassed', () => {
  const raw = ['warning: foo', 'warning: foo', 'warning: foo'].join('\n');
  const composed = composeSandwich({ head: '', tail: '', raw });
  const forged = {
    version: 1,
    rawDigest: '0'.repeat(64),
    distilledDigest: '0'.repeat(64),
    groups: [{
      version: 1,
      base: 'warning: foo',
      multiplicity: 3,
      marker: deriveGroupMarker('warning: foo', 3),
      binding: '0'.repeat(64),
    }],
  } as unknown as Parameters<typeof verifyNoRequiredSignalLoss>[0]['signalProof'];
  const result = verifyNoRequiredSignalLoss({
    raw,
    distilled: composed.text,
    signalProof: forged,
  });
  assert.equal(result.ok, false);
  assert.equal(result.missingCount, 3);
});

test('rev8 A12: proof with version mismatch is rejected', () => {
  const raw = ['warning: foo', 'warning: foo', 'warning: foo'].join('\n');
  const composed = composeSandwich({ head: '', tail: '', raw });
  const wrongVersion = { ...composed.proof, version: 99 as never };
  const result = verifyNoRequiredSignalLoss({
    raw,
    distilled: composed.text,
    signalProof: wrongVersion,
  });
  assert.equal(result.ok, false);
  assert.equal(result.missingCount, 3);
});

test('rev8 A13: natural suffix collision still resolves verbatim', () => {
  // raw contains a natural `warning: foo [nous x2]` line; without proof, the
  // distilled literal matches exactly once and the plain sibling is missing.
  const raw = ['warning: foo', 'warning: foo [nous x2]'].join('\n');
  const distilled = ['warning: foo [nous x2]'].join('\n');
  const result = verifyNoRequiredSignalLoss({ raw, distilled });
  assert.equal(result.ok, false);
  assert.equal(result.missingCount, 1);
});

test('rev8 A14: exact duplicate marker lines are exact-1 each and over/under-count honestly', () => {
  const raw = ['warning: foo', 'warning: foo'].join('\n');
  const distilled = ['warning: foo [nous x2]', 'warning: foo [nous x2]'].join('\n');
  const result = verifyNoRequiredSignalLoss({ raw, distilled });
  // Both marker lines are exact-literal candidates for different lines than
  // any raw line; nothing is credited → both raw occurrences missing.
  assert.equal(result.ok, false);
  assert.equal(result.missingCount, 2);
  assert.equal(result.overcountCount, 0);
});

test('rev8: proof validates exact marker multiplicity — duplicated marker line rejects proof credit', () => {
  const raw = ['warning: foo', 'warning: foo'].join('\n');
  const composed = composeSandwich({ head: '', tail: '', raw });
  const duplicated = `${composed.text}\nnoise line`;
  const result = verifyNoRequiredSignalLoss({
    raw,
    distilled: duplicated,
    signalProof: composed.proof,
  });
  // Distilled digest mismatch denies all credit → 2 missing.
  assert.equal(result.ok, false);
  assert.equal(result.missingCount, 2);
  assert.equal(result.overcountCount, 0);
});

test('rev8: proof object surfaces versioned raw and distilled digests', () => {
  const raw = ['warning: foo', 'warning: foo', 'warning: foo'].join('\n');
  const composed = composeSandwich({ head: '', tail: '', raw });
  assert.equal(composed.proof.version, SIGNAL_PROOF_VERSION);
  assert.match(composed.proof.rawDigest, /^[0-9a-f]{64}$/);
  assert.match(composed.proof.distilledDigest, /^[0-9a-f]{64}$/);
  assert.equal(composed.proof.groups.length, 1);
  assert.equal(composed.proof.groups[0].base, 'warning: foo');
  assert.equal(composed.proof.groups[0].multiplicity, 3);
  assert.match(composed.proof.groups[0].marker, /^warning: foo \[nous g[0-9a-f]{16}\]$/);
  assert.match(composed.proof.groups[0].binding, /^[0-9a-f]{64}$/);
});

test('rev8: forged map cannot salvage an under-counted or missing marker', () => {
  const raw = ['warning: foo', 'warning: foo', 'warning: foo'].join('\n');
  const forged = new Map([['warning: foo', 3]]);
  const under = verifyNoRequiredSignalLoss({
    raw,
    distilled: 'warning: foo [nous x2]',
    warningGroupCredits: forged,
  });
  assert.equal(under.ok, false);
  assert.equal(under.missingCount, 3);

  const mapOnly = verifyNoRequiredSignalLoss({
    raw,
    distilled: 'noise',
    warningGroupCredits: forged,
  });
  assert.equal(mapOnly.ok, false);
  assert.equal(mapOnly.missingCount, 3);
});

test('rev8: non-warning base never earns grouping credit even with proof-like input', () => {
  const raw = ['Error: e', 'Error: e'].join('\n');
  const distilled = ['Error: e [nous x2]'].join('\n');
  const result = verifyNoRequiredSignalLoss({ raw, distilled });
  assert.equal(result.ok, false);
  assert.equal(result.missingCount, 2);
});

// --- rev9: collision-aware reserved markers ---

test('rev9 B1: natural x2 marker collision composes + verifies green round-trip', () => {
  const raw = ['warning: foo', 'warning: foo', 'warning: foo [nous x2]'].join('\n');
  const composed = composeSandwich({ head: '', tail: '', raw });
  // The plain duplicates group into a reserved marker; the natural marker line
  // stays a distinct verbatim signal (its own raw key with count 1).
  assert.equal(composed.text.includes(composed.proof.groups[0].marker), true);
  assert.equal(composed.text.includes('warning: foo [nous x2]'), true);
  const result = verifyNoRequiredSignalLoss({
    raw,
    distilled: composed.text,
    signalProof: composed.proof,
  });
  assert.equal(result.ok, true);
  assert.equal(result.missingCount, 0);
  assert.equal(result.overcountCount, 0);
});

test('rev9 B2: natural x3 marker collision composes + verifies green round-trip', () => {
  const raw = [
    'warning: bar',
    'warning: bar',
    'warning: bar',
    'warning: bar [nous x3]',
  ].join('\n');
  const composed = composeSandwich({ head: '', tail: '', raw });
  assert.equal(composed.text.includes(composed.proof.groups[0].marker), true);
  assert.equal(composed.text.includes('warning: bar [nous x3]'), true);
  const result = verifyNoRequiredSignalLoss({
    raw,
    distilled: composed.text,
    signalProof: composed.proof,
  });
  assert.equal(result.ok, true);
  assert.equal(result.missingCount, 0);
  assert.equal(result.overcountCount, 0);
});

test('rev9 B3: duplicate reserved marker lines reject proof credit', () => {
  const raw = ['warning: foo', 'warning: foo'].join('\n');
  const composed = composeSandwich({ head: '', tail: '', raw });
  const duplicated = `${composed.text}\n${deriveGroupMarker('warning: foo', 2)}`;
  const result = verifyNoRequiredSignalLoss({
    raw,
    distilled: duplicated,
    signalProof: composed.proof,
  });
  // The appended marker changes the distilled digest → proof denied → both
  // raw warnings missing; the extra marker is an unmatched literal (no credit).
  assert.equal(result.ok, false);
  assert.equal(result.missingCount, 2);
  assert.equal(result.overcountCount, 0);
});

test('rev9 B4: reserved marker without proof still counts only exact-1 (never multiplicity)', () => {
  const raw = ['warning: foo', 'warning: foo'].join('\n');
  const distilled = deriveGroupMarker('warning: foo', 2);
  const result = verifyNoRequiredSignalLoss({ raw, distilled });
  assert.equal(result.ok, false);
  assert.equal(result.missingCount, 2);
  assert.equal(result.overcountCount, 0);
});

test('rev9 B5: arbitrary caller-supplied reserved-looking marker fails without proof re-bind', () => {
  const raw = ['warning: foo', 'warning: foo'].join('\n');
  const forged = {
    version: 1,
    rawDigest: '0'.repeat(64),
    distilledDigest: '0'.repeat(64),
    groups: [{
      version: 1,
      base: 'warning: foo',
      multiplicity: 2,
      marker: deriveGroupMarker('warning: foo', 2),
      binding: '0'.repeat(64),
    }],
  } as unknown as Parameters<typeof verifyNoRequiredSignalLoss>[0]['signalProof'];
  const result = verifyNoRequiredSignalLoss({
    raw,
    distilled: deriveGroupMarker('warning: foo', 2),
    signalProof: forged,
  });
  assert.equal(result.ok, false);
  assert.equal(result.missingCount, 2);
});

test('rev9 B6: under/over reserved marker count still fails both directions', () => {
  const raw = ['warning: foo', 'warning: foo', 'warning: foo'].join('\n');
  const under = verifyNoRequiredSignalLoss({
    raw,
    distilled: deriveGroupMarker('warning: foo', 2),
    signalProof: composeSandwich({ head: '', tail: '', raw: ['warning: foo', 'warning: foo'].join('\n') }).proof,
  });
  assert.equal(under.ok, false);
  assert.ok(under.missingCount >= 1);

  const over = verifyNoRequiredSignalLoss({
    raw,
    distilled: deriveGroupMarker('warning: foo', 4),
    signalProof: composeSandwich({
      head: '',
      tail: '',
      raw: ['warning: foo', 'warning: foo', 'warning: foo', 'warning: foo'].join('\n'),
    }).proof,
  });
  assert.equal(over.ok, false);
});

// --- rev10: natural reserved-looking marker collision (coordinator repro) ---

test('rev10 RED n=2: natural line equal to emitted group token composes + verifies green', () => {
  const raw = ['warning: foo', 'warning: foo', deriveGroupMarker('warning: foo', 2)].join('\n');
  const composed = composeSandwich({ head: '', tail: '', raw });
  // Distinctness: emitted group token must differ from the natural line.
  assert.notEqual(composed.proof.groups[0].marker, deriveGroupMarker('warning: foo', 2));
  const result = verifyNoRequiredSignalLoss({
    raw,
    distilled: composed.text,
    signalProof: composed.proof,
  });
  assert.equal(result.ok, true);
  assert.equal(result.missingCount, 0);
  assert.equal(result.overcountCount, 0);
});

test('rev10 RED n=3: natural line equal to emitted group token composes + verifies green', () => {
  const raw = ['warning: bar', 'warning: bar', 'warning: bar', deriveGroupMarker('warning: bar', 3)].join('\n');
  const composed = composeSandwich({ head: '', tail: '', raw });
  assert.notEqual(composed.proof.groups[0].marker, deriveGroupMarker('warning: bar', 3));
  const result = verifyNoRequiredSignalLoss({
    raw,
    distilled: composed.text,
    signalProof: composed.proof,
  });
  assert.equal(result.ok, true);
  assert.equal(result.missingCount, 0);
  assert.equal(result.overcountCount, 0);
});

test('rev10 RED n=4: natural line equal to emitted group token composes + verifies green', () => {
  const raw = [
    'warning: baz',
    'warning: baz',
    'warning: baz',
    'warning: baz',
    deriveGroupMarker('warning: baz', 4),
  ].join('\n');
  const composed = composeSandwich({ head: '', tail: '', raw });
  assert.notEqual(composed.proof.groups[0].marker, deriveGroupMarker('warning: baz', 4));
  const result = verifyNoRequiredSignalLoss({
    raw,
    distilled: composed.text,
    signalProof: composed.proof,
  });
  assert.equal(result.ok, true);
  assert.equal(result.missingCount, 0);
  assert.equal(result.overcountCount, 0);
});

test('rev10 RED: natural reserved-looking line stays literal with no multiplicity credit', () => {
  const raw = ['warning: foo', 'warning: foo', deriveGroupMarker('warning: foo', 2)].join('\n');
  const composed = composeSandwich({ head: '', tail: '', raw });
  // Natural line must remain in the sandwich verbatim (its own key, count 1).
  assert.equal(composed.text.includes(deriveGroupMarker('warning: foo', 2)), true);
  const noProof = verifyNoRequiredSignalLoss({
    raw,
    distilled: composed.text,
  });
  // Without proof the reserved-looking line can never cover the plain pair.
  assert.equal(noProof.ok, false);
});
