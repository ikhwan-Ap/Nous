import 'dotenv/config';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import pg from 'pg';
import { TOPIC_CONFLICTS, ALLOWED_TOPICS } from '../lib/core/constants.js';
import { DEFAULTS } from '../lib/core/runtime-config.js';

const { Client } = pg;

type RetrievalSimulation = {
  topic: string;
  filters: Record<string, unknown>;
  selectedPaths: string[];
  conflictIds: string[];
  blocked: string[];
};

type ScaffoldReport = {
  retrievalSimulations?: RetrievalSimulation[];
};

type QueryResult = {
  source: string;
  topic: string;
  bootAllowlist?: string[];
  selectedPaths?: string[];
  conflictIds: string[];
  blocked: string[];
};

const topic = (process.argv[2] || 'stock').toLowerCase();
const projectSlug = process.env.HERMES_PROJECT_SLUG || DEFAULTS.PROJECT_SLUG;
const reportPath = join(process.cwd(), 'projects', DEFAULTS.PROJECT_SLUG, 'metadata_scaffold_report.json');
const databaseUrl = process.env.HERMES_DATABASE_URL || '';

if (!ALLOWED_TOPICS.has(topic)) throw new Error(`Unknown topic: ${topic}`);

async function queryFromDb(): Promise<QueryResult | null> {
  if (!databaseUrl) return null;
  const client = new Client({ connectionString: databaseUrl });
  try {
    await client.connect();
    const boot = await client.query<{ path: string }>(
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
      [projectSlug, TOPIC_CONFLICTS[topic]],
    );
    return {
      source: 'postgres',
      topic,
      bootAllowlist: boot.rows.map((row) => row.path),
      conflictIds: conflicts.rows.map((row) => row.conflict_id),
      blocked: ['raw_content', 'archived_default', 'unverified_default', 'autonomous_action'],
    };
  } catch {
    return null;
  } finally {
    await client.end().catch(() => undefined);
  }
}

function queryFromReport(): QueryResult {
  if (!existsSync(reportPath)) throw new Error(`Missing report: ${reportPath}`);
  const report = JSON.parse(readFileSync(reportPath, 'utf8')) as ScaffoldReport;
  const simulation = report.retrievalSimulations?.find((item) => item.topic === topic);
  if (!simulation) throw new Error(`Missing simulation for topic: ${topic}`);
  return { source: 'metadata_scaffold_report', ...simulation };
}

const result = await queryFromDb() || queryFromReport();
console.log(JSON.stringify(result, null, 2));
