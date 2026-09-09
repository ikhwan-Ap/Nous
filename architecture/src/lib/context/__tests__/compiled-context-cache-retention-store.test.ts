import test from 'node:test';
import assert from 'node:assert/strict';
import {
  executeCompiledContextCacheRetention,
  type CompiledContextCacheRetentionExecutionInput,
} from '../compiled-context-cache-retention-store.js';

const KEY_A = 'a'.repeat(64);
const KEY_B = 'b'.repeat(64);

function input(
  overrides: Partial<CompiledContextCacheRetentionExecutionInput> = {},
): CompiledContextCacheRetentionExecutionInput {
  return {
    projectId: 'project-1',
    cacheKeys: [KEY_A, KEY_B],
    ...overrides,
  };
}

type Call = { sql: string; params: unknown[] };

function fakeClient(response: { rows: any[]; rowCount?: number }) {
  const calls: Call[] = [];
  return {
    calls,
    client: {
      async query(sql: string, params: unknown[] = []) {
        calls.push({ sql, params });
        return response;
      },
    },
  };
}

test('deletes only bounded keys under an exact parameterized project fence', async () => {
  const { client, calls } = fakeClient({
    rows: [{ cache_key: KEY_A }],
    rowCount: 1,
  });
  const result = await executeCompiledContextCacheRetention(input(), { client });

  assert.deepEqual(result, {
    ok: true,
    requested: 2,
    deleted: 1,
    alreadyAbsent: 1,
  });
  assert.equal(calls.length, 1);
  assert.match(calls[0]!.sql, /^DELETE FROM public\.compiled_context_cache_entries/i);
  assert.match(calls[0]!.sql, /project_id = \$1/i);
  assert.match(calls[0]!.sql, /cache_key = ANY\(\$2::(?:char\(64\)|text)\[\]\)/i);
  assert.match(calls[0]!.sql, /RETURNING cache_key/i);
  assert.equal(calls[0]!.sql.includes('project-1'), false);
  assert.equal(calls[0]!.sql.includes(KEY_A), false);
  assert.deepEqual(calls[0]!.params, ['project-1', [KEY_A, KEY_B]]);
});

test('v2 deletion uses only the closed successor table', async () => {
  const { client, calls } = fakeClient({ rows: [{ cache_key: KEY_A }], rowCount: 1 });
  const result = await executeCompiledContextCacheRetention(input({ cacheKeys: [KEY_A] }), { client, version: 'v2' } as never);
  assert.ok(result.ok);
  assert.match(calls[0].sql, /^DELETE FROM public\.compiled_context_cache_v2_entries/);
});

test('an already-absent disposable row is an idempotent success', async () => {
  const { client } = fakeClient({ rows: [], rowCount: 0 });
  const result = await executeCompiledContextCacheRetention(
    input({ cacheKeys: [KEY_A] }),
    { client },
  );

  assert.deepEqual(result, {
    ok: true,
    requested: 1,
    deleted: 0,
    alreadyAbsent: 1,
  });
});

test('refuses malformed, duplicate, empty, and unbounded key sets before SQL', async () => {
  const { client, calls } = fakeClient({ rows: [], rowCount: 0 });
  const cases: Array<[string, CompiledContextCacheRetentionExecutionInput, string]> = [
    ['project', input({ projectId: '../other' }), 'invalid_project_id'],
    ['key', input({ cacheKeys: ['not-a-key'] }), 'invalid_cache_keys'],
    ['duplicate', input({ cacheKeys: [KEY_A, KEY_A] }), 'duplicate_cache_key'],
    ['empty', input({ cacheKeys: [] }), 'invalid_cache_keys'],
    [
      'unbounded',
      input({
        cacheKeys: Array.from({ length: 513 }, (_, index) =>
          index.toString(16).padStart(64, '0')),
      }),
      'too_many_cache_keys',
    ],
  ];

  for (const [label, candidate, error] of cases) {
    const result = await executeCompiledContextCacheRetention(candidate, { client });
    assert.deepEqual(result, { ok: false, error }, label);
  }
  assert.equal(calls.length, 0);
});

test('snapshots caller keys once and refuses an uncloneable nested proxy', async () => {
  let reads = 0;
  const keys = [KEY_A];
  const candidate = {} as CompiledContextCacheRetentionExecutionInput;
  Object.defineProperties(candidate, {
    projectId: { enumerable: true, value: 'project-1' },
    cacheKeys: {
      enumerable: true,
      get() {
        reads += 1;
        return reads === 1 ? keys : ['not-a-key'];
      },
    },
  });
  const { client, calls } = fakeClient({ rows: [{ cache_key: KEY_A }], rowCount: 1 });

  const result = await executeCompiledContextCacheRetention(candidate, { client });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(reads, 1);
  assert.deepEqual(calls[0]?.params, ['project-1', [KEY_A]]);

  const proxied = new Proxy([KEY_A], {});
  const refused = await executeCompiledContextCacheRetention(
    input({ cacheKeys: proxied }),
    { client },
  );
  assert.deepEqual(refused, { ok: false, error: 'invalid_input' });
});

test('refuses sparse key arrays instead of counting holes as absent rows', async () => {
  const sparse = new Array<string>(3);
  sparse[0] = KEY_A;
  sparse[2] = KEY_B;
  const { client, calls } = fakeClient({ rows: [], rowCount: 0 });

  const result = await executeCompiledContextCacheRetention(
    input({ cacheKeys: sparse }),
    { client },
  );

  assert.deepEqual(result, { ok: false, error: 'invalid_cache_keys' });
  assert.equal(calls.length, 0);
});

test('validates returned keys as a unique requested subset even without rowCount', async () => {
  const foreign = 'f'.repeat(64);
  const malformedCases = [
    [{ cache_key: foreign }],
    [{ cache_key: KEY_A }, { cache_key: KEY_A }],
    [{ cache_key: 'not-a-key' }],
    [{}],
  ];

  for (const rows of malformedCases) {
    const { client } = fakeClient({ rows });
    const result = await executeCompiledContextCacheRetention(input(), { client });
    assert.deepEqual(result, {
      ok: false,
      error: 'compiled_context_cache_retention_failed',
    });
  }

  const { client } = fakeClient({ rows: [{ cache_key: KEY_A }] });
  assert.deepEqual(
    await executeCompiledContextCacheRetention(input(), { client }),
    { ok: true, requested: 2, deleted: 1, alreadyAbsent: 1 },
  );
});

test('refuses disagreement between rowCount and RETURNING rows', async () => {
  const { client } = fakeClient({ rows: [{ cache_key: KEY_A }], rowCount: 2 });
  assert.deepEqual(
    await executeCompiledContextCacheRetention(input(), { client }),
    { ok: false, error: 'compiled_context_cache_retention_failed' },
  );
});

test('database failures return one bounded error without leaking driver details', async () => {
  const client = {
    async query() {
      throw new Error('password=hunter2 host=127.0.0.1');
    },
  };
  const result = await executeCompiledContextCacheRetention(input(), { client });

  assert.deepEqual(result, {
    ok: false,
    error: 'compiled_context_cache_retention_failed',
  });
  assert.equal(JSON.stringify(result).includes('hunter2'), false);
});

test('refuses impossible delete counts returned by the database boundary', async () => {
  const { client } = fakeClient({ rows: [], rowCount: 3 });
  const result = await executeCompiledContextCacheRetention(
    input({ cacheKeys: [KEY_A, KEY_B] }),
    { client },
  );
  assert.deepEqual(result, {
    ok: false,
    error: 'compiled_context_cache_retention_failed',
  });
});
