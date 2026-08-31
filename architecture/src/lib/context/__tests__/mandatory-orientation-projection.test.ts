import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  composeMandatoryOrientationProjection,
  isMandatoryContextOrientationEnabled,
  validateMandatoryOrientationProjection,
  MANDATORY_ORIENTATION_PROJECTION_CONTRACT,
  MANDATORY_ORIENTATION_PROJECTION_FLAG,
  MANDATORY_ORIENTATION_PROJECTION_KEYS,
  MANDATORY_ORIENTATION_COMPILED_MAX_BYTES,
} from '../mandatory-orientation-projection.js';
import {
  COMPILED_ORIENTATION_KEYS,
  ORIENTATION_RECORD_KEYS,
  ORIENTATION_RECORD_MAX,
  ORIENTATION_COMPILER_CONTRACT,
} from '../orientation-compiler.js';
import { MANDATORY_ORIENTATION_SOURCE_MAX } from '../mandatory-orientation-records.js';
import { MANDATORY_CONTEXT_SOURCE_MAX } from '../mandatory-context-authority.js';
import { OVERVIEW_ITEM_MAX } from '../../knowledge/knowledge-overview.js';

const PROJECT_ID = 'life-1';
const OTHER_PROJECT_ID = 'life-2';
const WATERMARK = '9007199254740993';
const SOURCE_STATE_DIGEST = 'sha256:' + 'a'.repeat(64);

const MODULE_PATH = fileURLToPath(new URL('../mandatory-orientation-projection.ts', import.meta.url));
const SOURCE = readFileSync(MODULE_PATH, 'utf8');

function digest(seed: string): string {
  return seed.repeat(64).slice(0, 64);
}

/** One resolver source row, in the exact shape `resolveMandatoryContextSnapshot` returns. */
function source(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    projectId: PROJECT_ID,
    kind: 'active_task',
    recordId: 'rec-active-task',
    version: 1,
    digest: digest('b'),
    availability: 'current',
    ...overrides,
  };
}

/** The four required current kinds, the minimum a real orientation needs. */
function requiredSources(): Array<Record<string, unknown>> {
  return [
    source({ kind: 'active_task', recordId: 'rec-task', digest: digest('1') }),
    source({ kind: 'acceptance_criterion', recordId: 'rec-accept', digest: digest('2') }),
    source({ kind: 'scope_bound', recordId: 'rec-scope', digest: digest('3') }),
    source({ kind: 'stop_condition', recordId: 'rec-stop', digest: digest('4') }),
  ];
}

/** A resolver stub that records every call and returns a fixed snapshot. */
function resolverStub(result: unknown, calls: unknown[] = []) {
  return async (projectId: string, opts: unknown) => {
    calls.push({ projectId, opts });
    return result as never;
  };
}

function okSnapshot(sources = requiredSources()) {
  return {
    ok: true as const,
    sources,
    sourceStateDigest: SOURCE_STATE_DIGEST,
    watermark: WATERMARK,
  };
}

/** A counting client: proves the disabled path issues ZERO queries. */
function countingClient() {
  const queries: string[] = [];
  return {
    queries,
    async query(sql: string) {
      queries.push(sql);
      return { rows: [] };
    },
  };
}

// ---------------------------------------------------------------------------
// Flag posture — default ON, exact accepted spellings
// ---------------------------------------------------------------------------

test('the flag defaults on and accepts only true|1|yes, like the K4 flag', () => {
  assert.equal(MANDATORY_ORIENTATION_PROJECTION_FLAG, 'NOUS_MANDATORY_CONTEXT_ORIENTATION_ENABLED');
  for (const accepted of [undefined, 'true', '1', 'yes', 'TRUE', ' Yes ', '  1  ']) {
    assert.equal(isMandatoryContextOrientationEnabled(accepted), true, String(accepted));
  }
  for (const refused of ['', 'false', '0', 'no', 'on', 'enabled', 'y', 'True!', '2']) {
    assert.equal(isMandatoryContextOrientationEnabled(refused), false, String(refused));
  }
});

test('the disabled path returns null BEFORE the resolver and issues zero queries', async () => {
  const calls: unknown[] = [];
  const client = countingClient();
  const result = await composeMandatoryOrientationProjection(
    { projectId: PROJECT_ID, client },
    {
      env: { NOUS_MANDATORY_CONTEXT_ORIENTATION_ENABLED: 'false' },
      resolveSnapshot: resolverStub(okSnapshot(), calls),
    },
  );
  assert.equal(result, null);
  // The resolver was never reached, and no statement crossed the client.
  assert.deepEqual(calls, []);
  assert.deepEqual(client.queries, []);
});

test('an unset flag is disabled even when a real overview and client are supplied', async () => {
  const calls: unknown[] = [];
  const result = await composeMandatoryOrientationProjection(
    { projectId: PROJECT_ID, databaseUrl: 'postgres://unused' },
    { env: { NOUS_MANDATORY_CONTEXT_ORIENTATION_ENABLED: 'false' }, resolveSnapshot: resolverStub(okSnapshot(), calls) },
  );
  assert.equal(result, null);
  assert.deepEqual(calls, []);
});

// ---------------------------------------------------------------------------
// The enabled path publishes the ACTUAL compiled orientation, not a summary
// ---------------------------------------------------------------------------

test('the enabled path compiles the four required kinds and carries EVERY compiled field', async () => {
  const result = await composeMandatoryOrientationProjection(
    { projectId: PROJECT_ID, client: countingClient() },
    {
      env: { NOUS_MANDATORY_CONTEXT_ORIENTATION_ENABLED: 'true' },
      resolveSnapshot: resolverStub(okSnapshot()),
    },
  );
  assert.notEqual(result, null);
  if (!result) throw new Error('unreachable');

  // The projection is a CLOSED wrapper: watermark plus the whole compiled body.
  assert.deepEqual(Object.keys(result).sort(), [...MANDATORY_ORIENTATION_PROJECTION_KEYS].sort());
  assert.equal(result.contractVersion, MANDATORY_ORIENTATION_PROJECTION_CONTRACT);
  // The exact decimal watermark, never narrowed through a JS number.
  assert.equal(result.watermark, WATERMARK);
  assert.equal(typeof result.watermark, 'string');

  // EVERY CompiledOrientation key crosses — this is the whole point of #462.
  const compiled = result.compiled as Record<string, unknown>;
  assert.deepEqual(Object.keys(compiled).sort(), [...COMPILED_ORIENTATION_KEYS].sort());
  assert.equal(compiled.contractVersion, ORIENTATION_COMPILER_CONTRACT);
  assert.equal(compiled.purpose, 'orientation');
  assert.equal(compiled.projectId, PROJECT_ID);
  // The resolver's digest is PRESERVED, never recomputed.
  assert.equal(compiled.sourceStateDigest, SOURCE_STATE_DIGEST);

  // Records actually arrive. A count-only projection would deliver no context.
  const records = compiled.records as Array<Record<string, unknown>>;
  assert.equal(Array.isArray(records), true);
  assert.equal(records.length, 4);
  assert.equal(compiled.selectedCount, 4);
  for (const record of records) {
    assert.deepEqual(Object.keys(record).sort(), [...ORIENTATION_RECORD_KEYS].sort());
    assert.equal(record.projectId, PROJECT_ID);
  }
  assert.deepEqual(
    records.map((record) => record.recordId).sort(),
    ['rec-accept', 'rec-scope', 'rec-stop', 'rec-task'],
  );
});

test('records are metadata only — no prose, body, prompt, path, or source text', async () => {
  const result = await composeMandatoryOrientationProjection(
    { projectId: PROJECT_ID, client: countingClient() },
    {
      env: { NOUS_MANDATORY_CONTEXT_ORIENTATION_ENABLED: 'true' },
      resolveSnapshot: resolverStub(okSnapshot()),
    },
  );
  if (!result) throw new Error('unreachable');
  const serialized = JSON.stringify(result);
  assert.doesNotMatch(serialized, /prompt|statement|body|sourceText|filePath|transcript|rationale/i);
  // Ledger-only provenance and idempotency timestamps never cross either.
  assert.doesNotMatch(serialized, /idempotencyKey|sourceEventId|sourceProvenance|occurredAt|receivedAt/);
});

test('the compiled digest is deterministic for one unchanged source state', async () => {
  const compose = () => composeMandatoryOrientationProjection(
    { projectId: PROJECT_ID, client: countingClient() },
    {
      env: { NOUS_MANDATORY_CONTEXT_ORIENTATION_ENABLED: 'true' },
      // A DIFFERENT caller order each time: the compiler's canonical order must
      // absorb it, or the published digest would fork on arrival order alone.
      resolveSnapshot: resolverStub(okSnapshot([...requiredSources()].reverse())),
    },
  );
  const first = await compose();
  const second = await composeMandatoryOrientationProjection(
    { projectId: PROJECT_ID, client: countingClient() },
    {
      env: { NOUS_MANDATORY_CONTEXT_ORIENTATION_ENABLED: 'true' },
      resolveSnapshot: resolverStub(okSnapshot()),
    },
  );
  if (!first || !second) throw new Error('unreachable');
  assert.equal(first.compiled.digest, second.compiled.digest);
  assert.equal(JSON.stringify(first), JSON.stringify(second));
});

// ---------------------------------------------------------------------------
// Refusal — no partial projection ever survives
// ---------------------------------------------------------------------------

test('a missing required kind fails closed with no projection', async () => {
  for (const omitted of ['active_task', 'acceptance_criterion', 'scope_bound', 'stop_condition']) {
    const result = await composeMandatoryOrientationProjection(
      { projectId: PROJECT_ID, client: countingClient() },
      {
        env: { NOUS_MANDATORY_CONTEXT_ORIENTATION_ENABLED: 'true' },
        resolveSnapshot: resolverStub(
          okSnapshot(requiredSources().filter((entry) => entry.kind !== omitted)),
        ),
      },
    );
    assert.equal(result, false, `missing ${omitted} must refuse the lane`);
  }
});

test('a stale or unavailable required kind fails closed', async () => {
  for (const availability of ['stale', 'unavailable']) {
    const sources = requiredSources();
    sources[1] = { ...sources[1], availability };
    const result = await composeMandatoryOrientationProjection(
      { projectId: PROJECT_ID, client: countingClient() },
      {
        env: { NOUS_MANDATORY_CONTEXT_ORIENTATION_ENABLED: 'true' },
        resolveSnapshot: resolverStub(okSnapshot(sources)),
      },
    );
    assert.equal(result, false, `${availability} required kind must refuse`);
  }
});

test('a resolver refusal is a lane refusal, never a null lane skip', async () => {
  for (const error of ['invalid_project_id', 'source_limit_exceeded', 'mandatory_context_resolution_failed']) {
    const result = await composeMandatoryOrientationProjection(
      { projectId: PROJECT_ID, client: countingClient() },
      {
        env: { NOUS_MANDATORY_CONTEXT_ORIENTATION_ENABLED: 'true' },
        resolveSnapshot: resolverStub({ ok: false, error }),
      },
    );
    // `false` is REFUSAL. `null` is "lane disabled" and would silently downgrade
    // a resolver failure into ordinary behavior.
    assert.equal(result, false, error);
    assert.notEqual(result, null);
  }
});

test('a resolver that throws refuses the lane rather than escaping', async () => {
  const result = await composeMandatoryOrientationProjection(
    { projectId: PROJECT_ID, client: countingClient() },
    {
      env: { NOUS_MANDATORY_CONTEXT_ORIENTATION_ENABLED: 'true' },
      resolveSnapshot: async () => { throw new Error('connection reset'); },
    },
  );
  assert.equal(result, false);
});

test('a cross-project source refuses rather than being dropped for isolation', async () => {
  const sources = requiredSources();
  sources[0] = { ...sources[0], projectId: OTHER_PROJECT_ID };
  const result = await composeMandatoryOrientationProjection(
    { projectId: PROJECT_ID, client: countingClient() },
    {
      env: { NOUS_MANDATORY_CONTEXT_ORIENTATION_ENABLED: 'true' },
      resolveSnapshot: resolverStub(okSnapshot(sources)),
    },
  );
  assert.equal(result, false);
});

// ---------------------------------------------------------------------------
// Budget — 224 + 32 = 256, and the compiler alone owns selection
// ---------------------------------------------------------------------------

test('the source ceiling is the compiler ceiling minus the reserved K4 maximum', () => {
  assert.equal(MANDATORY_ORIENTATION_SOURCE_MAX, 224);
  assert.equal(OVERVIEW_ITEM_MAX, 32);
  assert.equal(ORIENTATION_RECORD_MAX, 256);
  assert.equal(MANDATORY_ORIENTATION_SOURCE_MAX + OVERVIEW_ITEM_MAX, ORIENTATION_RECORD_MAX);
  // The store's own derivation must agree, or the two ceilings have drifted.
  assert.equal(MANDATORY_CONTEXT_SOURCE_MAX, MANDATORY_ORIENTATION_SOURCE_MAX);
});

const filler = (count: number) => Array.from({ length: count }, (_unused, index) => source({
  kind: 'blocker',
  recordId: `rec-blocker-${index}`,
  digest: digest(String(index % 10)),
}));

test('a 225-source snapshot refuses at the COUNT bound, never trimmed', async () => {
  const over = await composeMandatoryOrientationProjection(
    { projectId: PROJECT_ID, client: countingClient() },
    {
      env: { NOUS_MANDATORY_CONTEXT_ORIENTATION_ENABLED: 'true' },
      resolveSnapshot: resolverStub(okSnapshot([
        ...requiredSources(),
        ...filler(MANDATORY_ORIENTATION_SOURCE_MAX - 3),
      ])),
    },
  );
  assert.equal(over, false, '225 sources must refuse, never trim');
});

test('exactly 224 sources pass the count bound and then overflow on BYTES, fail-closed', async () => {
  // Count and bytes are different axes. 224 is admitted by the provider's count
  // ceiling, and the resulting P0-only selection is about 49 KiB — past the
  // compiler's byte bound. Every mandatory record is P0, so no optional tier can
  // be surrendered, and the honest answer is `context_overflow`.
  //
  // This is the ratified refusal, not a defect: an orientation too large to
  // execute must be reported as such rather than quietly cut down to fit.
  const exact = await composeMandatoryOrientationProjection(
    { projectId: PROJECT_ID, client: countingClient() },
    {
      env: { NOUS_MANDATORY_CONTEXT_ORIENTATION_ENABLED: 'true' },
      resolveSnapshot: resolverStub(okSnapshot([
        ...requiredSources(),
        ...filler(MANDATORY_ORIENTATION_SOURCE_MAX - 4),
      ])),
    },
  );
  assert.equal(exact, false);
  assert.notEqual(exact, null, 'an overflow is a refusal, never a disabled lane');
});

test('a selection inside the byte bound compiles every record it was given', async () => {
  const count = 40;
  const result = await composeMandatoryOrientationProjection(
    { projectId: PROJECT_ID, client: countingClient() },
    {
      env: { NOUS_MANDATORY_CONTEXT_ORIENTATION_ENABLED: 'true' },
      resolveSnapshot: resolverStub(okSnapshot([...requiredSources(), ...filler(count)])),
    },
  );
  assert.notEqual(result, false);
  assert.notEqual(result, null);
  if (!result) throw new Error('unreachable');
  // Nothing was dropped: no second budget trimmed the compiler's selection.
  assert.equal(result.compiled.records.length, count + 4);
  assert.equal(result.compiled.selectedCount, count + 4);
  assert.equal(result.compiled.droppedOptionalCount, 0);
});

test('the composer applies no second byte truncation to compiled records', () => {
  // The compiler owns record/byte selection and `context_overflow` outright.
  // A slice, a substring, or a second budget here would silently execute a
  // truncated contract the compiler already declared whole.
  const code = SOURCE.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  assert.doesNotMatch(code, /\.slice\(|\.substring\(|\.splice\(|truncat/i);
  // Byte measurement is legitimate only as a REFUSAL bound, never as a trim.
  // The seam passes the compiler's ratified default and lets the compiler
  // decide; it never re-measures the compiled body afterwards.
  assert.equal(MANDATORY_ORIENTATION_COMPILED_MAX_BYTES, 16 * 1024);
});

test('compiler overflow refuses the whole projection', async () => {
  // 224 mandatory P0 records whose serialized form exceeds a small bound. Every
  // droppable tier is empty, so the compiler answers `context_overflow` — and a
  // refusal must publish nothing at all.
  const many = Array.from({ length: MANDATORY_ORIENTATION_SOURCE_MAX - 4 }, (_unused, index) => source({
    kind: 'blocker',
    recordId: `rec-blocker-${'x'.repeat(120)}-${index}`,
    digest: digest(String(index % 10)),
  }));
  const result = await composeMandatoryOrientationProjection(
    { projectId: PROJECT_ID, client: countingClient() },
    {
      env: { NOUS_MANDATORY_CONTEXT_ORIENTATION_ENABLED: 'true' },
      resolveSnapshot: resolverStub(okSnapshot([...requiredSources(), ...many])),
      maxBytes: 1_024,
    },
  );
  assert.equal(result, false);
});

// ---------------------------------------------------------------------------
// K4 P2 mapping — optional, and only when already resolved
// ---------------------------------------------------------------------------

test('an absent K4 overview still compiles the mandatory floor alone', async () => {
  const result = await composeMandatoryOrientationProjection(
    { projectId: PROJECT_ID, client: countingClient() },
    {
      env: { NOUS_MANDATORY_CONTEXT_ORIENTATION_ENABLED: 'true' },
      resolveSnapshot: resolverStub(okSnapshot()),
      knowledgeOverview: undefined,
    },
  );
  if (!result) throw new Error('unreachable');
  assert.equal(result.compiled.records.length, 4);
  // Nothing sits above P0: no K4 overview was available to map.
  assert.equal(result.compiled.records.every((record) => record.priority === 'P0'), true);
});

test('a malformed K4 overview refuses the lane rather than silently dropping P2', async () => {
  const result = await composeMandatoryOrientationProjection(
    { projectId: PROJECT_ID, client: countingClient() },
    {
      env: { NOUS_MANDATORY_CONTEXT_ORIENTATION_ENABLED: 'true' },
      resolveSnapshot: resolverStub(okSnapshot()),
      knowledgeOverview: { contractVersion: 'knowledge_overview/v2', bogus: true },
    },
  );
  assert.equal(result, false);
});

// ---------------------------------------------------------------------------
// Runtime validation — hostile input, fail closed
// ---------------------------------------------------------------------------

test('the published projection validates, and hostile shapes fail closed', async () => {
  const result = await composeMandatoryOrientationProjection(
    { projectId: PROJECT_ID, client: countingClient() },
    {
      env: { NOUS_MANDATORY_CONTEXT_ORIENTATION_ENABLED: 'true' },
      resolveSnapshot: resolverStub(okSnapshot()),
    },
  );
  if (!result) throw new Error('unreachable');
  assert.equal(validateMandatoryOrientationProjection(result, PROJECT_ID), true);
  // Bound to ITS project: another project's compiled body is not this orientation.
  assert.equal(validateMandatoryOrientationProjection(result, OTHER_PROJECT_ID), false);

  const clone = () => JSON.parse(JSON.stringify(result));

  for (const mutate of [
    (value: any) => { delete value.compiled; },
    (value: any) => { delete value.watermark; },
    (value: any) => { value.extra = 'injected'; },
    (value: any) => { value.contractVersion = 'other/v1'; },
    (value: any) => { value.watermark = 1; },
    (value: any) => { value.watermark = '01'; },
    (value: any) => { value.watermark = '-1'; },
    (value: any) => { delete value.compiled.records; },
    (value: any) => { value.compiled.records = null; },
    (value: any) => { value.compiled.records[0].prompt = 'raw body'; },
    (value: any) => { delete value.compiled.digest; },
    (value: any) => { value.compiled.digest = 'not-a-digest'; },
    (value: any) => { value.compiled.purpose = 'task'; },
    (value: any) => { value.compiled.projectId = OTHER_PROJECT_ID; },
    (value: any) => { value.compiled.records[0].projectId = OTHER_PROJECT_ID; },
    (value: any) => { value.compiled.sourceStateDigest = 'nope'; },
    (value: any) => { value.compiled.selectedCount = 999; },
    (value: any) => { value.compiled.records[0].priority = 'P9'; },
    (value: any) => { value.compiled.records[0].authorityClass = 'invented'; },
    (value: any) => { value.compiled.records[0].inclusionReasons = []; },
    (value: any) => { value.compiled.records[0].inclusionReasons = ['not_a_reason']; },
  ]) {
    const candidate = clone();
    mutate(candidate);
    assert.equal(
      validateMandatoryOrientationProjection(candidate, PROJECT_ID),
      false,
      JSON.stringify(candidate).slice(0, 120),
    );
  }
});

test('the validator is total against hostile proxies and non-objects', () => {
  for (const hostile of [null, undefined, 0, '', [], () => undefined, Symbol('x')]) {
    assert.equal(validateMandatoryOrientationProjection(hostile as never, PROJECT_ID), false);
  }
  const revoked = Proxy.revocable({}, {});
  revoked.revoke();
  assert.equal(validateMandatoryOrientationProjection(revoked.proxy as never, PROJECT_ID), false);
  const throwingKeys = new Proxy({}, { ownKeys: () => { throw new Error('hostile'); } });
  assert.equal(validateMandatoryOrientationProjection(throwingKeys as never, PROJECT_ID), false);
});

// ---------------------------------------------------------------------------
// Source posture
// ---------------------------------------------------------------------------

test('the composer holds no raw sink and restores no capsule builder', () => {
  const code = SOURCE.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  assert.doesNotMatch(code, /task-capsule|taskCapsule|TaskCapsule|capsule-builder/i);
  const fields = code.replace(/(['"`])(?:\\.|(?!\1)[^\\])*\1(?!\s*:)/g, "''");
  assert.doesNotMatch(fields, /\b(prompt|transcript|stdout|stderr|secret|body|sourceText)\b/i);
});
