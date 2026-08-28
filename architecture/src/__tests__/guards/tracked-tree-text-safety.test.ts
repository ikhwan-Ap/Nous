import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();

function trackedFiles(): string[] {
  return execFileSync('git', ['ls-files', '-z'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  }).split('\0').filter(Boolean);
}

const TRACKED = trackedFiles();
const TRACKED_BYTES: ReadonlyArray<readonly [string, Buffer]> = TRACKED.flatMap((rel) => {
  const abs = join(ROOT, rel);
  return existsSync(abs) ? [[rel, readFileSync(abs)] as const] : [];
});

test('the text-safety scan walks a populated tracked tree', () => {
  assert.ok(TRACKED.length > 500, `expected populated tracked scan, got ${TRACKED.length}`);
  assert.ok(TRACKED_BYTES.length > 500, `expected readable tracked bytes, got ${TRACKED_BYTES.length}`);
});

test('tracked text carries neither raw NUL bytes nor invalid UTF-8', () => {
  const nul = TRACKED_BYTES.filter(([, bytes]) => bytes.includes(0)).map(([rel]) => rel).sort();
  assert.deepEqual(nul, [], 'express control values as source escapes, never raw NUL bytes');

  const decoder = new TextDecoder('utf-8', { fatal: true });
  const invalid: string[] = [];
  for (const [rel, bytes] of TRACKED_BYTES) {
    try {
      decoder.decode(bytes);
    } catch {
      invalid.push(rel);
    }
  }
  assert.deepEqual(invalid.sort(), [], 'tracked files must remain valid UTF-8 text');
});

test('the cache-store hostile NUL input remains present as a source escape', () => {
  const rel = 'architecture/src/lib/context/__tests__/compiled-context-cache-store.test.ts';
  const source = readFileSync(join(ROOT, rel), 'utf8');
  assert.match(source, /\\u0000/);
});
