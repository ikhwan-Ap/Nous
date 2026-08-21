import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const injectSource = readFileSync(fileURLToPath(new URL('../inject.ts', import.meta.url)), 'utf8');

test('selection injection captures evidence metadata without agent instructions or raw content', () => {
  for (const token of [
    'sendToAgent',
    'Instruction for agent',
    'textarea',
    'What should the agent do with this element?',
    'Ctrl+Enter',
    'Send to Agent',
    'textContent: textContent',
    'outerHtml: outerHtml',
    'instruction: instruction',
  ]) {
    assert.ok(!injectSource.includes(token), `injection must not contain ${token}`);
  }

  for (const token of ['__nousSetNonce', 'selector:', 'boundingRect:', 'pageUrl:', 'pageTitle:', 'viewport:']) {
    assert.ok(injectSource.includes(token), `injection must retain ${token}`);
  }
});

test('selection injection callback does not send raw browser content fields', () => {
  const callbackStart = injectSource.indexOf('window[callbackName]');
  assert.notEqual(callbackStart, -1);
  const callbackPayload = injectSource.slice(callbackStart, callbackStart + 900);
  for (const token of ['textContent', 'outerHtml', 'instruction']) {
    assert.ok(!callbackPayload.includes(token), `callback must not send ${token}`);
  }
});
