import test from 'node:test';
import assert from 'node:assert/strict';
import { classify } from '../conversation/intent.js';

test('classifies next action', () => {
  assert.equal(classify('apa yang harus dilakukan sekarang'), 'next');
});

test('classifies readiness', () => {
  assert.equal(classify('cek skor readiness hermes'), 'readiness');
});

test('classifies stock context when source terms exist', () => {
  assert.equal(classify('ambil konteks audit stock'), 'stock_context');
});

test('classifies stock generally', () => {
  assert.equal(classify('masalah stok'), 'stock');
});

test('classifies decisions', () => {
  assert.equal(classify('cek decision queue'), 'decisions');
});

test('classifies risk', () => {
  assert.equal(classify('apa risiko utama'), 'risk');
});

test('falls back to null for unrelated text so caller can route to hermesV2', () => {
  assert.equal(classify('kalimat random tidak jelas'), null);
});

test('returns null for short greetings so they do not force an intent', () => {
  for (const greeting of ['hi', 'helo', 'halo', 'p', 'yo', 'oke', 'pagi', 'sip']) {
    assert.equal(classify(greeting), null, `"${greeting}" must not be forced into an intent`);
  }
});

test('explicit help keyword still resolves to help', () => {
  assert.equal(classify('help'), 'help');
  assert.equal(classify('bantuan'), 'help');
  assert.equal(classify('menu'), 'help');
});
