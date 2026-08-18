import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyProjectDomain, formatOffTopicRefusal, formatProjectScopeHeader, formatScopeChoice, scopeOptionsFor, isKnownProject, isNousMetaSlug, projectLabel, NOUS_META_SLUG } from '../core/domain.js';

test('classifyProjectDomain detects SmartPOS project scope', () => {
  const result = classifyProjectDomain('list role rbac cashier di SmartPOS', 'my-monorepo');
  assert.equal(result.mode, 'project');
  assert.ok(result.confidence >= 60);
});

test('classifyProjectDomain allows general software engineering without project authority', () => {
  const result = classifyProjectDomain('bagaimana cara debug TypeScript import error?', 'my-monorepo');
  assert.equal(result.mode, 'general_tech');
});

test('classifyProjectDomain rejects non-project non-tech topic', () => {
  const result = classifyProjectDomain('resep nasi goreng paling enak apa?', 'my-monorepo');
  assert.equal(result.mode, 'off_topic');
  assert.match(formatOffTopicRefusal(result), /NOUS DOMAIN GUARD/);
});

test('formatProjectScopeHeader includes slug and mode', () => {
  const result = classifyProjectDomain('role rbac', 'my-monorepo');
  assert.match(formatProjectScopeHeader(result), /my-monorepo/);
  assert.match(formatProjectScopeHeader(result), /PROJECT/);
});

test('classifyProjectDomain treats short definitional questions as general_tech', () => {
  for (const q of ['apa itu pos?', 'apa itu rbac', 'jelaskan konsep multi tenant', 'definisi tenant assistant']) {
    const r = classifyProjectDomain(q, 'my-monorepo');
    assert.equal(r.mode, 'general_tech', `definitional "${q}" should be general_tech`);
  }
});

test('classifyProjectDomain keeps definitional with project signal as project scope', () => {
  const r = classifyProjectDomain('apa itu pos di sistem ini sekarang', 'my-monorepo');
  assert.equal(r.mode, 'project');
});

test('classifyProjectDomain routes task/status/blocker mapping to project (not off_topic)', () => {
  for (const q of ['bantu saya untuk mapping task apa saja yang aktif saat ini', 'tampilkan task aktif', 'cek blocker sekarang']) {
    const r = classifyProjectDomain(q, 'my-monorepo');
    assert.equal(r.mode, 'project', `project-state "${q}" should be project, got ${r.mode}`);
  }
});

test('classifyProjectDomain still rejects true off-topic even with a verb', () => {
  const r = classifyProjectDomain('tampilkan resep nasi goreng enak', 'my-monorepo');
  assert.equal(r.mode, 'off_topic');
});

// nous_meta detection (G1)

test('classifyProjectDomain detects nous_meta from strong meta phrases', () => {
  const result = classifyProjectDomain('jelaskan project isolation dan topic lock di Nous', 'my-monorepo');
  assert.equal(result.mode, 'nous_meta');
  assert.equal(result.projectSlug, NOUS_META_SLUG);
});

test('classifyProjectDomain detects nous_meta from runtime/governance signal', () => {
  const result = classifyProjectDomain('Nous runtime status saat ini?', 'my-monorepo');
  assert.equal(result.mode, 'nous_meta');
});

test('classifyProjectDomain detects nous_meta from DEC/P-### identifiers', () => {
  const result = classifyProjectDomain('apa keputusan terakhir DEC-007 dan P-010?', 'my-monorepo');
  assert.equal(result.mode, 'nous_meta');
});

test('classifyProjectDomain stays project when project keywords dominate without meta-strong phrase', () => {
  const result = classifyProjectDomain('cek role rbac cashier dan permissions.json di backend', 'my-monorepo');
  assert.equal(result.mode, 'project');
});

// collision / ambiguous (G1)

test('classifyProjectDomain returns ambiguous when meta-strong collides with strong project domain', () => {
  const result = classifyProjectDomain('runtime nous vs rbac cashier permissions.json di backend SmartPOS', 'my-monorepo');
  assert.equal(result.mode, 'ambiguous');
  assert.ok(result.scopeOptions && result.scopeOptions.length >= 4);
});

test('classifyProjectDomain returns ambiguous when weak meta and weak project match evenly', () => {
  const result = classifyProjectDomain('nous notification', 'my-monorepo');
  assert.equal(result.mode, 'ambiguous');
});

// reserved _nous slug

test('isKnownProject accepts reserved _nous slug', () => {
  assert.equal(isKnownProject(NOUS_META_SLUG), true);
  assert.equal(isNousMetaSlug(NOUS_META_SLUG), true);
});

test('projectLabel describes reserved _nous slug clearly', () => {
  assert.match(projectLabel(NOUS_META_SLUG), /Nous/i);
});

// scope options + scope-choice formatting

test('scopeOptionsFor returns nous + projects + general + off_topic', () => {
  const opts = scopeOptionsFor('my-monorepo');
  assert.ok(opts.length >= 4, `expected at least 4 options, got ${opts.length}`);
  assert.equal(opts[0].id, 'nous_meta');
  assert.ok(opts.some(o => o.id.startsWith('project:')));
  assert.ok(opts.some(o => o.id === 'general_tech'));
  assert.ok(opts.some(o => o.id === 'off_topic'));
});

test('formatScopeChoice renders numbered options when ambiguous', () => {
  const result = classifyProjectDomain('runtime nous vs rbac cashier permissions.json di backend SmartPOS', 'my-monorepo');
  const text = formatScopeChoice(result);
  assert.match(text, /NOUS SCOPE CHOICE/);
  assert.match(text, /1\. Nous Runtime/);
  assert.match(text, /Project:/);
  assert.match(text, /scope \d+\/\d+/);
});

test('classifyProjectDomain forces general_tech when user asks outside smartpos', () => {
  const result = classifyProjectDomain('tentang rbac yang baik di luar smartpos', 'my-monorepo');
  assert.equal(result.mode, 'general_tech');
});

test('classifyProjectDomain forces general_tech for industry/best-practice phrasing', () => {
  const result = classifyProjectDomain('best practice rbac secara umum di industri', 'my-monorepo');
  assert.equal(result.mode, 'general_tech');
});
