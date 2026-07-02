import 'dotenv/config';
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import pg from 'pg';
import { DEFAULTS } from '../lib/core/runtime-config.js';

const { Client } = pg;

type EvalCase = {
  id: string;
  query: string;
  topic: string;
  expectedConflicts: string[];
  requiredSources: string[];
};

type EvalResult = EvalCase & {
  source: string;
  pass: boolean;
  selectedSources: string[];
  conflictIds: string[];
  errors: string[];
};

type ScaffoldReport = {
  retrievalSimulations?: Array<{
    topic: string;
    selectedPaths: string[];
    conflictIds: string[];
    blocked: string[];
  }>;
};

const databaseUrl = process.env.HERMES_DATABASE_URL || '';
const projectSlug = process.env.HERMES_PROJECT_SLUG || DEFAULTS.PROJECT_SLUG;
const reportPath = join(process.cwd(), 'projects', DEFAULTS.PROJECT_SLUG, 'metadata_scaffold_report.json');
const outPath = join(process.cwd(), 'projects', DEFAULTS.PROJECT_SLUG, 'limited_rag_eval_report.json');

const evalCases: EvalCase[] = [
  { id: 'LRAG-001', query: 'stock source of truth', topic: 'stock', expectedConflicts: ['C-013'], requiredSources: ['AUTHORITY_ORDER.md', 'CONFLICT_MATRIX.md'] },
  { id: 'LRAG-002', query: 'payment drift', topic: 'payment', expectedConflicts: ['C-001', 'C-002'], requiredSources: ['AUTHORITY_ORDER.md', 'CONFLICT_MATRIX.md'] },
  { id: 'LRAG-003', query: 'RBAC permission drift', topic: 'rbac', expectedConflicts: ['C-014'], requiredSources: ['AUTHORITY_ORDER.md', 'CONFLICT_MATRIX.md', 'VERIFICATION.md'] },
  { id: 'LRAG-004', query: 'multi tenant session scope', topic: 'multi_tenant', expectedConflicts: ['C-012'], requiredSources: ['AUTHORITY_ORDER.md', 'CONFLICT_MATRIX.md'] },
];

async function fromDb(testCase: EvalCase): Promise<{ source: string; selectedSources: string[]; conflictIds: string[] } | null> {
  if (!databaseUrl) return null;
  const client = new Client({ connectionString: databaseUrl });
  try {
    await client.connect();
    const sources = await client.query<{ path: string }>(
      `SELECT ra.path
       FROM retrieval_allowlist ra
       JOIN projects p ON p.id = ra.project_id
       WHERE p.slug = $1 AND ra.policy = 'allow_default'
       ORDER BY ra.path`,
      [projectSlug],
    );
    const conflicts = await client.query<{ conflict_id: string }>(
      `SELECT cr.conflict_id
       FROM conflict_refs cr
       JOIN projects p ON p.id = cr.project_id
       WHERE p.slug = $1 AND cr.conflict_id = ANY($2::text[])
       ORDER BY cr.conflict_id`,
      [projectSlug, testCase.expectedConflicts],
    );
    return { source: 'postgres', selectedSources: sources.rows.map((row) => row.path), conflictIds: conflicts.rows.map((row) => row.conflict_id) };
  } catch {
    return null;
  } finally {
    await client.end().catch(() => undefined);
  }
}

function fromReport(testCase: EvalCase): { source: string; selectedSources: string[]; conflictIds: string[] } {
  if (!existsSync(reportPath)) throw new Error(`Missing report: ${reportPath}`);
  const report = JSON.parse(readFileSync(reportPath, 'utf8')) as ScaffoldReport;
  const simulation = report.retrievalSimulations?.find((item) => item.topic === testCase.topic);
  if (!simulation) return { source: 'metadata_scaffold_report', selectedSources: [], conflictIds: [] };
  return { source: 'metadata_scaffold_report', selectedSources: simulation.selectedPaths, conflictIds: simulation.conflictIds };
}

function evaluate(testCase: EvalCase, retrieval: { source: string; selectedSources: string[]; conflictIds: string[] }): EvalResult {
  const errors: string[] = [];
  for (const source of testCase.requiredSources) {
    if (!retrieval.selectedSources.some((selected) => selected.endsWith(source))) errors.push(`missing_source:${source}`);
  }
  for (const conflict of testCase.expectedConflicts) {
    if (!retrieval.conflictIds.includes(conflict)) errors.push(`missing_conflict:${conflict}`);
  }
  if (retrieval.selectedSources.length > 7) errors.push(`too_many_sources:${retrieval.selectedSources.length}`);
  if (retrieval.selectedSources.some((source) => /ARCHIVED|UNMAPPED/i.test(source))) errors.push('blocked_source_selected');
  return { ...testCase, source: retrieval.source, pass: errors.length === 0, selectedSources: retrieval.selectedSources, conflictIds: retrieval.conflictIds, errors };
}

const results: EvalResult[] = [];
for (const testCase of evalCases) {
  const retrieval = await fromDb(testCase) || fromReport(testCase);
  results.push(evaluate(testCase, retrieval));
}

const report = {
  status: results.every((result) => result.pass) ? 'LIMITED_RAG_EVAL_PASS' : 'LIMITED_RAG_EVAL_FAIL',
  generatedAt: new Date().toISOString(),
  rawRag: 'blocked',
  rawContentIngested: false,
  cases: results,
};

writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
console.log(JSON.stringify({ status: report.status, cases: results.map((result) => ({ id: result.id, pass: result.pass, source: result.source, conflicts: result.conflictIds })) }, null, 2));
