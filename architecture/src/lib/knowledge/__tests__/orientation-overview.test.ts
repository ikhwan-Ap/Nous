/**
 * K4 — the production caller that supplies a bounded knowledge overview to the
 * orientation projection lane.
 *
 * `buildKnowledgeOverview` and `resolveProjectTruth` were both accepted and
 * proven, and `projectPendingOrientation` already accepts a precomputed
 * overview — but nothing in production ever built one, so every live projection
 * published `knowledgeOverview: null` regardless of what the project actually
 * knew. These tests pin the missing caller.
 *
 * They exercise the REAL producers. `resolveProjectTruth` and
 * `buildKnowledgeOverview` are imported and run, never stubbed: a test that
 * mocked them would prove only that a function was called, not that the bytes a
 * session receives were derived from durable rows.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { deriveCanonicalKnowledgeIdentity } from '../canonical-identity.js';
import {
  ORIENTATION_OVERVIEW_RECORD_MAX,
  isOrientationKnowledgeOverviewEnabled,
  resolveOrientationKnowledgeOverview,
} from '../orientation-overview.js';
import { summarizeKnowledgeOverview } from '../../lifecycle/orientation-projection-worker.js';

const PROJECT_UUID = '11111111-2222-3333-4444-555555555555';
const FOREIGN_UUID = '99999999-8888-7777-6666-555555555555';
const SLUG = 'test-app';
const ENABLED = { NOUS_ORIENTATION_KNOWLEDGE_OVERVIEW_ENABLED: 'true' } as NodeJS.ProcessEnv;

type Row = Record<string, unknown>;

type RecordFixture = {
  contextId: string;
  knowledgeKind: string;
  localKey: string;
  knowledgeId: string;
  /** How the K3 resolver should answer for this record. */
  state?: 'current' | 'conflict' | 'missing_record';
};

function fixture(
  localKey: string,
  overrides: { contextId?: string; knowledgeKind?: string; state?: RecordFixture['state'] } = {},
): RecordFixture {
  const contextId = overrides.contextId ?? 'procurement';
  const knowledgeKind = overrides.knowledgeKind ?? 'glossary_term';
  const identity = deriveCanonicalKnowledgeIdentity({
    projectId: PROJECT_UUID,
    contextId,
    knowledgeKind: knowledgeKind as never,
    localKey,
  });
  assert.ok(identity.ok, 'fixture identity must derive');
  return {
    contextId,
    knowledgeKind,
    // The STORED normalized form, which is what the listing statement returns.
    localKey: identity.value.normalizedLocalKey,
    knowledgeId: identity.value.knowledgeId,
    state: overrides.state ?? 'current',
  };
}

/** One row shaped exactly like `RESOLVE_CURRENT_KNOWLEDGE_SQL` returns. */
function resolutionRow(record: RecordFixture): Row {
  if (record.state === 'missing_record') {
    return { scope_found: 1, record_found: 0 };
  }
  return {
    scope_found: 1,
    record_found: 1,
    max_admitted_version: 3,
    authority_variants: 1,
    edge_found: 0,
    edge_state: null,
    authority_found: 0,
    authority_state: null,
    conflict_relations: record.state === 'conflict' ? 1 : 0,
    lineage_state: 'active',
    freshness_usable_state: null,
    context_id: record.contextId,
    knowledge_kind: record.knowledgeKind,
    normalized_local_key: record.localKey,
    publication_id: 'kpub_' + 'a'.repeat(32),
    version_no: 3,
    tier: 'B',
    reviewer_id: 'reviewer-1',
    reviewer_clearance: 'user',
    durable_authority: true,
    // Null on purpose: a governing decision would require an E5 edge, which is a
    // different lane's fact and not what this caller is proving.
    governing_decision_id: null,
    batch_id: 'batch-1',
    contract_version: 'knowledge_publication/v1',
    normalized_statement: 'the project states ' + record.localKey,
    display_label: record.localKey,
    assertion_class: 'explicit_fact',
    statement_digest: 'c'.repeat(64),
    source_digest: 'd'.repeat(64),
  };
}

function makeClient(options: {
  records?: RecordFixture[];
  resolveTo?: string | null;
  failListing?: boolean;
  failResolution?: boolean;
} = {}) {
  const records = options.records ?? [];
  const statements: Array<{ sql: string; params?: unknown[] }> = [];
  const resolved = options.resolveTo === undefined ? PROJECT_UUID : options.resolveTo;

  return {
    statements,
    async query(sql: string, params?: unknown[]): Promise<{ rows: Row[]; rowCount?: number }> {
      statements.push({ sql, params });
      // ORDER MATTERS. The K3 resolution statement contains BOTH `FROM projects`
      // (its scope CTE) and `FROM knowledge_records` (its record CTE), so it
      // must be matched FIRST or a looser branch below would answer it with the
      // wrong row shape — which reads as `project_identity_mismatch` and would
      // silently turn every record into a degraded count.
      if (/WITH scope AS/.test(sql)) {
        if (options.failResolution) throw new Error('resolution unavailable');
        const knowledgeId = String(params?.[0] ?? '');
        const record = records.find((candidate) => candidate.knowledgeId === knowledgeId);
        // An identity the listing never produced must not resolve to anything.
        return { rows: [record ? resolutionRow(record) : { scope_found: 1, record_found: 0 }] };
      }
      if (/FROM knowledge_records/.test(sql)) {
        if (options.failListing) throw new Error('listing unavailable');
        return {
          rows: records.map((record) => ({
            context_id: record.contextId,
            knowledge_kind: record.knowledgeKind,
            normalized_local_key: record.localKey,
            knowledge_id: record.knowledgeId,
          })),
        };
      }
      if (/FROM projects/.test(sql)) {
        return { rows: resolved === null ? [] : [{ id: resolved }] };
      }
      return { rows: [] };
    },
  };
}

test('the caller builds a real bounded overview from durable rows through the accepted K4 producers', async () => {
  const records = [fixture('supplier onboarding clause'), fixture('payment terms')];
  const client = makeClient({ records });

  const resolved = await resolveOrientationKnowledgeOverview(
    { databaseUrl: '', lifecycleProjectId: PROJECT_UUID, registeredProjectSlug: SLUG },
    { client, env: ENABLED },
  ) as any;

  assert.ok(resolved, 'a project with published knowledge must produce an overview');
  const overview = resolved.overview;
  // The genuine producer's contract, not a hand-rolled stand-in.
  assert.equal(overview.contractVersion, 'knowledge_overview/v2');
  assert.equal(overview.projectId, PROJECT_UUID);
  assert.equal(resolved.knowledgeProjectId, PROJECT_UUID);
  assert.equal(resolved.listingTruncated, false);
  assert.equal(overview.consideredCount, 2);
  assert.equal(overview.authoritativeCount, 2);
  assert.equal(overview.degradedCount, 0);
  assert.equal(overview.attention, 'none');

  // END-TO-END: the orientation worker's own validator accepts these bytes. This
  // is what proves the caller is wired to the surface that actually publishes,
  // rather than to a compatible-looking shape.
  const summary = summarizeKnowledgeOverview(overview, PROJECT_UUID);
  assert.equal(summary.consideredCount, 2);
  assert.equal(summary.authoritativeCount, 2);
  assert.equal(summary.attention, 'none');
  assert.match(summary.overviewDigest, /^sha256:[0-9a-f]{64}$/);
});

test('a degraded record is counted rather than served, and the worst attention state survives', async () => {
  const records = [fixture('supplier onboarding clause'), fixture('disputed term', { state: 'conflict' })];
  const client = makeClient({ records });

  const overview = (await resolveOrientationKnowledgeOverview(
    { databaseUrl: '', lifecycleProjectId: PROJECT_UUID, registeredProjectSlug: SLUG },
    { client, env: ENABLED },
  ) as any)?.overview;

  assert.ok(overview);
  assert.equal(overview.consideredCount, 2);
  assert.equal(overview.authoritativeCount, 1);
  assert.equal(overview.degradedCount, 1);
  assert.equal(overview.attention, 'blocked');
  // A degraded group names a shape and a count; it never names a record.
  for (const group of overview.degraded) {
    assert.deepEqual(Object.keys(group).sort(), ['attention', 'count', 'nextAction', 'outcome']);
  }
});

test('the listing is project-scoped by the resolved UUID and bounded by an explicit LIMIT', async () => {
  const client = makeClient({ records: [fixture('a term')] });

  await resolveOrientationKnowledgeOverview(
    { databaseUrl: '', lifecycleProjectId: PROJECT_UUID, registeredProjectSlug: SLUG, limit: 10_000 },
    { client, env: ENABLED },
  );

  const listing = client.statements.find(
    (s) => /FROM knowledge_records/.test(s.sql) && !/WITH scope AS/.test(s.sql),
  );
  const scopeReads = client.statements.filter(
    (s) => /FROM projects/.test(s.sql) && !/WITH scope AS/.test(s.sql),
  );
  assert.equal(scopeReads.length, 1, 'the scope is resolved once, not per record');
  assert.ok(listing, 'the caller must list candidate identities');
  // Scoped by the trusted resolved UUID, never by a caller-supplied value.
  assert.equal(listing!.params?.[0], PROJECT_UUID);
  assert.match(listing!.sql, /\$1::uuid/);
  assert.match(listing!.sql, /LIMIT/);
  // A caller asking for more than the ceiling gets the ceiling plus exactly one
  // detection sentinel, never an unbounded scan.
  assert.equal(listing!.params?.[1], ORIENTATION_OVERVIEW_RECORD_MAX + 1);

  // The slug resolution happened FIRST, so nothing was scoped before the scope
  // itself was trusted.
  assert.equal(client.statements[0], scopeReads[0]);
});

test('every truth resolution carries both identifier spaces so K3 binds project and slug together', async () => {
  const records = [fixture('supplier onboarding clause')];
  const client = makeClient({ records });

  await resolveOrientationKnowledgeOverview(
    { databaseUrl: '', lifecycleProjectId: PROJECT_UUID, registeredProjectSlug: SLUG },
    { client, env: ENABLED },
  );

  const resolutions = client.statements.filter((s) => /WITH scope AS/.test(s.sql));
  assert.equal(resolutions.length, 1, 'exactly one resolution per listed identity');
  // [knowledgeId, projectId, contextId, projectSlug] — the UUID and the slug
  // travel together, which is what lets K3 refuse a mismatched pair.
  assert.equal(resolutions[0].params?.[1], PROJECT_UUID);
  assert.equal(resolutions[0].params?.[3], SLUG);
  // The identity re-derived from the stored normalized key round-trips to the
  // exact knowledge_id the listing returned.
  assert.equal(resolutions[0].params?.[0], records[0].knowledgeId);
});

test('an unregistered project, an empty project, and a failed read each yield null rather than a partial overview', async () => {
  const unregistered = await resolveOrientationKnowledgeOverview(
    { databaseUrl: '', lifecycleProjectId: PROJECT_UUID, registeredProjectSlug: SLUG },
    { client: makeClient({ resolveTo: null }), env: ENABLED },
  );
  assert.equal(unregistered, null, 'an unregistered project must not produce an overview');

  const empty = await resolveOrientationKnowledgeOverview(
    { databaseUrl: '', lifecycleProjectId: PROJECT_UUID, registeredProjectSlug: SLUG },
    { client: makeClient({ records: [] }), env: ENABLED },
  );
  assert.equal(empty, null, 'a project with no published knowledge must publish null, not an empty summary');

  const listingFailed = await resolveOrientationKnowledgeOverview(
    { databaseUrl: '', lifecycleProjectId: PROJECT_UUID, registeredProjectSlug: SLUG },
    { client: makeClient({ records: [fixture('a term')], failListing: true }), env: ENABLED },
  );
  assert.equal(listingFailed, null, 'a failed listing must fail closed to null');

  const resolutionFailed = await resolveOrientationKnowledgeOverview(
    { databaseUrl: '', lifecycleProjectId: PROJECT_UUID, registeredProjectSlug: SLUG },
    { client: makeClient({ records: [fixture('a term')], failResolution: true }), env: ENABLED },
  );
  // A refused resolution is `unavailable`, which is a DEGRADED count — the
  // project genuinely has records and the reader must be told they could not be
  // read, never that everything is calm.
  assert.ok(resolutionFailed, 'an unreadable record is disclosed, not silently dropped');
  assert.equal((resolutionFailed as any).overview.authoritativeCount, 0);
  assert.equal((resolutionFailed as any).overview.degradedCount, 1);
  assert.equal((resolutionFailed as any).overview.attention, 'blocked');
});

test('a lifecycle TEXT id and matching registered slug produce an overview with a private durable binding', async () => {
  // Lifecycle event/project identity is intentionally TEXT. It is NOT a UUID
  // and must stay that way: it keys lifecycle state while knowledge tables key
  // `projects.id`. The scheduled caller resolves the slug to that UUID and
  // carries it PRIVATELY to the worker rather than asking the two spaces to be
  // equal or publishing the UUID to SessionStart.
  const client = makeClient({ records: [fixture('supplier onboarding clause')] });

  const resolved = await resolveOrientationKnowledgeOverview(
    { databaseUrl: '', lifecycleProjectId: 'life-1', registeredProjectSlug: SLUG },
    { client, env: ENABLED },
  ) as any;

  assert.ok(resolved, 'the TEXT lifecycle identity must not suppress real project knowledge');
  assert.equal(resolved.knowledgeProjectId, PROJECT_UUID);
  assert.equal(resolved.overview.projectId, PROJECT_UUID);
  assert.equal(resolved.overview.authoritativeCount, 1);
  // `life-1` is lifecycle-only. It reaches neither the K3 request nor the
  // knowledge overview body.
  const resolutions = client.statements.filter((s) => /WITH scope AS/.test(s.sql));
  assert.equal(resolutions[0].params?.[1], PROJECT_UUID);

  const foreignClient = makeClient({ records: [fixture('a term')], resolveTo: FOREIGN_UUID });
  const foreign = await resolveOrientationKnowledgeOverview(
    { databaseUrl: '', lifecycleProjectId: 'life-1', registeredProjectSlug: SLUG },
    { client: foreignClient, env: ENABLED },
  );
  // A slug resolving to a different durable project is itself a valid knowledge
  // scope; it is NOT foreign to `life-1`, which is a separate namespace. Its
  // durable binding is what the worker later validates against the body.
  assert.ok(foreign);
  assert.equal((foreign as any).knowledgeProjectId, FOREIGN_UUID);
});

test('the candidate listing asks for one sentinel row and discloses a >64 window without resolving it', async () => {
  const records = Array.from({ length: ORIENTATION_OVERVIEW_RECORD_MAX + 1 }, (_, index) =>
    fixture('candidate ' + String(index).padStart(3, '0')));
  const client = makeClient({ records });

  const resolved = await resolveOrientationKnowledgeOverview(
    { databaseUrl: '', lifecycleProjectId: 'life-1', registeredProjectSlug: SLUG },
    { client, env: ENABLED },
  ) as any;

  assert.ok(resolved);
  assert.equal(resolved.listingTruncated, true, 'the unseen sentinel must be disclosed');
  assert.equal(resolved.overview.consideredCount, ORIENTATION_OVERVIEW_RECORD_MAX);
  const listing = client.statements.find(
    (s) => /FROM knowledge_records/.test(s.sql) && !/WITH scope AS/.test(s.sql),
  );
  assert.equal(listing?.params?.[1], ORIENTATION_OVERVIEW_RECORD_MAX + 1);
  // The sentinel proves that more exists; it never widens work by becoming a
  // 65th K3 resolution.
  assert.equal(
    client.statements.filter((s) => /WITH scope AS/.test(s.sql)).length,
    ORIENTATION_OVERVIEW_RECORD_MAX,
  );
});

test('no statement, label, or lookup key from any record reaches the summary the manifest carries', async () => {
  const secretish = 'supplier onboarding clause';
  const records = [fixture(secretish)];
  const client = makeClient({ records });

  const overview = (await resolveOrientationKnowledgeOverview(
    { databaseUrl: '', lifecycleProjectId: PROJECT_UUID, registeredProjectSlug: SLUG },
    { client, env: ENABLED },
  ) as any)?.overview;
  assert.ok(overview);

  // The producer genuinely carried the metadata...
  assert.equal(overview.items.length, 1);
  assert.equal(overview.items[0].normalizedLocalKey, secretish);
  // ...and the producer never carries the BODY at all.
  assert.equal(Object.hasOwn(overview.items[0], 'normalizedStatement'), false);
  assert.equal(Object.hasOwn(overview.items[0], 'displayLabel'), false);

  // What the manifest actually publishes is strictly narrower: no items, no
  // degraded groups, no record identity of any kind.
  const summary = summarizeKnowledgeOverview(overview, PROJECT_UUID);
  const serialized = JSON.stringify(summary);
  for (const forbidden of [
    secretish,
    'the project states',
    'glossary_term',
    'procurement',
    records[0].knowledgeId,
    'c'.repeat(64),
  ]) {
    assert.equal(serialized.includes(forbidden), false, 'the delivered summary leaked ' + forbidden);
  }
});

test('the overview defaults on while explicit false and malformed values disable it', async () => {
  const records = [fixture('supplier onboarding clause')];

  assert.equal(isOrientationKnowledgeOverviewEnabled(undefined), true);
  assert.equal(isOrientationKnowledgeOverviewEnabled(''), false);
  assert.equal(isOrientationKnowledgeOverviewEnabled('false'), false);
  assert.equal(isOrientationKnowledgeOverviewEnabled('true'), true);

  const offClient = makeClient({ records });
  const off = await resolveOrientationKnowledgeOverview(
    { databaseUrl: '', lifecycleProjectId: PROJECT_UUID, registeredProjectSlug: SLUG },
    { client: offClient, env: { NOUS_ORIENTATION_KNOWLEDGE_OVERVIEW_ENABLED: 'false' } as NodeJS.ProcessEnv },
  );
  assert.equal(off, null, 'K4 consumption must not be default-on');
  // Default-off costs nothing: no scope resolution, no listing, no resolution.
  assert.equal(offClient.statements.length, 0);
});

test('the caller re-derives no verdict of its own and holds no second authority ladder', () => {
  const source = readFileSync(fileURLToPath(new URL('../orientation-overview.ts', import.meta.url)), 'utf8');
  // Every verdict must come from `resolveProjectTruth` and every projection from
  // `buildKnowledgeOverview`. A copy of K3's severity law here would be a second
  // authority that drifts from the first.
  for (const banned of [
    'USABLE_STATE_SEVERITY',
    'usableState',
    'blocksAcceptance',
    'interpret(',
    'knowledge_publications p',
  ]) {
    assert.equal(source.includes(banned), false, 'the overview caller must not reference ' + banned);
  }
  // It reads. It never writes, ratifies, or publishes.
  for (const banned of ['INSERT', 'UPDATE ', 'DELETE', 'CREATE ']) {
    assert.equal(source.includes(banned), false, 'the overview caller must not contain ' + banned);
  }
  // No model, no Graphify, no evidence body.
  for (const banned of ['graphify', 'spawnSync', 'fetch(', 'readFileSync']) {
    assert.equal(source.includes(banned), false, 'the overview caller must not reference ' + banned);
  }
});

test('a project past the record ceiling is truncated and says so, never scanned without bound', async () => {
  const records = Array.from({ length: ORIENTATION_OVERVIEW_RECORD_MAX }, (_, index) =>
    fixture('record ' + String(index).padStart(3, '0')));
  const client = makeClient({ records });

  const overview = (await resolveOrientationKnowledgeOverview(
    { databaseUrl: '', lifecycleProjectId: PROJECT_UUID, registeredProjectSlug: SLUG },
    { client, env: ENABLED },
  ) as any)?.overview;

  assert.ok(overview);
  assert.equal(overview.consideredCount, ORIENTATION_OVERVIEW_RECORD_MAX);
  // The producer's own item cap bit, and it is disclosed rather than hidden.
  assert.equal(overview.truncated, true);
  assert.ok(['item_cap', 'byte_cap'].includes(overview.truncationReason));
  // One resolution per listed identity and not one more.
  assert.equal(
    client.statements.filter((s) => /WITH scope AS/.test(s.sql)).length,
    ORIENTATION_OVERVIEW_RECORD_MAX,
  );
  // Still within everything the orientation worker will accept.
  const summary = summarizeKnowledgeOverview(overview, PROJECT_UUID);
  assert.equal(summary.truncated, true);
});
