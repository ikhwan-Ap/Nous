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

function client(row: Record<string, unknown>, events = [EVENT]) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  return {
    calls,
    async query(sql: string, params: unknown[] = []) {
      calls.push({ sql, params });
      const q = sql.trim();
      if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(q) || q.startsWith('SET LOCAL') || q.startsWith('SAVEPOINT') || q.startsWith('RELEASE SAVEPOINT')) return { rows: [] };
      if (q.includes('pg_advisory_xact_lock')) return { rows: [{ locked: true }] };
      if (q.includes('FROM graphify_build_state')) return { rows: [row] };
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

test('G3 prune preserves a bundle-shaped symlink even when its target looks reclaimable', async (t) => {
  const f = fixture();
  try {
    // Target lives outside `bundles/` so only the link is an examined entry. Its
    // bytes are unreferenced and aged: nothing but the link check protects it.
    const target = aged(bundle(join(f.root, 'linked-target'), '{"nodes":[{"id":"linked"}],"links":[]}'));
    const link = join(bundlesOf(f.root), '7'.repeat(64));
    try {
      // 'junction' is the only dir link Windows grants without elevation or
      // Developer Mode; it behaves as a reparse point on POSIX-style checks too.
      symlinkSync(target, link, 'junction');
    } catch (error) {
      t.skip(`dir symlink/junction creation unavailable: ${(error as NodeJS.ErrnoException).code}`);
      return;
    }
    const db = client(state({ prepared_digest: digest(f.bytes) }));
    const result = await publishPreparedGraphify(input(f.root, db));
    assert.equal(result.ok, true);
    // The link is never traversed and never unlinked, so the target survives.
    assert.equal(lstatSync(link).isSymbolicLink(), true);
    assert.equal(existsSync(join(target, 'graph.json')), true);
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
