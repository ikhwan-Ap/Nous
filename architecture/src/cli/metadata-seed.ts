import { existsSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { DEFAULTS } from '../lib/core/runtime-config.js';

type DocumentMetadata = {
  path: string;
  title: string;
  category: string;
  freshness: string;
  trustLevel: string;
  authorityTier: number;
  retrievalPolicy: string;
  sensitivity: string;
  status: string;
  sourceLayer: string;
  contentHash: string;
  summaryPointer: string | null;
  rawContentIngested: boolean;
  metadata: Record<string, unknown>;
};

type AuthorityEdge = {
  sourcePath: string;
  targetPath: string | null;
  authorityTier: number;
  relation: string;
  reason: string;
};

type ConflictRef = {
  conflictId: string;
  sourcePath: string;
  conflictType: string;
  status: string;
  authority: string;
  mitigation: string;
};

type RetrievalAllow = {
  path: string;
  policy: string;
  reason: string;
  topic: string;
};

type ScaffoldReport = {
  status: string;
  rawContentIngested: boolean;
  validation?: { status: string; errors: string[] };
  counts: {
    documentMetadata: number;
    authorityEdges: number;
    conflictRefs: number;
    retrievalAllowlist: number;
  };
  tables: {
    documentMetadata: DocumentMetadata[];
    authorityEdges: AuthorityEdge[];
    conflictRefs: ConflictRef[];
    retrievalAllowlist: RetrievalAllow[];
  };
};

const reportPath = join(process.cwd(), 'projects', DEFAULTS.PROJECT_SLUG, 'metadata_scaffold_report.json');
const commitMode = process.argv.includes('--commit');
const outPath = join(process.cwd(), 'projects', DEFAULTS.PROJECT_SLUG, commitMode ? 'metadata_scaffold_seed_commit.sql' : 'metadata_scaffold_seed.sql');
const projectSlug = DEFAULTS.PROJECT_SLUG;

function safeText(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[^\x20-\x7E]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function sql(value: string | number | boolean | null): string {
  if (value === null) return 'NULL';
  if (typeof value === 'number') return String(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  return `'${safeText(value).replace(/'/g, "''")}'`;
}

function json(value: unknown): string {
  return `${sql(JSON.stringify(value))}::jsonb`;
}

function validate(report: ScaffoldReport): void {
  const errors: string[] = [];
  if (report.status !== 'METADATA_SCAFFOLD_DRY_RUN_PASS') errors.push(`bad_status=${report.status}`);
  if (report.rawContentIngested) errors.push('report_rawContentIngested=true');
  if (report.validation?.status !== 'PASS') errors.push('scaffold_validation_not_pass');
  if (report.counts.retrievalAllowlist !== 7) errors.push(`retrievalAllowlist=${report.counts.retrievalAllowlist}`);
  if (report.tables.documentMetadata.some((row) => row.rawContentIngested)) errors.push('document_rawContentIngested=true');
  if (report.tables.authorityEdges.some((row) => !row.targetPath)) errors.push('authority_edge_targetPath_null');
  if (errors.length) throw new Error(`Seed generation blocked: ${errors.join('; ')}`);
}

function projectIdSelect(): string {
  return `(SELECT id FROM projects WHERE slug = ${sql(projectSlug)})`;
}

if (!existsSync(reportPath)) throw new Error(`Missing scaffold report: ${reportPath}`);

const report = JSON.parse(readFileSync(reportPath, 'utf8')) as ScaffoldReport;
validate(report);

const lines: string[] = [
  "SET client_encoding = 'UTF8';",
  'BEGIN;',
  `INSERT INTO projects (slug, name, type, lifecycle_stage) VALUES (${sql(projectSlug)}, ${sql(DEFAULTS.PROJECT_SLUG)}, ${sql('metadata_scaffold')}, ${sql('development_trial')}) ON CONFLICT (slug) DO UPDATE SET updated_at = now();`,
  `DELETE FROM retrieval_allowlist WHERE project_id = ${projectIdSelect()};`,
  `DELETE FROM conflict_refs WHERE project_id = ${projectIdSelect()};`,
  `DELETE FROM authority_edges WHERE project_id = ${projectIdSelect()};`,
  `DELETE FROM document_metadata WHERE project_id = ${projectIdSelect()};`,
];

for (const row of report.tables.documentMetadata) {
  lines.push(`INSERT INTO document_metadata (project_id, path, title, category, freshness, trust_level, authority_tier, retrieval_policy, sensitivity, status, source_layer, content_hash, summary_pointer, raw_content_ingested, metadata) SELECT ${projectIdSelect()}, ${sql(row.path)}, ${sql(row.title)}, ${sql(row.category)}, ${sql(row.freshness)}, ${sql(row.trustLevel)}, ${sql(row.authorityTier)}, ${sql(row.retrievalPolicy)}, ${sql(row.sensitivity)}, ${sql(row.status)}, ${sql(row.sourceLayer)}, ${sql(row.contentHash)}, ${sql(row.summaryPointer)}, ${sql(row.rawContentIngested)}, ${json(row.metadata)} ON CONFLICT (project_id, path) DO UPDATE SET title = EXCLUDED.title, category = EXCLUDED.category, freshness = EXCLUDED.freshness, trust_level = EXCLUDED.trust_level, authority_tier = EXCLUDED.authority_tier, retrieval_policy = EXCLUDED.retrieval_policy, sensitivity = EXCLUDED.sensitivity, status = EXCLUDED.status, source_layer = EXCLUDED.source_layer, content_hash = EXCLUDED.content_hash, summary_pointer = EXCLUDED.summary_pointer, raw_content_ingested = EXCLUDED.raw_content_ingested, metadata = EXCLUDED.metadata, updated_at = now();`);
}

for (const row of report.tables.authorityEdges) {
  lines.push(`INSERT INTO authority_edges (project_id, source_path, target_path, authority_tier, relation, reason, evidence) SELECT ${projectIdSelect()}, ${sql(row.sourcePath)}, ${sql(row.targetPath)}, ${sql(row.authorityTier)}, ${sql(row.relation)}, ${sql(row.reason)}, ${json({ loader: 'metadata-seed', rawContentIngested: false })} WHERE NOT EXISTS (SELECT 1 FROM authority_edges WHERE project_id = ${projectIdSelect()} AND source_path = ${sql(row.sourcePath)} AND target_path = ${sql(row.targetPath)} AND relation = ${sql(row.relation)} AND reason = ${sql(row.reason)});`);
}

for (const row of report.tables.conflictRefs) {
  lines.push(`INSERT INTO conflict_refs (project_id, conflict_id, source_path, conflict_type, status, authority, mitigation, evidence) SELECT ${projectIdSelect()}, ${sql(row.conflictId)}, ${sql(row.sourcePath)}, ${sql(row.conflictType)}, ${sql(row.status)}, ${sql(row.authority)}, ${sql(row.mitigation)}, ${json({ loader: 'metadata-seed', rawContentIngested: false })} ON CONFLICT (project_id, conflict_id, source_path) DO UPDATE SET conflict_type = EXCLUDED.conflict_type, status = EXCLUDED.status, authority = EXCLUDED.authority, mitigation = EXCLUDED.mitigation, evidence = EXCLUDED.evidence;`);
}

for (const row of report.tables.retrievalAllowlist) {
  lines.push(`INSERT INTO retrieval_allowlist (project_id, path, policy, reason, topic, constraints) SELECT ${projectIdSelect()}, ${sql(row.path)}, ${sql(row.policy)}, ${sql(row.reason)}, ${sql(row.topic)}, ${json({ bootContext: true, rawContentIngested: false })} ON CONFLICT (project_id, path, policy) DO UPDATE SET reason = EXCLUDED.reason, topic = EXCLUDED.topic, constraints = EXCLUDED.constraints, updated_at = now();`);
}

lines.push(`DO $$ BEGIN IF (SELECT count(*) FROM retrieval_allowlist WHERE project_id = ${projectIdSelect()} AND policy = 'allow_default') <> 7 THEN RAISE EXCEPTION 'boot allowlist must be exactly 7'; END IF; END $$;`);
lines.push(`DO $$ BEGIN IF EXISTS (SELECT 1 FROM document_metadata WHERE project_id = ${projectIdSelect()} AND raw_content_ingested = true) THEN RAISE EXCEPTION 'raw content ingest is blocked'; END IF; END $$;`);
lines.push(`DO $$ BEGIN IF EXISTS (SELECT 1 FROM authority_edges WHERE project_id = ${projectIdSelect()} AND target_path IS NULL) THEN RAISE EXCEPTION 'authority edge target_path cannot be null'; END IF; END $$;`);
lines.push(commitMode ? 'COMMIT;' : 'ROLLBACK;');

writeFileSync(outPath, `${lines.join('\n')}\n`, 'utf8');
console.log(`Metadata seed SQL generated: ${outPath}`);
console.log(JSON.stringify({
  documentMetadata: report.tables.documentMetadata.length,
  authorityEdges: report.tables.authorityEdges.length,
  conflictRefs: report.tables.conflictRefs.length,
  retrievalAllowlist: report.tables.retrievalAllowlist.length,
  transactionMode: commitMode ? 'COMMIT' : 'ROLLBACK',
}, null, 2));
