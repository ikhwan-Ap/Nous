/**
 * Real-PostgreSQL acceptance proof for the L2 compiled-context cache table.
 *
 * The sibling `compiled-context-cache-store.test.ts` proves the read/write
 * boundary against fake clients: it asserts SQL text and hand-built rows. It
 * cannot prove what only a real server decides. This file proves exactly that:
 *
 *   * the manifest size bound actually REFUSES an oversize manifest. This is
 *     the claim a static-text assertion cannot make, because the obvious
 *     spelling — `pg_column_size(manifest) <= 262144` — silently admits a
 *     multi-megabyte manifest: pg_column_size reports the STORED size, and a
 *     compressible JSONB value is compressed (and possibly moved out of line)
 *     by TOAST before that size is taken. Only a live INSERT can show that the
 *     bound is measured on logical bytes for BOTH an inline and a TOASTed
 *     value.
 *   * the payload, digest, byte-attestation, purpose, and key-schema CHECKs
 *     are enforced by the server rather than only by the adapter;
 *   * the primary key really makes `ON CONFLICT (cache_key) DO NOTHING`
 *     idempotent against a committed row.
 *
 * Nothing here proves anything about cache POLICY (hit rates, eviction order,
 * L1 behaviour) — those are decided in process and are proven by the logic
 * suites.
 *
 * This file only ever talks to the disposable acceptance cluster
 * (127.0.0.1:55433/nous_acceptance, enforced by scripts/acceptance/guard.ts)
 * and skips entirely when NOUS_ACCEPTANCE_DATABASE_URL is unset, so `npm test`
 * stays database-free.
 */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import pg from 'pg';
import {
  COMPILED_CONTEXT_MANIFEST_BYTES_MAX,
  COMPILED_CONTEXT_PAYLOAD_MAX_BYTES,
  compiledContextOutputDigest,
  writeCompiledContextCacheEntry,
  readCompiledContextCacheEntry,
} from '../compiled-context-cache-store.js';
import { executeCompiledContextCacheRetention } from '../compiled-context-cache-retention-store.js';

import { validateAcceptanceDatabaseUrl } from '../../../../../scripts/acceptance/guard.js';
import { deriveCompiledContextCacheKey } from '../compiled-context-cache-key.js';

const databaseUrl = process.env.NOUS_ACCEPTANCE_DATABASE_URL;
const skip = databaseUrl ? false : 'isolated acceptance database not configured';

const MIGRATION = new URL(
  '../../../../db/migrations/2026-09-11_compiled_context_cache.sql',
  import.meta.url,
);

function digestOf(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

/** A bounded, well-formed manifest of `count` distinct selected identities. */
function manifest(count: number, pad = 0): string {
  return JSON.stringify(
    Array.from({ length: count }, (_, index) => ({
      recordId: `record-${index}`,
      version: 1,
      digest: 'a'.repeat(64),
      inclusionReasons: ['active_task'],
      ...(pad > 0 ? { pad: 'x'.repeat(pad) } : {}),
    })),
  );
}

type Row = Record<string, unknown>;

function row(overrides: Row = {}): Row {
  const payload = String(overrides.payload ?? '{"contractVersion":"context_task/v1","records":[]}');
  const suffix = randomUUID().replace(/-/g, '');
  return {
    cache_key: digestOf(`acc-${suffix}`),
    key_schema_version: 'compiled-context-cache-key/v1',
    project_id: `acc-project-${suffix.slice(0, 8)}`,
    binding_generation: 1,
    purpose: 'task',
    scope_id: `acc-task-${suffix.slice(0, 8)}`,
    capsule_generation: 1,
    source_state_digest: `sha256:${'b'.repeat(64)}`,
    compiler_version: '1',
    renderer_version: '1',
    limits_profile: 'task:100000:100000',
    manifest: manifest(1),
    manifest_entry_count: 1,
    payload,
    output_digest: compiledContextOutputDigest(payload),
    output_bytes: Buffer.byteLength(payload, 'utf8'),
    ...overrides,
  };
}

const COLUMNS = [
  'cache_key', 'key_schema_version', 'project_id', 'binding_generation', 'purpose',
  'scope_id', 'capsule_generation', 'source_state_digest', 'compiler_version',
  'renderer_version', 'limits_profile', 'manifest', 'manifest_entry_count',
  'payload', 'output_digest', 'output_bytes',
];

async function insert(client: pg.Client, candidate: Row) {
  return client.query(
    `INSERT INTO public.compiled_context_cache_entries (${COLUMNS.join(', ')})
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14,$15,$16)
     ON CONFLICT (cache_key) DO NOTHING
     RETURNING cache_key`,
    COLUMNS.map((column) => candidate[column]),
  );
}

async function refuses(client: pg.Client, candidate: Row, constraint: string): Promise<void> {
  // Each candidate runs in its own savepoint so one refusal does not abort the
  // rest of the suite's transaction.
  await client.query('SAVEPOINT probe');
  let refusal: unknown = null;
  try {
    await insert(client, candidate);
  } catch (error) {
    refusal = error;
  }
  await client.query('ROLLBACK TO SAVEPOINT probe');
  assert.ok(refusal, `expected ${constraint} to refuse the row`);
  // Match on the driver's structured constraint name rather than regex-matching
  // the message: constraint names are compared literally, and the message text
  // can embed regex metacharacters from the CHECK expression itself.
  const named = String((refusal as { constraint?: unknown }).constraint ?? '');
  const message = refusal instanceof Error ? refusal.message : String(refusal);
  assert.ok(
    named.includes(constraint) || message.includes(constraint),
    `expected refusal by ${constraint}, got ${named || message}`,
  );
}

async function withSchema(
  body: (client: pg.Client) => Promise<void>,
): Promise<void> {
  assert.ok(databaseUrl);
  const guarded = validateAcceptanceDatabaseUrl({ acceptanceUrl: databaseUrl });
  assert.ok(guarded.ok, 'refuse any non-disposable acceptance database');
  const client = new pg.Client({ connectionString: guarded.url });
  await client.connect();
  try {
    // The migration is the object under test: apply it, then prove the APPLIED
    // schema refuses what it claims to refuse.
    await client.query(readFileSync(MIGRATION, 'utf8'));
    await client.query('BEGIN');
    try {
      await body(client);
    } finally {
      await client.query('ROLLBACK');
    }
  } finally {
    await client.end();
  }
}

test('real PostgreSQL: v2 store roundtrips complete candidate identity and leaves v1 reapply intact', { skip }, async () => {
  await withSchema(async (client) => {
    const v2Migration = readFileSync(new URL('../../../../db/migrations/2026-09-16_compiled_context_cache_v2.sql', import.meta.url), 'utf8');
    await client.query(v2Migration);
    const manifest = [{ projectId: 'cache-v2-proof', recordId: 'task-1', version: 1,
      digest: 'a'.repeat(64), priority: 'P0' as const, authorityClass: 'lifecycle_state' as const,
      state: 'current' as const, inclusionReasons: ['active_task'] }];
    const input = { projectId: 'cache-v2-proof', bindingGeneration: 1, purpose: 'task' as const,
      scopeId: 'task-1', capsuleId: 'capsule-1', dependencyDigest: 'c'.repeat(64), capsuleGeneration: 1,
      sourceStateDigest: `sha256:${'b'.repeat(64)}`, compilerVersion: '1', rendererVersion: '1',
      limitsProfile: 'task/b100000/c100000', manifest };
    const key = deriveCompiledContextCacheKey(input);
    assert.ok(key.ok);
    const payload = JSON.stringify({ contractVersion: 'context_task/v1', records: manifest });
    const candidate = { ...input, cacheKey: key.value.key, keySchemaVersion: key.value.schemaVersion,
      payload, outputDigest: compiledContextOutputDigest(payload) };
    const write = await writeCompiledContextCacheEntry(candidate, { client });
    assert.deepEqual(write, { ok: true, status: 'inserted' });
    assert.deepEqual(await writeCompiledContextCacheEntry(candidate, { client }), { ok: true, status: 'deduped' });
    const read = await readCompiledContextCacheEntry(key.value.key, { client });
    assert.ok(read.ok && read.status === 'hit');
    assert.equal(read.entry.capsuleId, input.capsuleId);
    assert.equal(read.entry.dependencyDigest, input.dependencyDigest);
    assert.deepEqual(read.entry.manifest, manifest);
    await client.query(v2Migration);
    await client.query(readFileSync(MIGRATION, 'utf8'));
    const legacy = await client.query('SELECT count(*)::int AS count FROM public.compiled_context_cache_entries WHERE cache_key=$1', [key.value.key]);
    assert.equal(legacy.rows[0].count, 0);
    await client.query('SAVEPOINT weakened_v2');
    await client.query('ALTER TABLE public.compiled_context_cache_v2_entries DROP CONSTRAINT cache_v2_dependency_check');
    await assert.rejects(client.query(v2Migration));
    await client.query('ROLLBACK TO SAVEPOINT weakened_v2');
  });
});

test('suite is registered as guarded PostgreSQL acceptance', async () => {
  const { POSTGRES_SUITES, classifySuite } = await import(
    '../../../../../scripts/acceptance/run-acceptance.js'
  );
  const name = 'architecture/src/lib/context/__tests__/compiled-context-cache.acceptance.test.ts';
  assert.ok(POSTGRES_SUITES.includes(name));
  assert.equal(classifySuite(name), 'postgres');
});

test('the suite skips rather than falling back to any other database', () => {
  // The acceptance URL is the ONLY database identity this file reads: `skip` is
  // derived from it, and every live test is gated on that flag. Asserting the
  // behaviour rather than grepping this file's own source keeps the check from
  // matching its own assertion text.
  assert.equal(process.env.NOUS_ACCEPTANCE_DATABASE_URL, databaseUrl);
  assert.equal(skip === false, Boolean(databaseUrl));
  if (!databaseUrl) assert.equal(skip, 'isolated acceptance database not configured');
});

test('real PostgreSQL: the migration applies and is inert on reapply', { skip }, async () => {
  await withSchema(async (client) => {
    const relation = await client.query(
      "SELECT to_regclass('public.compiled_context_cache_entries') AS present",
    );
    assert.ok(relation.rows[0]?.present, 'the migration must create the cache table');

    // A healthy reapply is inert: it must not throw, and it must not drop or
    // weaken any law. Re-running inside the transaction proves both.
    await client.query(readFileSync(MIGRATION, 'utf8'));
    const again = await client.query(
      "SELECT to_regclass('public.compiled_context_cache_entries') AS present",
    );
    assert.ok(again.rows[0]?.present);
  });
});

/**
 * Install a same-named but WEAKENED constraint, the way a partially-applied or
 * hand-edited database ends up carrying law that satisfies a name check while
 * enforcing nothing. Returns the deparsed expression actually installed.
 */
async function weaken(
  client: pg.Client,
  constraint: string,
  weakExpression: string,
): Promise<string> {
  await client.query(
    `ALTER TABLE public.compiled_context_cache_entries DROP CONSTRAINT ${constraint}`,
  );
  await client.query(
    `ALTER TABLE public.compiled_context_cache_entries ADD CONSTRAINT ${constraint} CHECK (${weakExpression})`,
  );
  const installed = await client.query(
    `SELECT pg_get_expr(conbin, conrelid) AS expression
       FROM pg_constraint
      WHERE conrelid = 'public.compiled_context_cache_entries'::regclass
        AND conname = $1`,
    [constraint],
  );
  return String(installed.rows[0]?.expression ?? '');
}

test(
  'real PostgreSQL: a same-named but WEAKENED law aborts the reapply instead of being adopted',
  { skip },
  async () => {
    await withSchema(async (client) => {
      // The header claims "a same-named object carrying different semantics
      // aborts the migration instead of being adopted". A name-only existence
      // check cannot make that claim: the weakened namesake exists, so the
      // repair loop skips it and the migration reports success over law that
      // enforces nothing.
      const weakened = await weaken(
        client,
        'compiled_context_cache_entries_payload_check',
        'octet_length(payload) >= 0',
      );
      assert.match(weakened, /octet_length\(payload\) >= 0/);

      // Prove the weakened law is genuinely permissive BEFORE asserting the
      // abort, so this test fails for the right reason if the premise breaks.
      const huge = 'x'.repeat(COMPILED_CONTEXT_PAYLOAD_MAX_BYTES + 1);
      await client.query('SAVEPOINT permissive');
      const admitted = await insert(
        client,
        row({
          payload: huge,
          output_digest: compiledContextOutputDigest(huge),
          output_bytes: Buffer.byteLength(huge, 'utf8'),
        }),
      );
      assert.equal(admitted.rowCount, 1, 'the weakened law must admit an oversize payload');
      await client.query('ROLLBACK TO SAVEPOINT permissive');

      // Reapplying must ABORT rather than adopt the namesake.
      await client.query('SAVEPOINT reapply');
      let aborted: unknown = null;
      try {
        await client.query(readFileSync(MIGRATION, 'utf8'));
      } catch (error) {
        aborted = error;
      }
      await client.query('ROLLBACK TO SAVEPOINT reapply');
      assert.ok(aborted, 'reapply must abort on a same-named weakened law');
      const message = aborted instanceof Error ? aborted.message : String(aborted);
      assert.match(message, /compiled_context_cache_constraint_semantics_mismatch/);
      // The failure must name the offending constraint so triage is possible.
      assert.match(message, /compiled_context_cache_entries_payload_check/);
    });
  },
);

test(
  'real PostgreSQL: the semantic witness covers every re-asserted law, not just payload',
  { skip },
  async () => {
    // One constraint proving the mechanism is not enough: the hole is per-law,
    // so each re-asserted law must be checked by the same witness. These four
    // are representative of the distinct expression SHAPES the loop installs —
    // regex, IN-list, range, and the compound manifest bound — because
    // pg_get_expr normalizes each differently and a witness that works for one
    // shape can still be wrong for another.
    const representative: Array<[string, string]> = [
      ['compiled_context_cache_entries_source_state_digest_check', "source_state_digest ~ '^.*$'"],
      ['compiled_context_cache_entries_purpose_check', "purpose IN ('orientation','task','expansion','resume')"],
      ['compiled_context_cache_entries_capsule_generation_check', 'capsule_generation >= 0'],
      [
        'compiled_context_cache_entries_manifest_check',
        "jsonb_typeof(manifest) = 'array' AND jsonb_array_length(manifest) BETWEEN 1 AND 384",
      ],
    ];

    for (const [constraint, weakExpression] of representative) {
      await withSchema(async (client) => {
        await weaken(client, constraint, weakExpression);
        await client.query('SAVEPOINT reapply');
        let aborted: unknown = null;
        try {
          await client.query(readFileSync(MIGRATION, 'utf8'));
        } catch (error) {
          aborted = error;
        }
        await client.query('ROLLBACK TO SAVEPOINT reapply');
        assert.ok(aborted, `reapply must abort on a weakened ${constraint}`);
        const message = aborted instanceof Error ? aborted.message : String(aborted);
        assert.match(message, /compiled_context_cache_constraint_semantics_mismatch/, constraint);
        assert.ok(message.includes(constraint), `the abort must name ${constraint}: ${message}`);
      });
    }
  },
);

test(
  'real PostgreSQL: a missing law is still REPAIRED rather than treated as a mismatch',
  { skip },
  async () => {
    await withSchema(async (client) => {
      // The semantic witness must not turn the repair loop into a pure
      // verifier: an ABSENT law is exactly the partial-apply case the loop
      // exists to fix, and it must still be added rather than aborted on.
      await client.query(
        'ALTER TABLE public.compiled_context_cache_entries DROP CONSTRAINT compiled_context_cache_entries_manifest_check',
      );
      await client.query(
        'ALTER TABLE public.compiled_context_cache_entries DROP CONSTRAINT compiled_context_cache_entries_payload_check',
      );

      await client.query(readFileSync(MIGRATION, 'utf8'));

      const restored = await client.query(
        `SELECT conname FROM pg_constraint
          WHERE conrelid = 'public.compiled_context_cache_entries'::regclass AND contype = 'c'`,
      );
      const names = new Set(restored.rows.map((r) => String(r.conname)));
      assert.ok(names.has('compiled_context_cache_entries_manifest_check'), 'manifest law must be restored');
      assert.ok(names.has('compiled_context_cache_entries_payload_check'), 'payload law must be restored');

      // And the restored law actually enforces: the TOAST bypass stays closed.
      const huge = 'x'.repeat(COMPILED_CONTEXT_PAYLOAD_MAX_BYTES + 1);
      await refuses(
        client,
        row({
          payload: huge,
          output_digest: compiledContextOutputDigest(huge),
          output_bytes: Buffer.byteLength(huge, 'utf8'),
        }),
        'compiled_context_cache_entries_payload_check',
      );
    });
  },
);

test(
  'real PostgreSQL: an exact reapply stays inert and preserves every constraint identity',
  { skip },
  async () => {
    await withSchema(async (client) => {
      const before = await client.query(
        `SELECT conname, oid, pg_get_expr(conbin, conrelid) AS expression
           FROM pg_constraint
          WHERE conrelid = 'public.compiled_context_cache_entries'::regclass AND contype = 'c'
          ORDER BY conname`,
      );
      assert.equal(before.rows.length, 17, 'the migration installs 17 CHECK laws');

      await client.query(readFileSync(MIGRATION, 'utf8'));

      const after = await client.query(
        `SELECT conname, oid, pg_get_expr(conbin, conrelid) AS expression
           FROM pg_constraint
          WHERE conrelid = 'public.compiled_context_cache_entries'::regclass AND contype = 'c'
          ORDER BY conname`,
      );
      // Identical OIDs prove nothing was dropped and re-added: a healthy
      // reapply touches no law at all.
      assert.deepEqual(
        after.rows.map((r) => [String(r.conname), String(r.oid), String(r.expression)]),
        before.rows.map((r) => [String(r.conname), String(r.oid), String(r.expression)]),
        'an exact reapply must leave every constraint identity untouched',
      );
    });
  },
);

test(
  'real PostgreSQL: an oversize manifest is REFUSED even when it arrives as a TOAST pointer',
  { skip },
  async () => {
    await withSchema(async (client) => {
      // The exact bypass this bound exists to close, reproduced end to end.
      //
      // A literal parameter is detoasted before a CHECK sees it, so a plain
      // INSERT is refused by either spelling and proves nothing. The bypass
      // needs the value to reach the CHECK as an ALREADY-TOASTED datum, which
      // is what `INSERT ... SELECT` from another table produces:
      // pg_column_size does not detoast, so it measures the compressed/pointer
      // size rather than the value.
      const compressible = manifest(384, 3_000);
      const logicalBytes = Buffer.byteLength(compressible, 'utf8');
      assert.ok(
        logicalBytes > COMPILED_CONTEXT_MANIFEST_BYTES_MAX,
        `probe manifest must exceed the ${COMPILED_CONTEXT_MANIFEST_BYTES_MAX} byte bound`,
      );

      // Stage the value in an UNBOUNDED table so the server stores and TOASTs it.
      await client.query('CREATE TEMP TABLE toast_source (m JSONB NOT NULL) ON COMMIT DROP');
      await client.query('INSERT INTO toast_source (m) VALUES ($1::jsonb)', [compressible]);

      // Prove the bypass premise on THIS server: as stored, pg_column_size
      // falls UNDER the bound while the logical size is multiples of it. If
      // this ever stops holding, the test fails loudly rather than passing for
      // the wrong reason.
      const measured = await client.query(
        'SELECT pg_column_size(m) AS stored, octet_length(m::text) AS logical FROM toast_source',
      );
      const stored = Number(measured.rows[0]?.stored);
      const logical = Number(measured.rows[0]?.logical);
      assert.ok(logical > COMPILED_CONTEXT_MANIFEST_BYTES_MAX, 'logical size must exceed the bound');
      assert.ok(
        stored <= COMPILED_CONTEXT_MANIFEST_BYTES_MAX,
        `pg_column_size (${stored}) must fall under the bound for this to be a real bypass`,
      );

      // Demonstrate that a pg_column_size bound ADMITS this datum...
      await client.query(
        `CREATE TEMP TABLE bound_by_stored_size (
           m JSONB NOT NULL CHECK (pg_column_size(m) <= ${COMPILED_CONTEXT_MANIFEST_BYTES_MAX})
         ) ON COMMIT DROP`,
      );
      await client.query('INSERT INTO bound_by_stored_size (m) SELECT m FROM toast_source');
      const admitted = await client.query(
        'SELECT octet_length(m::text) AS logical FROM bound_by_stored_size',
      );
      assert.equal(
        Number(admitted.rows[0]?.logical),
        logical,
        'a pg_column_size bound must be shown to admit the oversize value',
      );

      // ...while the APPLIED migration refuses it on the same TOASTed path.
      const candidate = row({ manifest_entry_count: 384 });
      await client.query('SAVEPOINT toasted');
      let refusal: unknown = null;
      try {
        await client.query(
          `INSERT INTO public.compiled_context_cache_entries (${COLUMNS.join(', ')})
           SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11, toast_source.m, $12,$13,$14,$15
             FROM toast_source`,
          [
            candidate.cache_key, candidate.key_schema_version, candidate.project_id,
            candidate.binding_generation, candidate.purpose, candidate.scope_id,
            candidate.capsule_generation, candidate.source_state_digest,
            candidate.compiler_version, candidate.renderer_version, candidate.limits_profile,
            candidate.manifest_entry_count, candidate.payload, candidate.output_digest,
            candidate.output_bytes,
          ],
        );
      } catch (error) {
        refusal = error;
      }
      await client.query('ROLLBACK TO SAVEPOINT toasted');
      assert.ok(refusal, 'the applied manifest bound must refuse an oversize TOASTed manifest');
      assert.equal(
        String((refusal as { constraint?: unknown }).constraint ?? ''),
        'compiled_context_cache_entries_manifest_check',
      );
    });
  },
);

test(
  'real PostgreSQL: the manifest bound admits a large-but-legal manifest, inline and TOASTed',
  { skip },
  async () => {
    await withSchema(async (client) => {
      // A full 384-entry manifest sits comfortably under the byte bound, so the
      // largest legal manifest the entry ceiling permits must be ADMITTED. A
      // bound that refuses legal manifests is as wrong as one that admits
      // illegal ones.
      const legal = manifest(384);
      const bytes = Buffer.byteLength(legal, 'utf8');
      assert.ok(
        bytes < COMPILED_CONTEXT_MANIFEST_BYTES_MAX,
        `a full ${384}-entry manifest must be legal; probe is ${bytes} bytes`,
      );
      const candidate = row({ manifest: legal, manifest_entry_count: 384 });
      const inserted = await insert(client, candidate);
      assert.equal(inserted.rowCount, 1, 'a legal large manifest must be admitted');

      // What was admitted survives storage intact: the bound measures bytes, it
      // does not truncate or reshape what it lets through.
      const stored = await client.query(
        `SELECT jsonb_array_length(manifest) AS entries
           FROM public.compiled_context_cache_entries WHERE cache_key = $1`,
        [candidate.cache_key],
      );
      assert.equal(Number(stored.rows[0]?.entries), 384);

      // And the inline (small, uncompressed) case still works.
      const small = await insert(client, row({ manifest: manifest(1), manifest_entry_count: 1 }));
      assert.equal(small.rowCount, 1);

      // One entry over the ceiling is refused by the entry bound, so the two
      // bounds together close both the count and the byte dimension.
      await refuses(
        client,
        row({ manifest: manifest(385), manifest_entry_count: 384 }),
        'compiled_context_cache_entries_manifest_check',
      );
    });
  },
);

test('real PostgreSQL: payload, digest, and byte attestation are server-enforced', { skip }, async () => {
  await withSchema(async (client) => {
    const payload = '{"contractVersion":"context_task/v1","records":[]}';

    // An oversize payload is refused rather than truncated. The byte count is
    // stated HONESTLY so the payload bound is what refuses it, not the
    // attestation bound.
    const huge = 'x'.repeat(COMPILED_CONTEXT_PAYLOAD_MAX_BYTES + 1);
    await refuses(
      client,
      row({
        payload: huge,
        output_digest: compiledContextOutputDigest(huge),
        output_bytes: Buffer.byteLength(huge, 'utf8'),
      }),
      'compiled_context_cache_entries_payload_check',
    );

    // A row that lies about its own byte count cannot exist.
    await refuses(
      client,
      row({ payload, output_bytes: 999_999 }),
      'compiled_context_cache_entries_output_bytes_check',
    );

    // Identity columns must be well-formed digests / closed vocabulary.
    await refuses(
      client,
      row({ output_digest: 'not-a-digest' }),
      'compiled_context_cache_entries_output_digest_check',
    );
    await refuses(
      client,
      row({ source_state_digest: 'nope' }),
      'compiled_context_cache_entries_source_state_digest_check',
    );
    // A bare hex digest is not a source-state digest: exactly one spelling.
    await refuses(
      client,
      row({ source_state_digest: 'b'.repeat(64) }),
      'compiled_context_cache_entries_source_state_digest_check',
    );
    await refuses(client, row({ purpose: 'resume' }), 'compiled_context_cache_entries_purpose_check');
    await refuses(
      client,
      row({ key_schema_version: 'compiled-context-cache-key/v0' }),
      'compiled_context_cache_entries_key_schema_version_check',
    );
    await refuses(
      client,
      row({ manifest: '[]', manifest_entry_count: 1 }),
      'compiled_context_cache_entries_manifest_check',
    );
    await refuses(
      client,
      row({ limits_profile: 'task:100000:100000 ' }),
      'compiled_context_cache_entries_limits_profile_check',
    );
  });
});

test('real PostgreSQL: the cache key primary key makes an insert idempotent', { skip }, async () => {
  await withSchema(async (client) => {
    const candidate = row();
    const first = await insert(client, candidate);
    assert.equal(first.rowCount, 1);

    // Same key, DIFFERENT payload: the conflict clause must leave the committed
    // row untouched rather than overwrite it.
    const other = '{"contractVersion":"context_task/v1","records":["different"]}';
    const second = await insert(client, {
      ...candidate,
      payload: other,
      output_digest: compiledContextOutputDigest(other),
      output_bytes: Buffer.byteLength(other, 'utf8'),
    });
    assert.equal(second.rowCount, 0, 'a duplicate key must insert nothing');

    const committed = await client.query(
      'SELECT payload, output_digest FROM public.compiled_context_cache_entries WHERE cache_key = $1',
      [candidate.cache_key],
    );
    assert.equal(committed.rows[0]?.payload, candidate.payload, 'the committed row must not change');
    assert.equal(committed.rows[0]?.output_digest, candidate.output_digest);
  });
});

test('real PostgreSQL: retention deletes only exact project-scoped keys and retries idempotently', { skip }, async () => {
  await withSchema(async (client) => {
    const projectA = 'retention-project-a';
    const projectB = 'retention-project-b';
    const rowA = row({ project_id: projectA });
    const rowB = row({ project_id: projectB });
    await insert(client, rowA);
    await insert(client, rowB);

    const first = await executeCompiledContextCacheRetention({
      projectId: projectA,
      // Include B's real key deliberately: the project fence, not key secrecy,
      // must prevent cross-project deletion.
      cacheKeys: [String(rowA.cache_key), String(rowB.cache_key)],
    }, { client });
    assert.deepEqual(first, {
      ok: true,
      requested: 2,
      deleted: 1,
      alreadyAbsent: 1,
    });

    const remaining = await client.query(
      `SELECT project_id, cache_key
         FROM public.compiled_context_cache_entries
        WHERE cache_key = ANY($1::char(64)[])
        ORDER BY project_id`,
      [[rowA.cache_key, rowB.cache_key]],
    );
    assert.deepEqual(
      remaining.rows.map((entry) => [String(entry.project_id), String(entry.cache_key).trim()]),
      [[projectB, String(rowB.cache_key)]],
      'a project-scoped sweep must preserve the foreign row even when its exact key is supplied',
    );

    const retry = await executeCompiledContextCacheRetention({
      projectId: projectA,
      cacheKeys: [String(rowA.cache_key)],
    }, { client });
    assert.deepEqual(retry, {
      ok: true,
      requested: 1,
      deleted: 0,
      alreadyAbsent: 1,
    });
  });
});

test('real PostgreSQL: the applied table carries exactly the closed column set', { skip }, async () => {
  await withSchema(async (client) => {
    const applied = await client.query(
      `SELECT a.attname AS column_name
         FROM pg_attribute a
        WHERE a.attrelid = 'public.compiled_context_cache_entries'::regclass
          AND a.attnum > 0 AND NOT a.attisdropped
        ORDER BY a.attnum`,
    );
    const columns = applied.rows.map((r) => String(r.column_name));
    assert.deepEqual(columns, [...COLUMNS, 'created_at', 'last_used_at', 'use_count']);

    // No column may be a generic raw-data sink, whatever it is named.
    for (const column of columns) {
      assert.doesNotMatch(
        column,
        /raw|prompt|transcript|stdout|stderr|secret|token|password|credential|cwd/i,
        `column ${column} names a forbidden durable sink`,
      );
    }
  });
});
