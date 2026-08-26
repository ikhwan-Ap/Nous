import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  validateOrientationManifest,
  ORIENTATION_MANDATORY_ORIENTATION_KEYS,
  type OrientationManifest,
} from '../session-start-orientation.js';
import {
  ORIENTATION_MANDATORY_ORIENTATION_KEYS as WORKER_KEYS,
} from '../../lifecycle/orientation-projection-worker.js';

const SLUG = 'hermes';
const PROJECT_ID = 'p-123';
const OTHER_PROJECT_ID = 'p-999';

const MODULE_PATH = fileURLToPath(new URL('../session-start-orientation.ts', import.meta.url));
const SOURCE = readFileSync(MODULE_PATH, 'utf8');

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

function compiledProjection(overrides: Record<string, unknown> = {}) {
  const records = (overrides.records as unknown[]) ?? [record()];
  return {
    contractVersion: 'context_mandatory_orientation_projection/v1',
    watermark: '9007199254740993',
    compiled: {
      contractVersion: 'context_orientation/v1',
      projectId: PROJECT_ID,
      purpose: 'orientation',
      sourceStateDigest: 'sha256:' + 'a'.repeat(64),
      compilerVersion: 'orientation-compiler/1.0.0',
      rendererVersion: 'orientation-renderer/1.0.0',
      limits: { maxBytes: 16 * 1024 },
      records,
      digest: 'd'.repeat(64),
      bytes: 220,
      consideredCount: records.length,
      uniqueCount: records.length,
      selectedCount: records.length,
      droppedOptionalCount: 0,
      droppedOptionalPriorities: [],
      ...(overrides.compiled as Record<string, unknown> ?? {}),
    },
  };
}

function manifest(overrides: Partial<OrientationManifest> = {}): Record<string, unknown> {
  return {
    schemaVersion: 'nous-orientation/v1',
    owner: 'nous:orientation-projection-worker',
    projectId: PROJECT_ID,
    projectSlug: SLUG,
    authorityGeneration: 1,
    checkpointSha: null,
    state: 'active',
    activeLane: 'lane-1',
    blockerCodes: [],
    nextSafeAction: 'run test',
    mutationAllowed: false,
    evidencePointers: [],
    knowledgeOverview: null,
    mandatoryOrientation: null,
    inputDigest: 'sha256:' + 'a'.repeat(64),
    markdownDigest: 'sha256:' + 'b'.repeat(64),
    generatedAt: new Date().toISOString(),
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Presence posture — mirrors the knowledgeOverview law
// ---------------------------------------------------------------------------

test('an explicitly null compiled orientation is valid; an absent one is not', () => {
  assert.equal(validateOrientationManifest(manifest(), SLUG, PROJECT_ID).ok, true);

  const absent = manifest();
  delete absent.mandatoryOrientation;
  // A stripped field and an unprojected one are different facts. A consumer that
  // read the second as the first would be told the calmer of the two.
  assert.equal(validateOrientationManifest(absent, SLUG, PROJECT_ID).ok, false);
});

test('the hook key list is the worker key list, not a second copy that may drift', () => {
  assert.deepEqual([...ORIENTATION_MANDATORY_ORIENTATION_KEYS], [...WORKER_KEYS]);
});

// ---------------------------------------------------------------------------
// The compiled body is accepted WHOLE, records included
// ---------------------------------------------------------------------------

test('a well-formed compiled orientation with real records is accepted', () => {
  const result = validateOrientationManifest(
    manifest({ mandatoryOrientation: compiledProjection() as never }),
    SLUG,
    PROJECT_ID,
  );
  assert.equal(result.ok, true);
  if (!result.ok) throw new Error('unreachable');

  // The records survive validation — this is the delivered compiled context.
  const published = result.manifest.mandatoryOrientation as any;
  assert.equal(published.compiled.records.length, 1);
  assert.equal(published.compiled.records[0].recordId, 'rec-task');
  assert.equal(published.watermark, '9007199254740993');
});

test('a multi-record compiled selection is accepted intact', () => {
  const records = Array.from({ length: 40 }, (_unused, index) => record({
    recordId: `rec-${String(index).padStart(3, '0')}`,
    digest: String(index % 10).repeat(64),
    inclusionReasons: ['blocker'],
  }));
  const result = validateOrientationManifest(
    manifest({ mandatoryOrientation: compiledProjection({ records }) as never }),
    SLUG,
    PROJECT_ID,
  );
  assert.equal(result.ok, true);
  if (!result.ok) throw new Error('unreachable');
  assert.equal((result.manifest.mandatoryOrientation as any).compiled.records.length, 40);
});

// ---------------------------------------------------------------------------
// Hostile input — fail closed, whole projection replaced
// ---------------------------------------------------------------------------

test('a malformed compiled orientation fails closed with invalid_schema', () => {
  const hostile: Array<(value: any) => void> = [
    (value) => { delete value.compiled; },
    (value) => { delete value.watermark; },
    (value) => { value.watermark = 1; },
    (value) => { value.watermark = '007'; },
    (value) => { value.injected = 'extra'; },
    (value) => { value.contractVersion = 'other/v1'; },
    (value) => { delete value.compiled.records; },
    (value) => { value.compiled.records = 'not-an-array'; },
    (value) => { value.compiled.records[0].prompt = 'raw statement body'; },
    (value) => { delete value.compiled.records[0].digest; },
    (value) => { value.compiled.records[0].digest = 'short'; },
    (value) => { value.compiled.records[0].priority = 'P9'; },
    (value) => { value.compiled.records[0].authorityClass = 'invented'; },
    (value) => { value.compiled.records[0].inclusionReasons = []; },
    (value) => { value.compiled.records[0].inclusionReasons = ['not_a_reason']; },
    (value) => { value.compiled.purpose = 'task'; },
    (value) => { value.compiled.digest = 'nope'; },
    (value) => { value.compiled.sourceStateDigest = 'nope'; },
    (value) => { value.compiled.selectedCount = 99; },
    // The hook enforces the compiler's 256-record accounting ceiling, not its
    // unrelated 64 KiB file ceiling.
    (value) => { value.compiled.consideredCount = 257; },
    (value) => { value.compiled.contractVersion = 'context_orientation/v2'; },
    (value) => { value.compiled.compilerVersion = 'orientation-compiler/9.9.9'; },
  ];
  for (const mutate of hostile) {
    const body = JSON.parse(JSON.stringify(compiledProjection()));
    mutate(body);
    const result = validateOrientationManifest(
      manifest({ mandatoryOrientation: body as never }),
      SLUG,
      PROJECT_ID,
    );
    assert.equal(result.ok, false, JSON.stringify(body).slice(0, 110));
    if (result.ok) throw new Error('unreachable');
    assert.equal(result.reason, 'invalid_schema');
  }
});

test('a compiled orientation bound to another project fails closed', () => {
  // The manifest is bound to this lifecycle id; a compiled body carrying another
  // one is precisely the cross-project delivery this check exists to refuse.
  const foreign = compiledProjection();
  foreign.compiled.projectId = OTHER_PROJECT_ID;
  assert.equal(
    validateOrientationManifest(
      manifest({ mandatoryOrientation: foreign as never }),
      SLUG,
      PROJECT_ID,
    ).ok,
    false,
  );

  const foreignRecord = compiledProjection({ records: [record({ projectId: OTHER_PROJECT_ID })] });
  assert.equal(
    validateOrientationManifest(
      manifest({ mandatoryOrientation: foreignRecord as never }),
      SLUG,
      PROJECT_ID,
    ).ok,
    false,
  );
});

test('the validator is total against hostile shapes', () => {
  for (const hostile of [0, '', [], true, () => undefined]) {
    assert.equal(
      validateOrientationManifest(
        manifest({ mandatoryOrientation: hostile as never }),
        SLUG,
        PROJECT_ID,
      ).ok,
      false,
    );
  }
  const revoked = Proxy.revocable({}, {});
  revoked.revoke();
  assert.equal(
    validateOrientationManifest(
      manifest({ mandatoryOrientation: revoked.proxy as never }),
      SLUG,
      PROJECT_ID,
    ).ok,
    false,
  );

  // Stateful traps can allow the first shape read and throw on the next one.
  // Validation is an exported boundary and must return invalid_schema rather
  // than throwing even when a direct caller supplies such a value.
  let descriptorReads = 0;
  const selectiveTrap = new Proxy(compiledProjection(), {
    getOwnPropertyDescriptor(target, property) {
      descriptorReads += 1;
      if (descriptorReads > Reflect.ownKeys(target).length) {
        throw new Error('descriptor trap');
      }
      return Reflect.getOwnPropertyDescriptor(target, property);
    },
  });
  assert.doesNotThrow(() => {
    const result = validateOrientationManifest(
      manifest({ mandatoryOrientation: selectiveTrap as never }),
      SLUG,
      PROJECT_ID,
    );
    assert.equal(result.ok, false);
  });
});

// ---------------------------------------------------------------------------
// The hook stays a file-only reader
// ---------------------------------------------------------------------------

test('the hook imports no resolver, store, or driver to validate the compiled body', () => {
  // K4/K5 both require SessionStart to inject only a PRECOMPUTED projection. The
  // compiled body is validated structurally from the file; nothing is resolved,
  // compiled, or queried here.
  assert.doesNotMatch(SOURCE, /from '.*mandatory-context-store/);
  assert.doesNotMatch(SOURCE, /resolveMandatoryContextSnapshot|compileOrientation/);
  assert.doesNotMatch(SOURCE, /buildMandatoryOrientationRecords|mapOverviewToOrientationRecords/);
  assert.doesNotMatch(SOURCE, /\bfrom 'pg'|\bnew pg\.|\bPool\b|client\.query/);
  assert.doesNotMatch(SOURCE, /withNousEventClient|databaseUrl/);
  assert.doesNotMatch(SOURCE, /node:child_process|fetch\(|anthropic|openai/i);
});
