import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { answerWithNousV2, shouldBreakLlmLoop, shouldPersistKnowledge } from '../core/orchestrator.js';

function fakeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'nous-v2-test-'));
  mkdirSync(join(root, 'projects', 'my-monorepo', 'business_flow_briefs'), { recursive: true });
  mkdirSync(join(root, 'projects', 'my-monorepo', 'md_validation', 'clean_summaries'), { recursive: true });
  writeFileSync(join(root, 'projects', 'my-monorepo', 'business_flow_briefs', 'laundry-flow.md'), '# Laundry Flow Brief\n\n## Verdict Rules\n```txt\nRead-only flow explanation: allowed_read_only\n```\nLaundry flow has known doc/code drift.\n');
  writeFileSync(join(root, 'projects', 'my-monorepo', 'md_validation', 'clean_summaries', 'operations-clean-summary.md'), '# Operations Clean Summary\nLaundry uses ServiceOrder with 7 statuses.\n');
  writeFileSync(join(root, 'TASK_LEDGER.md'), '## Project Tasks\n| T-001 | laundry doc update | done | low |\n');
  writeFileSync(join(root, 'FINAL_DECISIONS.md'), '## DEC-007\nLaundry status remains DOC_STALE until PM review.\n');
  return root;
}

const noLlm = {
  chat: async () => null,
  modelFor: (role: string) => `mock-${role}`,
  hasConfig: () => false,
};

const countingLlm = () => {
  let calls = 0;
  return {
    client: {
      chat: async () => { calls += 1; return '[LLM: mock]\nJawaban umum singkat.'; },
      modelFor: (role: string) => `mock-${role}`,
      hasConfig: () => true,
    },
    calls: () => calls,
  };
};

test('off-topic without LLM: no refusal wall, marked DOESNT_KNOW, honest no-data message', async () => {
  const root = fakeRoot();
  const result = await answerWithNousV2('topik tidak ada referensi xyzqwe', {
    nousRoot: root,
    databaseUrl: '',
    projectSlug: 'my-monorepo',
    llm: noLlm,
  });
  assert.equal(result.llmUsed, false);
  assert.equal(result.memoryHit, false);
  assert.equal(result.awareness, 'DOESNT_KNOW');
  assert.doesNotMatch(result.answer, /NOUS DOMAIN GUARD/);
  assert.match(result.answer, /tidak punya data internal|Tidak cukup informasi/i);
});

test('off-topic with LLM: auto-escalates, labels as general knowledge, keeps PM gate', async () => {
  const root = fakeRoot();
  const counter = countingLlm();
  const result = await answerWithNousV2('apa kabar dunia luar angkasa hari ini', {
    nousRoot: root,
    databaseUrl: '',
    projectSlug: 'my-monorepo',
    llm: counter.client,
  });
  assert.equal(result.awareness, 'GENERAL_KNOWLEDGE');
  assert.equal(result.llmUsed, true);
  assert.ok(counter.calls() >= 1, 'LLM should be auto-called for off-topic');
  assert.match(result.answer, /pengetahuan umum/i);
  assert.match(result.answer, /PM/);
});

test('small-talk: greeting variants and typos are not treated as off-topic', async () => {
  const root = fakeRoot();
  for (const greeting of ['helo', 'haloo', 'halo!', 'pagi', 'hi!', 'oke', 'sip', 'bro']) {
    const result = await answerWithNousV2(greeting, {
      nousRoot: root,
      databaseUrl: '',
      projectSlug: 'my-monorepo',
      llm: noLlm,
    });
    assert.equal(result.confidence, 100, `"${greeting}" should be small-talk`);
    assert.match(result.answer, /Halo\. Saya Nous/, `"${greeting}" should hit small-talk answer`);
    assert.doesNotMatch(result.answer, /DOMAIN GUARD/, `"${greeting}" must not hit domain guard`);
  }
});

test('small-talk: real questions are not swallowed by greeting matcher', async () => {
  const root = fakeRoot();
  const result = await answerWithNousV2('halo cek role rbac cashier permissions.json backend', {
    nousRoot: root,
    databaseUrl: '',
    projectSlug: 'my-monorepo',
    llm: noLlm,
  });
  assert.doesNotMatch(result.answer, /Halo\. Saya Nous/);
});

test('challenge signal does not auto-supersede when DB unavailable', async () => {
  const root = fakeRoot();
  const result = await answerWithNousV2('yakin laundry doc update sudah selesai?', {
    nousRoot: root,
    databaseUrl: '',
    projectSlug: 'my-monorepo',
    llm: noLlm,
  });
  assert.equal(result.memoryHit, false);
  assert.equal(typeof result.confidence, 'number');
});

test('search hits are present for known domain when LLM disabled', async () => {
  const root = fakeRoot();
  const result = await answerWithNousV2('laundry status doc', {
    nousRoot: root,
    databaseUrl: '',
    projectSlug: 'my-monorepo',
    llm: noLlm,
  });
  assert.ok(result.hits.length > 0);
  assert.ok(result.hits.some((hit) => hit.path.includes('laundry-flow.md')));
});

test('ambiguous question returns scope options without evidence answer', async () => {
  const root = fakeRoot();
  const result = await answerWithNousV2('runtime nous vs rbac cashier permissions.json backend SmartPOS', {
    nousRoot: root,
    databaseUrl: '',
    projectSlug: 'my-monorepo',
    llm: noLlm,
  });
  assert.equal(result.needsScopeChoice, true);
  assert.equal(result.hits.length, 0);
  assert.match(result.answer, /NOUS SCOPE CHOICE/);
  assert.match(result.answer, /scope 1\/2\/3\/4/);
});

test('topic intro confirms scope without search or LLM wall', async () => {
  const root = fakeRoot();
  const result = await answerWithNousV2('Okey ayok soal smartpos', {
    nousRoot: root,
    databaseUrl: '',
    projectSlug: 'my-monorepo',
    llm: noLlm,
  });
  assert.equal(result.scope?.mode, 'project');
  assert.equal(result.hits.length, 0);
  assert.equal(result.llmUsed, false);
  assert.match(result.answer, /scope dikunci ke project my-monorepo/);
});

test('general_tech caps LLM at a single iteration', async () => {
  const root = fakeRoot();
  const counter = countingLlm();
  const result = await answerWithNousV2('bagaimana cara kerja debounce di javascript', {
    nousRoot: root,
    databaseUrl: '',
    projectSlug: 'my-monorepo',
    llm: counter.client,
  });
  assert.equal(result.scope?.mode, 'general_tech');
  assert.equal(counter.calls(), 1);
  assert.equal(result.iterations, 1);
});

test('topic shift banner appears on project to nous_meta shift', async () => {
  const root = fakeRoot();
  const result = await answerWithNousV2('jelaskan project isolation dan topic lock nous', {
    nousRoot: root,
    databaseUrl: '',
    projectSlug: 'my-monorepo',
    llm: noLlm,
    messages: [
      { role: 'user', content: 'cek role rbac cashier permissions.json backend' },
      { role: 'assistant', content: 'ok' },
      { role: 'user', content: 'jelaskan project isolation dan topic lock nous' },
    ],
  });
  assert.match(result.answer, /Topic shift detected: project → nous_meta/);
  assert.equal(result.topic?.topicShifted, true);
});

test('nous_meta search does not return monorepo evidence paths', async () => {
  const root = fakeRoot();
  const result = await answerWithNousV2('jelaskan project isolation dan topic lock nous', {
    nousRoot: root,
    databaseUrl: '',
    projectSlug: 'my-monorepo',
    llm: noLlm,
  });
  assert.equal(result.scope?.mode, 'nous_meta');
  assert.ok(result.hits.every((hit) => !hit.path.includes('my-monorepo') && !hit.path.includes('apps/backend')));
});

test('A10 wiring: posture attached to orchestrator result', async () => {
  const root = fakeRoot();
  const result = await answerWithNousV2('review laundry flow status', { nousRoot: root, databaseUrl: '', projectSlug: 'my-monorepo', llm: noLlm });
  assert.ok(result.posture && ['insight', 'critique', 'ask_decision', 'handoff', 'answer'].includes(result.posture));
  assert.equal(result.posture, 'critique');
});


test('lifecycle evidence blocks unsafe absolute absence answers', async () => {
  const root = fakeRoot();
  mkdirSync(join(root, 'drafts'), { recursive: true });
  writeFileSync(join(root, 'drafts', 'C-015-rbac-redesign.md'), 'DESIGN PROPOSAL:\nRole slug: "tenant_assistant"\nScopeRole: OWNER\nC-016 execution is deferred until PM activation.\n');
  const badLlm = {
    chat: async () => 'Tidak. Berdasarkan matriks permission, role tersebut tidak ada.',
    modelFor: (role: string) => `mock-${role}`,
    hasConfig: () => true,
  };
  const result = await answerWithNousV2('apakah ada asisten owner saat ini di rbac smartpos?', {
    nousRoot: root,
    databaseUrl: '',
    projectSlug: 'my-monorepo',
    llm: badLlm,
    compact: false,
  });
  assert.match(result.answer, /NEEDS_EVIDENCE/);
  assert.doesNotMatch(result.answer, /^Tidak\./);
  assert.match(result.answer, /Sumber:/);
});

test('C013 to C016 follow-up sees lifecycle and structural role evidence', async () => {
  const root = fakeRoot();
  mkdirSync(join(root, 'drafts'), { recursive: true });
  writeFileSync(join(root, 'ACTIVE_STATE.md'), 'C-013: Stock divergence analysis — CLOSED\nC-016: Asisten owner + user creation fix — NOT STARTED / BLOCKED\n');
  writeFileSync(join(root, 'TASK_LEDGER.md'), '| T-080 | C-013 closed | done | evidence | C-014/C-015 follow-ups |\n| T-082 | C-015 RBAC Redesign Analysis | done | PM reviewed. Asisten owner spec defined. | C-016 deferred |\n');
  writeFileSync(join(root, 'drafts', 'C-015-rbac-redesign.md'), 'DESIGN PROPOSAL:\nRole slug: "tenant_assistant"\nScopeRole: OWNER\nPermission set: limited owner assistant.\nC-016 execution is deferred until PM activation.\n');
  let capturedContext = '';
  const weakLlm = {
    chat: async (_question: string, context: string) => {
      capturedContext = context;
      return 'Tidak cukup informasi. Context tidak menyebut C013 atau C016.';
    },
    modelFor: (role: string) => `mock-${role}`,
    hasConfig: () => true,
  };
  const result = await answerWithNousV2('jika melihat C013 yang membuat hasil C016 apa role terbarunya', {
    nousRoot: root,
    databaseUrl: '',
    projectSlug: 'my-monorepo',
    llm: weakLlm,
    compact: false,
  });
  assert.match(capturedContext, /C-013|C-016|Role slug|tenant_assistant/i);
  assert.match(result.answer, /NEEDS_EVIDENCE/);
  assert.doesNotMatch(result.answer, /Context tidak menyebut C013 atau C016/i);
  assert.match(result.answer, /Sumber:/);
});

test('LLM context echo is converted to NEEDS_EVIDENCE instead of raw metadata answer', async () => {
  const root = fakeRoot();
  writeFileSync(join(root, 'projects', 'my-monorepo', 'business_flow_briefs', 'access-control.md'), [
    '# Access Control Brief',
    'processed_reference_candidate',
    'A project evidence document exists for this access-control domain.',
  ].join('\n'));
  const echoLlm = {
    chat: async () => [
      'Pertanyaan: "detailkan terkait access control yang ada saat ini"',
      'Context yang diberikan mencakup:',
      '1. access-control.md: processed_reference_candidate, current understanding, path fragment.',
    ].join('\n'),
    modelFor: (role: string) => `mock-${role}`,
    hasConfig: () => true,
  };
  const result = await answerWithNousV2('detailkan terkait rbac yang ada saat ini di smartpos', {
    nousRoot: root,
    databaseUrl: '',
    projectSlug: 'my-monorepo',
    llm: echoLlm,
  });
  assert.match(result.answer, /NEEDS_EVIDENCE/);
  assert.doesNotMatch(result.answer, /Context yang diberikan mencakup|processed_reference_candidate|path fragment/i);
  assert.match(result.answer, /Sumber:/);
});

test('detail questions do not dump raw snippets or ask for detail again when evidence is insufficient', async () => {
  const root = fakeRoot();
  writeFileSync(join(root, 'projects', 'my-monorepo', 'business_flow_briefs', 'access-control.md'), [
    '# Access Control Brief',
    'processed_reference_candidate',
    'Module | Role | Scope',
    'sample-module | sample-role | sample-scope',
  ].join('\n'));
  const result = await answerWithNousV2('Betul yang saya maksud 3 modul RBAC yang tersedia rolenya apa saja berikan saya detailnya', {
    nousRoot: root,
    databaseUrl: '',
    projectSlug: 'my-monorepo',
    llm: noLlm,
  });
  assert.match(result.answer, /NEEDS_EVIDENCE/);
  assert.match(result.answer, /Sumber:/);
  assert.match(result.answer, /trust=/);
  assert.match(result.answer, /Confidence:/);
  assert.doesNotMatch(result.answer, /processed_reference_candidate/);
  assert.doesNotMatch(result.answer, /```txt|###\s+.*\.(md|yaml|ts|js)/i);
  assert.doesNotMatch(result.answer, /ketik\s+"?detail"?/i);
  assert.doesNotMatch(result.answer, /sample-module|sample-role|sample-scope/);
});

test('route is attached to orchestrator result for observability', async () => {
  const root = fakeRoot();
  const result = await answerWithNousV2('cek role rbac cashier permissions backend', { nousRoot: root, databaseUrl: '', projectSlug: 'my-monorepo', llm: noLlm });
  assert.ok(result.route, 'route should be present');
  assert.ok(['memory','simple','light_rag','medium','high','execution'].includes(result.route.complexity));
});

test('Phase 4: deep-reasoning flag off keeps iterations bounded to base for deep complexity', async () => {
  const root = fakeRoot();
  const prev = process.env.NOUS_DEEP_REASONING_IN_CHAT;
  process.env.NOUS_DEEP_REASONING_IN_CHAT = 'false';
  try {
    const counter = countingLlm();
    const result = await answerWithNousV2('rancang arsitektur multi-tenant baru untuk smartpos dengan rbac dan billing', {
      nousRoot: root,
      databaseUrl: '',
      projectSlug: 'my-monorepo',
      llm: counter.client,
      maxLlmIterations: 1,
    });
    assert.ok(result.iterations <= 1, `expected bounded iterations when flag off, got ${result.iterations}`);
  } finally {
    if (prev === undefined) delete process.env.NOUS_DEEP_REASONING_IN_CHAT;
    else process.env.NOUS_DEEP_REASONING_IN_CHAT = prev;
  }
});

test('Phase 5: deep-reasoning flag on uses parallel composer path', async () => {
  const root = fakeRoot();
  const prev = process.env.NOUS_DEEP_REASONING_IN_CHAT;
  process.env.NOUS_DEEP_REASONING_IN_CHAT = 'true';
  try {
    const llm = {
      chat: async () => 'judge fallback',
      chatWithMeta: async (_q: string, _c: string, role = 'planner') => ({
        content: `## ${role}\n\n- evidence source path line\n- action step for smartpos project`,
        model: `mock-${role}`,
        elapsedMs: 1,
        status: 'ok' as const,
      }),
      modelFor: (role: string) => `mock-${role}`,
      hasConfig: () => true,
      overrideModel: () => undefined,
    };
    const result = await answerWithNousV2('rancang arsitektur multi-tenant baru untuk smartpos dengan rbac dan billing', {
      nousRoot: root,
      databaseUrl: '',
      projectSlug: 'my-monorepo',
      llm,
    });
    assert.match(result.answer, /PARALLEL EXECUTION COMPLETE/);
    assert.equal(result.llmUsed, true);
    assert.ok(result.quality);
    assert.ok(result.finalDecision);
    assert.ok(result.verification);
  } finally {
    if (prev === undefined) delete process.env.NOUS_DEEP_REASONING_IN_CHAT;
    else process.env.NOUS_DEEP_REASONING_IN_CHAT = prev;
  }
});

// --- answer_guard (deterministic critic) authority regression ---
// The deterministic critic never proves entailment; a `usable` verdict from
// lexical evidence alone must not (a) early-exit the LLM loop nor (b) store the
// answer as authoritative memory when a provable contradiction is present.
test('loop-break gate: contradicted high-confidence report does not break the LLM loop', () => {
  const usableReport = { verdict: 'usable' as const, evidenceOk: true, authorityOk: true, groundedOk: true, conflicts: [], notes: [], confidence: 75, authoritative: false, contradictionDetected: false };
  assert.equal(shouldBreakLlmLoop(usableReport), true, 'clean usable report should break the loop');
  const contradictedReport = { ...usableReport, contradictionDetected: true };
  assert.equal(shouldBreakLlmLoop(contradictedReport), false, 'contradicted report must not break the loop');
});

test('knowledge persistence gate: contradicted critic report blocks storage even at high confidence', () => {
  const usableReport = { verdict: 'usable' as const, evidenceOk: true, authorityOk: true, groundedOk: true, conflicts: [], notes: [], confidence: 75, authoritative: false, contradictionDetected: false };
  assert.equal(shouldPersistKnowledge(usableReport), true);
  const contradictedReport = { ...usableReport, contradictionDetected: true };
  assert.equal(shouldPersistKnowledge(contradictedReport), false);
});

