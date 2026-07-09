import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyProjectContext, formatProjectContextFooter, projectContextRetrievalFailureMessage } from '../tools/project-context-router.js';

test('router: "RBAC restaurant mencakup apa?" -> smartpos / smartpos_curated, no LLM general', () => {
  const ctx = classifyProjectContext({ question: 'RBAC restaurant mencakup apa?' });
  assert.equal(ctx.subjectProject, 'my-monorepo');
  assert.equal(ctx.knowledgeSource, 'project_curated');
  assert.notEqual(ctx.llmRole, 'general_allowed');
});

test('router: "kenapa Hermes dump raw snippet?" -> hermes / hermes_runtime_memory', () => {
  const ctx = classifyProjectContext({ question: 'kenapa Hermes dump raw snippet?' });
  assert.equal(ctx.subjectProject, 'hermes');
  assert.equal(ctx.knowledgeSource, 'hermes_runtime_memory');
});

test('router: "cek frontend tenant branch isolation" -> smartpos / repo_tree_required or code_required', () => {
  const ctx = classifyProjectContext({ question: 'cek frontend tenant branch isolation' });
  assert.equal(ctx.subjectProject, 'my-monorepo');
  assert.ok(['repo_tree_required', 'code_required'].includes(ctx.evidenceRequirement), `expected repo/code requirement, got ${ctx.evidenceRequirement}`);
});

test('router: "apa itu documentation drift?" -> general unless linked to SmartPOS', () => {
  const ctx = classifyProjectContext({ question: 'apa itu documentation drift?' });
  assert.ok(ctx.subjectProject === 'general' || ctx.subjectProject === 'unknown', `expected general/unknown, got ${ctx.subjectProject}`);
});

test('router: "SmartPOS laundry flow sekarang gimana?" -> smartpos / smartpos_curated', () => {
  const ctx = classifyProjectContext({ question: 'SmartPOS laundry flow sekarang gimana?' });
  assert.equal(ctx.subjectProject, 'my-monorepo');
  assert.equal(ctx.knowledgeSource, 'project_curated');
});

test('router: manual override pins subject and boosts confidence', () => {
  const ctx = classifyProjectContext({ question: 'apa itu pos', manualOverride: 'smartpos' });
  assert.equal(ctx.subjectProject, 'my-monorepo');
  assert.equal(ctx.manualOverride, 'my-monorepo');
  assert.ok(ctx.confidence >= 80);
});

test('router: unknown subject yields needs_evidence answer mode (no LLM)', () => {
  const ctx = classifyProjectContext({ question: 'cek itu' });
  assert.equal(ctx.subjectProject, 'unknown');
  assert.equal(ctx.answerMode, 'needs_evidence');
  assert.equal(ctx.llmRole, 'none');
});

test('router footer carries subject/knowledgeSource/evidenceReq/confidence/LLM role', () => {
  const ctx = classifyProjectContext({ question: 'SmartPOS laundry flow sekarang gimana?' });
  const footer = formatProjectContextFooter(ctx);
  assert.match(footer, /subjectProject\s*:\s*my-monorepo/);
  assert.match(footer, /knowledgeSource\s*:\s*project_curated/);
  assert.match(footer, /evidenceReq\s*:/);
  assert.match(footer, /confidence\s*:\s*\d+%/);
  assert.match(footer, /LLM role\s*:/);
});

test('router retrieval-failure message says no LLM-general fallback', () => {
  const ctx = classifyProjectContext({ question: 'cek something smartpos rbac' });
  const msg = projectContextRetrievalFailureMessage(ctx);
  assert.match(msg, /NEEDS_EVIDENCE/);
  assert.match(msg, /tidak akan menebak/);
});
