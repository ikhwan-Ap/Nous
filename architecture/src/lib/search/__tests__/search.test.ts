import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { aggregateConfidence, buildContext, codeSearchSources, defaultSearchSources, searchSources, searchSourcesForTopic, CONFIDENCE_WEIGHTS } from '../search.js';
import { buildMdIndex, isMarkdownRetrievalBlocked, mdIndexOutputPath } from '../md-index.js';
import { getCodeIndex, hasSymbol } from '../code-index.js';

test('buildMdIndex writes project-scoped runtime registry output', () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-md-index-'));
  const projectRoot = join(root, '..', 'demo');
  mkdirSync(join(projectRoot, 'Nous'), { recursive: true });
  writeFileSync(join(projectRoot, 'Nous', 'README.md'), '# Demo\n');
  buildMdIndex({ nousRoot: root, projectSlug: 'demo', projectRoot, write: true });
  assert.ok(existsSync(mdIndexOutputPath(root, 'demo')));
});

test('searchSources finds local markdown matches', () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-markdown-search-'));
  writeFileSync(join(root, 'workflow.md'), '# Workflow\n\nReview the deployment workflow.');
  const hits = searchSources('deployment workflow', [
    { label: 'docs', trust: 'reference', root },
  ], 5);
  assert.ok(hits.some((hit) => hit.path.endsWith('workflow.md')));
});

test('searchSources blocks live markdown retrieval policy and restricted sensitivity', () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-markdown-policy-'));
  writeFileSync(join(root, 'policy-blocked.md'), '---\nretrieval_policy: block_default\n---\n# Blocked\nvaultneedle policy body');
  writeFileSync(join(root, 'sensitivity-blocked.md'), '---\nsensitivity: restricted\n---\n# Restricted\nrestrictedneedle sensitivity body');
  writeFileSync(join(root, 'allowed.md'), '---\nlifecycle: active\nauthority_level: 1\nretrieval_policy: allow_default\n---\n# Allowed\nallowedneedle current body');
  const sources = [{ label: 'docs', trust: 'reference' as const, root }];

  assert.equal(isMarkdownRetrievalBlocked('---\nretrieval_policy: deny\n---\nsecret'), true);
  assert.equal(searchSources('vaultneedle', sources, 5).length, 0);
  assert.equal(searchSources('restrictedneedle', sources, 5).length, 0);
  assert.match(searchSources('allowedneedle', sources, 5)[0]?.snippet ?? '', /allowedneedle/);
});

test('getCodeIndex reflects edits to an existing nested source file', () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-code-index-edit-'));
  const source = join(root, 'src');
  mkdirSync(source, { recursive: true });
  const file = join(source, 'guard.ts');
  writeFileSync(file, `requirePermission('records.read')`);
  assert.equal(hasSymbol(getCodeIndex(root), 'permission', 'records.read'), true);

  writeFileSync(file, `requirePermission('records.update')`);
  const updated = getCodeIndex(root);
  assert.equal(hasSymbol(updated, 'permission', 'records.read'), false);
  assert.equal(hasSymbol(updated, 'permission', 'records.update'), true);
});

test('buildContext includes trust labels', () => {
  const context = buildContext([
    { path: 'a.md', trust: 'curated', snippet: 'hello', score: 1, size: 5 },
  ]);
  assert.match(context, /trust=curated/);
});

test('aggregateConfidence returns zero without hits', () => {
  assert.equal(aggregateConfidence([]), 0);
});

test('aggregateConfidence is bounded at overallCap (80) and never exceeds it', () => {
  const confidence = aggregateConfidence([
    { path: 'a.md', trust: 'curated', snippet: '', score: 9999, size: 1 },
    { path: 'b.md', trust: 'governance', snippet: '', score: 9999, size: 1 },
    { path: 'c.md', trust: 'curated', snippet: '', score: 9999, size: 1 },
    { path: 'd.md', trust: 'governance', snippet: '', score: 9999, size: 1 },
  ]);
  assert.equal(CONFIDENCE_WEIGHTS.overallCap, 80);
  assert.ok(confidence <= CONFIDENCE_WEIGHTS.overallCap, `confidence ${confidence} must be <= ${CONFIDENCE_WEIGHTS.overallCap}`);
});

test('aggregateConfidence counts code hits as trusted', () => {
  const confidence = aggregateConfidence([
    { path: 'role.seed.js', trust: 'code', snippet: '', score: 50, size: 1 },
    { path: 'schema.prisma', trust: 'code', snippet: '', score: 30, size: 1 },
  ]);
  assert.ok(confidence > 0, 'code hits should produce non-zero confidence');
});

test('searchSources reaches code under an arbitrary project layout', () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-code-search-'));
  const source = join(root, 'packages', 'service', 'src');
  mkdirSync(source, { recursive: true });
  writeFileSync(join(source, 'guard.ts'), `requirePermission('records.read')`);
  const hits = searchSources('records read permission', codeSearchSources({
    nousRoot: process.cwd(),
    monorepoRoot: root,
    projectSlug: 'demo',
  }), 12);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].trust, 'code');
  assert.match(hits[0].path, /packages\/service\/src\/guard\.ts$/);
});

test('searchSourcesForTopic excludes project/monorepo sources for nous_meta', () => {
  const sources = searchSourcesForTopic({
    nousRoot: process.cwd(),
    monorepoRoot: 'D:/App/laragon/www/JS-Project/test-project',
    projectSlug: 'test-project',
  }, 'nous_meta');
  assert.ok(sources.length > 0);
  assert.ok(sources.every((source) => source.domain === 'nous'));
  assert.ok(sources.every((source) => !source.label.startsWith('monorepo_') && !source.label.startsWith('code_')));
});

test('searchSourcesForTopic keeps project-root code search for project topic', () => {
  const sources = searchSourcesForTopic({
    nousRoot: process.cwd(),
    monorepoRoot: 'D:/App/laragon/www/JS-Project/test-project',
    projectSlug: 'test-project',
  }, 'project');
  const code = sources.filter((source) => source.label === 'project_code');
  assert.equal(code.length, 1);
  assert.equal(code[0].root, 'D:/App/laragon/www/JS-Project/test-project');
});

test('searchSourcesForTopic excludes nous own-root noise for project topic', () => {
  const sources = searchSourcesForTopic({
    nousRoot: process.cwd(),
    monorepoRoot: 'D:/App/laragon/www/JS-Project/test-project',
    projectSlug: 'test-project',
  }, 'project');
  assert.ok(!sources.some((source) => source.label === 'nous_root'));
  assert.ok(!sources.some((source) => source.label === 'nous_drafts'));
  assert.ok(!sources.some((source) => source.label === 'project_nous_workspace'));
  assert.ok(sources.some((source) => source.label === 'nous_governance'));
});

test('defaultSearchSources labels all monorepo sources as project domain', () => {
  const sources = defaultSearchSources({
    nousRoot: process.cwd(),
    monorepoRoot: 'D:/App/laragon/www/JS-Project/test-project',
    projectSlug: 'test-project',
  });
  assert.ok(sources.filter((source) => source.label.startsWith('monorepo_')).every((source) => source.domain === 'project'));
});

test('default lifecycle sources no longer register root NOUS_DASHBOARD.md as a runtime search source', () => {
  const sources = defaultSearchSources({
    nousRoot: process.cwd(),
    monorepoRoot: 'D:/App/laragon/www/JS-Project/test-project',
    projectSlug: 'test-project',
  });
  assert.ok(!sources.some((source) => source.label === 'nous_project_lifecycle_dashboard'), 'nous_project_lifecycle_dashboard must be removed');
  assert.ok(!sources.some((source) => /NOUS_DASHBOARD\.md$/i.test(source.root)), 'no source may point at root NOUS_DASHBOARD.md');
});

test('searchSourcesForTopic returns no internal sources for general_tech', () => {
  const sources = searchSourcesForTopic({
    nousRoot: process.cwd(),
    monorepoRoot: 'D:/App/laragon/www/JS-Project/test-project',
    projectSlug: 'test-project',
  }, 'general_tech');
  assert.equal(sources.length, 0);
});

test('project_nous_promoted_evidence excludes raw registry cases and includes promoted evidence', () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-search-evidence-'));
  const registryRoot = join(root, 'nous', 'projects', 'test-project', 'runtime', 'evidence', 'composer', '.registry');
  mkdirSync(join(registryRoot, 'R004'), { recursive: true });
  mkdirSync(join(registryRoot, 'R013', 'evidence'), { recursive: true });
  writeFileSync(join(registryRoot, 'R004', '01_reviewer.md'), 'unique-route-boundary raw blocked draft', 'utf8');
  writeFileSync(join(registryRoot, 'R013', 'evidence', '01_audit.md'), 'unique-route-boundary promoted audit evidence', 'utf8');
  const sources = searchSourcesForTopic({
    nousRoot: join(root, 'nous'),
    monorepoRoot: join(root, 'test-project'),
    projectSlug: 'test-project',
  }, 'project').filter((source) => source.label === 'project_nous_promoted_evidence');
  const hits = searchSources('unique-route-boundary', sources, 10);
  const paths = hits.map((hit) => hit.path.replace(/\\/g, '/'));
  assert.ok(paths.some((path) => path.includes('R013/evidence/01_audit.md')), `expected promoted evidence. got: ${paths.join(', ')}`);
  assert.ok(!paths.some((path) => path.includes('R004/01_reviewer.md')), `raw registry case leaked: ${paths.join(', ')}`);
});

test('project_nous_promoted_evidence ignores legacy Nous registry', () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-search-legacy-evidence-'));
  const legacyRoot = join(root, 'test-project', 'Nous', '.registry', 'R013', 'evidence');
  mkdirSync(legacyRoot, { recursive: true });
  writeFileSync(join(legacyRoot, '01_audit.md'), 'legacy-route-boundary promoted audit evidence', 'utf8');
  const sources = searchSourcesForTopic({
    nousRoot: join(root, 'nous'),
    monorepoRoot: join(root, 'test-project'),
    projectSlug: 'test-project',
  }, 'project').filter((source) => source.label === 'project_nous_promoted_evidence');
  const hits = searchSources('legacy-route-boundary', sources, 10);
  assert.equal(hits.length, 0);
});
