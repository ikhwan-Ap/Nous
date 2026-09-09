import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TASK_DEFAULT_MAX_BYTES,
  TASK_DEFAULT_MAX_CHARS,
  type TaskRecordInput,
} from '../task-context-limits.js';
import {
  TASK_CONTEXT_COMPILER_VERSION,
  TASK_CONTEXT_RENDERER_VERSION,
  compileTaskContext,
} from '../task-context-compiler.js';
import {
  compiledContextOutputDigest,
  COMPILED_CONTEXT_CACHE_COLUMNS,
  readCompiledContextCacheEntry,
  writeCompiledContextCacheEntry,
  type CompiledContextCacheEntryRecord,
} from '../compiled-context-cache-store.js';
import {
  COMPILED_CONTEXT_IDENTITY_FIELDS,
  compiledContextCacheIdentity,
  compiledContextIdentityMatches,
  createCompiledContextCache,
  type CompiledContextAuthority,
  type CompiledContextCacheIdentity,
  type CompiledContextL2Entry,
  type CompiledContextManifestResolution,
} from '../compiled-context-cache.js';

/**
 * Local deferred. `Promise.withResolvers` is ES2024 and this project compiles
 * against an earlier lib, so the same shape is built explicitly rather than
 * widening the whole project's target for one test.
 */
function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((settle) => { resolve = settle; });
  return { promise, resolve };
}

const HEX_A = 'a'.repeat(64);
const HEX_B = 'b'.repeat(64);
// Source-state digests are the `sha256:`-prefixed labels the mandatory-context
// authority actually emits, matching every other context compiler in the tree.
const HEX_S = `sha256:${'e'.repeat(64)}`;

function record(overrides: Partial<TaskRecordInput> = {}): TaskRecordInput {
  return {
    projectId: 'project-1',
    recordId: 'record-1',
    version: 1,
    digest: HEX_A,
    priority: 'P0',
    authorityClass: 'lifecycle_state',
    inclusionReasons: ['active_task'],
    state: 'current',
    ...overrides,
  };
}

/**
 * A record set that actually satisfies the task compiler's P0 floor: one
 * role-distinct lifecycle witness for each of active_task, acceptance_criterion,
 * scope_bound, and stop_condition, with the active-task witness carrying the
 * top-level taskId. A cache fixture that cannot compile proves nothing about
 * caching, so this mirrors the compiler's own accepted shape.
 */
const RECORDS: TaskRecordInput[] = [
  record({ recordId: 'task-1' }),
  record({ recordId: 'task.acceptance.1', digest: 'd'.repeat(64), inclusionReasons: ['acceptance_criterion'] }),
  record({ recordId: 'task.scope.read', digest: '7'.repeat(64), inclusionReasons: ['scope_bound'] }),
  record({ recordId: 'task.stop.complete', digest: '8'.repeat(64), inclusionReasons: ['stop_condition'] }),
  record({ recordId: 'decision.security', digest: HEX_B, priority: 'P1', authorityClass: 'decision', inclusionReasons: ['governing_decision'] }),
];

function compileInput(sourceStateDigest = HEX_S) {
  return {
    projectId: 'project-1',
    taskId: 'task-1',
    capsuleId: 'capsule-1',
    capsuleGeneration: 1,
    dependencyDigest: HEX_A,
    sourceStateDigest,
    records: RECORDS,
    limits: { maxBytes: TASK_DEFAULT_MAX_BYTES, maxChars: TASK_DEFAULT_MAX_CHARS },
  };
}

/**
 * An in-memory L2 that behaves like the durable store: idempotent, verified,
 * and — like the real table — it stores the identity columns the row was
 * written under alongside the payload, so the read path can be asked to prove
 * that a served row actually describes the compile the caller resolved.
 */
function memoryL2() {
  const rows = new Map<string, CompiledContextL2Entry>();
  let reads = 0;
  let writes = 0;
  return {
    rows,
    stats: () => ({ reads, writes, size: rows.size }),
    async read(key: string) {
      reads += 1;
      const row = rows.get(key);
      if (!row) return { ok: true as const, status: 'miss' as const };
      if (compiledContextOutputDigest(row.payload) !== row.outputDigest) {
        return { ok: true as const, status: 'corrupt' as const, reason: 'output_digest_mismatch' };
      }
      return { ok: true as const, status: 'hit' as const, entry: row };
    },
    async write(
      key: string,
      payload: string,
      outputDigest: string,
      resolution: CompiledContextManifestResolution,
    ) {
      writes += 1;
      const existing = rows.get(key);
      if (existing) {
        return existing.outputDigest === outputDigest
          ? { ok: true as const, status: 'deduped' as const }
          : { ok: false as const, error: 'deterministic_compilation_conflict' };
      }
      rows.set(key, { payload, outputDigest, ...compiledContextCacheIdentity(resolution) });
      return { ok: true as const, status: 'inserted' as const };
    },
  };
}

function authority(sourceStateDigest = HEX_S): CompiledContextAuthority {
  return {
    async resolve() {
      return {
        ok: true,
        value: {
          projectId: 'project-1',
          bindingGeneration: 1,
          purpose: 'task',
          scopeId: 'task-1', capsuleId: 'capsule-1', dependencyDigest: HEX_A,
          capsuleGeneration: 1,
          sourceStateDigest,
          manifest: RECORDS.map((entry) => ({
            ...entry, maySupportPass: entry.maySupportPass === false ? false as const : undefined,
            inclusionReasons: [...entry.inclusionReasons],
          })),
          compilerVersion: TASK_CONTEXT_COMPILER_VERSION,
          rendererVersion: TASK_CONTEXT_RENDERER_VERSION,
          limitsProfile: `task:${TASK_DEFAULT_MAX_BYTES}:${TASK_DEFAULT_MAX_CHARS}`,
        },
      };
    },
  };
}

function compileTask(sourceStateDigest = HEX_S) {
  return () => {
    const result = compileTaskContext(compileInput(sourceStateDigest));
    if (!result.ok) return { ok: false as const, code: result.code };
    return { ok: true as const, payload: JSON.stringify(result.value) };
  };
}

test('cached and uncached compilation are byte-for-byte identical', async () => {
  const l2 = memoryL2();
  const cache = createCompiledContextCache({ l2 });

  const uncached = await cache.get(authority(), compileTask());
  assert.equal(uncached.ok, true, JSON.stringify(uncached));
  if (!uncached.ok) return;
  assert.equal(uncached.source, 'compiled');

  const cachedL1 = await cache.get(authority(), compileTask());
  assert.equal(cachedL1.ok, true);
  if (!cachedL1.ok) return;
  assert.equal(cachedL1.source, 'l1');
  assert.equal(cachedL1.payload, uncached.payload);

  // Drop L1 only: the durable row must reproduce the same bytes.
  cache.clearL1();
  const cachedL2 = await cache.get(authority(), compileTask());
  assert.equal(cachedL2.ok, true);
  if (!cachedL2.ok) return;
  assert.equal(cachedL2.source, 'l2');
  assert.equal(cachedL2.payload, uncached.payload);
  assert.equal(cachedL2.outputDigest, uncached.outputDigest);

  // And an entirely cold system compiles to the identical bytes again.
  const cold = createCompiledContextCache({ l2: memoryL2() });
  const recompiled = await cold.get(authority(), compileTask());
  assert.equal(recompiled.ok, true);
  if (recompiled.ok) assert.equal(recompiled.payload, uncached.payload);
});

test('a hit compiles zero times', async () => {
  const l2 = memoryL2();
  const cache = createCompiledContextCache({ l2 });
  let compiles = 0;
  const counted = () => {
    compiles += 1;
    return compileTask()();
  };

  await cache.get(authority(), counted);
  await cache.get(authority(), counted);
  await cache.get(authority(), counted);
  assert.equal(compiles, 1, 'only the first miss may compile');
});

test('an L1 fill never bypasses a later caller payload validator', async () => {
  const cache = createCompiledContextCache({ l2: memoryL2() });
  assert.ok((await cache.get(authority(), compileTask())).ok);
  const rejected = await cache.get(authority(), compileTask(), () => false);
  assert.deepEqual(rejected, { ok: false, error: 'context_incomplete' });
  assert.equal(cache.stats().l1Hits, 0);
});

for (const firstValidator of [undefined, () => true]) {
  test(`in-flight sharing preserves each caller validator (${firstValidator ? 'different validators' : 'unvalidated leader'})`, async () => {
    const l2 = memoryL2();
    const entered = deferred();
    const release = deferred();
    const followerResolved = deferred();
    const cache = createCompiledContextCache({ l2: {
      ...l2,
      async read(key) {
        entered.resolve();
        await release.promise;
        return l2.read(key);
      },
    } });
    const first = cache.get(authority(), compileTask(), firstValidator);
    await entered.promise;
    let followerCompiles = 0;
    const second = cache.get({ async resolve() {
      const resolved = await authority().resolve();
      followerResolved.resolve();
      return resolved;
    } }, () => {
      followerCompiles += 1;
      return compileTask()();
    }, () => false);
    await followerResolved.promise;
    release.resolve();
    assert.ok((await first).ok);
    assert.deepEqual(await second, { ok: false, error: 'context_incomplete' });
    assert.equal(followerCompiles, 0, 'equal-key work remains deduplicated');
  });
}

test('losing L1 and deleting L2 changes no compiled truth', async () => {
  const l2 = memoryL2();
  const cache = createCompiledContextCache({ l2 });
  const first = await cache.get(authority(), compileTask());
  assert.equal(first.ok, true);
  if (!first.ok) return;

  cache.clearL1();
  l2.rows.clear();

  const afterLoss = await cache.get(authority(), compileTask());
  assert.equal(afterLoss.ok, true);
  if (!afterLoss.ok) return;
  assert.equal(afterLoss.source, 'compiled');
  assert.equal(afterLoss.payload, first.payload, 'cache loss must change no truth');
});

test('L2 survives an L1 restart and serves the same bytes to a new process', async () => {
  const l2 = memoryL2();
  const first = createCompiledContextCache({ l2 });
  const seeded = await first.get(authority(), compileTask());
  assert.equal(seeded.ok, true);
  if (!seeded.ok) return;

  // A "new process" shares only the durable level.
  const second = createCompiledContextCache({ l2 });
  const restarted = await second.get(authority(), () => {
    throw new Error('must not recompile: the durable row is present');
  });
  assert.equal(restarted.ok, true);
  if (!restarted.ok) return;
  assert.equal(restarted.source, 'l2');
  assert.equal(restarted.payload, seeded.payload);
});

test('a source-state change misses naturally without any delete-all coordination', async () => {
  const l2 = memoryL2();
  const cache = createCompiledContextCache({ l2 });
  const before = await cache.get(authority(HEX_S), compileTask(HEX_S));
  assert.equal(before.ok, true);

  const other = `sha256:${'f'.repeat(64)}`;
  const after = await cache.get(authority(other), compileTask(other));
  assert.equal(after.ok, true);
  if (!after.ok || !before.ok) return;

  assert.equal(after.source, 'compiled', 'a dependency change must miss');
  assert.notEqual(after.key, before.key);
  assert.equal(l2.stats().size, 2, 'the stale row is left for the janitor, never mutated');
});

test('authority outage yields no execution context even when a payload exists', async () => {
  const l2 = memoryL2();
  const cache = createCompiledContextCache({ l2 });
  const seeded = await cache.get(authority(), compileTask());
  assert.equal(seeded.ok, true);

  const outage: CompiledContextAuthority = {
    async resolve() {
      return { ok: false, error: 'authority_unavailable' };
    },
  };
  const result = await cache.get(outage, () => {
    throw new Error('must not compile during an authority outage');
  });

  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error, 'context_incomplete');
  // The payload is still present; it simply cannot be reached without authority.
  assert.equal(l2.stats().size, 1);
});

test('a corrupt durable row recompiles from authority instead of serving corruption', async () => {
  const l2 = memoryL2();
  const cache = createCompiledContextCache({ l2 });
  const seeded = await cache.get(authority(), compileTask());
  assert.equal(seeded.ok, true);
  if (!seeded.ok) return;

  cache.clearL1();
  const row = l2.rows.get(seeded.key);
  assert.ok(row);
  // Identity stays correct; only the bytes are tampered with, so the digest
  // check is what must catch this.
  l2.rows.set(seeded.key, { ...row, payload: '{"tampered":true}' });

  const result = await cache.get(authority(), compileTask());
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.source, 'compiled');
  assert.equal(result.payload, seeded.payload, 'corruption must not change served truth');
  assert.equal(cache.stats().corrupt, 1);
});

test('a cache store failure with healthy authority still compiles, uncached', async () => {
  const failing = {
    async read() {
      return { ok: false as const, error: 'compiled_context_cache_read_failed' };
    },
    async write() {
      return { ok: false as const, error: 'compiled_context_cache_write_failed' };
    },
  };
  const cache = createCompiledContextCache({ l2: failing });
  const result = await cache.get(authority(), compileTask());

  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) return;
  assert.equal(result.source, 'compiled');
  assert.equal(result.cached, false, 'a failed store must be reported, not hidden');
});

test('a failed compilation is never cached', async () => {
  const l2 = memoryL2();
  const cache = createCompiledContextCache({ l2 });
  const result = await cache.get(authority(), () => ({ ok: false as const, code: 'context_overflow' }));

  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error, 'context_overflow');
  assert.equal(l2.stats().size, 0, 'an overflow must produce no executable cache row');
});

test('concurrent equal requests compile once and share one payload', async () => {
  const l2 = memoryL2();
  const cache = createCompiledContextCache({ l2 });
  let compiles = 0;
  const slow = async () => {
    compiles += 1;
    await new Promise((resolve) => setTimeout(resolve, 5));
    return compileTask()();
  };

  const [left, right] = await Promise.all([
    cache.get(authority(), slow),
    cache.get(authority(), slow),
  ]);
  assert.equal(left.ok, true);
  assert.equal(right.ok, true);
  if (!left.ok || !right.ok) return;
  assert.equal(compiles, 1);
  assert.equal(left.payload, right.payload);
});

test('a durable digest disagreement for one key surfaces as a determinism conflict', async () => {
  const l2 = memoryL2();
  const cache = createCompiledContextCache({ l2 });
  const seeded = await cache.get(authority(), compileTask());
  assert.equal(seeded.ok, true);
  if (!seeded.ok) return;

  cache.clearL1();
  // A row that verifies internally — its bytes hash to its own digest — but
  // that the read path refuses because the identity it declares is not the
  // compile the caller resolved. The recompile then collides with the committed
  // row under the same key, and that disagreement must be REFUSED rather than
  // resolved by overwriting whichever row is newer.
  const row = l2.rows.get(seeded.key);
  assert.ok(row);
  const rogue = '{"contractVersion":"context_task/v1","records":["rogue"]}';
  l2.rows.set(seeded.key, {
    ...row,
    payload: rogue,
    outputDigest: compiledContextOutputDigest(rogue),
    compilerVersion: '99',
  });

  const result = await cache.get(authority(), compileTask());
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error, 'deterministic_compilation_conflict');
  // The committed row is left exactly as it was: a conflict never mutates.
  assert.equal(l2.rows.get(seeded.key)?.payload, rogue);
});

test('an L2 row whose identity disagrees with the active resolution is never accepted as a hit', async () => {
  // The key is a digest, so a collision, a truncated pre-image, or a row
  // written by a differently-configured process can present a payload under a
  // key the caller asked for while describing a DIFFERENT compile. The read
  // path must compare the row's own identity columns against the resolution it
  // just resolved from authority, field by field, before serving those bytes.
  const identityFields = [
    ['projectId', 'project-2'],
    ['bindingGeneration', 2],
    ['purpose', 'orientation'],
    ['scopeId', 'task-2'],
    ['capsuleGeneration', 2],
    ['sourceStateDigest', `sha256:${'f'.repeat(64)}`],
    ['compilerVersion', '99'],
    ['rendererVersion', '99'],
    ['limitsProfile', 'task:1:1'],
  ] as const;

  for (const [field, wrong] of identityFields) {
    const l2 = memoryL2();
    const cache = createCompiledContextCache({ l2 });
    const seeded = await cache.get(authority(), compileTask());
    assert.equal(seeded.ok, true, field);
    if (!seeded.ok) return;

    cache.clearL1();
    const row = l2.rows.get(seeded.key);
    assert.ok(row, field);
    // The bytes stay internally consistent: only the row's declared identity
    // disagrees. A digest-only check cannot catch this.
    l2.rows.set(seeded.key, { ...row, [field]: wrong });

    const result = await cache.get(authority(), compileTask());
    assert.equal(result.ok, true, field);
    if (!result.ok) return;
    assert.equal(result.source, 'compiled', `${field} mismatch must not serve the stored row`);
    assert.equal(result.payload, seeded.payload, `${field}: recompiled truth must be unchanged`);
    assert.ok(cache.stats().corrupt >= 1, `${field} mismatch must be counted as corruption`);
  }
});

test('an L2 row whose identity exactly matches the active resolution is still served', async () => {
  const l2 = memoryL2();
  const cache = createCompiledContextCache({ l2 });
  const seeded = await cache.get(authority(), compileTask());
  assert.equal(seeded.ok, true);
  if (!seeded.ok) return;

  cache.clearL1();
  const result = await cache.get(authority(), () => {
    throw new Error('must not recompile: the durable row identity matches exactly');
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) return;
  assert.equal(result.source, 'l2');
  assert.equal(result.payload, seeded.payload);
  assert.equal(cache.stats().corrupt, 0);
});

test('the REAL store read result wires into the cache and serves an l2 hit', async () => {
  // The regression the type-level guard could not catch: a structurally
  // assignable TYPE is not the same as an actual RUNTIME value. This drives the
  // production `readCompiledContextCacheEntry` / `writeCompiledContextCacheEntry`
  // over a fake pg client holding real rows, feeds the result straight into
  // `createCompiledContextCache`, and asserts the payload comes back from L2
  // byte-for-byte. If the store omits identity, the read path rejects it and
  // `source` is 'compiled' instead of 'l2'.
  const rows = new Map<string, Record<string, unknown>>();
  const client = {
    async query(sql: string, params: unknown[] = []) {
      if (sql.includes('INSERT INTO')) {
        const key = String(params[0]);
        if (rows.has(key)) return { rows: [], rowCount: 0 };
        const row = Object.fromEntries(COMPILED_CONTEXT_CACHE_COLUMNS.map((column, index) => [column, params[index]]));
        row.manifest = JSON.parse(String(row.manifest));
        rows.set(key, row);
        return { rows: [{ cache_key: key }], rowCount: 1 };
      }
      const found = rows.get(String(params[0]));
      return { rows: found ? [found] : [], rowCount: found ? 1 : 0 };
    },
  };

  const durable = {
    async read(key: string) {
      return readCompiledContextCacheEntry(key, { client });
    },
    async write(
      key: string,
      payload: string,
      outputDigest: string,
      resolution: CompiledContextManifestResolution,
    ) {
      return writeCompiledContextCacheEntry(
        {
          cacheKey: key,
          keySchemaVersion: 'compiled-context-cache-key/v2',
          projectId: resolution.projectId,
          bindingGeneration: resolution.bindingGeneration,
          purpose: resolution.purpose,
          scopeId: resolution.scopeId,
          capsuleId: resolution.capsuleId,
          dependencyDigest: resolution.dependencyDigest,
          capsuleGeneration: resolution.capsuleGeneration,
          sourceStateDigest: resolution.sourceStateDigest,
          compilerVersion: resolution.compilerVersion,
          rendererVersion: resolution.rendererVersion,
          limitsProfile: resolution.limitsProfile,
          manifest: resolution.manifest,
          payload,
          outputDigest,
        },
        { client },
      );
    },
  };

  const cache = createCompiledContextCache({ l2: durable });
  const seeded = await cache.get(authority(), compileTask());
  assert.equal(seeded.ok, true, JSON.stringify(seeded));
  if (!seeded.ok) return;
  assert.equal(seeded.source, 'compiled');

  // A cold process sharing only the durable level must be served from L2.
  const restarted = createCompiledContextCache({ l2: durable });
  const hit = await restarted.get(authority(), () => {
    throw new Error('must not recompile: the durable row is present and valid');
  });
  assert.equal(hit.ok, true, JSON.stringify(hit));
  if (!hit.ok) return;
  assert.equal(hit.source, 'l2', 'the real store read must be wireable as an l2 hit');
  assert.equal(hit.payload, seeded.payload, 'cached bytes must equal compiled bytes');
  assert.equal(hit.outputDigest, seeded.outputDigest);
  assert.equal(hit.key, seeded.key, 'key equality must remain exact');
});

test('the real store read carries every identity field exactly as stored', async () => {
  // The identity must be the VALIDATED values the row actually holds — not
  // recomputed, defaulted, or renamed. Any drift here would either fail every
  // match (silent permanent recompile) or, worse, manufacture agreement.
  const resolution = (await authority().resolve()) as {
    ok: true;
    value: CompiledContextManifestResolution;
  };
  const payload = '{"contractVersion":"context_task/v1","records":[]}';
  const stored: Record<string, unknown> = {
    cache_key: 'a'.repeat(64),
    key_schema_version: 'compiled-context-cache-key/v2',
    project_id: resolution.value.projectId,
    binding_generation: resolution.value.bindingGeneration,
    purpose: resolution.value.purpose,
    scope_id: resolution.value.scopeId,
    capsule_id: resolution.value.capsuleId,
    dependency_digest: resolution.value.dependencyDigest,
    capsule_generation: resolution.value.capsuleGeneration,
    source_state_digest: resolution.value.sourceStateDigest,
    compiler_version: resolution.value.compilerVersion,
    renderer_version: resolution.value.rendererVersion,
    limits_profile: resolution.value.limitsProfile,
    manifest: resolution.value.manifest.map((entry) => ({ ...entry })),
    manifest_entry_count: resolution.value.manifest.length,
    payload,
    output_digest: compiledContextOutputDigest(payload),
    output_bytes: Buffer.byteLength(payload, 'utf8'),
  };
  const client = {
    async query() {
      return { rows: [stored], rowCount: 1 };
    },
  };

  const read = await readCompiledContextCacheEntry('a'.repeat(64), { client });
  assert.equal(read.ok, true);
  if (!read.ok || read.status !== 'hit') {
    assert.fail(`expected a verified hit, got ${JSON.stringify(read)}`);
  }

  const active = compiledContextCacheIdentity(resolution.value);
  for (const field of COMPILED_CONTEXT_IDENTITY_FIELDS) {
    assert.equal(read.entry[field], active[field], `${field} must be returned exactly as stored`);
  }
  assert.ok(compiledContextIdentityMatches(read.entry, active));

  // A single stored field disagreeing must break the match, proving the values
  // are genuinely compared rather than reconstructed from the resolution.
  for (const field of COMPILED_CONTEXT_IDENTITY_FIELDS) {
    const mutated: Partial<CompiledContextCacheIdentity> = {
      ...compiledContextCacheIdentity(resolution.value),
      [field]: typeof active[field] === 'number' ? 4242 : 'other',
    };
    assert.equal(
      compiledContextIdentityMatches(mutated, active),
      false,
      `${field} must participate in the identity match`,
    );
  }
});

test('the durable store row satisfies the identity contract without reshaping', () => {
  // The identity the read path compares is exactly the scalar set the durable
  // store already returns, so wiring the real L2 in cannot require inventing,
  // renaming, or recomputing a field. If these two ever drift, the production
  // adapter would have to translate — and a translation is where a mismatched
  // row becomes a served one.
  const record: CompiledContextCacheEntryRecord = {
    cacheKey: 'a'.repeat(64),
    keySchemaVersion: 'compiled-context-cache-key/v2',
    projectId: 'project-1',
    bindingGeneration: 1,
    purpose: 'task',
    scopeId: 'task-1', capsuleId: 'capsule-1', dependencyDigest: HEX_A,
    capsuleGeneration: 1,
    sourceStateDigest: HEX_S,
    compilerVersion: '1',
    rendererVersion: '1',
    limitsProfile: 'task:100000:100000',
    manifest: [],
    payload: '{}',
    outputDigest: 'b'.repeat(64),
    outputBytes: 2,
  };
  // Structural assignability is the claim: a stored record IS an identity.
  const identity: CompiledContextCacheIdentity = record;
  assert.ok(compiledContextIdentityMatches(identity, identity));

  for (const field of COMPILED_CONTEXT_IDENTITY_FIELDS) {
    assert.ok(field in record, `the durable record must carry ${field}`);
  }
  // The manifest is deliberately NOT an identity field: it is already folded
  // into the key, and re-comparing it on every read would cost more than the
  // recompile the cache exists to avoid.
  assert.ok(!(COMPILED_CONTEXT_IDENTITY_FIELDS as readonly string[]).includes('manifest'));
  assert.equal(COMPILED_CONTEXT_IDENTITY_FIELDS.length, 11);
});

test('no cached payload carries a raw body, prompt, transcript, or secret', async () => {
  const l2 = memoryL2();
  const cache = createCompiledContextCache({ l2 });
  const result = await cache.get(authority(), compileTask());
  assert.equal(result.ok, true);
  if (!result.ok) return;

  const stored = JSON.stringify([...l2.rows.values()]);
  for (const forbidden of ['prompt', 'transcript', 'stdout', 'stderr', 'password', 'secret', 'BEGIN PRIVATE KEY']) {
    assert.ok(!stored.includes(forbidden), `durable cache leaked ${forbidden}`);
  }
  // The payload is the compiled metadata contract and nothing more.
  const parsed = JSON.parse(result.payload) as { records: unknown[] };
  assert.equal(parsed.records.length, RECORDS.length);
});

test('observability reports bounded counters without exposing payload bodies', async () => {
  const l2 = memoryL2();
  const cache = createCompiledContextCache({ l2 });
  await cache.get(authority(), compileTask());
  await cache.get(authority(), compileTask());

  const stats = cache.stats();
  assert.equal(typeof stats.l1Hits, 'number');
  assert.equal(typeof stats.l2Hits, 'number');
  assert.equal(typeof stats.compiles, 'number');
  assert.equal(typeof stats.corrupt, 'number');
  assert.equal(stats.compiles, 1);
  assert.equal(stats.l1Hits, 1);
  assert.ok(!JSON.stringify(stats).includes('contractVersion'), 'stats must not embed payloads');
});
