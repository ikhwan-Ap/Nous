import assert from 'node:assert/strict';
import test from 'node:test';
import {
  deriveOrientationContent,
  ORIENTATION_MANDATORY_ORIENTATION_KEYS,
  MAX_JSON_BYTES,
  MAX_MD_BYTES,
} from '../orientation-projection-worker.js';
import {
  MANDATORY_ORIENTATION_PROJECTION_CONTRACT,
  MANDATORY_ORIENTATION_PROJECTION_KEYS,
} from '../../context/mandatory-orientation-projection.js';
import {
  COMPILED_ORIENTATION_KEYS,
  ORIENTATION_COMPILER_CONTRACT,
  ORIENTATION_COMPILER_VERSION,
  ORIENTATION_RENDERER_VERSION,
} from '../../context/orientation-compiler.js';
import type { LifecycleProjectionState } from '../../events/subscribers/host-event-projector.js';

const PROJECT_ID = 'test-project-1';
const SOURCE_STATE_DIGEST = 'sha256:' + 'a'.repeat(64);

const projection: LifecycleProjectionState = {
  schemaVersion: '1',
  projectId: PROJECT_ID,
  lastEventId: '42',
  plans: {},
  tasks: {},
  hostSessions: {},
};

function record(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    projectId: PROJECT_ID,
    recordId: 'rec-task',
    version: 1,
    digest: 'b'.repeat(64),
    priority: 'P0',
    authorityClass: 'lifecycle_state',
    inclusionReasons: ['active_task'],
    ...overrides,
  };
}

/** A compiled projection in the exact shape the composer publishes. */
function projectionBody(overrides: Record<string, unknown> = {}) {
  const records = (overrides.records as unknown[]) ?? [
    record({ recordId: 'rec-task', inclusionReasons: ['active_task'] }),
    record({ recordId: 'rec-accept', digest: 'c'.repeat(64), inclusionReasons: ['acceptance_criterion'] }),
  ];
  return {
    contractVersion: MANDATORY_ORIENTATION_PROJECTION_CONTRACT,
    watermark: '9007199254740993',
    compiled: {
      contractVersion: ORIENTATION_COMPILER_CONTRACT,
      projectId: PROJECT_ID,
      purpose: 'orientation',
      sourceStateDigest: SOURCE_STATE_DIGEST,
      compilerVersion: ORIENTATION_COMPILER_VERSION,
      rendererVersion: ORIENTATION_RENDERER_VERSION,
      limits: { maxBytes: 16 * 1024 },
      records,
      digest: 'd'.repeat(64),
      bytes: 400,
      consideredCount: records.length,
      uniqueCount: records.length,
      selectedCount: records.length,
      droppedOptionalCount: 0,
      droppedOptionalPriorities: [],
      ...(overrides.compiled as Record<string, unknown> ?? {}),
    },
  };
}

function derive(mandatoryOrientation?: unknown) {
  return deriveOrientationContent({
    projectId: PROJECT_ID,
    projectSlug: 'test-slug',
    projectionState: projection,
    decisions: [],
    checkpoints: [],
    generatedAt: '2026-08-26T00:00:00.000Z',
    mandatoryOrientation,
  });
}

// ---------------------------------------------------------------------------
// Disabled — present and explicitly null
// ---------------------------------------------------------------------------

test('mandatoryOrientation is present and null when the lane is disabled', () => {
  const result = derive(undefined);
  // PRESENT, not absent: a consumer must be able to tell "no compiled
  // orientation was projected" from "the field was stripped".
  assert.equal(Object.hasOwn(result.manifest, 'mandatoryOrientation'), true);
  assert.equal(result.manifest.mandatoryOrientation, null);
  assert.equal(Object.hasOwn(result.canonicalInputs, 'mandatoryOrientation'), true);
  assert.equal(result.canonicalInputs.mandatoryOrientation, null);
  assert.match(result.markdown, /No compiled mandatory orientation projected/);
});

test('an explicit null is identical to an absent one', () => {
  assert.equal(
    JSON.stringify(derive(null).manifest),
    JSON.stringify(derive(undefined).manifest),
  );
});

// ---------------------------------------------------------------------------
// Enabled — the WHOLE compiled body crosses, records included
// ---------------------------------------------------------------------------

test('the published manifest carries every compiled field, records included', () => {
  const result = derive(projectionBody());
  const published = result.manifest.mandatoryOrientation as Record<string, unknown>;
  assert.notEqual(published, null);

  // The closed wrapper, both ways.
  assert.deepEqual(Object.keys(published).sort(), [...MANDATORY_ORIENTATION_PROJECTION_KEYS].sort());
  assert.deepEqual(
    [...ORIENTATION_MANDATORY_ORIENTATION_KEYS].sort(),
    [...MANDATORY_ORIENTATION_PROJECTION_KEYS].sort(),
  );
  assert.equal(published.watermark, '9007199254740993');

  // EVERY compiled key — a digest-and-counts summary would deliver no context.
  const compiled = published.compiled as Record<string, unknown>;
  assert.deepEqual(Object.keys(compiled).sort(), [...COMPILED_ORIENTATION_KEYS].sort());

  // The actual selected record identities reach the manifest.
  const records = compiled.records as Array<Record<string, unknown>>;
  assert.equal(records.length, 2);
  assert.deepEqual(records.map((entry) => entry.recordId), ['rec-task', 'rec-accept']);
  assert.equal(records[0].digest, 'b'.repeat(64));
});

test('the compiled projection is inside the input digest', () => {
  const withProjection = derive(projectionBody());
  const without = derive(undefined);
  assert.notEqual(withProjection.manifest.inputDigest, without.manifest.inputDigest);

  // A changed compiled digest is a changed input: a project whose orientation
  // recompiled must never dedupe as unchanged.
  const moved = derive(projectionBody({ compiled: { digest: 'e'.repeat(64) } }));
  assert.notEqual(withProjection.manifest.inputDigest, moved.manifest.inputDigest);

  // And it is deterministic for one unchanged body.
  assert.equal(withProjection.manifest.inputDigest, derive(projectionBody()).manifest.inputDigest);
});

test('the markdown carries deterministic selected identities, counts, and digest', () => {
  const result = derive(projectionBody());
  // Enough to orient a host: which records were selected, how many, and the
  // identity of the compilation they came from.
  assert.match(result.markdown, /## Compiled Mandatory Orientation/);
  assert.match(result.markdown, /rec-task/);
  assert.match(result.markdown, /rec-accept/);
  assert.match(result.markdown, /Selected records: `2`/);
  assert.match(result.markdown, new RegExp('d'.repeat(64)));
  assert.match(result.markdown, /9007199254740993/);
  // Deterministic across identical derivations.
  assert.equal(result.markdown, derive(projectionBody()).markdown);
});

test('the markdown never carries a raw body, prompt, or path', () => {
  const result = derive(projectionBody());
  assert.doesNotMatch(result.markdown, /prompt|statement|transcript|sourceText|rationale/i);
  assert.ok(Buffer.byteLength(result.markdown, 'utf8') <= MAX_MD_BYTES);
});

test('the largest compilable selection stays inside the worker json and markdown caps', () => {
  // The compiler's 16 KiB byte bound admits about 73 compiled records, so this
  // is the largest selection that can actually reach publication. Anything
  // larger was already refused as `context_overflow` and never gets here.
  const records = Array.from({ length: 73 }, (_unused, index) => record({
    recordId: `rec-${String(index).padStart(3, '0')}`,
    digest: String(index % 10).repeat(64),
    inclusionReasons: ['blocker'],
  }));
  const result = derive(projectionBody({ records }));
  const json = Buffer.byteLength(JSON.stringify(result.manifest, null, 2) + '\n', 'utf8');
  assert.ok(json <= MAX_JSON_BYTES, `json ${json} exceeds ${MAX_JSON_BYTES}`);
  // Markdown is SessionStart's delivery surface, so every compiler-selected
  // identity must be present there too — never only in current.json.
  const md = Buffer.byteLength(result.markdown, 'utf8');
  assert.ok(md <= MAX_MD_BYTES, `markdown ${md} exceeds ${MAX_MD_BYTES}`);
  const published = result.manifest.mandatoryOrientation as any;
  assert.equal(published.compiled.records.length, 73);
  assert.match(result.markdown, /rec-000/);
  assert.match(result.markdown, /rec-072/);
  assert.doesNotMatch(result.markdown, /Listing bounded/);
});

// ---------------------------------------------------------------------------
// Malformed — publish nothing, never a partial projection
// ---------------------------------------------------------------------------

test('a malformed compiled body refuses the whole publication', () => {
  const hostile: Array<(value: any) => void> = [
    (value) => { delete value.compiled; },
    (value) => { delete value.watermark; },
    (value) => { value.watermark = 1; },
    (value) => { value.injected = 'extra'; },
    (value) => { value.contractVersion = 'other/v1'; },
    (value) => { delete value.compiled.records; },
    (value) => { value.compiled.records = 'not-an-array'; },
    (value) => { value.compiled.records[0].prompt = 'raw body'; },
    (value) => { value.compiled.projectId = 'other-project'; },
    (value) => { value.compiled.records[0].projectId = 'other-project'; },
    (value) => { value.compiled.purpose = 'task'; },
    (value) => { value.compiled.digest = 'nope'; },
    (value) => { value.compiled.selectedCount = 99; },
  ];
  for (const mutate of hostile) {
    const body = JSON.parse(JSON.stringify(projectionBody()));
    mutate(body);
    assert.throws(
      () => derive(body),
      /orientation_mandatory_orientation_invalid/,
      JSON.stringify(body).slice(0, 100),
    );
  }
});

test('a compiled body bound to another project is refused, not republished', () => {
  const body = projectionBody();
  body.compiled.projectId = 'someone-else';
  assert.throws(() => derive(body), /orientation_mandatory_orientation_invalid/);
});

test('the worker applies no second truncation to the compiled records', () => {
  // Every record the compiler selected is published. The compiler already made
  // the selection; a worker that trimmed here would execute a truncated
  // contract while reporting a whole one.
  const records = Array.from({ length: 60 }, (_unused, index) => record({
    recordId: `rec-${String(index).padStart(3, '0')}`,
    digest: String(index % 10).repeat(64),
    inclusionReasons: ['blocker'],
  }));
  const result = derive(projectionBody({ records }));
  const published = result.manifest.mandatoryOrientation as any;
  assert.equal(published.compiled.records.length, 60);
  // Every selected record is delivered; the hard markdown ceiling remains the
  // only post-compiler bound.
  assert.match(result.markdown, /Selected records: `60`/);
  assert.match(result.markdown, /rec-000/);
  assert.match(result.markdown, /rec-059/);
});
