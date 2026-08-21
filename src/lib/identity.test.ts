import test from 'node:test';
import assert from 'node:assert/strict';
import { canOpenEventStream } from '@/hooks/useEventStream';

test('event stream opens only after workspace bootstrap and same-origin transport are ready', () => {
  assert.equal(canOpenEventStream('', 'https://app.example.test', 'idle'), false);
  assert.equal(canOpenEventStream('', 'https://app.example.test', 'loading'), false);
  assert.equal(canOpenEventStream('', 'https://app.example.test', 'error'), false);
  assert.equal(canOpenEventStream('', 'https://app.example.test', 'ready'), true);
  assert.equal(canOpenEventStream('https://api.example.test', 'https://app.example.test', 'ready'), false);
});

test('event stream is available only through the same-origin host transport', () => {
  assert.equal(canOpenEventStream('', 'https://app.example.test'), true);
  assert.equal(canOpenEventStream('/api', 'https://app.example.test'), true);
  assert.equal(canOpenEventStream('https://api.example.test', 'https://app.example.test'), false);
});
