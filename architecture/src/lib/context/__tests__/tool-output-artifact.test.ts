import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { storeToolOutputArtifact } from '../context-budget.js';

// Synthetic, non-functional AWS-shaped key. Never a real credential.
const SYNTHETIC_AWS_KEY = 'AKIAIOSFODNN7EXAMPLE';

test('storeToolOutputArtifact redacts secrets and roots path at NOUS_ROOT', () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-artifact-'));
  const previousRoot = process.env.NOUS_ROOT;
  process.env.NOUS_ROOT = root;
  try {
    const output = `scan results\nkey=${SYNTHETIC_AWS_KEY}\n${'filler line\n'.repeat(2000)}`;
    const { path } = storeToolOutputArtifact(output, 'my_tool');

    // (b) path must be rooted at the trusted root, not the CWD.
    assert.ok(path.startsWith(root), `expected ${path} under ${root}`);
    assert.equal(path.startsWith(process.cwd()), false, 'must not be rooted at CWD');

    // (a) content on disk must be redacted.
    const written = readFileSync(path, 'utf8');
    assert.equal(written.includes(SYNTHETIC_AWS_KEY), false, 'raw secret must not be written to disk');
    assert.match(written, /REDACTED_AWS_ACCESS_KEY/);
    assert.match(written, /scan results/, 'benign content must survive');
  } finally {
    if (previousRoot === undefined) delete process.env.NOUS_ROOT;
    else process.env.NOUS_ROOT = previousRoot;
  }
});
