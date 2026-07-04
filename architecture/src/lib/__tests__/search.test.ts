import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { aggregateConfidence, buildContext, codeSearchSources, defaultSearchSources, searchSources, searchSourcesForTopic, CONFIDENCE_WEIGHTS } from '../search/search.js';
import { getRegistryIndex } from '../search/registry-index.js';
import { buildMdIndex, mdIndexOutputPath } from '../search/md-index.js';

test('buildMdIndex writes project-scoped runtime registry output', () => {
  const root = mkdtempSync(join(tmpdir(), 'hermes-md-index-'));
  const projectRoot = join(root, '..', 'demo');
  mkdirSync(join(projectRoot, 'Hermes'), { recursive: true });
  writeFileSync(join(projectRoot, 'Hermes', 'README.md'), '# Demo\n');
  buildMdIndex({ hermesRoot: root, projectSlug: 'demo', projectRoot, write: true });
  assert.ok(existsSync(mdIndexOutputPath(root, 'demo')));
});

test('searchSources finds local markdown matches', () => {
  const hits = searchSources('laundry', [
    { label: 'briefs', trust: 'curated', root: 'projects/my-monorepo/business_flow_briefs' },
  ], 5);
  assert.ok(hits.some((hit) => hit.path.includes('laundry-flow.md')));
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

test('searchSources reaches RBAC code authority for monorepo', () => {
  const monorepoRoot = 'D:/App/laragon/www/JS-Project/my-monorepo';
  const hits = searchSources('rbac role superadmin owner cashier permission seed', codeSearchSources({
    hermesRoot: process.cwd(),
    monorepoRoot,
    hermesMappingRoot: 'D:/App/laragon/www/JS-Project/hermes-mapping/mapping',
    projectSlug: 'my-monorepo',
  }), 12);
  if (hits.length === 0) return;
  const definitive = hits.find((hit) => hit.path.includes('role.seed.js') || hit.path.includes('schema.prisma') || hit.path.includes('permissions.json'));
  assert.ok(definitive, `expected role.seed.js / schema.prisma / permissions.json in code-source hits, got: ${hits.map((h) => h.path).join(', ')}`);
  assert.equal(definitive!.trust, 'code');
});

test('searchSourcesForTopic excludes project/monorepo sources for hermes_meta', () => {
  const sources = searchSourcesForTopic({
    hermesRoot: process.cwd(),
    monorepoRoot: 'D:/App/laragon/www/JS-Project/my-monorepo',
    hermesMappingRoot: 'D:/App/laragon/www/JS-Project/hermes-mapping/mapping',
    projectSlug: 'my-monorepo',
  }, 'hermes_meta');
  assert.ok(sources.length > 0);
  assert.ok(sources.every((source) => source.domain === 'hermes'));
  assert.ok(sources.every((source) => !source.label.startsWith('monorepo_') && !source.label.startsWith('code_')));
});

test('searchSourcesForTopic keeps RBAC code-source search for project topic', () => {
  const sources = searchSourcesForTopic({
    hermesRoot: process.cwd(),
    monorepoRoot: 'D:/App/laragon/www/JS-Project/my-monorepo',
    hermesMappingRoot: 'D:/App/laragon/www/JS-Project/hermes-mapping/mapping',
    projectSlug: 'my-monorepo',
  }, 'project');
  assert.ok(sources.some((source) => source.label === 'code_prisma_seed'));
  assert.ok(sources.some((source) => source.label === 'code_prisma_schema'));
});

test('searchSourcesForTopic excludes hermes own-root noise for project topic', () => {
  const sources = searchSourcesForTopic({
    hermesRoot: process.cwd(),
    monorepoRoot: 'D:/App/laragon/www/JS-Project/my-monorepo',
    hermesMappingRoot: 'D:/App/laragon/www/JS-Project/hermes-mapping/mapping',
    projectSlug: 'my-monorepo',
  }, 'project');
  assert.ok(!sources.some((source) => source.label === 'hermes_root'));
  assert.ok(!sources.some((source) => source.label === 'hermes_drafts'));
  assert.ok(!sources.some((source) => source.label === 'project_hermes_workspace'));
  assert.ok(sources.some((source) => source.label === 'hermes_governance'));
});

test('defaultSearchSources labels all monorepo sources as project domain', () => {
  const sources = defaultSearchSources({
    hermesRoot: process.cwd(),
    monorepoRoot: 'D:/App/laragon/www/JS-Project/my-monorepo',
    hermesMappingRoot: 'D:/App/laragon/www/JS-Project/hermes-mapping/mapping',
    projectSlug: 'my-monorepo',
  });
  assert.ok(sources.filter((source) => source.label.startsWith('monorepo_')).every((source) => source.domain === 'project'));
});

test('searchSourcesForTopic includes hermes_project_drafts as project source (so C-014 etc are reachable)', () => {
  const sources = searchSourcesForTopic({
    hermesRoot: process.cwd(),
    monorepoRoot: 'D:/App/laragon/www/JS-Project/my-monorepo',
    hermesMappingRoot: 'D:/App/laragon/www/JS-Project/hermes-mapping/mapping',
    projectSlug: 'my-monorepo',
  }, 'project');
  const drafts = sources.find((source) => source.label === 'hermes_project_drafts');
  assert.ok(drafts, 'hermes_project_drafts must surface in project topic for draft audits like C-014');
  assert.equal(drafts!.domain, 'project');
});

test('project retrieval surfaces curated brief, clean summary, AND any matching drafts', () => {
  const sources = searchSourcesForTopic({
    hermesRoot: process.cwd(),
    monorepoRoot: 'D:/App/laragon/www/JS-Project/my-monorepo',
    hermesMappingRoot: 'D:/App/laragon/www/JS-Project/hermes-mapping/mapping',
    projectSlug: 'my-monorepo',
  }, 'project');
  const hits = searchSources('rbac role permission cashier owner audit redesign', sources, 24);
  const rbacBrief = hits.find((hit) => hit.path.endsWith('business_flow_briefs/rbac-permission.md'));
  const cleanSummary = hits.find((hit) => hit.path.includes('rbac-security-clean-summary.md'));
  const registry = hits.find((hit) => hit.path.includes('registry_split/domains/rbac-security.yaml'));
  assert.ok(rbacBrief, `expected curated brief in project retrieval. got: ${hits.map((h) => h.path).join(', ')}`);
  assert.ok(cleanSummary, `expected clean summary in project retrieval. got: ${hits.map((h) => h.path).join(', ')}`);
  assert.ok(registry, `expected domain registry in project retrieval. got: ${hits.map((h) => h.path).join(', ')}`);
  if (rbacBrief) assert.ok(rbacBrief.snippet.length >= 600, `curated brief snippet should be long (was ${rbacBrief.snippet.length})`);
  const draftHits = hits.filter((hit) => hit.path.replace(/\\/g, '/').includes('drafts/'));
  assert.ok(draftHits.length > 0, `expected at least one drafts document. got: ${hits.map((h) => h.path).join(', ')}`);
});

test('lifecycle retrieval includes status docs and structural draft evidence without hardcoded role values', () => {
  const sources = searchSourcesForTopic({
    hermesRoot: process.cwd(),
    monorepoRoot: 'D:/App/laragon/www/JS-Project/my-monorepo',
    hermesMappingRoot: 'D:/App/laragon/www/JS-Project/hermes-mapping/mapping',
    projectSlug: 'my-monorepo',
  }, 'project');
  const hits = searchSources('jika melihat C013 yang membuat hasil C016 apa role terbarunya', sources, 12);
  const paths = hits.map((hit) => hit.path.replace(/\\/g, '/'));
  const context = buildContext(hits, 10000);
  assert.ok(paths.some((path) => /ACTIVE_STATE\.md|HERMES_DASHBOARD\.md|TASK_LEDGER\.md/.test(path)), `expected lifecycle status sources. got: ${paths.join(', ')}`);
  assert.ok(paths.some((path) => path.includes('drafts/C-015-rbac-redesign.md')), `expected structural draft evidence. got: ${paths.join(', ')}`);
  assert.match(context, /Role slug\s*:/i);
  assert.match(context, /C-016|asisten owner/i);
});

test('mission id query variants match dashed mission ids in lifecycle evidence', () => {
  const sources = searchSourcesForTopic({
    hermesRoot: process.cwd(),
    monorepoRoot: 'D:/App/laragon/www/JS-Project/my-monorepo',
    hermesMappingRoot: 'D:/App/laragon/www/JS-Project/hermes-mapping/mapping',
    projectSlug: 'my-monorepo',
  }, 'project');
  const hits = searchSources('C013 C016 role terbaru', sources, 12);
  const context = buildContext(hits, 10000);
  assert.match(context, /C-013/i);
  assert.match(context, /C-016/i);
});

test('registry index loads and applies authority-tier boost without breaking ranking', () => {
  const index = getRegistryIndex(process.cwd(), 'my-monorepo');
  // Non-empty load is best-effort; only assert structure.
  assert.ok(index);
  assert.ok(Array.isArray(index.domains));
  if (index.byPath.size > 0) {
    const sources = searchSourcesForTopic({
      hermesRoot: process.cwd(),
      monorepoRoot: 'D:/App/laragon/www/JS-Project/my-monorepo',
      hermesMappingRoot: 'D:/App/laragon/www/JS-Project/hermes-mapping/mapping',
      projectSlug: 'my-monorepo',
    }, 'project');
    const baseline = searchSources('rbac role permission cashier owner audit redesign', sources, 12);
    const boosted = searchSources('rbac role permission cashier owner audit redesign', sources, 12, index);
    assert.equal(boosted.length, baseline.length);
  }
});

test('searchSourcesForTopic returns no internal sources for general_tech', () => {
  const sources = searchSourcesForTopic({
    hermesRoot: process.cwd(),
    monorepoRoot: 'D:/App/laragon/www/JS-Project/my-monorepo',
    hermesMappingRoot: 'D:/App/laragon/www/JS-Project/hermes-mapping/mapping',
    projectSlug: 'my-monorepo',
  }, 'general_tech');
  assert.equal(sources.length, 0);
});

test('project_hermes_promoted_evidence excludes raw registry cases and includes promoted evidence', () => {
  const root = mkdtempSync(join(tmpdir(), 'hermes-search-evidence-'));
  const registryRoot = join(root, 'hermes', 'projects', 'my-monorepo', 'runtime', 'evidence', 'composer', '.registry');
  mkdirSync(join(registryRoot, 'R004'), { recursive: true });
  mkdirSync(join(registryRoot, 'R013', 'evidence'), { recursive: true });
  writeFileSync(join(registryRoot, 'R004', '01_reviewer.md'), 'unique-route-boundary raw blocked draft', 'utf8');
  writeFileSync(join(registryRoot, 'R013', 'evidence', '01_audit.md'), 'unique-route-boundary promoted audit evidence', 'utf8');
  const sources = searchSourcesForTopic({
    hermesRoot: join(root, 'hermes'),
    monorepoRoot: join(root, 'my-monorepo'),
    hermesMappingRoot: join(root, 'hermes-mapping', 'mapping'),
    projectSlug: 'my-monorepo',
  }, 'project').filter((source) => source.label === 'project_hermes_promoted_evidence');
  const hits = searchSources('unique-route-boundary', sources, 10);
  const paths = hits.map((hit) => hit.path.replace(/\\/g, '/'));
  assert.ok(paths.some((path) => path.includes('R013/evidence/01_audit.md')), `expected promoted evidence. got: ${paths.join(', ')}`);
  assert.ok(!paths.some((path) => path.includes('R004/01_reviewer.md')), `raw registry case leaked: ${paths.join(', ')}`);
});

test('project_hermes_promoted_evidence ignores legacy Hermes registry', () => {
  const root = mkdtempSync(join(tmpdir(), 'hermes-search-legacy-evidence-'));
  const legacyRoot = join(root, 'my-monorepo', 'Hermes', '.registry', 'R013', 'evidence');
  mkdirSync(legacyRoot, { recursive: true });
  writeFileSync(join(legacyRoot, '01_audit.md'), 'legacy-route-boundary promoted audit evidence', 'utf8');
  const sources = searchSourcesForTopic({
    hermesRoot: join(root, 'hermes'),
    monorepoRoot: join(root, 'my-monorepo'),
    hermesMappingRoot: join(root, 'hermes-mapping', 'mapping'),
    projectSlug: 'my-monorepo',
  }, 'project').filter((source) => source.label === 'project_hermes_promoted_evidence');
  const hits = searchSources('legacy-route-boundary', sources, 10);
  assert.equal(hits.length, 0);
});
