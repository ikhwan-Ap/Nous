import assert from 'node:assert/strict';
import test from 'node:test';
import {
  GRAPH_ANNOTATION_STATUSES,
  GRAPH_AUTHORITY_KINDS,
  GRAPH_DIGEST_RE,
  GRAPH_ID_RE,
  GRAPH_LIFECYCLE_ANNOTATIONS_DDL,
  GRAPH_TAG_TYPES,
  validateAnnotationWrite,
  type AnnotationAuthorityResolution,
  type AnnotationWriteInput,
} from '../lifecycle/graph-annotations.js';

const digest = 'a'.repeat(64);
const nodeIds = new Set(['src/graph.ts', 'docs/plan.md', 'src/index.ts']);

function activeAuthority(): AnnotationAuthorityResolution {
  return { resolvable: true, state: 'active' };
}

function input(overrides: Partial<AnnotationWriteInput> = {}): AnnotationWriteInput {
  return {
    projectId: 'hermes',
    graphDigest: digest,
    nodeId: 'src/graph.ts',
    tagType: 'task_link',
    authorityRef: 'task-1',
    authorityKind: 'task',
    metadata: { layer: 'graph', note: 'links node to task authority' },
    status: 'active',
    ...overrides,
  };
}

function codes(result: { ok: boolean; errors?: { code: string }[] }): string[] {
  assert.equal(result.ok, false);
  return (result.errors ?? []).map((error) => error.code);
}

function validate(overrides: Partial<AnnotationWriteInput> = {}, computedDigest = digest, authority: AnnotationAuthorityResolution | null = activeAuthority()): { ok: boolean; errors?: { code: string }[] } {
  return validateAnnotationWrite({ input: input(overrides), computedDigest, nodeIds, authority });
}

test('vocabulary constants freeze the ratified annotation vocabulary', () => {
  assert.deepEqual(GRAPH_TAG_TYPES, ['task_link', 'acceptance_link', 'decision_link', 'changed_since_checkpoint', 'evidence_missing', 'risk', 'stale_reference']);
  assert.deepEqual(GRAPH_AUTHORITY_KINDS, ['plan', 'task', 'acceptance', 'decision', 'checkpoint', 'evidence']);
  assert.deepEqual(GRAPH_ANNOTATION_STATUSES, ['active', 'stale_requires_revalidation']);
});

test('accepts a valid annotation write (happy path)', () => {
  const result = validateAnnotationWrite({
    input: input(),
    computedDigest: digest,
    nodeIds,
    authority: activeAuthority(),
  });
  assert.equal(result.ok, true);
});

test('accepts the stale_requires_revalidation status', () => {
  const result = validateAnnotationWrite({
    input: input({ status: 'stale_requires_revalidation' }),
    computedDigest: digest,
    nodeIds,
    authority: activeAuthority(),
  });
  assert.equal(result.ok, true);
});

test('accepts every ratified tag type', () => {
  for (const tagType of GRAPH_TAG_TYPES) {
    const result = validateAnnotationWrite({
      input: input({ tagType }),
      computedDigest: digest,
      nodeIds,
      authority: activeAuthority(),
    });
    assert.equal(result.ok, true, `tag type ${tagType} should validate`);
  }
});

test('rejects unknown tag type, authority kind, and status', () => {
  const result = validate({
    tagType: 'bogus_tag',
    authorityKind: 'bogus_kind',
    status: 'bogus_status',
  });
  assert.deepEqual(codes(result), ['GRA_TAG_TYPE_UNKNOWN', 'GRA_STATUS_UNKNOWN', 'GRA_AUTHORITY_KIND_UNKNOWN']);
});

test('rejects a project id that violates the repo ID_RE pattern', () => {
  const result = validate({ projectId: 'bad project!' });
  assert.deepEqual(codes(result), ['GRA_PROJECT_ID_INVALID']);
});

test('rejects non-hex and wrong-length graph digests', () => {
  for (const bad of ['zzz'.repeat(20), 'a'.repeat(63), 'a'.repeat(65), 'A'.repeat(64)]) {
    const result = validate({ graphDigest: bad });
    assert.deepEqual(codes(result), ['GRA_DIGEST_INVALID']);
  }
});

test('rejects a caller-supplied digest that differs from the worker-computed digest', () => {
  const result = validate({ graphDigest: 'b'.repeat(64) });
  assert.deepEqual(codes(result), ['GRA_DIGEST_MISMATCH']);
});

for (const nodeId of ['../x', 'C:\\x', '/x', '\\x']) {
  test(`rejects traversal node id ${JSON.stringify(nodeId)}`, () => {
    const result = validate({ nodeId });
    assert.deepEqual(codes(result), ['GRA_NODE_ID_TRAVERSAL']);
  });
}

test('rejects node ids longer than 240 characters', () => {
  const result = validate({ nodeId: 'x'.repeat(241) });
  assert.deepEqual(codes(result), ['GRA_NODE_ID_TOO_LONG']);
});

test('rejects a node id absent from the digest node set', () => {
  const result = validate({ nodeId: 'src/unknown.ts' });
  assert.deepEqual(codes(result), ['GRA_NODE_ID_ABSENT']);
});

test('rejects an empty node id (absent from the digest node set)', () => {
  const result = validate({ nodeId: '' });
  assert.deepEqual(codes(result), ['GRA_NODE_ID_ABSENT']);
});

test('rejects a missing node id (absent from the digest node set)', () => {
  const result = validateAnnotationWrite({
    input: {
      projectId: 'hermes',
      graphDigest: digest,
      tagType: 'task_link',
      authorityRef: 'task-1',
      authorityKind: 'task',
      metadata: { layer: 'graph' },
      status: 'active',
    } as unknown as AnnotationWriteInput,
    computedDigest: digest,
    nodeIds,
    authority: activeAuthority(),
  });
  assert.deepEqual(codes(result), ['GRA_NODE_ID_ABSENT']);
});

test('rejects metadata larger than 8 KiB serialized', () => {
  const result = validate({ metadata: { blob: 'x'.repeat(9000) } });
  assert.deepEqual(codes(result), ['GRA_METADATA_TOO_LARGE']);
});

test('rejects metadata deeper than 32 levels', () => {
  const metadata: Record<string, unknown> = {};
  let cursor: Record<string, unknown> = metadata;
  for (let depth = 0; depth < 40; depth += 1) {
    cursor.nested = {};
    cursor = cursor.nested as Record<string, unknown>;
  }
  const result = validate({ metadata });
  assert.deepEqual(codes(result), ['GRA_METADATA_TOO_DEEP']);
});

for (const key of ['content', 'body', 'stdout', 'stderr', 'prompt', 'transcript', 'source']) {
  test(`rejects raw-content metadata key ${JSON.stringify(key)}`, () => {
    const result = validate({ metadata: { [key]: 'raw material' } });
    assert.deepEqual(codes(result), ['GRA_METADATA_RAW_FORBIDDEN']);
  });
}

test('rejects secret-bearing metadata values using the repo redaction primitive', () => {
  const result = validate({ metadata: { note: 'api_key=sk-ant-abcdefghijklmnop' } });
  assert.deepEqual(codes(result), ['GRA_METADATA_SECRET_FORBIDDEN']);
});

test('rejects an unresolvable authority reference', () => {
  const result = validate({}, digest, { resolvable: false, state: 'active' });
  assert.deepEqual(codes(result), ['GRA_AUTHORITY_UNRESOLVED']);
});

test('rejects a missing authority resolution', () => {
  const result = validate({}, digest, null);
  assert.deepEqual(codes(result), ['GRA_AUTHORITY_UNRESOLVED']);
});

test('rejects an authority that is not ACTIVE', () => {
  const result = validate({}, digest, { resolvable: true, state: 'superseded' });
  assert.deepEqual(codes(result), ['GRA_AUTHORITY_INACTIVE']);
});

test('DDL constant contains both CREATE TABLE statements and the UNIQUE constraint', () => {
  assert.ok(GRAPH_LIFECYCLE_ANNOTATIONS_DDL.includes('CREATE TABLE IF NOT EXISTS graph_lifecycle_annotations'));
  assert.ok(GRAPH_LIFECYCLE_ANNOTATIONS_DDL.includes('CREATE TABLE IF NOT EXISTS graphify_build_state'));
  assert.ok(GRAPH_LIFECYCLE_ANNOTATIONS_DDL.includes('UNIQUE (project_id, graph_digest, node_id, tag_type, authority_ref)'));
});

test('exports the ID/digest patterns so downstream modules never duplicate them', () => {
  assert.ok(GRAPH_ID_RE instanceof RegExp);
  assert.ok(GRAPH_DIGEST_RE instanceof RegExp);
  assert.ok(GRAPH_ID_RE.test('hermes'));
  assert.equal(GRAPH_ID_RE.test('bad project!'), false);
  assert.ok(GRAPH_DIGEST_RE.test('a'.repeat(64)));
  assert.equal(GRAPH_DIGEST_RE.test('A'.repeat(64)), false);
});
