import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DECISION_ANNOTATION_ACTIVE_RATIONALE_MAX,
  DECISION_ANNOTATION_CHAIN_MAX,
  DECISION_ANNOTATION_CHAIN_RATIONALE_MAX,
  MEMORY_CONTINUITY_NOTES,
  MEMORY_FORGET_APPLY_CONTRACT,
  MEMORY_FORGET_PLAN_CONTRACT,
  MEMORY_RECALL_CONTRACT,
  MEMORY_STATUS_CONTRACT,
  MEMORY_SUMMARY_MAX_CHARS,
  decisionContentFingerprint,
  memoryForgetApply,
  memoryForgetPlan,
  memoryRecall,
  memoryStatus,
} from '../memory-hybrid.js';
import {
  authorityRow,
  baseDeps,
} from './memory-hybrid.fixtures.js';

test('memoryRecall returns PM-readable hit shape with mayTreatAsPassProof=false', async () => {
  const store = {
    authorities: [authorityRow('DEC-300', { rationale: 'Classify memory hits' })],
    records: [
      {
        id: 'mem_1',
        project_id: 'proj-uuid-1',
        project_slug: 'nous',
        kind: 'turn',
        content: 'hello world continuity',
        evidence_ref: null,
        verification_level: 'informational',
        trust_tier: 'continuity',
        session_id: null,
        metadata: { recordClass: 'continuity', isNewDecision: false },
        forgotten_at: null,
        created_at: '2026-08-06T11:00:00.000Z',
        updated_at: '2026-08-06T11:00:00.000Z',
      },
      {
        id: 'mem_2',
        project_id: 'proj-uuid-1',
        project_slug: 'nous',
        kind: 'checkpoint',
        content: 'DEC-300 classify memory hits',
        evidence_ref: { path: 'projects/nous/runtime/evidence/x.json', caseId: 'R300' },
        verification_level: 'informational',
        trust_tier: 'checkpoint_pointer',
        session_id: null,
        metadata: {
          recordClass: 'decision',
          title: 'Classify',
          isNewDecision: true,
          contentFingerprint: decisionContentFingerprint('DEC-300 classify memory hits'),
        },
        forgotten_at: null,
        created_at: '2026-08-06T11:30:00.000Z',
        updated_at: '2026-08-06T11:30:00.000Z',
      },
    ],
    outbox: [],
  };
  const result = await memoryRecall({ query: 'hello' }, baseDeps(store));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.contract, MEMORY_RECALL_CONTRACT);
  assert.equal(result.mayTreatAsPassProof, false);
  assert.equal(result.hitCount, 1);
  assert.match(result.hits[0].contentPreview, /hello/);
  assert.equal(result.hits[0].kind, 'turn');
  assert.equal(result.hits[0].recordClass, 'continuity');
  assert.equal(result.hits[0].isNewDecision, false);
  assert.equal(result.hits[0].mayTreatAsPassProof, false);
  assert.ok(result.hits[0].summary.length <= MEMORY_SUMMARY_MAX_CHARS);
  assert.ok(result.notes.includes(MEMORY_CONTINUITY_NOTES));

  const all = await memoryRecall({ limit: 10 }, baseDeps(store));
  assert.equal(all.ok, true);
  if (!all.ok) return;
  const decision = all.hits.find((h) => h.id === 'mem_2');
  assert.ok(decision);
  assert.equal(decision!.recordClass, 'decision');
  assert.equal(decision!.isNewDecision, true);
  assert.equal(decision!.evidenceRefSummary, 'path=projects/nous/runtime/evidence/x.json; caseId=R300');
  assert.equal(decision!.mayTreatAsPassProof, false);
});

test('memoryRecall keeps decision hits only when every extracted authority resolves active (multi-ID fail-closed)', async () => {
  const store = {
    authorities: [
      authorityRow('DEC-510'),
      authorityRow('DEC-511'),
    ],
    records: [
      {
        id: 'mem_multi_active',
        project_id: 'p',
        project_slug: 'nous',
        kind: 'turn',
        content: 'DEC-510 and DEC-511 both active',
        evidence_ref: null,
        verification_level: 'informational',
        trust_tier: 'continuity',
        session_id: null,
        metadata: { recordClass: 'decision', isNewDecision: false },
        forgotten_at: null,
        created_at: '2026-08-06T11:00:00.000Z',
        updated_at: '2026-08-06T11:00:00.000Z',
      },
      {
        id: 'mem_multi_mixed',
        project_id: 'p',
        project_slug: 'nous',
        kind: 'turn',
        content: 'DEC-512 is superseded by DEC-513',
        evidence_ref: null,
        verification_level: 'informational',
        trust_tier: 'continuity',
        session_id: null,
        metadata: { recordClass: 'decision', isNewDecision: false },
        forgotten_at: null,
        created_at: '2026-08-06T11:00:00.000Z',
        updated_at: '2026-08-06T11:00:00.000Z',
      },
      {
        id: 'mem_unknown',
        project_id: 'p',
        project_slug: 'nous',
        kind: 'turn',
        content: 'DEC-599 unknown authority',
        evidence_ref: null,
        verification_level: 'informational',
        trust_tier: 'continuity',
        session_id: null,
        metadata: { recordClass: 'decision', isNewDecision: false },
        forgotten_at: null,
        created_at: '2026-08-06T11:00:00.000Z',
        updated_at: '2026-08-06T11:00:00.000Z',
      },
    ],
    outbox: [],
  };
  const result = await memoryRecall({ limit: 10 }, baseDeps(store));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const keptIds = result.hits.map((h) => h.id);
  assert.ok(keptIds.includes('mem_multi_active'));
  assert.ok(!keptIds.includes('mem_multi_mixed'));
  assert.ok(!keptIds.includes('mem_unknown'));
  assert.ok(result.notes.some((n) => /excluded.*decision/i.test(n)));
});

test('memoryRecall excludes unknown/superseded decision hits and keeps non-decision hits', async () => {
  const store = {
    authorities: [
      authorityRow('DEC-601', { state: 'superseded', superseded_by_decision_id: 'DEC-602' }),
      authorityRow('DEC-602', { supersedes_decision_id: 'DEC-601' }),
    ],
    records: [
      {
        id: 'mem_superseded',
        project_id: 'p',
        project_slug: 'nous',
        kind: 'turn',
        content: 'DEC-601 old decision',
        evidence_ref: null,
        verification_level: 'informational',
        trust_tier: 'continuity',
        session_id: null,
        metadata: { recordClass: 'decision', isNewDecision: false },
        forgotten_at: null,
        created_at: '2026-08-06T11:00:00.000Z',
        updated_at: '2026-08-06T11:00:00.000Z',
      },
      {
        id: 'mem_plain',
        project_id: 'p',
        project_slug: 'nous',
        kind: 'turn',
        content: 'plain continuity note',
        evidence_ref: null,
        verification_level: 'informational',
        trust_tier: 'continuity',
        session_id: null,
        metadata: { recordClass: 'continuity', isNewDecision: false },
        forgotten_at: null,
        created_at: '2026-08-06T11:00:00.000Z',
        updated_at: '2026-08-06T11:00:00.000Z',
      },
    ],
    outbox: [],
  };
  const result = await memoryRecall({ limit: 10 }, baseDeps(store));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.hits.map((h) => h.id), ['mem_plain']);
  assert.ok(result.notes.some((n) => /excluded.*decision/i.test(n)));
});

test('explicit includeSupersededDecisionAuthority annotates superseded decision hits with auditable metadata', async () => {
  const store = {
    authorities: [
      authorityRow('DEC-701', { state: 'superseded', superseded_by_decision_id: 'DEC-702', supersedes_decision_id: 'DEC-700' }),
      authorityRow('DEC-700', { state: 'superseded', superseded_by_decision_id: 'DEC-701' }),
      authorityRow('DEC-702', { supersedes_decision_id: 'DEC-701' }),
    ],
    records: [
      {
        id: 'mem_sup_annotated',
        project_id: 'p',
        project_slug: 'nous',
        kind: 'turn',
        content: 'DEC-701 old decision',
        evidence_ref: null,
        verification_level: 'informational',
        trust_tier: 'continuity',
        session_id: null,
        metadata: { recordClass: 'decision', isNewDecision: false },
        forgotten_at: null,
        created_at: '2026-08-06T11:00:00.000Z',
        updated_at: '2026-08-06T11:00:00.000Z',
      },
    ],
    outbox: [],
  };
  const result = await memoryRecall(
    { limit: 10, includeSupersededDecisionAuthority: true },
    baseDeps(store),
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.hits.map((h) => h.id), ['mem_sup_annotated']);
  const annotation = result.hits[0].decisionAuthority;
  assert.ok(annotation);
  assert.equal(annotation?.requestedId, 'DEC-701');
  assert.equal(annotation?.isActive, false);
  assert.equal(annotation?.supersededByDecisionId, 'DEC-702');
  assert.equal(annotation?.activeAuthorityId, 'DEC-702');
  assert.equal(annotation?.activeRationale, 'Rationale for DEC-702');
  assert.deepEqual(
    annotation?.predecessorChain.map((d) => [d.decisionId, d.state]),
    [['DEC-701', 'superseded'], ['DEC-700', 'superseded']],
  );
  assert.ok(result.notes.some((n) => /includeSupersededDecisionAuthority=true/.test(n)));
});

test('explicit historical recall still excludes unknown IDs even when a sibling ID resolves', async () => {
  const store = {
    authorities: [
      authorityRow('DEC-901', { state: 'superseded', superseded_by_decision_id: 'DEC-903' }),
      authorityRow('DEC-903', { supersedes_decision_id: 'DEC-901' }),
    ],
    records: [
      {
        id: 'mem_mixed_unknown',
        project_id: 'p',
        project_slug: 'nous',
        kind: 'turn',
        content: 'DEC-901 and DEC-902 mixed',
        evidence_ref: null,
        verification_level: 'informational',
        trust_tier: 'continuity',
        session_id: null,
        metadata: { recordClass: 'decision', isNewDecision: false },
        forgotten_at: null,
        created_at: '2026-08-06T11:00:00.000Z',
        updated_at: '2026-08-06T11:00:00.000Z',
      },
      {
        id: 'mem_mixed_plain',
        project_id: 'p',
        project_slug: 'nous',
        kind: 'turn',
        content: 'plain note',
        evidence_ref: null,
        verification_level: 'informational',
        trust_tier: 'continuity',
        session_id: null,
        metadata: { recordClass: 'continuity', isNewDecision: false },
        forgotten_at: null,
        created_at: '2026-08-06T11:00:00.000Z',
        updated_at: '2026-08-06T11:00:00.000Z',
      },
    ],
    outbox: [],
  };
  const result = await memoryRecall(
    { limit: 10, includeSupersededDecisionAuthority: true },
    baseDeps(store),
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.hits.map((h) => h.id), ['mem_mixed_plain']);
  assert.ok(result.notes.some((n) => /excluded.*decision/i.test(n)));
});

test('memoryRecall degrades honestly when authority lookup fails: non-decision hits + warning, decision hits excluded', async () => {
  const store = {
    authorities: undefined,
    records: [
      {
        id: 'mem_d_unknown',
        project_id: 'p',
        project_slug: 'nous',
        kind: 'turn',
        content: 'DEC-801 decision',
        evidence_ref: null,
        verification_level: 'informational',
        trust_tier: 'continuity',
        session_id: null,
        metadata: { recordClass: 'decision', isNewDecision: false },
        forgotten_at: null,
        created_at: '2026-08-06T11:00:00.000Z',
        updated_at: '2026-08-06T11:00:00.000Z',
      },
      {
        id: 'mem_p_ok',
        project_id: 'p',
        project_slug: 'nous',
        kind: 'turn',
        content: 'plain note',
        evidence_ref: null,
        verification_level: 'informational',
        trust_tier: 'continuity',
        session_id: null,
        metadata: { recordClass: 'continuity', isNewDecision: false },
        forgotten_at: null,
        created_at: '2026-08-06T11:00:00.000Z',
        updated_at: '2026-08-06T11:00:00.000Z',
      },
    ],
    outbox: [],
  };
  const deps = baseDeps(store);
  const pool = deps.getPool;
  deps.getPool = async () => {
    const client = await (await (pool as NonNullable<typeof pool>)())!.connect();
    return {
      connect: async () => ({
        query: async (sql: string, params: unknown[] = []) => {
          if (sql.includes('FROM decision_authority_store')) {
            throw new Error('authority_store_down');
          }
          return (client as any).query(sql, params);
        },
        release: () => (client as any).release?.(),
      }),
      end: async () => {},
      on: () => undefined,
    };
  };
  const result = await memoryRecall({ limit: 10 }, deps);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.hits.map((h) => h.id), ['mem_p_ok']);
  assert.ok(result.notes.some((n) => /authority lookup failed/i.test(n)));
  assert.ok(result.notes.some((n) => /excluded.*decision/i.test(n)));
});

test('memoryRecall fills the requested limit past excluded decision rows (overfetch beyond SQL window)', async () => {
  const authorities = [authorityRow('DEC-555', { state: 'superseded', superseded_by_decision_id: 'DEC-556' }), authorityRow('DEC-556', { supersedes_decision_id: 'DEC-555' })];
  const records = [
    {
      id: 'mem_newest_excluded',
      project_id: 'p',
      project_slug: 'nous',
      kind: 'turn',
      content: 'DEC-555 superseded decision (newest)',
      evidence_ref: null,
      verification_level: 'informational',
      trust_tier: 'continuity',
      session_id: null,
      metadata: { recordClass: 'decision', isNewDecision: false },
      forgotten_at: null,
      created_at: '2026-08-06T11:05:00.000Z',
      updated_at: '2026-08-06T11:05:00.000Z',
    },
    {
      id: 'mem_eligible_1',
      project_id: 'p',
      project_slug: 'nous',
      kind: 'turn',
      content: 'plain continuity one',
      evidence_ref: null,
      verification_level: 'informational',
      trust_tier: 'continuity',
      session_id: null,
      metadata: { recordClass: 'continuity', isNewDecision: false },
      forgotten_at: null,
      created_at: '2026-08-06T11:04:00.000Z',
      updated_at: '2026-08-06T11:04:00.000Z',
    },
    {
      id: 'mem_eligible_2',
      project_id: 'p',
      project_slug: 'nous',
      kind: 'turn',
      content: 'plain continuity two',
      evidence_ref: null,
      verification_level: 'informational',
      trust_tier: 'continuity',
      session_id: null,
      metadata: { recordClass: 'continuity', isNewDecision: false },
      forgotten_at: null,
      created_at: '2026-08-06T11:03:00.000Z',
      updated_at: '2026-08-06T11:03:00.000Z',
    },
  ];
  const store = { authorities, records, outbox: [] };
  const result = await memoryRecall({ limit: 2 }, baseDeps(store));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.hitCount, 2);
  assert.deepEqual(result.hits.map((h) => h.id), ['mem_eligible_1', 'mem_eligible_2']);
});

test('memoryRecall returns an honest note when the hard scan cap prevents filling the requested limit', async () => {
  const authorities = [authorityRow('DEC-557', { state: 'superseded', superseded_by_decision_id: 'DEC-558' }), authorityRow('DEC-558', { supersedes_decision_id: 'DEC-557' })];
  // 90 excluded decision rows + 1 eligible row. With limit=10 the bounded
  // scan cap is max(limit*8, limit+16)=80 < 91, so the cap is the limiter.
  const records: any[] = [];
  for (let i = 0; i < 90; i++) {
    records.push({
      id: `mem_excluded_${i}`,
      project_id: 'p',
      project_slug: 'nous',
      kind: 'turn',
      content: 'DEC-557 superseded decision',
      evidence_ref: null,
      verification_level: 'informational',
      trust_tier: 'continuity',
      session_id: null,
      metadata: { recordClass: 'decision', isNewDecision: false },
      forgotten_at: null,
      created_at: new Date(Date.UTC(2026, 7, 6, 12, 0, 0) - (90 - i) * 1000).toISOString(),
      updated_at: new Date(Date.UTC(2026, 7, 6, 12, 0, 0) - (90 - i) * 1000).toISOString(),
    });
  }
  records.push({
    id: 'mem_only_eligible',
    project_id: 'p',
    project_slug: 'nous',
    kind: 'turn',
    content: 'the only eligible note',
    evidence_ref: null,
    verification_level: 'informational',
    trust_tier: 'continuity',
    session_id: null,
    metadata: { recordClass: 'continuity', isNewDecision: false },
    forgotten_at: null,
    created_at: '2026-08-06T10:00:00.000Z',
    updated_at: '2026-08-06T10:00:00.000Z',
  });
  const store = { authorities, records, outbox: [] };
  const result = await memoryRecall({ limit: 10 }, baseDeps(store));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.ok(result.hits.length < 10);
  assert.ok(result.notes.some((n) => /scan cap/i.test(n)));
});

test('memoryRecall lookups decision authority once per project (batched, no N+1)', async () => {
  const lookups = { count: 0 };
  const store = {
    authorities: [
      authorityRow('DEC-521'),
      authorityRow('DEC-522'),
      authorityRow('DEC-523'),
    ],
    authorityLookups: lookups,
    records: [
      {
        id: 'mem_n1_1',
        project_id: 'p',
        project_slug: 'nous',
        kind: 'turn',
        content: 'DEC-521 decision one',
        evidence_ref: null,
        verification_level: 'informational',
        trust_tier: 'continuity',
        session_id: null,
        metadata: { recordClass: 'decision', isNewDecision: false },
        forgotten_at: null,
        created_at: '2026-08-06T11:00:00.000Z',
        updated_at: '2026-08-06T11:00:00.000Z',
      },
      {
        id: 'mem_n1_2',
        project_id: 'p',
        project_slug: 'nous',
        kind: 'turn',
        content: 'DEC-522 decision two',
        evidence_ref: null,
        verification_level: 'informational',
        trust_tier: 'continuity',
        session_id: null,
        metadata: { recordClass: 'decision', isNewDecision: false },
        forgotten_at: null,
        created_at: '2026-08-06T11:00:00.000Z',
        updated_at: '2026-08-06T11:00:00.000Z',
      },
      {
        id: 'mem_n1_3',
        project_id: 'p',
        project_slug: 'nous',
        kind: 'turn',
        content: 'DEC-523 decision three',
        evidence_ref: null,
        verification_level: 'informational',
        trust_tier: 'continuity',
        session_id: null,
        metadata: { recordClass: 'decision', isNewDecision: false },
        forgotten_at: null,
        created_at: '2026-08-06T11:00:00.000Z',
        updated_at: '2026-08-06T11:00:00.000Z',
      },
    ],
    outbox: [],
  };
  const result = await memoryRecall({ limit: 10 }, baseDeps(store));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(lookups.count, 1);
  assert.equal(result.hitCount, 3);
});

test('memory recall and status resolve slug to lifecycle project identity for decision authority', async () => {
  const store = {
    authorities: [authorityRow('DEC-524', { project_id: 'lifecycle-proj-nous' })],
    records: [{
      id: 'mem_lifecycle_identity',
      project_id: 'proj-uuid-1',
      project_slug: 'nous',
      kind: 'turn',
      content: 'DEC-524 active decision',
      evidence_ref: null,
      verification_level: 'informational',
      trust_tier: 'continuity',
      session_id: null,
      metadata: { recordClass: 'decision', isNewDecision: false },
      forgotten_at: null,
      created_at: '2026-08-06T11:00:00.000Z',
      updated_at: '2026-08-06T11:00:00.000Z',
    }],
    outbox: [],
  };
  const deps = baseDeps(store);

  const recalled = await memoryRecall({}, deps);
  assert.equal(recalled.ok, true);
  if (!recalled.ok) return;
  assert.deepEqual(recalled.hits.map((hit) => hit.id), ['mem_lifecycle_identity']);

  const status = await memoryStatus({}, deps);
  assert.equal(status.ok, true);
  if (!status.ok) return;
  assert.deepEqual(status.lastDecisions.map((hit) => hit.id), ['mem_lifecycle_identity']);
});

test('decision authority annotations are bounded and secret-redacted', async () => {
  const store = {
    authorities: [
      authorityRow('DEC-949', { state: 'superseded', superseded_by_decision_id: 'DEC-950' }),
      authorityRow('DEC-950', {
        state: 'superseded',
        superseded_by_decision_id: 'DEC-951',
        supersedes_decision_id: 'DEC-949',
        rationale: 'Superseded rationale ' + 's'.repeat(600),
      }),
      authorityRow('DEC-951', {
        supersedes_decision_id: 'DEC-950',
        rationale: 'Active rationale with sk-ant-abcdefghijklmnopqrstuvwxyz secret ' + 'a'.repeat(800),
      }),
    ],
    records: [
      {
        id: 'mem_bounded_annotation',
        project_id: 'p',
        project_slug: 'nous',
        kind: 'turn',
        content: 'DEC-950 old decision',
        evidence_ref: null,
        verification_level: 'informational',
        trust_tier: 'continuity',
        session_id: null,
        metadata: { recordClass: 'decision', isNewDecision: false },
        forgotten_at: null,
        created_at: '2026-08-06T11:00:00.000Z',
        updated_at: '2026-08-06T11:00:00.000Z',
      },
    ],
    outbox: [],
  };
  const result = await memoryRecall(
    { limit: 10, includeSupersededDecisionAuthority: true },
    baseDeps(store),
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const annotation = result.hits[0].decisionAuthority;
  assert.ok(annotation);
  assert.equal(annotation?.requestedId, 'DEC-950');
  assert.equal(annotation?.isActive, false);
  assert.equal(annotation?.activeAuthorityId, 'DEC-951');
  assert.ok((annotation?.activeRationale.length ?? 0) <= DECISION_ANNOTATION_ACTIVE_RATIONALE_MAX);
  assert.match(annotation?.activeRationale ?? '', /REDACTED/);
  assert.ok(!(annotation?.activeRationale ?? '').includes('sk-ant-'));
  assert.ok((annotation?.predecessorChain.length ?? 0) <= DECISION_ANNOTATION_CHAIN_MAX);
  for (const entry of annotation?.predecessorChain ?? []) {
    assert.ok(entry.rationale.length <= DECISION_ANNOTATION_CHAIN_RATIONALE_MAX);
  }
});

test('memoryStatus returns counts + lastDecisions + lastBriefings', async () => {
  const store = {
    authorities: [authorityRow('DEC-400', { rationale: 'Last decision' })],
    records: [
      {
        id: 'mem_t',
        project_id: 'p',
        project_slug: 'nous',
        kind: 'turn',
        content: 't',
        evidence_ref: null,
        verification_level: 'informational',
        trust_tier: 'continuity',
        session_id: null,
        metadata: { recordClass: 'continuity', isNewDecision: false },
        forgotten_at: null,
        created_at: '2026-08-06T11:00:00.000Z',
        updated_at: '2026-08-06T11:00:00.000Z',
      },
      {
        id: 'mem_c',
        project_id: 'p',
        project_slug: 'nous',
        kind: 'checkpoint',
        content: 'DEC-400 last decision',
        evidence_ref: { path: 'x' },
        verification_level: 'informational',
        trust_tier: 'checkpoint_pointer',
        session_id: null,
        metadata: {
          recordClass: 'decision',
          isNewDecision: true,
          title: 'D400',
          contentFingerprint: decisionContentFingerprint('DEC-400 last decision'),
        },
        forgotten_at: null,
        created_at: '2026-08-06T11:10:00.000Z',
        updated_at: '2026-08-06T11:10:00.000Z',
      },
      {
        id: 'mem_b',
        project_id: 'p',
        project_slug: 'nous',
        kind: 'checkpoint',
        content: 'brief status: lanjut',
        evidence_ref: { path: 'y' },
        verification_level: 'informational',
        trust_tier: 'checkpoint_pointer',
        session_id: null,
        metadata: { recordClass: 'briefing', isNewDecision: false, title: 'Brief' },
        forgotten_at: null,
        created_at: '2026-08-06T11:20:00.000Z',
        updated_at: '2026-08-06T11:20:00.000Z',
      },
    ],
    outbox: [{ id: 'o1', record_id: 'mem_t', status: 'sent' }],
  };
  const result = await memoryStatus({}, baseDeps(store));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.contract, MEMORY_STATUS_CONTRACT);
  assert.equal(result.counts.turns, 1);
  assert.equal(result.counts.checkpoints, 2);
  assert.equal(result.outbox.sent, 1);
  assert.equal(result.forgetEnabled, false);
  assert.equal(result.mayTreatAsPassProof, false);
  assert.equal(result.lastDecisions.length, 1);
  assert.equal(result.lastDecisions[0].recordClass, 'decision');
  assert.equal(result.lastDecisions[0].mayTreatAsPassProof, false);
  assert.equal(result.lastBriefings.length, 1);
  assert.equal(result.lastBriefings[0].recordClass, 'briefing');
});

test('memoryStatus gates lastDecisions through the same active-only authority check (superseded/unknown excluded)', async () => {
  const store = {
    authorities: [
      authorityRow('DEC-800'),
      authorityRow('DEC-801', { state: 'superseded', superseded_by_decision_id: 'DEC-802' }),
      authorityRow('DEC-802', { supersedes_decision_id: 'DEC-801' }),
    ],
    records: [
      {
        id: 'mem_superseded_decision',
        project_id: 'p',
        project_slug: 'nous',
        kind: 'turn',
        content: 'DEC-801 superseded decision',
        evidence_ref: null,
        verification_level: 'informational',
        trust_tier: 'continuity',
        session_id: null,
        metadata: { recordClass: 'decision', isNewDecision: false },
        forgotten_at: null,
        created_at: '2026-08-06T11:00:00.000Z',
        updated_at: '2026-08-06T11:00:00.000Z',
      },
      {
        id: 'mem_unknown_decision',
        project_id: 'p',
        project_slug: 'nous',
        kind: 'turn',
        content: 'DEC-899 unknown decision',
        evidence_ref: null,
        verification_level: 'informational',
        trust_tier: 'continuity',
        session_id: null,
        metadata: { recordClass: 'decision', isNewDecision: false },
        forgotten_at: null,
        created_at: '2026-08-06T11:01:00.000Z',
        updated_at: '2026-08-06T11:01:00.000Z',
      },
      {
        id: 'mem_active_decision',
        project_id: 'p',
        project_slug: 'nous',
        kind: 'turn',
        content: 'DEC-800 active decision',
        evidence_ref: null,
        verification_level: 'informational',
        trust_tier: 'continuity',
        session_id: null,
        metadata: { recordClass: 'decision', isNewDecision: false },
        forgotten_at: null,
        created_at: '2026-08-06T11:02:00.000Z',
        updated_at: '2026-08-06T11:02:00.000Z',
      },
      {
        id: 'mem_brief',
        project_id: 'p',
        project_slug: 'nous',
        kind: 'turn',
        content: 'brief status: lanjut',
        evidence_ref: null,
        verification_level: 'informational',
        trust_tier: 'continuity',
        session_id: null,
        metadata: { recordClass: 'briefing', isNewDecision: false, title: 'Brief' },
        forgotten_at: null,
        created_at: '2026-08-06T11:03:00.000Z',
        updated_at: '2026-08-06T11:03:00.000Z',
      },
    ],
    outbox: [],
  };
  const result = await memoryStatus({}, baseDeps(store));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.lastDecisions.map((h) => h.id), ['mem_active_decision']);
  assert.deepEqual(result.lastBriefings.map((h) => h.id), ['mem_brief']);
  assert.ok(result.notes.some((n) => /excluded.*decision/i.test(n)));
});

test('memoryRecall across multiple decision pages issues exactly one authority lookup and dedupes gate warnings', async () => {
  const lookups = { count: 0 };
  let pageQueries = 0;
  // 79 unknown decision rows (excluded) followed by one eligible continuity row.
  // limit=10 makes the bounded scan (scanCap=max(80,26)=80) page through four
  // 20-row pages of excluded decision rows before the eligible row lands on the
  // final page and the cap note fires with collected < limit.
  const records: any[] = [];
  for (let i = 0; i < 79; i++) {
    records.push({
      id: `mem_multi_excluded_${i}`,
      project_id: 'p',
      project_slug: 'nous',
      kind: 'turn',
      content: 'DEC-777 unknown decision',
      evidence_ref: null,
      verification_level: 'informational',
      trust_tier: 'continuity',
      session_id: null,
      metadata: { recordClass: 'decision', isNewDecision: false },
      forgotten_at: null,
      created_at: new Date(Date.UTC(2026, 7, 6, 12, 0, 0) - (79 - i) * 1000).toISOString(),
      updated_at: new Date(Date.UTC(2026, 7, 6, 12, 0, 0) - (79 - i) * 1000).toISOString(),
    });
  }
  records.push({
    id: 'mem_multi_eligible',
    project_id: 'p',
    project_slug: 'nous',
    kind: 'turn',
    content: 'the only eligible note',
    evidence_ref: null,
    verification_level: 'informational',
    trust_tier: 'continuity',
    session_id: null,
    metadata: { recordClass: 'continuity', isNewDecision: false },
    forgotten_at: null,
    created_at: '2026-08-06T10:00:00.000Z',
    updated_at: '2026-08-06T10:00:00.000Z',
  });
  const store = { authorities: [], authorityLookups: lookups, records, outbox: [] };
  const deps = baseDeps(store);
  const pool = deps.getPool;
  deps.getPool = async () => {
    const client = await (await (pool as NonNullable<typeof pool>)())!.connect();
    return {
      connect: async () => ({
        query: async (sql: string, params: unknown[] = []) => {
          const s = sql.replace(/\s+/g, ' ').trim();
          if (s.includes('FROM memory_records') && s.includes('ORDER BY created_at DESC')) pageQueries += 1;
          return (client as any).query(sql, params);
        },
        release: () => (client as any).release?.(),
      }),
      end: async () => {},
      on: () => undefined,
    };
  };
  const result = await memoryRecall({ limit: 10 }, deps);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(lookups.count, 1);
  assert.ok(pageQueries > 1, `expected multiple recall pages, got ${pageQueries}`);
  const warnings = result.notes.filter((n) => /excluded.*decision/i.test(n));
  assert.equal(warnings.length, 1);
  assert.deepEqual(result.hits.map((h) => h.id), ['mem_multi_eligible']);
  assert.ok(result.notes.some((n) => /scan cap/i.test(n)));
});

test('memoryStatus notes honest lastDecisions underfill when decision rows were excluded', async () => {
  const store = {
    authorities: [
      authorityRow('DEC-801', { state: 'superseded', superseded_by_decision_id: 'DEC-802' }),
      authorityRow('DEC-802', { supersedes_decision_id: 'DEC-801' }),
    ],
    records: [
      {
        id: 'mem_superseded_only',
        project_id: 'p',
        project_slug: 'nous',
        kind: 'turn',
        content: 'DEC-801 superseded decision',
        evidence_ref: null,
        verification_level: 'informational',
        trust_tier: 'continuity',
        session_id: null,
        metadata: { recordClass: 'decision', isNewDecision: false },
        forgotten_at: null,
        created_at: '2026-08-06T11:00:00.000Z',
        updated_at: '2026-08-06T11:00:00.000Z',
      },
    ],
    outbox: [],
  };
  const result = await memoryStatus({}, baseDeps(store));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.lastDecisions, []);
  assert.ok(result.notes.some((n) => /excluded.*decision/i.test(n)));
  assert.ok(result.notes.some((n) => /lastDecisions underfilled/i.test(n)));
});

test('memoryStatus degrades honestly when authority lookup fails (lastDecisions empty, briefings kept)', async () => {
  const store = {
    authorities: undefined,
    records: [
      {
        id: 'mem_s_d_unknown',
        project_id: 'p',
        project_slug: 'nous',
        kind: 'turn',
        content: 'DEC-810 decision',
        evidence_ref: null,
        verification_level: 'informational',
        trust_tier: 'continuity',
        session_id: null,
        metadata: { recordClass: 'decision', isNewDecision: false },
        forgotten_at: null,
        created_at: '2026-08-06T11:00:00.000Z',
        updated_at: '2026-08-06T11:00:00.000Z',
      },
      {
        id: 'mem_s_brief',
        project_id: 'p',
        project_slug: 'nous',
        kind: 'turn',
        content: 'brief status: lanjut',
        evidence_ref: null,
        verification_level: 'informational',
        trust_tier: 'continuity',
        session_id: null,
        metadata: { recordClass: 'briefing', isNewDecision: false, title: 'Brief' },
        forgotten_at: null,
        created_at: '2026-08-06T11:01:00.000Z',
        updated_at: '2026-08-06T11:01:00.000Z',
      },
    ],
    outbox: [],
  };
  const deps = baseDeps(store);
  const pool = deps.getPool;
  deps.getPool = async () => {
    const client = await (await (pool as NonNullable<typeof pool>)())!.connect();
    return {
      connect: async () => ({
        query: async (sql: string, params: unknown[] = []) => {
          if (sql.includes('FROM decision_authority_store')) {
            throw new Error('authority_store_down');
          }
          return (client as any).query(sql, params);
        },
        release: () => (client as any).release?.(),
      }),
      end: async () => {},
      on: () => undefined,
    };
  };
  const result = await memoryStatus({}, deps);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.lastDecisions, []);
  assert.deepEqual(result.lastBriefings.map((h) => h.id), ['mem_s_brief']);
  assert.ok(result.notes.some((n) => /authority lookup failed/i.test(n)));
  assert.ok(result.notes.some((n) => /excluded.*decision/i.test(n)));
});

test('memoryForgetPlan/Apply safely reject when disabled', async () => {
  const store = { records: [] as any[], outbox: [] as any[] };
  const plan = await memoryForgetPlan({ recordIds: ['mem_1'] }, baseDeps(store, { forgetEnabled: false }));
  assert.equal(plan.ok, false);
  if (plan.ok) return;
  assert.equal(plan.contract, MEMORY_FORGET_PLAN_CONTRACT);
  assert.match(plan.error, /disabled/i);

  const apply = await memoryForgetApply({ recordIds: ['mem_1'] }, baseDeps(store, { forgetEnabled: false }));
  assert.equal(apply.ok, false);
  if (apply.ok) return;
  assert.equal(apply.contract, MEMORY_FORGET_APPLY_CONTRACT);
});

test('memoryForgetApply soft-deletes when enabled', async () => {
  const store = {
    records: [
      {
        id: 'mem_del',
        project_id: 'p',
        project_slug: 'nous',
        kind: 'turn',
        content: 'bye',
        evidence_ref: null,
        verification_level: 'informational',
        trust_tier: 'continuity',
        session_id: null,
        metadata: {},
        forgotten_at: null,
        created_at: '2026-08-06T11:00:00.000Z',
        updated_at: '2026-08-06T11:00:00.000Z',
      },
    ],
    outbox: [],
  };
  const result = await memoryForgetApply(
    { recordIds: ['mem_del'] },
    baseDeps(store, { forgetEnabled: true }),
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.forgottenCount, 1);
  assert.equal(store.records[0].forgotten_at, '2026-08-06T12:00:00.000Z');
});
