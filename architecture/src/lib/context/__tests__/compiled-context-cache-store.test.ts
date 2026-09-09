import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  COMPILED_CONTEXT_CACHE_COLUMNS,
  COMPILED_CONTEXT_PAYLOAD_MAX_BYTES,
  compiledContextOutputDigest,
  readCompiledContextCacheEntry,
  writeCompiledContextCacheEntry,
  type CompiledContextCacheRowInput,
} from '../compiled-context-cache-store.js';

const KEY = 'a'.repeat(64);
// The `sha256:`-prefixed label the mandatory-context authority emits.
const HEX_S = `sha256:${'b'.repeat(64)}`;

function payloadOf(value: unknown): string {
  return JSON.stringify(value);
}

function rowInput(
  overrides: Partial<CompiledContextCacheRowInput> = {},
): CompiledContextCacheRowInput {
  const payload = overrides.payload ?? payloadOf({ contractVersion: 'context_task/v1', records: [] });
  return {
    cacheKey: KEY,
    keySchemaVersion: 'compiled-context-cache-key/v2',
    projectId: 'project-1',
    bindingGeneration: 1,
    purpose: 'task',
    scopeId: 'task-1', capsuleId: 'capsule-1', dependencyDigest: 'd'.repeat(64),
    capsuleGeneration: 1,
    sourceStateDigest: HEX_S,
    compilerVersion: '1',
    rendererVersion: '1',
    limitsProfile: 'task:100000:100000',
    manifest: [
      { projectId: 'project-1', priority: 'P0' as const, authorityClass: 'lifecycle_state' as const, state: 'current' as const, recordId: 'record-1', version: 1, digest: 'c'.repeat(64), inclusionReasons: ['active_task'] },
    ],
    payload,
    outputDigest: compiledContextOutputDigest(payload),
    ...overrides,
  };
}

type Call = { sql: string; params: unknown[] };

function fakeClient(responses: Array<{ rows: any[]; rowCount?: number }>) {
  const calls: Call[] = [];
  let index = 0;
  return {
    calls,
    client: {
      async query(sql: string, params: unknown[] = []) {
        calls.push({ sql, params });
        const next = responses[index] ?? { rows: [], rowCount: 0 };
        index += 1;
        return next;
      },
    },
  };
}

test('the output digest is lowercase sha256 over the exact payload bytes', () => {
  const payload = '{"a":1}';
  assert.equal(
    compiledContextOutputDigest(payload),
    createHash('sha256').update(payload, 'utf8').digest('hex'),
  );
  assert.match(compiledContextOutputDigest(payload), /^[0-9a-f]{64}$/);
});

test('the durable column list is frozen, closed, and names no raw-data sink', () => {
  assert.ok(Object.isFrozen(COMPILED_CONTEXT_CACHE_COLUMNS));
  const forbidden = ['raw', 'body', 'prompt', 'transcript', 'stdout', 'stderr', 'secret', 'token', 'path'];
  for (const column of COMPILED_CONTEXT_CACHE_COLUMNS) {
    for (const word of forbidden) {
      assert.ok(!column.includes(word), `${column} names a forbidden durable sink`);
    }
  }
  assert.ok(COMPILED_CONTEXT_CACHE_COLUMNS.includes('output_digest'));
  assert.ok(COMPILED_CONTEXT_CACHE_COLUMNS.includes('manifest'));
});

test('a write inserts idempotently and never overwrites an existing row', async () => {
  const { client, calls } = fakeClient([{ rows: [{ inserted: true }], rowCount: 1 }]);
  const result = await writeCompiledContextCacheEntry(rowInput(), { client });

  assert.equal(result.ok, true, JSON.stringify(result));
  if (result.ok) assert.equal(result.status, 'inserted');
  const insert = calls.find((call) => call.sql.includes('INSERT INTO'));
  assert.ok(insert);
  assert.match(insert.sql, /ON CONFLICT \(cache_key\) DO NOTHING/);
  assert.ok(!/DO UPDATE/i.test(insert.sql), 'a cache write must never overwrite a committed row');
});

test('a losing concurrent insert reads the committed row and accepts an equal digest', async () => {
  const input = rowInput();
  const { client } = fakeClient([
    { rows: [], rowCount: 0 },
    { rows: [{ output_digest: input.outputDigest, payload: input.payload }], rowCount: 1 },
  ]);
  const result = await writeCompiledContextCacheEntry(input, { client });

  assert.equal(result.ok, true, JSON.stringify(result));
  if (result.ok) assert.equal(result.status, 'deduped');
});

test('a different output for the same key is a deterministic compilation conflict, not an overwrite', async () => {
  const input = rowInput();
  const other = payloadOf({ contractVersion: 'context_task/v1', records: ['different'] });
  const { client, calls } = fakeClient([
    { rows: [], rowCount: 0 },
    { rows: [{ output_digest: compiledContextOutputDigest(other), payload: other }], rowCount: 1 },
  ]);
  const result = await writeCompiledContextCacheEntry(input, { client });

  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error, 'deterministic_compilation_conflict');
  assert.ok(!calls.some((call) => /UPDATE|DELETE/i.test(call.sql)), 'a conflict must not mutate the committed row');
});

test('a payload whose digest does not match its bytes is refused before any query', async () => {
  const { client, calls } = fakeClient([]);
  const result = await writeCompiledContextCacheEntry(
    rowInput({ outputDigest: 'd'.repeat(64) }),
    { client },
  );

  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error, 'output_digest_mismatch');
  assert.equal(calls.length, 0, 'a corrupt candidate must never reach the database');
});

test('an oversized payload is refused rather than truncated into the cache', async () => {
  const { client, calls } = fakeClient([]);
  const huge = 'x'.repeat(COMPILED_CONTEXT_PAYLOAD_MAX_BYTES + 1);
  const result = await writeCompiledContextCacheEntry(
    rowInput({ payload: huge, outputDigest: compiledContextOutputDigest(huge) }),
    { client },
  );

  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error, 'payload_too_large');
  assert.equal(calls.length, 0);
});

test('a read verifies output digest and byte count before returning a hit', async () => {
  const input = rowInput();
  const { client } = fakeClient([
    {
      rows: [
        {
          cache_key: input.cacheKey,
          key_schema_version: input.keySchemaVersion,
          project_id: input.projectId,
          binding_generation: 1,
          purpose: input.purpose,
          scope_id: input.scopeId, capsule_id: input.capsuleId, dependency_digest: input.dependencyDigest,
          capsule_generation: 1,
          source_state_digest: input.sourceStateDigest,
          compiler_version: input.compilerVersion,
          renderer_version: input.rendererVersion,
          limits_profile: input.limitsProfile,
          manifest: input.manifest,
          manifest_entry_count: 1,
          payload: input.payload,
          output_digest: input.outputDigest,
          output_bytes: Buffer.byteLength(input.payload, 'utf8'),
        },
      ],
      rowCount: 1,
    },
  ]);

  const result = await readCompiledContextCacheEntry(input.cacheKey, { client });
  assert.equal(result.ok, true, JSON.stringify(result));
  if (result.ok && result.status === 'hit') {
    assert.equal(result.entry.payload, input.payload);
    assert.equal(result.entry.outputDigest, input.outputDigest);
  } else {
    assert.fail('expected a verified hit');
  }
});

test('a corrupt stored row is rejected as a miss and never returned as a hit', async () => {
  const input = rowInput();
  const tampered = payloadOf({ contractVersion: 'context_task/v1', records: ['tampered'] });
  const { client } = fakeClient([
    {
      rows: [
        {
          cache_key: input.cacheKey,
          key_schema_version: input.keySchemaVersion,
          project_id: input.projectId,
          binding_generation: 1,
          purpose: input.purpose,
          scope_id: input.scopeId, capsule_id: input.capsuleId, dependency_digest: input.dependencyDigest,
          capsule_generation: 1,
          source_state_digest: input.sourceStateDigest,
          compiler_version: input.compilerVersion,
          renderer_version: input.rendererVersion,
          limits_profile: input.limitsProfile,
          manifest: input.manifest,
          manifest_entry_count: 1,
          // Payload no longer matches the stored digest.
          payload: tampered,
          output_digest: input.outputDigest,
          output_bytes: Buffer.byteLength(tampered, 'utf8'),
        },
      ],
      rowCount: 1,
    },
  ]);

  const result = await readCompiledContextCacheEntry(input.cacheKey, { client });
  assert.equal(result.ok, true, JSON.stringify(result));
  if (result.ok) {
    assert.equal(result.status, 'corrupt');
    if (result.status === 'corrupt') {
      assert.equal(result.reason, 'output_digest_mismatch');
    }
  }
});

test('a row whose byte count disagrees with its payload is rejected as corrupt', async () => {
  const input = rowInput();
  const { client } = fakeClient([
    {
      rows: [
        {
          cache_key: input.cacheKey,
          key_schema_version: input.keySchemaVersion,
          project_id: input.projectId,
          binding_generation: 1,
          purpose: input.purpose,
          scope_id: input.scopeId, capsule_id: input.capsuleId, dependency_digest: input.dependencyDigest,
          capsule_generation: 1,
          source_state_digest: input.sourceStateDigest,
          compiler_version: input.compilerVersion,
          renderer_version: input.rendererVersion,
          limits_profile: input.limitsProfile,
          manifest: input.manifest,
          manifest_entry_count: 1,
          payload: input.payload,
          output_digest: input.outputDigest,
          output_bytes: 999_999,
        },
      ],
      rowCount: 1,
    },
  ]);

  const result = await readCompiledContextCacheEntry(input.cacheKey, { client });
  assert.equal(result.ok, true);
  if (result.ok && result.status === 'corrupt') {
    assert.equal(result.reason, 'output_bytes_mismatch');
  } else {
    assert.fail('expected a corrupt rejection');
  }
});

test('a row carrying a retired key schema version is rejected rather than served', async () => {
  const input = rowInput();
  const { client } = fakeClient([
    {
      rows: [
        {
          cache_key: input.cacheKey,
          key_schema_version: 'compiled-context-cache-key/v0',
          project_id: input.projectId,
          binding_generation: 1,
          purpose: input.purpose,
          scope_id: input.scopeId, capsule_id: input.capsuleId, dependency_digest: input.dependencyDigest,
          capsule_generation: 1,
          source_state_digest: input.sourceStateDigest,
          compiler_version: input.compilerVersion,
          renderer_version: input.rendererVersion,
          limits_profile: input.limitsProfile,
          manifest: input.manifest,
          manifest_entry_count: 1,
          payload: input.payload,
          output_digest: input.outputDigest,
          output_bytes: Buffer.byteLength(input.payload, 'utf8'),
        },
      ],
      rowCount: 1,
    },
  ]);

  const result = await readCompiledContextCacheEntry(input.cacheKey, { client });
  assert.equal(result.ok, true);
  if (result.ok && result.status === 'corrupt') {
    assert.equal(result.reason, 'key_schema_version_retired');
  } else {
    assert.fail('expected a retired-version rejection');
  }
});

test('every manifest entry is validated for reason vocabulary and reason count', async () => {
  const { client, calls } = fakeClient([]);
  const good = { projectId: 'project-1', priority: 'P0' as const, authorityClass: 'lifecycle_state' as const, state: 'current' as const, recordId: 'record-1', version: 1, digest: 'c'.repeat(64), inclusionReasons: ['active_task'] };

  // A second entry that is malformed must be caught, not skipped after the first passes.
  const badReasonToken = await writeCompiledContextCacheEntry(
    rowInput({
      manifest: [good, { ...good, recordId: 'record-2', inclusionReasons: ['Not A Token'] }],
    }),
    { client },
  );
  assert.equal(badReasonToken.ok, false);
  if (!badReasonToken.ok) assert.equal(badReasonToken.error, 'invalid_manifest');

  const tooManyReasons = await writeCompiledContextCacheEntry(
    rowInput({
      manifest: [{ ...good, inclusionReasons: Array.from({ length: 17 }, () => 'active_task') }],
    }),
    { client },
  );
  assert.equal(tooManyReasons.ok, false);
  if (!tooManyReasons.ok) assert.equal(tooManyReasons.error, 'invalid_manifest');

  const negativeVersion = await writeCompiledContextCacheEntry(
    rowInput({ manifest: [{ ...good, version: -1 }] }),
    { client },
  );
  assert.equal(negativeVersion.ok, false);
  if (!negativeVersion.ok) assert.equal(negativeVersion.error, 'invalid_manifest');

  assert.equal(calls.length, 0, 'no malformed manifest may reach the database');
});

test('a limits profile carrying characters outside the bounded token charset is refused', async () => {
  const { client, calls } = fakeClient([]);
  for (const bad of ['task:100000:100000 ', 'task:100000:100000\n', "task';DROP", 'task:100\u0000']) {
    const result = await writeCompiledContextCacheEntry(rowInput({ limitsProfile: bad }), { client });
    assert.equal(result.ok, false, bad);
    if (!result.ok) assert.equal(result.error, 'invalid_limits_profile');
  }
  assert.equal(calls.length, 0);
});

test('a write only ever states the CURRENT key schema version', async () => {
  const { client, calls } = fakeClient([]);
  const result = await writeCompiledContextCacheEntry(
    rowInput({ keySchemaVersion: 'compiled-context-cache-key/v0' }),
    { client },
  );
  assert.equal(result.ok, false, 'a retired schema version must never be written');
  if (!result.ok) assert.equal(result.error, 'invalid_key_schema_version');
  assert.equal(calls.length, 0);
});

/** A stored row whose manifest column is replaced by `manifest`. */
function rowWithManifest(manifest: unknown) {
  const input = rowInput();
  return {
    cache_key: input.cacheKey,
    key_schema_version: input.keySchemaVersion,
    project_id: input.projectId,
    binding_generation: 1,
    purpose: input.purpose,
    scope_id: input.scopeId, capsule_id: input.capsuleId, dependency_digest: input.dependencyDigest,
    capsule_generation: 1,
    source_state_digest: input.sourceStateDigest,
    compiler_version: input.compilerVersion,
    renderer_version: input.rendererVersion,
    limits_profile: input.limitsProfile,
    manifest,
    manifest_entry_count: Array.isArray(manifest) ? manifest.length : 1,
    payload: input.payload,
    output_digest: input.outputDigest,
    output_bytes: Buffer.byteLength(input.payload, 'utf8'),
  };
}

test('a stored manifest is validated on READ against the same ceilings as on write', async () => {
  const good = { projectId: 'project-1', priority: 'P0' as const, authorityClass: 'lifecycle_state' as const, state: 'current' as const, recordId: 'record-1', version: 1, digest: 'c'.repeat(64), inclusionReasons: ['active_task'] };
  // Each of these WROTE successfully under some earlier/looser rule, or was
  // edited in place. A read that accepts what a write refuses lets exactly that
  // drift be served back as authority-shaped truth.
  const corrupt: Array<[string, unknown]> = [
    ['empty manifest', []],
    ['bad record digest', [{ ...good, digest: 'zz' }]],
    ['uppercase record digest', [{ ...good, digest: 'C'.repeat(64) }]],
    ['non-integer version', [{ ...good, version: 1.5 }]],
    ['negative version', [{ ...good, version: -1 }]],
    ['unbounded recordId', [{ ...good, recordId: 'x'.repeat(161) }]],
    ['recordId outside the charset', [{ ...good, recordId: 'has space' }]],
    ['empty inclusion reasons', [{ ...good, inclusionReasons: [] }]],
    ['non-token inclusion reason', [{ ...good, inclusionReasons: ['Not A Token'] }]],
    ['too many inclusion reasons', [{ ...good, inclusionReasons: Array.from({ length: 17 }, () => 'active_task') }]],
    ['over the entry ceiling', Array.from({ length: 385 }, (_, i) => ({ ...good, recordId: `record-${i}` }))],
    ['a malformed entry hiding behind a valid one', [good, { ...good, recordId: 'record-2', digest: 'nope' }]],
  ];

  for (const [label, manifest] of corrupt) {
    const { client } = fakeClient([{ rows: [rowWithManifest(manifest)], rowCount: 1 }]);
    const result = await readCompiledContextCacheEntry(KEY, { client });
    assert.equal(result.ok, true, label);
    if (result.ok && result.status === 'corrupt') {
      assert.equal(result.reason, 'manifest_malformed', label);
    } else {
      assert.fail(`${label}: expected a corrupt rejection, got ${JSON.stringify(result)}`);
    }
  }
});

test('a legal stored manifest at the ceilings is still served as a hit', async () => {
  // The read bound must refuse what the write bound refuses and admit what it
  // admits — a read stricter than the write would silently void legal rows.
  const atCeiling = Array.from({ length: 384 }, (_, index) => ({
    projectId: 'project-1', priority: 'P0' as const,
    authorityClass: 'lifecycle_state' as const, state: 'current' as const,
    recordId: `record-${index}`,
    version: 0,
    digest: 'c'.repeat(64),
    inclusionReasons: Array.from({ length: 16 }, () => 'active_task'),
  }));
  const { client } = fakeClient([{ rows: [rowWithManifest(atCeiling)], rowCount: 1 }]);
  const result = await readCompiledContextCacheEntry(KEY, { client });
  assert.equal(result.ok, true);
  if (result.ok && result.status === 'hit') {
    assert.equal(result.entry.manifest.length, 384);
    assert.equal(result.entry.manifest[0]?.inclusionReasons.length, 16);
  } else {
    assert.fail(`expected a hit, got ${JSON.stringify(result)}`);
  }
});

test('a row carrying a malformed identity is corrupt rather than a hit', async () => {
  // These are the nine fields the caller compares against live authority. An
  // unvalidated identity could only ever fail that comparison, so surfacing it
  // as a hit-shaped value would hide a durable defect behind a silent recompile.
  const malformed: Array<[string, Record<string, unknown>]> = [
    ['project_id', { project_id: 'has space' }],
    ['scope_id', { scope_id: '' }],
    ['purpose', { purpose: 'resume' }],
    ['binding_generation', { binding_generation: -1 }],
    ['capsule_generation', { capsule_generation: 1.5 }],
    ['source_state_digest', { source_state_digest: 'c'.repeat(64) }],
    ['compiler_version', { compiler_version: '' }],
    ['renderer_version', { renderer_version: 'x'.repeat(65) }],
    ['limits_profile', { limits_profile: 'task:1 ' }],
  ];

  for (const [label, override] of malformed) {
    const { client } = fakeClient([
      { rows: [{ ...rowWithManifest(rowInput().manifest), ...override }], rowCount: 1 },
    ]);
    const result = await readCompiledContextCacheEntry(KEY, { client });
    assert.equal(result.ok, true, label);
    if (result.ok && result.status === 'corrupt') {
      assert.equal(result.reason, 'identity_malformed', label);
    } else {
      assert.fail(`${label}: expected a corrupt rejection, got ${JSON.stringify(result)}`);
    }
  }
});

test('a manifest arriving as malformed JSON text is corrupt, never a thrown leak', async () => {
  // node-postgres hands back a parsed object for jsonb, which is the production
  // path. A string only appears if the column is ever read as text, and a
  // JSON.parse throw there must still be reported as corruption rather than
  // escaping as an exception the caller never expected.
  const { client } = fakeClient([{ rows: [rowWithManifest('{not json')], rowCount: 1 }]);
  const result = await readCompiledContextCacheEntry(KEY, { client });
  assert.equal(result.ok, true);
  if (result.ok && result.status === 'corrupt') {
    assert.equal(result.reason, 'manifest_malformed');
  } else {
    assert.fail(`expected a corrupt rejection, got ${JSON.stringify(result)}`);
  }
});

test('an absent row is a plain miss', async () => {
  const { client } = fakeClient([{ rows: [], rowCount: 0 }]);
  const result = await readCompiledContextCacheEntry(KEY, { client });
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.status, 'miss');
});

test('a malformed cache key is refused without touching the database', async () => {
  const { client, calls } = fakeClient([]);
  const result = await readCompiledContextCacheEntry('not-a-key', { client });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error, 'invalid_cache_key');
  assert.equal(calls.length, 0);
});

test('reads are parameterized and never interpolate the key into SQL text', async () => {
  const { client, calls } = fakeClient([{ rows: [], rowCount: 0 }]);
  await readCompiledContextCacheEntry(KEY, { client });
  const select = calls.find((call) => call.sql.includes('SELECT'));
  assert.ok(select);
  assert.ok(!select.sql.includes(KEY), 'the key must travel as a bound parameter');
  assert.deepEqual(select.params, [KEY]);
});

test('a database failure surfaces as a bounded cache error, never as a thrown leak', async () => {
  const failing = {
    async query() {
      throw new Error('connection terminated unexpectedly at 127.0.0.1:55433 password=hunter2');
    },
  };
  const read = await readCompiledContextCacheEntry(KEY, { client: failing });
  assert.equal(read.ok, false);
  if (!read.ok) {
    assert.equal(read.error, 'compiled_context_cache_read_failed');
    assert.ok(!JSON.stringify(read).includes('hunter2'), 'raw driver detail must not leak');
  }

  const write = await writeCompiledContextCacheEntry(rowInput(), { client: failing });
  assert.equal(write.ok, false);
  if (!write.ok) assert.equal(write.error, 'compiled_context_cache_write_failed');
});
