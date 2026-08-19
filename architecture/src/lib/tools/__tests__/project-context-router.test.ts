import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyProjectContext,
  formatProjectContextFooter,
  projectContextRetrievalFailureMessage,
} from '../project-context-router.js';

test('router: explicit Nous runtime question uses Nous evidence', () => {
  const ctx = classifyProjectContext({ question: 'kenapa Nous runtime membuang snippet mentah?' });
  assert.equal(ctx.subjectProject, 'nous');
  assert.equal(ctx.knowledgeSource, 'nous_runtime');
  assert.equal(ctx.answerPosture, 'grounded_only');
});

test('router: explicit Nous code question requires current code', () => {
  const ctx = classifyProjectContext({ question: 'cek implementasi router Nous' });
  assert.equal(ctx.subjectProject, 'nous');
  assert.equal(ctx.evidenceRequirement, 'code_required');
  assert.equal(ctx.answerMode, 'repo_context_check');
});

test('router: definitional question without project signal is general', () => {
  const ctx = classifyProjectContext({ question: 'apa itu documentation drift?' });
  assert.equal(ctx.subjectProject, 'general');
  assert.equal(ctx.knowledgeSource, 'host_general');
  assert.equal(ctx.answerPosture, 'general_allowed');
});

test('router: manual override pins a registered host scope without built-in project fixtures', () => {
  const ctx = classifyProjectContext({
    question: 'ringkas kondisi produk',
    manualOverride: 'sample-project',
  });
  assert.equal(ctx.subjectProject, 'sample-project');
  assert.equal(ctx.manualOverride, 'sample-project');
  assert.equal(ctx.knowledgeSource, 'project_curated');
  assert.ok(ctx.confidence >= 80);
});

test('router: manual project scope still requires repo evidence for code questions', () => {
  const ctx = classifyProjectContext({
    question: 'cek implementasi module',
    manualOverride: 'sample-project',
  });
  assert.equal(ctx.subjectProject, 'sample-project');
  assert.equal(ctx.knowledgeSource, 'project_repo');
  assert.equal(ctx.evidenceRequirement, 'code_required');
});

test('router: unknown subject yields needs_evidence answer mode', () => {
  const ctx = classifyProjectContext({ question: 'cek itu' });
  assert.equal(ctx.subjectProject, 'unknown');
  assert.equal(ctx.knowledgeSource, 'memory_continuity');
  assert.equal(ctx.answerMode, 'needs_evidence');
  assert.equal(ctx.answerPosture, 'blocked');
});

test('router: removed artifact names are not Nous identity signals', () => {
  for (const question of [
    'telegram-assistant',
    'task ledger',
    'active state',
    'policy matrix',
    'raw rag',
    'orchestrator',
    'composer',
    'advisor',
    'phase 2',
    'stage 3',
    'p-001',
  ]) {
    assert.equal(
      classifyProjectContext({ question }).subjectProject,
      'unknown',
      question,
    );
  }
});

test('router footer carries scoped source, evidence, confidence, and answer posture', () => {
  const ctx = classifyProjectContext({
    question: 'ringkas kondisi produk',
    manualOverride: 'sample-project',
  });
  const footer = formatProjectContextFooter(ctx);
  assert.match(footer, /subjectProject\s*:\s*sample-project \(manual\)/);
  assert.match(footer, /knowledgeSource\s*:\s*project_curated/);
  assert.match(footer, /evidenceReq\s*:/);
  assert.match(footer, /confidence\s*:\s*\d+%/);
  assert.match(footer, /answerPosture\s*:\s*grounded_only/);
  assert.doesNotMatch(footer, /LLM/);
});

test('router retrieval-failure message rejects ungrounded fallback', () => {
  const ctx = classifyProjectContext({
    question: 'cek implementasi module',
    manualOverride: 'sample-project',
  });
  const msg = projectContextRetrievalFailureMessage(ctx);
  assert.match(msg, /NEEDS_EVIDENCE/);
  assert.match(msg, /tidak akan menebak/);
  assert.match(msg, /repo_search/);
});
