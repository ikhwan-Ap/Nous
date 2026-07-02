import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanLlmAnswer } from '../core/orchestrator-answer-utils.js';

test('cleanLlmAnswer strips the [LLM: ...] tag', () => {
  assert.equal(cleanLlmAnswer('[LLM: mimo via cloud (general)]\nJawaban nyata.'), 'Jawaban nyata.');
});

test('cleanLlmAnswer strips bare metadata prefixes', () => {
  const raw = [
    'Project    : my-monorepo | Scope: PROJECT',
    'Domain: stock',
    'Intent: answer',
    'Base confidence: 60',
    'Prior work hits: none',
    'Jawaban sebenarnya di sini.',
  ].join('\n');
  assert.equal(cleanLlmAnswer(raw), 'Jawaban sebenarnya di sini.');
});

test('cleanLlmAnswer strips bullet metadata prefixes', () => {
  const raw = '- Project: x\n- Domain: stock\nIsi jawaban.';
  assert.equal(cleanLlmAnswer(raw), 'Isi jawaban.');
});

test('cleanLlmAnswer strips echo preambles', () => {
  const raw = 'The user is asking about stock.\nContext provided: ...\nIni jawaban.';
  assert.equal(cleanLlmAnswer(raw), 'Ini jawaban.');
});

test('cleanLlmAnswer does NOT strip valid content that merely mentions a keyword mid-sentence', () => {
  const raw = 'Domain stock punya divergence antara StockBalance dan Product.stock.';
  assert.equal(cleanLlmAnswer(raw), 'Domain stock punya divergence antara StockBalance dan Product.stock.');
});

test('cleanLlmAnswer keeps body after stripping leading metadata block', () => {
  const raw = 'Scope: PROJECT\n\nRBAC cashier punya scope tenant + branch.\nNext: audit read-only.';
  assert.match(cleanLlmAnswer(raw), /^RBAC cashier/);
});
