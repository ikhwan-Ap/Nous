import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { detectDecisionCandidate, projectDecisionCandidateForStorage, projectLegacyRuleCandidate, resolveDecisionCandidate } from '../persistence/decision-candidates.js';

test('detectDecisionCandidate extracts PM workflow preference candidate', () => {
  const result = detectDecisionCandidate({
    text: 'harusnya kalau task generic multi project, scope jangan hardcode SmartPOS karena Hermes dipakai lintas project',
    scope: 'workspace',
  });
  assert.equal(result.detected, true);
  assert.equal(result.candidate?.scope, 'workspace');
  assert.equal(result.candidate?.type, 'rule');
  assert.equal(result.candidate?.status, 'draft');
  assert.equal(result.candidate?.resolution.kind, 'new');
});

test('detectDecisionCandidate projects bounded redacted text without durable quote', () => {
  const text = `jangan persist raw candidate prompt API_TOKEN=abcdefghijklmnop ${'detail '.repeat(200)}`;
  const result = detectDecisionCandidate({ text, sourceKind: 'chat' });

  assert.equal(result.detected, true);
  assert.ok(result.candidate);
  assert.equal(result.candidate.content, result.candidate.summary);
  assert.ok(result.candidate.summary.length <= 500);
  assert.doesNotMatch(result.candidate.summary, /abcdefghijklmnop/);
  assert.equal(result.candidate.sourceRefs[0]?.quote, undefined);
  assert.equal(result.candidate.metadata.sourceByteLength, Buffer.byteLength(text.trim()));
  assert.equal(result.candidate.metadata.sourceDigest, createHash('sha256').update(text.trim()).digest('hex'));
  assert.equal(result.candidate.metadata.redactionHits, 1);
});

test('detectDecisionCandidate ignores weak temporary signal', () => {
  const result = detectDecisionCandidate({ text: 'mungkin coba workaround sementara aja' });
  assert.equal(result.detected, false);
});

test('projectLegacyRuleCandidate stores bounded redacted projection instead of raw file body', () => {
  const raw = `# Browser policy\n\nNever persist browser output.\nAPI_TOKEN=abcdefghijklmnop\n${'detail '.repeat(200)}`;
  const candidate = projectLegacyRuleCandidate('browser-policy.md', raw);

  assert.equal(candidate.content, candidate.summary);
  assert.ok(candidate.summary.length <= 500);
  assert.doesNotMatch(candidate.summary, /abcdefghijklmnop/);
  assert.equal(candidate.sourceRefs[0]?.path, undefined);
  assert.equal(candidate.sourceRefs[0]?.quote, undefined);
  assert.equal(candidate.metadata.sourcePath, 'config/rules/browser-policy.md');
  assert.deepEqual(candidate.metadata, {
    legacyRuleFile: 'browser-policy.md',
    sourcePath: 'config/rules/browser-policy.md',
    sourceByteLength: Buffer.byteLength(raw),
    sourceDigest: createHash('sha256').update(raw).digest('hex'),
    redactionHits: 1,
  });
});

test('projectDecisionCandidateForStorage bounds and redacts edited durable fields', () => {
  const candidate = detectDecisionCandidate({ text: 'jangan persist raw candidate values across durable storage boundaries' }).candidate!;
  const projected = projectDecisionCandidateForStorage({
    ...candidate,
    title: `API_TOKEN=abcdefghijklmnop ${'title '.repeat(40)}`,
    summary: `password=abcdefghijklmnop ${'summary '.repeat(100)}`,
    content: `secret=abcdefghijklmnop ${'content '.repeat(100)}`,
    proposedAction: `authorization=abcdefghijklmnop ${'action '.repeat(100)}`,
    sourceRefs: [{ kind: 'file', path: 'C:\\Users\\person\\private.md', quote: 'raw private quote' }],
  });

  assert.ok(projected.title.length <= 120);
  assert.ok(projected.summary.length <= 500);
  assert.equal(projected.content, projected.summary);
  assert.ok(projected.proposedAction.length <= 240);
  assert.doesNotMatch(JSON.stringify(projected), /abcdefghijklmnop|raw private quote|C:\\\\Users/);
  assert.deepEqual(projected.sourceRefs, [{ kind: 'file' }]);
});

test('projectLegacyRuleCandidate rejects unsafe file names', () => {
  assert.throws(() => projectLegacyRuleCandidate('../outside.md', '# rule'), /invalid legacy rule filename/);
  assert.throws(() => projectLegacyRuleCandidate('nested/rule.md', '# rule'), /invalid legacy rule filename/);
});

test('resolveDecisionCandidate detects duplicate in same scope/type only', () => {
  const candidate = {
    id: 'dc_new',
    type: 'rule' as const,
    scope: 'workspace' as const,
    projectSlug: null,
    summary: 'PM approval should not change mission category.',
    content: 'PM approval should not change mission category.',
  };
  const resolution = resolveDecisionCandidate(candidate, [{ ...candidate, id: 'dc_old', status: 'approved' as const, health: 'active' as const }]);
  assert.equal(resolution.kind, 'duplicate');
  assert.deepEqual(resolution.targetIds, ['dc_old']);
});

test('resolveDecisionCandidate surfaces supersession target', () => {
  const resolution = resolveDecisionCandidate({
    id: 'dc_new',
    type: 'rule',
    scope: 'workspace',
    projectSlug: null,
    summary: 'replace old PM approval rule with generic mission activation semantics',
    content: 'replace old PM approval rule with generic mission activation semantics',
  }, [{
    id: 'dc_old',
    type: 'rule',
    scope: 'workspace',
    projectSlug: null,
    summary: 'PM approval rule uses mission activation semantics',
    content: 'PM approval rule uses mission activation semantics',
    status: 'approved',
    health: 'active',
  }]);
  assert.equal(resolution.kind, 'supersede');
  assert.deepEqual(resolution.targetIds, ['dc_old']);
});

test('resolveDecisionCandidate returns conflict when negation keywords present', () => {
  const resolution = resolveDecisionCandidate({
    id: 'dc_conflict',
    type: 'rule',
    scope: 'workspace',
    projectSlug: null,
    summary: 'jangan pakai approach ini karena tidak scalable',
    content: 'jangan pakai approach ini karena tidak scalable untuk multi-tenant setup',
  }, [{
    id: 'dc_existing',
    type: 'rule',
    scope: 'workspace',
    projectSlug: null,
    summary: 'approach ini scalable untuk multi-tenant',
    content: 'approach ini scalable untuk multi-tenant',
    status: 'approved',
    health: 'active',
  }]);
  assert.equal(resolution.kind, 'conflict');
  assert.deepEqual(resolution.targetIds, ['dc_existing']);
});

test('resolveDecisionCandidate returns update when word overlap without negation/supersede', () => {
  const resolution = resolveDecisionCandidate({
    id: 'dc_update',
    type: 'rule',
    scope: 'workspace',
    projectSlug: null,
    summary: 'executor pool validates allowedFiles patches mechanical transformation report errors',
    content: 'executor pool validates allowedFiles patches mechanical transformation and report errors clearly with detailed context',
  }, [{
    id: 'dc_old',
    type: 'rule',
    scope: 'workspace',
    projectSlug: null,
    summary: 'executor pool validates allowedFiles patches mechanical transformation safely',
    content: 'executor pool validates allowedFiles patches mechanical transformation safely',
    status: 'approved',
    health: 'active',
  }]);
  assert.equal(resolution.kind, 'update');
  assert.deepEqual(resolution.targetIds, ['dc_old']);
});

test('resolveDecisionCandidate returns new when no match at all', () => {
  const resolution = resolveDecisionCandidate({
    id: 'dc_brand_new',
    type: 'decision_note',
    scope: 'workspace',
    projectSlug: null,
    summary: 'completely unrelated topic about database indexing strategy',
    content: 'completely unrelated topic about database indexing strategy for large tables',
  }, [{
    id: 'dc_existing',
    type: 'rule',
    scope: 'workspace',
    projectSlug: null,
    summary: 'PM approval semantics for execution gate',
    content: 'PM approval semantics for execution gate',
    status: 'approved',
    health: 'active',
  }]);
  assert.equal(resolution.kind, 'new');
  assert.deepEqual(resolution.targetIds, []);
});

test('resolveDecisionCandidate returns obsolete when overlap is retired', () => {
  const resolution = resolveDecisionCandidate({
    id: 'dc_new',
    type: 'rule',
    scope: 'workspace',
    projectSlug: null,
    summary: 'PM approval rule with some overlap words activation semantics',
    content: 'PM approval rule with some overlap words activation semantics',
  }, [{
    id: 'dc_retired',
    type: 'rule',
    scope: 'workspace',
    projectSlug: null,
    summary: 'PM approval rule uses activation semantics',
    content: 'PM approval rule uses activation semantics',
    status: 'approved',
    health: 'retired',
  }]);
  assert.equal(resolution.kind, 'obsolete');
  assert.deepEqual(resolution.targetIds, ['dc_retired']);
});

test('resolveDecisionCandidate respects project-scoped isolation', () => {
  const resolution = resolveDecisionCandidate({
    id: 'dc_project_a',
    type: 'rule',
    scope: 'project',
    projectSlug: 'project-a',
    summary: 'PM approval should not change mission category.',
    content: 'PM approval should not change mission category.',
  }, [{
    id: 'dc_project_b',
    type: 'rule',
    scope: 'project',
    projectSlug: 'project-b',
    summary: 'PM approval should not change mission category.',
    content: 'PM approval should not change mission category.',
    status: 'approved',
    health: 'active',
  }]);
  assert.equal(resolution.kind, 'new');
  assert.deepEqual(resolution.targetIds, []);
});
