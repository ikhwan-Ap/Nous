import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ARTIFACT_DIGEST_ALGORITHM,
  ARTIFACT_DIGEST_ALGORITHM_VERSION,
  artifactContentIdentity,
  hashArtifactBytes,
  verifyArtifactContent,
} from '../artifact-content-identity.js';

const INVALID_UTF8 = Buffer.from([0xff, 0xfe, 0x00, 0x80, 0xfd]);

test('hashArtifactBytes is SHA-256 over raw Buffer bytes plus exact byte size', () => {
  const rawDigest = createHash('sha256').update(INVALID_UTF8).digest('hex');
  const utf8Digest = createHash('sha256').update(INVALID_UTF8.toString('utf8')).digest('hex');
  assert.notEqual(rawDigest, utf8Digest);
  assert.deepEqual(hashArtifactBytes(INVALID_UTF8), {
    digest: rawDigest,
    sizeBytes: INVALID_UTF8.byteLength,
  });
  assert.equal(rawDigest, rawDigest.toLowerCase());
  assert.match(rawDigest, /^[0-9a-f]{64}$/);
});

test('hashArtifactBytes rejects non-Buffer input so utf8 hashing cannot sneak in', () => {
  assert.throws(() => hashArtifactBytes('not-bytes' as never));
  assert.throws(() => hashArtifactBytes(Uint8Array.from(INVALID_UTF8) as never));
});

test('content identity is project + sha256 v1 + digest + size, not path/job/run', () => {
  const bytes = Buffer.from('canonical-body', 'utf8');
  const identity = artifactContentIdentity('project-uuid-1', bytes);
  assert.equal(identity.algorithm, ARTIFACT_DIGEST_ALGORITHM);
  assert.equal(identity.algorithmVersion, ARTIFACT_DIGEST_ALGORITHM_VERSION);
  assert.equal(ARTIFACT_DIGEST_ALGORITHM, 'sha256');
  assert.equal(ARTIFACT_DIGEST_ALGORITHM_VERSION, '1');
  assert.equal(identity.projectId, 'project-uuid-1');
  assert.equal(identity.digest, hashArtifactBytes(bytes).digest);
  assert.equal(identity.sizeBytes, bytes.byteLength);
  assert.match(identity.id, /^cnt_[0-9a-f]{32}$/);
  assert.deepEqual(Object.keys(identity).sort(), [
    'algorithm',
    'algorithmVersion',
    'digest',
    'id',
    'projectId',
    'sizeBytes',
  ]);
  assert.equal(artifactContentIdentity('project-uuid-1', bytes).id, identity.id);
  assert.notEqual(artifactContentIdentity('project-uuid-2', bytes).id, identity.id);
  assert.notEqual(artifactContentIdentity('project-uuid-1', Buffer.from('canonical-body!')).id, identity.id);
  assert.equal(JSON.stringify(identity).includes('job-'), false);
  assert.equal(JSON.stringify(identity).includes('run-'), false);
  assert.equal(JSON.stringify(identity).includes('binding'), false);
});

test('verifyArtifactContent fails closed on digest or size mismatch', () => {
  const bytes = Buffer.from('payload\n', 'utf8');
  const expected = hashArtifactBytes(bytes);
  assert.equal(verifyArtifactContent(bytes, expected), true);
  assert.equal(verifyArtifactContent(bytes, { ...expected, sizeBytes: expected.sizeBytes + 1 }), false);
  assert.equal(verifyArtifactContent(bytes, { ...expected, digest: 'a'.repeat(64) }), false);
  assert.equal(verifyArtifactContent(Buffer.from('payload!'), expected), false);
});

test('migration unique constraint includes exact size_bytes, not digest-only', () => {
  const sql = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), '../../../../db/migrations/2026-08-21_artifact_content_identity.sql'),
    'utf8',
  );
  assert.match(
    sql,
    /UNIQUE\s*\(\s*project_id\s*,\s*digest_algorithm\s*,\s*digest_algorithm_version\s*,\s*digest\s*,\s*size_bytes\s*\)/i,
  );
  assert.doesNotMatch(
    sql,
    /UNIQUE\s*\(\s*project_id\s*,\s*digest_algorithm\s*,\s*digest_algorithm_version\s*,\s*digest\s*\)/i,
  );
});
