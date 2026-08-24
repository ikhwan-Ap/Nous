import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

const srcDir = join(process.cwd(), 'src');
const shared = (...parts: string[]) => join(srcDir, 'components', 'shared', ...parts);

function readShared(name: string) {
  return readFileSync(shared(name), 'utf8');
}

test('page-local visual foundation vendors Material Symbols with Apache-2.0 attribution', () => {
  const path = shared('MaterialSymbol.tsx');
  assert.ok(existsSync(path), 'MaterialSymbol must be vendored locally');
  const source = readShared('MaterialSymbol.tsx');
  assert.match(source, /Apache(?: License)?[- ]?2\.0|Apache-2\.0/i);
  assert.match(source, /no CDN|runtime fetch/i);
  assert.match(source, /viewBox/);
  assert.match(source, /path/i);
  assert.doesNotMatch(source, /\bfetch\s*\(|XMLHttpRequest|import\s*\(\s*['\"]https?:/i, 'vendored icon implementation must not fetch a remote host');
});

test('solid semantic badge uses Bootstrap-style contrast pairings', () => {
  const path = shared('SolidBadge.tsx');
  assert.ok(existsSync(path), 'SolidBadge must be available to the five redesigned pages');
  const source = readShared('SolidBadge.tsx');
  assert.match(source, /bg-emerald-600.*text-white|bg-green-600.*text-white/);
  assert.match(source, /bg-red-600.*text-white|bg-destructive.*text-white/);
  assert.match(source, /bg-amber-400.*text-slate-950|bg-yellow-400.*text-slate-950/);
  assert.match(source, /bg-cyan-400.*text-slate-950|bg-sky-400.*text-slate-950/);
  assert.doesNotMatch(source, /\/10/, 'solid badges must not use pastel opacity backgrounds');
});
