import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  GRAPHIFY_PRUNE_GRACE_MS,
  GRAPHIFY_PRUNE_MAX_ENTRIES,
  GRAPHIFY_RECONCILE_MAX_PAGES,
  publishPreparedGraphify,
  type GraphifyPublishDeps,
} from '../graphify-publication-worker.js';

const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const FP = 'a'.repeat(64);
const OLD = 'b'.repeat(64);
const EVENT = { id: '7', event_type: 'host:file:changed', project_id: 'life-1', payload: { path: 'src/a.ts', digest: 'c'.repeat(64) } };

function state(overrides: Record<string, unknown> = {}) {
  return {
    project_id: 'life-1', pending_build_at: null, source_fingerprint: null,
    prepared_fingerprint: FP, prepared_digest: null, last_published_digest: null,
    last_published_at: null, in_flight: false, cursor_last_event_id: '0',
    stale_queued: 0, attempts: 1, last_error: null, updated_at: '2026-08-18T00:00:00.000Z', ...overrides,
  };
}

type LiveRefs = Record<string, unknown>[] | 'unavailable';

function client(row: Record<string, unknown>, events = [EVENT], liveRefs?: LiveRefs) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  return {
    calls,
    async query(sql: string, params: unknown[] = []) {
      calls.push({ sql, params });
      const q = sql.trim();
      if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(q) || q.startsWith('SET LOCAL') || q.startsWith('SAVEPOINT') || q.startsWith('RELEASE SAVEPOINT')) return { rows: [] };
      if (q.includes('pg_advisory_xact_lock')) return { rows: [{ locked: true }] };
      // The claim select owns the publication transaction; the later reference
      // sweep must happen only after its COMMIT.
      if (q.includes('FROM graphify_build_state') && q.includes('FOR UPDATE')) return { rows: [row] };
      if (q.includes('FROM graphify_build_state')) {
        if (liveRefs === 'unavailable') throw new Error('reference sweep unavailable');
        return { rows: liveRefs ?? [row] };
      }
      if (q.includes('FROM nous_events')) return { rows: events };
      if (q.startsWith('UPDATE graphify_build_state')) return { rows: [{ project_id: 'life-1' }] };
      throw new Error(`unexpected: ${q.slice(0, 80)}`);
    },
  };
}

function fixture(graph = '{"nodes":[{"id":"architecture_src_a","source_file":"src/a.ts"}],"links":[]}') {
  const root = mkdtempSync(join(tmpdir(), 'g3-red-'));
  const bundle = join(root, 'projects', 'proj', 'runtime', 'graphify', 'bundles', FP);
  mkdirSync(bundle, { recursive: true });
  const bytes = Buffer.from(graph);
  writeFileSync(join(bundle, 'graph.json'), bytes);
  return { root, bytes, canonical: join(root, 'projects', 'proj', 'runtime', 'graphify', 'graph.json') };
}

function input(root: string, clientValue: ReturnType<typeof client>, deps: GraphifyPublishDeps = {}) {
  return { lifecycleProjectId: 'life-1', registeredProjectSlug: 'proj', nousRoot: root, databaseUrl: 'postgres://isolated', client: clientValue, limit: 10, ...deps };
}

const bundlesOf = (root: string) => join(root, 'projects', 'proj', 'runtime', 'graphify', 'bundles');

/** Create a bundle-shaped directory holding exactly one `graph.json`. */
function bundle(dir: string, body: string) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'graph.json'), body);
  return dir;
}

/** Push `graph.json` mtime past the prune grace so the bundle is age-eligible. */
function aged(dir: string) {
  const old = new Date(Date.now() - GRAPHIFY_PRUNE_GRACE_MS - 60_000);
  utimesSync(join(dir, 'graph.json'), old, old);
  return dir;
}

test('G3 first publication skips reconcile and advances receipt cursor only after canonical replacement', async () => {
  const f = fixture();
  try {
    const db = client(state({ prepared_digest: digest(f.bytes) }), [EVENT]);
    let reconciled = 0;
    const result = await publishPreparedGraphify(input(f.root, db, { reconcile: async () => { reconciled += 1; throw new Error('must not reconcile'); } }));
    assert.deepEqual(result, { ok: true, status: 'published', workUnits: 1, cursorLastEventId: '7', digest: digest(f.bytes) });
    assert.equal(reconciled, 0);
    assert.deepEqual(readFileSync(f.canonical), f.bytes);
    const update = db.calls.find((call) => call.sql.includes('UPDATE graphify_build_state'));
    assert.ok(update);
    assert.deepEqual(update!.params?.slice(0, 4), ['life-1', digest(f.bytes), '7', null]);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('G3 fully reconciles old to new on same transaction before state cursor update', async () => {
  const f = fixture();
  try {
    const db = client(state({ prepared_digest: digest(f.bytes), last_published_digest: OLD, source_fingerprint: null }));
    const order: string[] = [];
    const result = await publishPreparedGraphify(input(f.root, db, {
      reconcile: async (received, args) => { order.push(`reconcile:${args.afterId}`); assert.equal(received, db); return { copied: 1, staled: 0, examined: 1, truncated: false, nextCursor: null }; },
      resolveAuthority: async () => ({ resolvable: true, state: 'active' }),
    }));
    assert.equal(result.ok, true);
    assert.deepEqual(order, ['reconcile:0']);
    assert.ok(db.calls.findIndex((call) => call.sql.includes('UPDATE graphify_build_state')) > 0);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('G3 rejects unreadable bundle, digest mismatch, and stale event receipt without state advance', async () => {
  for (const kind of ['unreadable', 'mismatch', 'stale'] as const) {
    const f = fixture();
    try {
      const row = state({ prepared_digest: kind === 'mismatch' ? 'd'.repeat(64) : digest(f.bytes), source_fingerprint: kind === 'stale' ? 'e'.repeat(64) : null });
      if (kind === 'unreadable') rmSync(join(f.root, 'projects', 'proj', 'runtime', 'graphify', 'bundles', FP, 'graph.json'));
      const db = client(row);
      const result = await publishPreparedGraphify(input(f.root, db));
      assert.equal(result.ok, false);
      assert.ok(!db.calls.some((call) => call.sql.includes('UPDATE graphify_build_state')));
    } finally { rmSync(f.root, { recursive: true, force: true }); }
  }
});

test('G3 reconcile failure or bounded-page ceiling rolls back and restores canonical bytes', async () => {
  for (const outcome of ['failure', 'ceiling'] as const) {
    const f = fixture();
    try {
      mkdirSync(join(f.root, 'projects', 'proj', 'runtime', 'graphify'), { recursive: true });
      writeFileSync(f.canonical, 'old');
      const db = client(state({ prepared_digest: digest(f.bytes), last_published_digest: OLD }));
      let pages = 0;
      const result = await publishPreparedGraphify(input(f.root, db, {
        reconcile: async () => {
          pages += 1;
          if (outcome === 'failure') throw new Error('db hidden');
          return { copied: 0, staled: 0, examined: 1, truncated: true, nextCursor: String(pages) };
        },
        resolveAuthority: async () => ({ resolvable: true, state: 'active' }),
      }));
      assert.deepEqual(readFileSync(f.canonical, 'utf8'), 'old');
      assert.equal(result.ok, false);
      assert.ok(db.calls.some((call) => call.sql.trim() === 'ROLLBACK'));
      if (outcome === 'ceiling') assert.equal(pages, GRAPHIFY_RECONCILE_MAX_PAGES);
    } finally { rmSync(f.root, { recursive: true, force: true }); }
  }
});

test('G3 same-digest replay consumes the prepared receipt and advances its cursor without reconciliation', async () => {
  const f = fixture();
  try {
    const db = client(state({ prepared_digest: digest(f.bytes), last_published_digest: digest(f.bytes) }));
    let reconciled = 0;
    const replay = await publishPreparedGraphify(input(f.root, db, {
      reconcile: async () => { reconciled += 1; throw new Error('must not reconcile'); },
    }));
    assert.deepEqual(replay, {
      ok: true, status: 'already_published', workUnits: 0, cursorLastEventId: '7', digest: digest(f.bytes),
    });
    assert.equal(reconciled, 0);
    const update = db.calls.find((call) => call.sql.includes('UPDATE graphify_build_state'));
    assert.ok(update);
    assert.deepEqual(update!.params?.slice(0, 4), ['life-1', digest(f.bytes), '7', digest(f.bytes)]);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('G3 prunes stale worker bundles after publication and never removes referenced or unknown content', async () => {
  const f = fixture();
  const bundles = bundlesOf(f.root);
  const named = (name: string, body: string) => bundle(join(bundles, name), body);
  const oldBytes = Buffer.from('{"nodes":[{"id":"old"}],"links":[]}');
  const stale = aged(named('f'.repeat(64), '{"nodes":[{"id":"stale"}],"links":[]}'));
  const publishedBundle = aged(named('d'.repeat(64), oldBytes.toString('utf8')));
  const dirty = aged(named('e'.repeat(64), '{"nodes":[{"id":"dirty"}],"links":[]}'));
  writeFileSync(join(dirty, 'extra.json'), '{}');
  const foreign = aged(named('not-a-fingerprint', '{}'));
  // Unreferenced and worker-shaped, but written moments ago: a concurrent G2
  // prepare could still be landing it, so the grace window protects it.
  const fresh = named('9'.repeat(64), '{"nodes":[{"id":"fresh"}],"links":[]}');
  try {
    const db = client(state({ prepared_digest: digest(f.bytes), last_published_digest: digest(oldBytes) }));
    const result = await publishPreparedGraphify(input(f.root, db, {
      reconcile: async () => ({ copied: 0, staled: 0, examined: 0, truncated: false, nextCursor: null }),
      resolveAuthority: async () => ({ resolvable: true, state: 'active' }),
    }));
    assert.equal(result.ok, true);
    // Only the unreferenced, aged, wholly worker-owned bundle is reclaimed.
    assert.equal(existsSync(stale), false);
    // Receipt just consumed, prior published digest (matched by bytes, not by
    // name), unknown extra content, a foreign name, and an in-grace bundle.
    assert.equal(existsSync(join(bundles, FP, 'graph.json')), true);
    assert.equal(existsSync(join(publishedBundle, 'graph.json')), true);
    assert.equal(existsSync(join(dirty, 'graph.json')), true);
    assert.equal(existsSync(join(foreign, 'graph.json')), true);
    assert.equal(existsSync(join(fresh, 'graph.json')), true);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('G3 prune never traverses a bundle-shaped directory link', async (t) => {
  const f = fixture();
  try {
    const target = aged(bundle(join(f.root, 'linked-target'), '{"nodes":[{"id":"linked"}],"links":[]}'));
    const link = join(bundlesOf(f.root), '7'.repeat(64));
    try {
      symlinkSync(target, link, 'junction');
    } catch (error) {
      t.skip(`directory link creation unavailable: ${(error as NodeJS.ErrnoException).code}`);
      return;
    }
    // On this Windows host a junction is both `isSymbolicLink()` and *not*
    // `isDirectory()`: the directory check rejects it before the retained
    // symlink guard. Test the real guarantee (never follow), not a false claim
    // that the symlink guard is load-bearing here.
    const st = lstatSync(link);
    assert.ok(st.isSymbolicLink() && !st.isDirectory());
    const res1 = await publishPreparedGraphify(input(f.root, client(state({ prepared_digest: digest(f.bytes) }))));
    assert.equal(res1.ok, true);
    assert.equal(lstatSync(link).isSymbolicLink(), true);
    assert.equal(existsSync(join(target, 'graph.json')), true);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('G3 prune preserves an aged receipt live in another project row sharing the slug', async () => {
  const f = fixture();
  const fp = '1'.repeat(64);
  const body = '{"nodes":[{"id":"second-project"}],"links":[]}';
  const live = aged(bundle(join(bundlesOf(f.root), fp), body));
  try {
    const db = client(state({ prepared_digest: digest(f.bytes) }), [EVENT], [
      { prepared_fingerprint: fp, prepared_digest: digest(Buffer.from(body)), last_published_digest: null },
    ]);
    const res2 = await publishPreparedGraphify(input(f.root, db));
    assert.equal(res2.ok, true);
    assert.equal(existsSync(live), true, 'a cross-row live receipt must not be reclaimed by mtime');
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('G3 skips prune on unavailable live references without changing its committed result', async () => {
  const f = fixture();
  const stale = aged(bundle(join(bundlesOf(f.root), 'f'.repeat(64)), '{"nodes":[{"id":"stale"}],"links":[]}'));
  try {
    const db = client(state({ prepared_digest: digest(f.bytes) }), [EVENT], 'unavailable');
    const result = await publishPreparedGraphify(input(f.root, db));
    assert.deepEqual(result, { ok: true, status: 'published', workUnits: 1, cursorLastEventId: '7', digest: digest(f.bytes) });
    assert.equal(existsSync(stale), true);
    const sqls = db.calls.map((call) => call.sql.trim());
    const commit = sqls.indexOf('COMMIT');
    const sweep = sqls.findIndex((sql) => sql.includes('FROM graphify_build_state') && !sql.includes('FOR UPDATE'));
    assert.ok(commit >= 0 && sweep > commit, 'the fallible sweep must occur only after COMMIT');
    assert.ok(!sqls.includes('ROLLBACK'), 'a post-commit prune failure must never roll back publication');
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('G3 skips prune once live references exceed its bounded cap', async () => {
  const f = fixture();
  const stale = aged(bundle(join(bundlesOf(f.root), 'f'.repeat(64)), '{"nodes":[{"id":"stale"}],"links":[]}'));
  try {
    const refs = Array.from({ length: 501 }, () => ({ prepared_fingerprint: null, prepared_digest: null, last_published_digest: null }));
    const res3 = await publishPreparedGraphify(input(f.root, client(state({ prepared_digest: digest(f.bytes) }), [EVENT], refs)));
    assert.equal(res3.ok, true);
    assert.equal(existsSync(stale), true, 'unbounded reference sweep must fail closed');
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('G3 retains a file-symlink bundle case when the host permits it', async (t) => {
  const f = fixture();
  try {
    const dir = join(bundlesOf(f.root), '8'.repeat(64));
    const target = join(f.root, 'outside.json');
    mkdirSync(dir, { recursive: true });
    writeFileSync(target, '{"nodes":[{"id":"outside"}],"links":[]}');
    try { symlinkSync(target, join(dir, 'graph.json'), 'file'); } catch (error) {
      t.skip(`file symlink creation unavailable on this host: ${(error as NodeJS.ErrnoException).code}`);
      return;
    }
    aged(dir);
    const res4 = await publishPreparedGraphify(input(f.root, client(state({ prepared_digest: digest(f.bytes) }))));
    assert.equal(res4.ok, true);
    assert.equal(existsSync(dir), true);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('G3 prune fails open and deletes nothing once entries exceed the bounded cap', async () => {
  // Same eligible bundle either side of the cap: over it nothing is examined,
  // at it the bundle is reclaimed — so the preserved case cannot pass vacuously.
  for (const [entries, survives] of [[GRAPHIFY_PRUNE_MAX_ENTRIES + 1, true], [GRAPHIFY_PRUNE_MAX_ENTRIES, false]] as const) {
    const f = fixture();
    try {
      const bundles = bundlesOf(f.root);
      const stale = aged(bundle(join(bundles, 'f'.repeat(64)), '{"nodes":[{"id":"stale"}],"links":[]}'));
      // `bundles/` already holds the prepared receipt plus `stale`; pad with empty
      // files (cheap dirents) until readdir reports exactly `entries`.
      for (let i = readdirSync(bundles).length; i < entries; i += 1) writeFileSync(join(bundles, `pad-${i}`), '');
      assert.equal(readdirSync(bundles).length, entries);
      const db = client(state({ prepared_digest: digest(f.bytes) }));
      const result = await publishPreparedGraphify(input(f.root, db));
      assert.equal(result.ok, true);
      assert.equal(existsSync(stale), survives);
    } finally { rmSync(f.root, { recursive: true, force: true }); }
  }
});

test('G3 canonical replacement failure has a bounded error', async () => {
  const f = fixture();
  try {
    const failure = await publishPreparedGraphify(input(f.root, client(state({ prepared_digest: digest(f.bytes) })), {
      replaceCanonical: () => ({ ok: false, restore: () => undefined }),
    }));
    assert.deepEqual(failure, { ok: false, error: 'graphify_canonical_replace_failed' });
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});
