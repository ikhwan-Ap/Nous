import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { answerWithHermesV2 } from '../core/orchestrator.js';
import { deriveAwareness } from '../core/orchestrator-answer-utils.js';
import { isSmallTalk } from '../conversation/small-talk.js';

function fakeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'hermes-awareness-'));
  mkdirSync(join(root, 'projects', 'my-monorepo', 'business_flow_briefs'), { recursive: true });
  mkdirSync(join(root, 'projects', 'my-monorepo', 'md_validation', 'clean_summaries'), { recursive: true });
  writeFileSync(join(root, 'projects', 'my-monorepo', 'business_flow_briefs', 'rbac.md'), '# RBAC\n## Verdict Rules\n```txt\nRead-only audit: allowed_read_only\n```\nRBAC role cashier permission policy.\n');
  writeFileSync(join(root, 'projects', 'my-monorepo', 'md_validation', 'clean_summaries', 'rbac-clean-summary.md'), '# RBAC Clean Summary\nRole cashier punya scope tenant + branch.\n');
  writeFileSync(join(root, 'TASK_LEDGER.md'), '## Project Tasks\n');
  writeFileSync(join(root, 'FINAL_DECISIONS.md'), '## Decisions\n');
  return root;
}

const noLlm = {
  chat: async () => null,
  modelFor: (role: string) => `mock-${role}`,
  hasConfig: () => false,
};

const fakeLlm = (text = '[LLM: mock]\nJawaban dari LLM.') => ({
  client: {
    chat: async () => text,
    modelFor: (role: string) => `mock-${role}`,
    hasConfig: () => true,
  },
});

test('deriveAwareness: KNOWS when many hits and high confidence', () => {
  assert.equal(deriveAwareness({ memoryHit: false, challengeSignal: false, llmUsed: true, hitCount: 5, confidence: 80 }), 'KNOWS');
});

test('deriveAwareness: PARTIALLY when some hits and low confidence', () => {
  assert.equal(deriveAwareness({ memoryHit: false, challengeSignal: false, llmUsed: true, hitCount: 1, confidence: 40 }), 'PARTIALLY');
});

test('deriveAwareness: DOESNT_KNOW when no hits and no LLM', () => {
  assert.equal(deriveAwareness({ memoryHit: false, challengeSignal: false, llmUsed: false, hitCount: 0, confidence: 30 }), 'DOESNT_KNOW');
});

test('deriveAwareness: GENERAL_KNOWLEDGE when no hits but LLM answered', () => {
  assert.equal(deriveAwareness({ memoryHit: false, challengeSignal: false, llmUsed: true, hitCount: 0, confidence: 30 }), 'GENERAL_KNOWLEDGE');
});

test('deriveAwareness: CHALLENGE always wins over hit count', () => {
  assert.equal(deriveAwareness({ memoryHit: false, challengeSignal: true, llmUsed: true, hitCount: 5, confidence: 90 }), 'CHALLENGE');
});

test('deriveAwareness: MEMORY_HIT wins over hit count when not challenged', () => {
  assert.equal(deriveAwareness({ memoryHit: true, challengeSignal: false, llmUsed: false, hitCount: 0, confidence: 60 }), 'MEMORY_HIT');
});

test('isSmallTalk: handles short greetings, typos, repeated letters', () => {
  for (const s of ['hi', 'helo', 'haloo', 'halo!', 'pagi', 'bro', 'ok', 'sip', 'oke!']) {
    assert.equal(isSmallTalk(s), true, `"${s}" should be small-talk`);
  }
});

test('isSmallTalk: rejects real questions even if they start with a greeting', () => {
  for (const s of ['halo cek role rbac cashier permissions', 'hi bisa cek stock cutover', 'helo bahas RBAC backend']) {
    assert.equal(isSmallTalk(s), false, `"${s}" should not be small-talk`);
  }
});

test('matrix: small-talk path emits SMALL_TALK awareness without using LLM', async () => {
  const root = fakeRoot();
  const counter = fakeLlm();
  const result = await answerWithHermesV2('halo', { hermesRoot: root, databaseUrl: '', projectSlug: 'my-monorepo', llm: counter.client });
  assert.equal(result.awareness, 'SMALL_TALK');
  assert.equal(result.llmUsed, false);
});

test('matrix: ambiguous query asks for scope and is NEEDS_CLARIFICATION', async () => {
  const root = fakeRoot();
  const result = await answerWithHermesV2('runtime hermes vs rbac cashier permissions.json backend SmartPOS', {
    hermesRoot: root, databaseUrl: '', projectSlug: 'my-monorepo', llm: noLlm,
  });
  assert.equal(result.awareness, 'NEEDS_CLARIFICATION');
  assert.equal(result.needsScopeChoice, true);
});

test('matrix: project query without LLM produces project-flagged awareness', async () => {
  const root = fakeRoot();
  const result = await answerWithHermesV2('cek role rbac cashier permissions backend', {
    hermesRoot: root, databaseUrl: '', projectSlug: 'my-monorepo', llm: noLlm,
  });
  assert.notEqual(result.awareness, 'DOESNT_KNOW');
  assert.equal(result.sourceType !== 'llm_general', true);
});

test('matrix: off-topic with LLM auto-escalates to llm_general source', async () => {
  const root = fakeRoot();
  const counter = fakeLlm('[LLM: mock]\nIni jawaban umum.');
  const result = await answerWithHermesV2('apa itu vibe coding', {
    hermesRoot: root, databaseUrl: '', projectSlug: 'my-monorepo', llm: counter.client,
  });
  assert.equal(result.awareness, 'GENERAL_KNOWLEDGE');
  assert.equal(result.llmUsed, true);
  assert.equal(result.sourceType, 'llm_general');
});
