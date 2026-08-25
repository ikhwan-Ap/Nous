/**
 * Build-freshness contract.
 *
 * The browser suite serves built bytes. If those bytes can disagree with the
 * tree while the suite still reports a pass, the suite is not evidence — it is
 * a green light for code that no longer exists. These tests pin the three
 * decisions that prevent that: containment, content hashing, and the
 * absent/stale/fresh classification.
 */

import assert from 'node:assert/strict';
import { join, sep } from 'node:path';
import test, { describe } from 'node:test';
import {
  collectBuildInputs,
  describeBuildFreshness,
  hashSources,
  isBuildInput,
  isContainedPath,
} from './build-freshness';

describe('path containment', () => {
  const root = join('D:', 'app', 'dist');

  test('a sibling sharing the prefix is not contained', () => {
    // RED: `candidate.startsWith(root)` accepted `…/dist-evil`, because the
    // comparison ended mid-segment. The boundary must be a separator.
    for (const sibling of [`${root}-evil`, `${root}-backup`, `${root}2`]) {
      assert.equal(isContainedPath(root, sibling), false,
        `${sibling} is a sibling of the build root, not inside it`);
    }
  });

  test('the root itself and its descendants are contained', () => {
    assert.equal(isContainedPath(root, root), true);
    assert.equal(isContainedPath(root, join(root, 'index.html')), true);
    assert.equal(isContainedPath(root, join(root, 'assets', 'app.js')), true);
  });

  test('a trailing separator on the root changes nothing', () => {
    assert.equal(isContainedPath(root + sep, join(root, 'index.html')), true);
    assert.equal(isContainedPath(root + sep, `${root}-evil`), false);
  });

  test('an unrelated path is not contained', () => {
    assert.equal(isContainedPath(root, join('D:', 'app', 'src', 'main.tsx')), false);
    assert.equal(isContainedPath(root, join('D:', 'etc', 'passwd')), false);
  });
});

describe('source hashing', () => {
  const files = [
    { path: 'src/a.ts', content: 'export const a = 1;' },
    { path: 'src/b.ts', content: 'export const b = 2;' },
  ];

  test('the same inputs always hash the same, regardless of order', () => {
    assert.equal(hashSources(files), hashSources([...files].reverse()));
  });

  test('changing any byte of any file changes the hash', () => {
    const changed = [{ ...files[0]!, content: 'export const a = 2;' }, files[1]!];
    assert.notEqual(hashSources(files), hashSources(changed));
  });

  test('renaming a file changes the hash even when contents are identical', () => {
    const renamed = [{ ...files[0]!, path: 'src/c.ts' }, files[1]!];
    assert.notEqual(hashSources(files), hashSources(renamed));
  });

  test('adding or removing a file changes the hash', () => {
    assert.notEqual(hashSources(files), hashSources([...files, { path: 'src/c.ts', content: '' }]));
    assert.notEqual(hashSources(files), hashSources([files[0]!]));
  });

  test('path and content boundaries cannot be confused', () => {
    // Without length prefixes these two sets would concatenate identically.
    const left = [{ path: 'ab', content: 'cd' }];
    const right = [{ path: 'a', content: 'bcd' }];
    assert.notEqual(hashSources(left), hashSources(right));
  });

  test('the hash is stable across runs, so it can be recorded and compared', () => {
    assert.equal(hashSources(files), hashSources(files));
    assert.match(hashSources(files), /^[0-9a-f]{64}$/, 'a sha256 digest in hex');
  });
});

describe('build classification', () => {
  const sourceHash = 'a'.repeat(64);

  test('a missing build is absent, and unusable', () => {
    const state = describeBuildFreshness({ buildPresent: false, stampHash: null, sourceHash });
    assert.equal(state.state, 'absent');
    assert.equal(state.usable, false);
  });

  test('a build whose stamp disagrees with the tree is stale, not fresh', () => {
    // RED: the suite compared nothing at all, so a dist/ built from other
    // sources served happily and every assertion passed against dead bytes.
    const state = describeBuildFreshness({ buildPresent: true, stampHash: 'b'.repeat(64), sourceHash });
    assert.equal(state.state, 'stale');
    assert.equal(state.usable, false);
    assert.match(state.reason, /different sources/);
  });

  test('a build carrying no stamp is stale, because it cannot be matched', () => {
    const state = describeBuildFreshness({ buildPresent: true, stampHash: null, sourceHash });
    assert.equal(state.state, 'stale');
    assert.equal(state.usable, false);
  });

  test('only an exact stamp match is fresh and usable', () => {
    const state = describeBuildFreshness({ buildPresent: true, stampHash: sourceHash, sourceHash });
    assert.equal(state.state, 'fresh');
    assert.equal(state.usable, true);
    assert.equal(state.reason, '');
  });

  test('stale is distinguishable from absent, so it can be failed rather than skipped', () => {
    const stale = describeBuildFreshness({ buildPresent: true, stampHash: 'b'.repeat(64), sourceHash });
    const absent = describeBuildFreshness({ buildPresent: false, stampHash: null, sourceHash });
    assert.notEqual(stale.state, absent.state,
      'a suite must be able to skip on absent while failing on stale');
  });
});

describe('build inputs', () => {
  test('bundled sources count as inputs', () => {
    for (const path of ['src/App.tsx', 'src/lib/shell-design.ts', 'src/index.css', 'index.html']) {
      assert.equal(isBuildInput(path), true, `${path} ends up in the bundle`);
    }
  });

  test('test files are not inputs, so editing a test cannot invalidate the build', () => {
    for (const path of ['src/lib/shell-design.test.ts', 'src/lib/shell-runtime.browser.test.ts']) {
      assert.equal(isBuildInput(path), false, `${path} is not bundled`);
    }
  });

  test('non-source files are not inputs', () => {
    for (const path of ['README.md', 'notes.txt', 'src/logo.png']) {
      assert.equal(isBuildInput(path), false);
    }
  });

  test('the real src tree yields inputs, and never a test file or dist artefact', () => {
    const root = process.cwd();
    const inputs = collectBuildInputs(root, join(root, 'src'));
    assert.ok(inputs.length > 0, 'src/ must contain build inputs');
    assert.ok(inputs.includes('src/App.tsx'), 'the app entry is an input');
    for (const path of inputs) {
      assert.doesNotMatch(path, /\.test\./, `${path} is a test and must not be an input`);
      assert.doesNotMatch(path, /(^|\/)(?:dist|node_modules)\//, `${path} must not be walked`);
      assert.doesNotMatch(path, /\\/, `${path} must use POSIX separators for a portable hash`);
    }
  });
});
