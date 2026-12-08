import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {
  MAX_SHARED_POOLS,
  closeNousEventPool,
  withNousEventClient,
} from '../store.js';

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface PoolStubHarness {
  poolInstancesByUrl: Map<string, Set<object>>;
  endedPools: WeakSet<object>;
  endCalls: Array<{ pool: object; url: string; activeAtEnd: number }>;
  prematureEndCount: () => number;
  setConnectError: (url: string, error: Error | null) => void;
  restore: () => Promise<void>;
}

function installPoolStub(): PoolStubHarness {
  const originalConnect = pg.Pool.prototype.connect;
  const originalEnd = pg.Pool.prototype.end;

  const poolInstancesByUrl = new Map<string, Set<object>>();
  const endedPools = new WeakSet<object>();
  const activeClientsByPool = new WeakMap<object, number>();
  const endCalls: Array<{ pool: object; url: string; activeAtEnd: number }> = [];
  const connectErrors = new Map<string, Error>();
  let prematureEnds = 0;

  const getUrl = (pool: unknown): string => {
    const opts = (pool as { options?: { connectionString?: string } }).options;
    return opts?.connectionString ?? 'unknown';
  };

  pg.Pool.prototype.connect = async function () {
    const pool = this as unknown as object;
    const url = getUrl(pool);
    let set = poolInstancesByUrl.get(url);
    if (!set) {
      set = new Set();
      poolInstancesByUrl.set(url, set);
    }
    set.add(pool);

    if (endedPools.has(pool)) {
      throw new Error(`Cannot use a pool after calling end on the pool (${url})`);
    }
    const configuredErr = connectErrors.get(url);
    if (configuredErr) {
      throw configuredErr;
    }

    activeClientsByPool.set(pool, (activeClientsByPool.get(pool) ?? 0) + 1);
    let released = false;

    return {
      query: async (sql: string, params?: unknown[]) => {
        if (endedPools.has(pool)) {
          throw new Error(`Pool ended while query was in flight (${url})`);
        }
        return { rows: [{ url, sql, params }] };
      },
      release: () => {
        if (released) return;
        released = true;
        const next = (activeClientsByPool.get(pool) ?? 1) - 1;
        if (next <= 0) activeClientsByPool.delete(pool);
        else activeClientsByPool.set(pool, next);
      },
    } as any;
  };

  pg.Pool.prototype.end = async function () {
    const pool = this as unknown as object;
    const url = getUrl(pool);
    const activeAtEnd = activeClientsByPool.get(pool) ?? 0;
    if (activeAtEnd > 0) prematureEnds += 1;
    endedPools.add(pool);
    endCalls.push({ pool, url, activeAtEnd });
  };

  return {
    poolInstancesByUrl,
    endedPools,
    endCalls,
    prematureEndCount: () => prematureEnds,
    setConnectError: (url, error) => {
      if (error) connectErrors.set(url, error);
      else connectErrors.delete(url);
    },
    restore: async () => {
      try {
        await closeNousEventPool();
      } finally {
        pg.Pool.prototype.connect = originalConnect;
        pg.Pool.prototype.end = originalEnd;
      }
    },
  };
}

test('REL-01: concurrent queries across 2 distinct databaseUrls complete with zero premature pool.end() errors', async (t) => {
  const stub = installPoolStub();
  t.after(() => stub.restore());

  const urlA = 'postgres://127.0.0.1:5432/db_alpha';
  const urlB = 'postgres://127.0.0.1:5432/db_beta';
  const aStarted = deferred();
  const bStarted = deferred();
  const releaseA = deferred();
  const releaseB = deferred();

  const queryA = withNousEventClient(async (client) => {
    aStarted.resolve();
    await releaseA.promise;
    const res = await client.query('SELECT 1');
    return res.rows[0].url as string;
  }, urlA);

  await aStarted.promise;

  const queryB = withNousEventClient(async (client) => {
    bStarted.resolve();
    await releaseB.promise;
    const res = await client.query('SELECT 2');
    return res.rows[0].url as string;
  }, urlB);

  await bStarted.promise;

  // Switching between URLs while both have in-flight queries must not end either pool.
  const queryA2 = withNousEventClient(async (client) => {
    const res = await client.query('SELECT 3');
    return res.rows[0].url as string;
  }, urlA);

  releaseA.resolve();
  releaseB.resolve();

  const [resA, resB, resA2] = await Promise.all([queryA, queryB, queryA2]);

  assert.deepEqual(resA, { ok: true, value: urlA });
  assert.deepEqual(resB, { ok: true, value: urlB });
  assert.deepEqual(resA2, { ok: true, value: urlA });
  assert.equal(stub.prematureEndCount(), 0, 'switching URLs must never call pool.end() on an in-flight pool');
  assert.equal(stub.endCalls.length, 0, 'both pools remain cached while under MAX_SHARED_POOLS');
  assert.equal(stub.poolInstancesByUrl.get(urlA)?.size, 1, 'same URL reuses its cached pool');
  assert.equal(stub.poolInstancesByUrl.get(urlB)?.size, 1);
});

test('REL-01: filling past MAX_SHARED_POOLS evicts only an idle pool and never ends an in-flight pool', async (t) => {
  const stub = installPoolStub();
  t.after(() => stub.restore());

  assert.equal(MAX_SHARED_POOLS, 4);

  const url1 = 'postgres://127.0.0.1:5432/pool_1';
  const url2 = 'postgres://127.0.0.1:5432/pool_2';
  const url3 = 'postgres://127.0.0.1:5432/pool_3';
  const url4 = 'postgres://127.0.0.1:5432/pool_4';
  const url5 = 'postgres://127.0.0.1:5432/pool_5';

  // Hold pool 1 in flight (it is the oldest entry in the map).
  const p1Started = deferred();
  const p1Release = deferred();
  const inFlight1 = withNousEventClient(async (client) => {
    p1Started.resolve();
    await p1Release.promise;
    return (await client.query('SELECT 1')).rows[0].url as string;
  }, url1);
  await p1Started.promise;

  // Populate pools 2, 3, 4 and let them finish so they are idle.
  for (const url of [url2, url3, url4]) {
    const res = await withNousEventClient(async (client) => (await client.query('SELECT 1')).rows[0].url, url);
    assert.deepEqual(res, { ok: true, value: url });
  }

  // Requesting a 5th URL must skip in-flight pool 1 and evict the oldest idle pool (url2).
  const res5 = await withNousEventClient(async (client) => (await client.query('SELECT 5')).rows[0].url, url5);
  assert.deepEqual(res5, { ok: true, value: url5 });
  assert.equal(stub.prematureEndCount(), 0, 'in-flight pool 1 must never be ended during eviction');
  assert.deepEqual(stub.endCalls.map((call) => call.url), [url2], 'only idle oldest pool url2 should be evicted');

  // Pool 1 finishes cleanly with zero errors.
  p1Release.resolve();
  assert.deepEqual(await inFlight1, { ok: true, value: url1 });
});

test('REL-01: filling past MAX_SHARED_POOLS fails closed when all 4 pools have in-flight work', async (t) => {
  const stub = installPoolStub();
  t.after(() => stub.restore());

  const urls = Array.from({ length: MAX_SHARED_POOLS }, (_, i) => `postgres://127.0.0.1:5432/busy_${i + 1}`);
  const started = urls.map(() => deferred());
  const releases = urls.map(() => deferred());

  const inFlight = urls.map((url, index) => withNousEventClient(async (client) => {
    started[index].resolve();
    await releases[index].promise;
    return (await client.query('SELECT 1')).rows[0].url as string;
  }, url));

  await Promise.all(started.map((d) => d.promise));

  // A 5th distinct URL while all 4 pools are busy must fail closed rather than ending an active pool.
  const url5 = 'postgres://127.0.0.1:5432/busy_5';
  const refused = await withNousEventClient(async (client) => {
    await client.query('SELECT 5');
    return 'should_not_run';
  }, url5);

  assert.equal(refused.ok, false);
  if (!refused.ok) assert.equal(refused.error, 'shared_pool_capacity_exhausted');
  assert.equal(stub.endCalls.length, 0, 'no active pool may be ended when capacity is exhausted');
  assert.equal(stub.prematureEndCount(), 0);

  // Release one active pool (url1); subsequent request for url5 must now succeed by evicting it.
  releases[0].resolve();
  assert.deepEqual(await inFlight[0], { ok: true, value: urls[0] });

  const afterIdle = await withNousEventClient(async (client) => (await client.query('SELECT 5')).rows[0].url, url5);
  assert.deepEqual(afterIdle, { ok: true, value: url5 });
  assert.deepEqual(stub.endCalls.map((call) => call.url), [urls[0]]);
  assert.equal(stub.prematureEndCount(), 0);

  // Finish the remaining 3 active pools cleanly.
  for (let i = 1; i < releases.length; i++) releases[i].resolve();
  const remainingResults = await Promise.all(inFlight.slice(1));
  for (let i = 1; i < urls.length; i++) {
    assert.deepEqual(remainingResults[i - 1], { ok: true, value: urls[i] });
  }
});

test('REL-01: closeNousEventPool(url) closes only that pool; closeNousEventPool() closes all', async (t) => {
  const stub = installPoolStub();
  t.after(() => stub.restore());

  const urlA = 'postgres://127.0.0.1:5432/close_a';
  const urlB = 'postgres://127.0.0.1:5432/close_b';
  const urlC = 'postgres://127.0.0.1:5432/close_c';

  for (const url of [urlA, urlB, urlC]) {
    const res = await withNousEventClient(async (client) => (await client.query('SELECT 1')).rows[0].url, url);
    assert.deepEqual(res, { ok: true, value: url });
  }

  // Empty string or unknown URL closes nothing.
  await closeNousEventPool('');
  await closeNousEventPool('postgres://127.0.0.1:5432/does_not_exist');
  assert.equal(stub.endCalls.length, 0);

  // Closing urlB closes ONLY urlB.
  await closeNousEventPool(urlB);
  assert.deepEqual(stub.endCalls.map((call) => call.url), [urlB]);

  // urlA and urlC still reuse their original pool instances without recreating.
  await withNousEventClient(async (client) => client.query('SELECT 1'), urlA);
  await withNousEventClient(async (client) => client.query('SELECT 1'), urlC);
  assert.equal(stub.poolInstancesByUrl.get(urlA)?.size, 1);
  assert.equal(stub.poolInstancesByUrl.get(urlC)?.size, 1);

  // Re-opening urlB creates a fresh pool instance.
  await withNousEventClient(async (client) => client.query('SELECT 1'), urlB);
  assert.equal(stub.poolInstancesByUrl.get(urlB)?.size, 2);

  // Closing with no argument closes all three remaining pools.
  stub.endCalls.length = 0;
  await closeNousEventPool();
  assert.deepEqual(
    stub.endCalls.map((call) => call.url).sort(),
    [urlA, urlB, urlC].sort(),
  );
});

test('REL-01: failed pool.connect() releases in-flight counter so the pool remains evictable', async (t) => {
  const stub = installPoolStub();
  t.after(() => stub.restore());

  const badUrl = 'postgres://127.0.0.1:5432/connect_fail';
  stub.setConnectError(badUrl, new Error('connection_refused'));

  const failed = await withNousEventClient(async () => 'never', badUrl);
  assert.equal(failed.ok, false);
  if (!failed.ok) assert.equal(failed.error, 'connection_refused');

  // Fill the other 3 slots and then request a 5th URL; badUrl must be idle and evictable.
  const others = [
    'postgres://127.0.0.1:5432/good_1',
    'postgres://127.0.0.1:5432/good_2',
    'postgres://127.0.0.1:5432/good_3',
  ];
  for (const url of others) {
    const res = await withNousEventClient(async (client) => (await client.query('SELECT 1')).rows[0].url, url);
    assert.deepEqual(res, { ok: true, value: url });
  }

  const fifth = 'postgres://127.0.0.1:5432/good_4';
  const res5 = await withNousEventClient(async (client) => (await client.query('SELECT 1')).rows[0].url, fifth);
  assert.deepEqual(res5, { ok: true, value: fifth });
  assert.deepEqual(stub.endCalls.map((call) => call.url), [badUrl]);
});

test('REL-01: empty databaseUrl still fails closed with no_database_url', async (t) => {
  const stub = installPoolStub();
  t.after(() => stub.restore());

  const res = await withNousEventClient(async () => 'ok', '');
  assert.deepEqual(res, { ok: false, error: 'no_database_url' });
  assert.equal(stub.endCalls.length, 0);
});
