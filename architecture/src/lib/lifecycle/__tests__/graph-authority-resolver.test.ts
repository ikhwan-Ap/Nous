import assert from 'node:assert/strict';
import test from 'node:test';
import { createGraphAuthorityResolver } from '../graph-authority-resolver.js';

test('checkpoint authorities use the registered slug rather than lifecycle project id', async () => {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const resolver = createGraphAuthorityResolver({
    projectId: 'lifecycle-1',
    registeredProjectSlug: 'nous',
    client: {
      async query(sql: string, params: unknown[] = []) {
        calls.push({ sql, params });
        return { rows: [{ id: 'checkpoint-1' }] };
      },
    },
  });

  assert.deepEqual(await resolver('checkpoint-1', 'checkpoint'), { resolvable: true, state: 'active' });
  assert.deepEqual(calls[0].params, ['nous', 'checkpoint-1']);
});

test('evidence authorities query artifact registry by registered slug, not UUID project id', async () => {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const resolver = createGraphAuthorityResolver({
    projectId: 'lifecycle-1',
    registeredProjectSlug: 'nous',
    client: {
      async query(sql: string, params: unknown[] = []) {
        calls.push({ sql, params });
        return { rows: [{ id: 'evidence-1' }] };
      },
    },
  });

  assert.deepEqual(await resolver('evidence-1', 'evidence'), { resolvable: true, state: 'active' });
  assert.match(calls[0].sql, /project_slug/);
  assert.deepEqual(calls[0].params, ['nous', 'evidence-1']);
});
