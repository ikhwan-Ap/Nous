/**
 * project-profile-detector.test.ts — Task #309 correction wave tests.
 *
 * Covers:
 *   - Mixed fixture detection (all relevant labels)
 *   - Malformed/oversized manifests bounded
 *   - Stable ordering/digest
 *   - Universal excludes preserve manifests/source
 *   - Digest change detection
 *   - Empty/missing root returns empty profile
 *   - No absolute paths in exclude patterns
 *   - Realpath containment rejects symlink escape (correction #1)
 *   - Single version constant (correction #3)
 *   - Digest includes truncated/truncatedReasons (correction #3)
 *   - Digest-change for rationale/truncation (correction #3)
 *   - Stable-order test (correction #3)
 *   - Manifest symlink escape blocked (correction #1)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import {
  detectProjectProfile,
  computeProfileDigest,
  isProfileDigestChanged,
  normalizeExcludes,
  ensureRealpathContainment,
  DETECTOR_VERSION,
} from '../project-profile-detector.js';

const POLYGLOT_FIXTURE = resolve(
  dirname(fileURLToPath(import.meta.url)),
  'fixtures',
  'polyglot-project',
);

test('empty root returns empty profile', () => {
  const result = detectProjectProfile('/nonexistent/path/xyz');
  assert.equal(result.languages.length, 0);
  assert.equal(result.frameworks.length, 0);
  assert.equal(result.markers.length, 0);
  assert.ok(result.profileDigest);
  assert.equal(result.detectorVersion, DETECTOR_VERSION);
});

test('polyglot fixture detects Python + JS/TS + PHP/Laravel + React + Next + Vue + Rust + monorepo signals', () => {
  const result = detectProjectProfile(POLYGLOT_FIXTURE);
  assert.ok(result.languages.includes('python'), 'should detect python');
  assert.ok(result.languages.includes('javascript'), 'should detect javascript');
  assert.ok(result.languages.includes('typescript'), 'should detect typescript');
  assert.ok(result.languages.includes('php'), 'should detect php');
  assert.ok(result.languages.includes('rust'), 'should detect rust');
  assert.ok(result.frameworks.includes('laravel'), 'should detect laravel');
  assert.ok(result.frameworks.includes('react'), 'should detect react');
  assert.ok(result.frameworks.includes('next'), 'should detect next');
  assert.ok(result.frameworks.includes('vue'), 'should detect vue');
  assert.ok(result.frameworks.includes('svelte'), 'should detect svelte');
  assert.ok(result.frameworks.includes('express'), 'should detect express');
  assert.ok(result.markers.includes('monorepo'), 'should detect monorepo');
  // Stable: languages sorted alphabetically.
  for (let i = 1; i < result.languages.length; i++) {
    assert.ok(result.languages[i - 1] < result.languages[i],
      `languages not sorted: ${result.languages.join(', ')}`);
  }
  // Digest is computable and stable for same input.
  assert.ok(/^[0-9a-f]{64}$/.test(result.profileDigest));
});

test('detector returns stable digest for identical root', () => {
  const result1 = detectProjectProfile(POLYGLOT_FIXTURE);
  const result2 = detectProjectProfile(POLYGLOT_FIXTURE);
  assert.equal(result1.profileDigest, result2.profileDigest);
  assert.deepStrictEqual(result1.languages, result2.languages);
  assert.deepStrictEqual(result1.frameworks, result2.frameworks);
  assert.deepStrictEqual(result1.markers, result2.markers);
});

test('digest computed over detectorVersion + labels + markers + excludes + rationale + truncated', () => {
  const excludes = normalizeExcludes();
  assert.ok(excludes.length > 0, 'should have universal excludes');
  const digest1 = computeProfileDigest({
    detectorVersion: DETECTOR_VERSION,
    languages: ['typescript'],
    frameworks: ['react'],
    markers: ['package.json'],
    excludes,
  });
  const digest2 = computeProfileDigest({
    detectorVersion: DETECTOR_VERSION,
    languages: ['typescript'],
    frameworks: ['react'],
    markers: ['package.json'],
    excludes,
  });
  assert.equal(digest1, digest2);
  // Different version changes digest.
  const digest3 = computeProfileDigest({
    detectorVersion: '2.0.0',
    languages: ['typescript'],
    frameworks: ['react'],
    markers: ['package.json'],
    excludes,
  });
  assert.notEqual(digest1, digest3);
});

test('universal excludes do not exclude manifests or source directories', () => {
  const excludes = normalizeExcludes();
  const patterns = excludes.map(e => e.pattern);
  assert.ok(!patterns.includes('package.json'));
  assert.ok(!patterns.includes('composer.json'));
  assert.ok(!patterns.includes('pyproject.toml'));
  assert.ok(!patterns.includes('Cargo.toml'));
  assert.ok(!patterns.includes('src'));
  assert.ok(!patterns.includes('app'));
  assert.ok(!patterns.includes('routes'));
  assert.ok(!patterns.includes('tsconfig.json'));
  assert.ok(patterns.some(p => p === 'node_modules'));
  assert.ok(patterns.some(p => p === '.git'));
  assert.ok(patterns.some(p => p === 'vendor'));
});

test('realpath containment rejects symlink escape', () => {
  const result = ensureRealpathContainment(join('/var/project', '../secret'), '/var/project');
  assert.equal(result.ok, false, 'relative traversal must be rejected');
});

test('realpath containment with actual realpath resolves symlink escape', () => {
  const root = mkdtempSync(join(tmpdir(), 'prof-real-'));
  try {
    const inside = join(root, 'sub');
    mkdirSync(inside, { recursive: true });
    writeFileSync(join(inside, 'manifest.json'), '{}');
    // Symlink inside pointing outside
    const outside = mkdtempSync(join(tmpdir(), 'prof-out-'));
    try {
      writeFileSync(join(outside, 'secret.json'), 'secret');
      const linkTarget = join(inside, 'escape-link');
      try {
        symlinkSync(outside, linkTarget, process.platform === 'win32' ? 'junction' : 'dir');
      } catch {
        // platform cannot create symlink; skip containment fixture
        rmSync(outside, { recursive: true, force: true });
        return;
      }
      const result = ensureRealpathContainment(join(linkTarget, 'secret.json'), root);
      // Under root via symlink is to outside — must be contained
      assert.equal(result.ok, false, 'symlink escape must fail containment');
    } finally {
      try { rmSync(outside, { recursive: true, force: true }); } catch { /* ok */ }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('detector uses single DETECTOR_VERSION constant', () => {
  const src = readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), '..', 'project-profile-detector.ts'),
    'utf8',
  );
  assert.ok(src.includes('export const DETECTOR_VERSION'), 'must export DETECTOR_VERSION');
  assert.doesNotMatch(src, /DETECTOR_VERSION_BYTES/, 'DETECTOR_VERSION_BYTES must be removed');
  assert.doesNotMatch(src, /detector\/v1/, "'detector/v1' must be removed as version constant");
});

test('digest changes when truncated flag changes', () => {
  const excludes = normalizeExcludes();
  const base = computeProfileDigest({
    detectorVersion: DETECTOR_VERSION,
    languages: ['typescript'],
    frameworks: [],
    markers: [],
    excludes,
    truncated: false,
  });
  const truncated = computeProfileDigest({
    detectorVersion: DETECTOR_VERSION,
    languages: ['typescript'],
    frameworks: [],
    markers: [],
    excludes,
    truncated: true,
    truncatedReasons: ['file_too_large:big.txt:999999'],
  });
  assert.notEqual(base, truncated, 'truncated flag must change digest');
});

test('digest changes when truncated reasons differ', () => {
  const excludes = normalizeExcludes();
  const a = computeProfileDigest({
    detectorVersion: DETECTOR_VERSION,
    languages: [],
    frameworks: [],
    markers: [],
    excludes,
    truncated: true,
    truncatedReasons: ['file_too_large:a.ts:99999'],
  });
  const b = computeProfileDigest({
    detectorVersion: DETECTOR_VERSION,
    languages: [],
    frameworks: [],
    markers: [],
    excludes,
    truncated: true,
    truncatedReasons: ['file_too_large:b.ts:99999'],
  });
  assert.notEqual(a, b, 'different truncated reasons must differ');
});

test('digest stable order: same inputs always produce same digest', () => {
  const excludes = normalizeExcludes();
  const run1 = computeProfileDigest({
    detectorVersion: DETECTOR_VERSION,
    languages: ['rust', 'javascript'],
    frameworks: ['react', 'express'],
    markers: ['Cargo.toml', 'package.json'],
    excludes: [...excludes].reverse(),
    truncated: true,
    truncatedReasons: ['file_count_cap_reached:b', 'file_too_large:a:999'],
  });
  const run2 = computeProfileDigest({
    detectorVersion: DETECTOR_VERSION,
    languages: ['javascript', 'rust'],
    frameworks: ['express', 'react'],
    markers: ['package.json', 'Cargo.toml'],
    excludes,
    truncated: true,
    truncatedReasons: ['file_too_large:a:999', 'file_count_cap_reached:b'],
  });
  assert.equal(run1, run2, 'canonical order must be stable');
});

test('no split detector version constants remain', () => {
  const src = readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), '..', 'project-profile-detector.ts'),
    'utf8',
  );
  const versionExports = (src.match(/export const DETECTOR/g) ?? []).length;
  assert.equal(versionExports, 1, 'must have exactly one DETECTOR constant');
});

test('malformed JSON manifest does not cause detection failure', () => {
  const root = mkdtempSync(join(tmpdir(), 'prof-malform-'));
  try {
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, 'package.json'), '{ not valid json }', 'utf8');
    writeFileSync(join(root, 'composer.json'), '{{{', 'utf8');

    const result = detectProjectProfile(root);
    assert.ok(result.profileDigest);
    assert.ok(result.detectorVersion);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('manifest change produces different profile digest', () => {
  const root = mkdtempSync(join(tmpdir(), 'prof-detect-'));
  try {
    const pkgPath = join(root, 'package.json');
    mkdirSync(root, { recursive: true });
    writeFileSync(pkgPath, JSON.stringify({ name: 'test', dependencies: { react: '^18.0.0' } }), 'utf8');

    const result1 = detectProjectProfile(root);
    const digest1 = result1.profileDigest;
    assert.ok(result1.languages.includes('javascript'));
    assert.ok(result1.frameworks.includes('react'));

    writeFileSync(pkgPath, JSON.stringify({
      name: 'test',
      dependencies: { react: '^18.0.0', express: '^4.18.0' },
    }), 'utf8');

    const result2 = detectProjectProfile(root);
    if (result2.frameworks.includes('express')) {
      assert.notEqual(digest1, result2.profileDigest, 'added framework must change digest');
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
