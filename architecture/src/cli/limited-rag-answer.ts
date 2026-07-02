import 'dotenv/config';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import pg from 'pg';
import { TOPIC_CONFLICTS, TOPIC_ALIASES, TOPIC_NEXT_ACTIONS } from '../lib/core/constants.js';
import { DEFAULTS } from '../lib/core/runtime-config.js';

const { Client } = pg;

type RetrievalSimulation = {
  topic: string;
  selectedPaths: string[];
  conflictIds: string[];
  blocked: string[];
};

type ScaffoldReport = {
  retrievalSimulations?: RetrievalSimulation[];
};

type RetrievalResult = {
  source: string;
  topic: string;
  sourceDocs: string[];
  conflictIds: string[];
  blocked: string[];
};

const rawTopic = (process.argv[2] || 'stock').toLowerCase();
const topic = TOPIC_ALIASES[rawTopic] || rawTopic;
const databaseUrl = process.env.HERMES_DATABASE_URL || '';
const projectSlug = process.env.HERMES_PROJECT_SLUG || DEFAULTS.PROJECT_SLUG;
const reportPath = join(process.cwd(), 'projects', DEFAULTS.PROJECT_SLUG, 'metadata_scaffold_report.json');

if (!Object.keys(TOPIC_CONFLICTS).includes(topic)) throw new Error(`Unknown topic: ${rawTopic}`);

async function retrieveFromDb(): Promise<RetrievalResult | null> {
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
      [projectSlug, TOPIC_CONFLICTS[topic]],
    );
    return {
      source: 'postgres',
      topic,
      sourceDocs: sources.rows.map((row) => row.path),
      conflictIds: conflicts.rows.map((row) => row.conflict_id),
      blocked: ['raw_content', 'archived_default', 'unverified_default', 'autonomous_action'],
    };
  } catch {
    return null;
  } finally {
    await client.end().catch(() => undefined);
  }
}

function retrieveFromReport(): RetrievalResult {
  if (!existsSync(reportPath)) throw new Error(`Missing report: ${reportPath}`);
  const report = JSON.parse(readFileSync(reportPath, 'utf8')) as ScaffoldReport;
  const simulation = report.retrievalSimulations?.find((item) => item.topic === topic);
  if (!simulation) throw new Error(`Missing simulation for topic: ${topic}`);
  return {
    source: 'metadata_scaffold_report',
    topic,
    sourceDocs: simulation.selectedPaths,
    conflictIds: simulation.conflictIds,
    blocked: simulation.blocked,
  };
}

function compose(result: RetrievalResult): string {
  const hasConflict = result.conflictIds.length > 0;
  const verdict = hasConflict ? 'needs_review' : 'allowed_read_only';
  return [
    `Limited RAG answer: ${result.topic}`,
    '',
    `Verdict: ${verdict}`,
    `Source: ${result.source}`,
    'Raw content: blocked',
    '',
    'Source docs:',
    ...result.sourceDocs.map((source) => `- ${source}`),
    '',
    'Conflict IDs:',
    ...(hasConflict ? result.conflictIds.map((conflict) => `- ${conflict}`) : ['- none']),
    '',
    'Blocked:',
    ...result.blocked.map((item) => `- ${item}`),
    '',
    `Next safe action: ${TOPIC_NEXT_ACTIONS[result.topic]}`,
  ].join('\n');
}

const retrieval = await retrieveFromDb() || retrieveFromReport();
console.log(compose(retrieval));
