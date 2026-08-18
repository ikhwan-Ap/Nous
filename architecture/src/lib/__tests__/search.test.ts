import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { aggregateConfidence, buildContext, codeSearchSources, defaultSearchSources, searchSources, searchSourcesForTopic, CONFIDENCE_WEIGHTS, type SearchSource } from '../search/search.js';
import { getRegistryIndex } from '../search/registry-index.js';
import { buildMdIndex, mdIndexOutputPath } from '../search/md-index.js';

test('buildMdIndex writes project-scoped runtime registry output', () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-md-index-'));
  const projectRoot = join(root, '..', 'demo');
  mkdirSync(join(projectRoot, 'Nous'), { recursive: true });
  writeFileSync(join(projectRoot, 'Nous', 'README.md'), '# Demo\n');
  buildMdIndex({ nousRoot: root, projectSlug: 'demo', projectRoot, write: true });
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
    nousRoot: process.cwd(),
    monorepoRoot,
    nousMappingRoot: 'D:/App/laragon/www/JS-Project/nous-mapping/mapping',
    projectSlug: 'my-monorepo',
  }), 12);
  if (hits.length === 0) return;
  const definitive = hits.find((hit) => hit.path.includes('role.seed.js') || hit.path.includes('schema.prisma') || hit.path.includes('permissions.json'));
  assert.ok(definitive, `expected role.seed.js / schema.prisma / permissions.json in code-source hits, got: ${hits.map((h) => h.path).join(', ')}`);
  assert.equal(definitive!.trust, 'code');
});

test('searchSourcesForTopic excludes project/monorepo sources for nous_meta', () => {
  const sources = searchSourcesForTopic({
    nousRoot: process.cwd(),
    monorepoRoot: 'D:/App/laragon/www/JS-Project/my-monorepo',
    nousMappingRoot: 'D:/App/laragon/www/JS-Project/nous-mapping/mapping',
    projectSlug: 'my-monorepo',
  }, 'nous_meta');
  assert.ok(sources.length > 0);
  assert.ok(sources.every((source) => source.domain === 'nous'));
  assert.ok(sources.every((source) => !source.label.startsWith('monorepo_') && !source.label.startsWith('code_')));
});

test('searchSourcesForTopic keeps RBAC code-source search for project topic', () => {
  const sources = searchSourcesForTopic({
    nousRoot: process.cwd(),
    monorepoRoot: 'D:/App/laragon/www/JS-Project/my-monorepo',
    nousMappingRoot: 'D:/App/laragon/www/JS-Project/nous-mapping/mapping',
    projectSlug: 'my-monorepo',
  }, 'project');
  assert.ok(sources.some((source) => source.label === 'code_prisma_seed'));
  assert.ok(sources.some((source) => source.label === 'code_prisma_schema'));
});

test('searchSourcesForTopic excludes nous own-root noise for project topic', () => {
  const sources = searchSourcesForTopic({
    nousRoot: process.cwd(),
    monorepoRoot: 'D:/App/laragon/www/JS-Project/my-monorepo',
    nousMappingRoot: 'D:/App/laragon/www/JS-Project/nous-mapping/mapping',
    projectSlug: 'my-monorepo',
  }, 'project');
  assert.ok(!sources.some((source) => source.label === 'nous_root'));
  assert.ok(!sources.some((source) => source.label === 'nous_drafts'));
  assert.ok(!sources.some((source) => source.label === 'project_nous_workspace'));
  assert.ok(sources.some((source) => source.label === 'nous_governance'));
});

test('defaultSearchSources labels all monorepo sources as project domain', () => {
  const sources = defaultSearchSources({
    nousRoot: process.cwd(),
    monorepoRoot: 'D:/App/laragon/www/JS-Project/my-monorepo',
    nousMappingRoot: 'D:/App/laragon/www/JS-Project/nous-mapping/mapping',
    projectSlug: 'my-monorepo',
  });
  assert.ok(sources.filter((source) => source.label.startsWith('monorepo_')).every((source) => source.domain === 'project'));
});

test('default lifecycle sources no longer register root NOUS_DASHBOARD.md as a runtime search source', () => {
  const sources = defaultSearchSources({
    nousRoot: process.cwd(),
    monorepoRoot: 'D:/App/laragon/www/JS-Project/my-monorepo',
    nousMappingRoot: 'D:/App/laragon/www/JS-Project/nous-mapping/mapping',
    projectSlug: 'my-monorepo',
  });
  assert.ok(!sources.some((source) => source.label === 'nous_project_lifecycle_dashboard'), 'nous_project_lifecycle_dashboard must be removed');
  assert.ok(!sources.some((source) => /NOUS_DASHBOARD\.md$/i.test(source.root)), 'no source may point at root NOUS_DASHBOARD.md');
});

test('searchSourcesForTopic includes nous_project_drafts as project source (so C-014 etc are reachable)', () => {
  const sources = searchSourcesForTopic({
    nousRoot: process.cwd(),
    monorepoRoot: 'D:/App/laragon/www/JS-Project/my-monorepo',
    nousMappingRoot: 'D:/App/laragon/www/JS-Project/nous-mapping/mapping',
    projectSlug: 'my-monorepo',
  }, 'project');
  const drafts = sources.find((source) => source.label === 'nous_project_drafts');
  assert.ok(drafts, 'nous_project_drafts must surface in project topic for draft audits like C-014');
  assert.equal(drafts!.domain, 'project');
});

test('project retrieval surfaces curated brief, clean summary, AND any matching drafts', () => {
  const sources = searchSourcesForTopic({
    nousRoot: process.cwd(),
    monorepoRoot: 'D:/App/laragon/www/JS-Project/my-monorepo',
    nousMappingRoot: 'D:/App/laragon/www/JS-Project/nous-mapping/mapping',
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

test('lifecycle retrieval surfaces structural draft evidence for role queries and mission context', () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-lifecycle-'));
  const draftsDir = join(root, 'drafts');
  const docsDir = join(root, 'docs', 'governance');
  mkdirSync(draftsDir, { recursive: true });
  mkdirSync(docsDir, { recursive: true });
  writeFileSync(join(draftsDir, 'C-015-rbac-redesign.md'), '# C-015\n\nRole slug: "tenant_assistant"\n\nasisten owner tidak login pakai akun owner.', 'utf8');
  writeFileSync(join(draftsDir, 'C-013-analysis.md'), '# C-013 Stock Divergence\n\nProduct.stock vs StockBalance check.', 'utf8');
  writeFileSync(join(docsDir, 'NOUS_MISSION_BOUNDARY.md'), '# Boundary\n\n| C-016 | Not started | SmartPOS | Asisten owner |', 'utf8');
  const sources: SearchSource[] = [
    { label: 'nous_project_drafts', trust: 'reference', root: draftsDir, maxDepth: 0, snippetChars: 2200, priority: 150, domain: 'project' },
    { label: 'nous_project_mission_boundary', trust: 'governance', root: join(docsDir, 'NOUS_MISSION_BOUNDARY.md'), snippetChars: 1800, priority: 60, domain: 'project' },
  ];
  const hits = searchSources('jika melihat C013 yang membuat hasil C016 apa role terbarunya', sources, 12);
  const paths = hits.map((hit) => hit.path.replace(/\\/g, '/'));
  const context = buildContext(hits, 10000);
  assert.ok(paths.some((path) => path.includes('drafts/C-015-rbac-redesign.md')), `expected structural draft evidence. got: ${paths.join(', ')}`);
  assert.match(context, /Role slug\s*:/i);
  assert.match(context, /C-016|asisten owner/i);
});

test('mission id query variants match dashed mission ids in lifecycle evidence', () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-missionids-'));
  const draftsDir = join(root, 'drafts');
  const docsDir = join(root, 'docs', 'governance');
  mkdirSync(draftsDir, { recursive: true });
  mkdirSync(docsDir, { recursive: true });
  writeFileSync(join(draftsDir, 'C-013-analysis.md'), '# C-013 Stock Divergence\n\nMission C-013 completed. Handoff to C-014.', 'utf8');
  writeFileSync(join(draftsDir, 'C-016-backlog.md'), '# C-016 Asisten Owner\n\nDeferred SmartPOS execution backlog. See C-015 for design.', 'utf8');
  writeFileSync(join(docsDir, 'NOUS_MISSION_BOUNDARY.md'), '# Boundary\n\n| C-016 | Not started | SmartPOS | Asisten owner |', 'utf8');
  const sources: SearchSource[] = [
    { label: 'nous_project_drafts', trust: 'reference', root: draftsDir, maxDepth: 0, snippetChars: 2200, priority: 150, domain: 'project' },
    { label: 'nous_project_mission_boundary', trust: 'governance', root: join(docsDir, 'NOUS_MISSION_BOUNDARY.md'), snippetChars: 1800, priority: 60, domain: 'project' },
  ];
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
      nousRoot: process.cwd(),
      monorepoRoot: 'D:/App/laragon/www/JS-Project/my-monorepo',
      nousMappingRoot: 'D:/App/laragon/www/JS-Project/nous-mapping/mapping',
      projectSlug: 'my-monorepo',
    }, 'project');
    const baseline = searchSources('rbac role permission cashier owner audit redesign', sources, 12);
    const boosted = searchSources('rbac role permission cashier owner audit redesign', sources, 12, index);
    assert.equal(boosted.length, baseline.length);
  }
});

test('searchSourcesForTopic returns no internal sources for general_tech', () => {
  const sources = searchSourcesForTopic({
    nousRoot: process.cwd(),
    monorepoRoot: 'D:/App/laragon/www/JS-Project/my-monorepo',
    nousMappingRoot: 'D:/App/laragon/www/JS-Project/nous-mapping/mapping',
    projectSlug: 'my-monorepo',
  }, 'general_tech');
  assert.equal(sources.length, 0);
});

test('project_nous_promoted_evidence excludes raw registry cases and includes promoted evidence', () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-search-evidence-'));
  const registryRoot = join(root, 'nous', 'projects', 'my-monorepo', 'runtime', 'evidence', 'composer', '.registry');
  mkdirSync(join(registryRoot, 'R004'), { recursive: true });
  mkdirSync(join(registryRoot, 'R013', 'evidence'), { recursive: true });
  writeFileSync(join(registryRoot, 'R004', '01_reviewer.md'), 'unique-route-boundary raw blocked draft', 'utf8');
  writeFileSync(join(registryRoot, 'R013', 'evidence', '01_audit.md'), 'unique-route-boundary promoted audit evidence', 'utf8');
  const sources = searchSourcesForTopic({
    nousRoot: join(root, 'nous'),
    monorepoRoot: join(root, 'my-monorepo'),
    nousMappingRoot: join(root, 'nous-mapping', 'mapping'),
    projectSlug: 'my-monorepo',
  }, 'project').filter((source) => source.label === 'project_nous_promoted_evidence');
  const hits = searchSources('unique-route-boundary', sources, 10);
  const paths = hits.map((hit) => hit.path.replace(/\\/g, '/'));
  assert.ok(paths.some((path) => path.includes('R013/evidence/01_audit.md')), `expected promoted evidence. got: ${paths.join(', ')}`);
  assert.ok(!paths.some((path) => path.includes('R004/01_reviewer.md')), `raw registry case leaked: ${paths.join(', ')}`);
});

test('project_nous_promoted_evidence ignores legacy Nous registry', () => {
  const root = mkdtempSync(join(tmpdir(), 'nous-search-legacy-evidence-'));
  const legacyRoot = join(root, 'my-monorepo', 'Nous', '.registry', 'R013', 'evidence');
  mkdirSync(legacyRoot, { recursive: true });
  writeFileSync(join(legacyRoot, '01_audit.md'), 'legacy-route-boundary promoted audit evidence', 'utf8');
  const sources = searchSourcesForTopic({
    nousRoot: join(root, 'nous'),
    monorepoRoot: join(root, 'my-monorepo'),
    nousMappingRoot: join(root, 'nous-mapping', 'mapping'),
    projectSlug: 'my-monorepo',
  }, 'project').filter((source) => source.label === 'project_nous_promoted_evidence');
  const hits = searchSources('legacy-route-boundary', sources, 10);
  assert.equal(hits.length, 0);
});
