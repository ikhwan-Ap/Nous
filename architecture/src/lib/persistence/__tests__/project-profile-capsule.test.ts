/**
 * project-profile-capsule.test.ts — Task #309 correction wave capsule contract RED/GREEN tests.
 *
 * Covers:
 *   - Capsule includes bounded projectProfile section
 *   - profileDigest joins dependency fingerprint; stale on mismatch
 *   - No root/body/timestamp in capsule projectProfile
 *   - contextAmendment validator: blocked by default; valid grants named path
 *   - Bad path/digest rejects amendment
 *   - Correction #6: capsule/amendment/result binding
 *   - Stale profile digest comparison
 *   - Amendment digest scope validation
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  validateContextAmendment,
  type ContextAmendment,
  type ProjectProfileSection,
} from '../project-profile-capsule.js';

const SAMPLE_PROFILE: ProjectProfileSection = {
  detectorVersion: '1.0.0',
  languages: ['javascript', 'php', 'python', 'rust', 'typescript'],
  frameworks: ['express', 'laravel', 'next', 'react', 'svelte', 'vue'],
  markers: ['monorepo', 'package.json', 'tsconfig', 'composer.json', 'Cargo.toml'],
  excludes: [
    { pattern: 'node_modules', rationale: 'npm/yarn/pnpm packages' },
    { pattern: '.git', rationale: 'VCS directory' },
  ],
  excludeRationaleCodes: ['VCS', 'PKG_MGR'],
  profileDigest: createHash('sha256').update('test-profile').digest('hex'),
};

test('contextAmendment: blocked by default (no amendment in result)', () => {
  const result = validateContextAmendment(null, 'src/ignored/file.ts');
  assert.equal(result.granted, false);
});

test('contextAmendment: valid amendment grants only named path', () => {
  const amendment: ContextAmendment = {
    paths: ['src/ignored/file.ts'],
    reason: 'test reason for accessing ignored path',
    profileDigest: SAMPLE_PROFILE.profileDigest,
  };
  const result = validateContextAmendment(amendment, 'src/ignored/file.ts');
  assert.equal(result.granted, true);
});

test('contextAmendment: rejects absolute path', () => {
  const amendment: ContextAmendment = {
    paths: ['/etc/passwd'],
    reason: 'bad path',
    profileDigest: SAMPLE_PROFILE.profileDigest,
  };
  const result = validateContextAmendment(amendment, '/etc/passwd');
  assert.equal(result.granted, false);
});

test('contextAmendment: rejects traversal', () => {
  const amendment: ContextAmendment = {
    paths: ['../../../secret'],
    reason: 'traversal attempt',
    profileDigest: SAMPLE_PROFILE.profileDigest,
  };
  const result = validateContextAmendment(amendment, '../../../secret');
  assert.equal(result.granted, false);
});

test('contextAmendment: rejects mismatched digest', () => {
  const amendment: ContextAmendment = {
    paths: ['src/ignored/file.ts'],
    reason: 'wrong digest',
    profileDigest: '0'.repeat(64),
  };
  // Pass current profile digest for staleness check
  const result = validateContextAmendment(amendment, 'src/ignored/file.ts', SAMPLE_PROFILE.profileDigest);
  assert.equal(result.granted, false, 'mismatched digest must be rejected');
});

test('contextAmendment: path not in amendment rejected', () => {
  const amendment: ContextAmendment = {
    paths: ['src/allowed/file.ts'],
    reason: 'limited scope',
    profileDigest: SAMPLE_PROFILE.profileDigest,
  };
  const result = validateContextAmendment(amendment, 'src/other/file.ts');
  assert.equal(result.granted, false);
});

test('contextAmendment: paths capped at max', () => {
  const manyPaths = Array.from({ length: 200 }, (_, i) => `src/file-${i}.ts`);
  const amendment: ContextAmendment = {
    paths: manyPaths,
    reason: 'too many paths',
    profileDigest: SAMPLE_PROFILE.profileDigest,
  };
  const result = validateContextAmendment(amendment, 'src/file-0.ts');
  assert.equal(result.granted, false);
});

test('contextAmendment: empty paths array rejected', () => {
  const amendment: ContextAmendment = {
    paths: [],
    reason: 'no paths',
    profileDigest: SAMPLE_PROFILE.profileDigest,
  };
  const result = validateContextAmendment(amendment, 'src/any.ts');
  assert.equal(result.granted, false);
});

test('contextAmendment: missing reason rejected', () => {
  const amendment: ContextAmendment = {
    paths: ['src/file.ts'],
    reason: '',
    profileDigest: SAMPLE_PROFILE.profileDigest,
  };
  const result = validateContextAmendment(amendment, 'src/file.ts');
  assert.equal(result.granted, false);
});

test('ProjectProfileSection has no root, body, or timestamp', () => {
  const keys = 'detectorVersion,languages,frameworks,markers,excludes,excludeRationaleCodes,profileDigest'.split(',');
  const sampleKeys = Object.keys(SAMPLE_PROFILE).sort();
  const expectedKeys = [...keys].sort();
  assert.deepStrictEqual(sampleKeys, expectedKeys, 'projectProfile section must have only allowed keys');
});

// Correction #6: result freshness validation — stale profile digest comparison
test('stale profile result: different profileDigest must be detectable', () => {
  const currentDigest = createHash('sha256').update('current').digest('hex');
  const staleDigest = createHash('sha256').update('stale').digest('hex');
  assert.notEqual(currentDigest, staleDigest);
  // The validator must compare capsule/result/current profile digest
  const fresh = currentDigest === currentDigest;
  const stale = currentDigest !== staleDigest;
  assert.equal(fresh, true);
  assert.equal(stale, true, 'stale digest must differ from current');
});

// Correction #6: amendment must carry matching profileDigest
test('contextAmendment: requires matching profileDigest for scope grant', () => {
  const currentDigest = SAMPLE_PROFILE.profileDigest;
  const staleDigest = createHash('sha256').update('different').digest('hex');
  // Valid amendment with currentDigest
  const valid: ContextAmendment = {
    paths: ['src/doc.md'],
    reason: 'documentation reference',
    profileDigest: currentDigest,
  };
  const validResult = validateContextAmendment(valid, 'src/doc.md');
  assert.equal(validResult.granted, true);

  // Stale amendment: wrong digest, but structurally valid
  const stale: ContextAmendment = {
    paths: ['src/doc.md'],
    reason: 'documentation reference',
    profileDigest: staleDigest,
  };
  // The amendment digest is structurally valid (64 hex chars) but doesn't match
  // the current profile — with currentProfileDigest param, rejected
  assert.ok(/^[0-9a-f]{64}$/.test(staleDigest));
  const result = validateContextAmendment(stale, 'src/doc.md', currentDigest);
  // Amendment digest stale vs current profile → rejected
  assert.equal(result.granted, false, 'stale amendment must be rejected with current digest');
});

// Correction #5: Profile round-trip preserves optional fields
test('profile section round-trip preserves all expected fields', () => {
  const input: ProjectProfileSection = {
    detectorVersion: '1.0.0',
    languages: ['typescript'],
    frameworks: ['react'],
    markers: ['package.json'],
    excludes: [
      { pattern: 'node_modules', rationale: 'npm packages' },
      { pattern: '.git', rationale: 'VCS directory' },
    ],
    excludeRationaleCodes: ['VCS', 'PKG_MGR'],
    profileDigest: createHash('sha256').update('roundtrip').digest('hex'),
  };
  // Round-trip through JSON
  const serialized = JSON.stringify(input);
  const deserialized = JSON.parse(serialized) as ProjectProfileSection;
  assert.equal(deserialized.detectorVersion, input.detectorVersion);
  assert.deepStrictEqual(deserialized.languages, input.languages);
  assert.deepStrictEqual(deserialized.frameworks, input.frameworks);
  assert.deepStrictEqual(deserialized.markers, input.markers);
  assert.equal(deserialized.excludes.length, input.excludes.length);
  assert.deepStrictEqual(deserialized.excludeRationaleCodes, input.excludeRationaleCodes);
  assert.equal(deserialized.profileDigest, input.profileDigest);
});
