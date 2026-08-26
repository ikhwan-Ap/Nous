import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isExcludedSuccessLine,
  isRequiredSignalLine,
} from '../signal-lines.js';

test('required-signal classifier preserves TAP failures with indentation, ANSI, and BOM', () => {
  for (const line of [
    '  not ok 1 - indented failure',
    '\tnot ok 2 - tabbed failure',
    '    Bail out! indented abort',
    '\tBail out! tabbed abort',
    '[31mnot ok 3 - ANSI failure[0m',
    '﻿Bail out! BOM abort',
  ]) {
    assert.equal(isRequiredSignalLine(line), true, line);
  }
});

test('required-signal classifier distinguishes failing and successful test summaries', () => {
  for (const line of ['# fail 0', '0 failing', '0 failed', 'no failures']) {
    assert.equal(isExcludedSuccessLine(line), true, line);
    assert.equal(isRequiredSignalLine(line), false, line);
  }
  for (const line of ['# fail 1', '1 failing', 'Error: failed assertion']) {
    assert.equal(isRequiredSignalLine(line), true, line);
  }
});

test('required-signal classifier preserves assertion, resource, and Indonesian failures', () => {
  for (const line of [
    'AssertionError: expected 1 to equal 2',
    'assertion-error: mismatch',
    'SIGKILL received',
    'process exited with code 1',
    'gagal: tabel users tidak ditemukan',
    'kesalahan: perintah dibatalkan',
    'peringatan: memori hampir penuh',
  ]) {
    assert.equal(isRequiredSignalLine(line), true, line);
  }
});
