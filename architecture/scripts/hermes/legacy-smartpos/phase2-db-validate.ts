// SmartPOS-specific historical/eval script. Not generic Hermes runtime.
import 'dotenv/config';
import { writeFileSync } from 'fs';
import { join } from 'path';
import pg from 'pg';

const { Client } = pg;
const projectSlug = process.env.HERMES_PROJECT_SLUG || 'my-monorepo';
const outPath = join(process.cwd(), 'projects', 'my-monorepo', 'phase2_event_store_commit_report.json');

const client = new Client({ connectionString: process.env.HERMES_DATABASE_URL });
await client.connect();

try {
  const eventCount = await client.query<{ actual: number }>(
    `SELECT count(e.id)::int AS actual
     FROM events e
     JOIN projects p ON p.id = e.project_id
     WHERE p.slug = $1 AND e.idempotency_key LIKE $2`,
    [projectSlug, `%:${projectSlug}:%`],
  );
  const state = await client.query<{
    state_version: string;
    last_event_sequence: string;
    projection_status: string;
    state: { blocked?: string[]; rawContentIngested?: boolean };
  }>(
    `SELECT state_version, last_event_sequence, projection_status, state
     FROM canonical_states cs
     JOIN projects p ON p.id = cs.project_id
     WHERE p.slug = $1
     ORDER BY state_version DESC
     LIMIT 1`,
    [projectSlug],
  );

  const latest = state.rows[0];
  const errors: string[] = [];
  if (eventCount.rows[0].actual < 5) errors.push(`event_count=${eventCount.rows[0].actual}`);
  if (!latest) errors.push('canonical_state_missing');
  if (latest?.projection_status !== 'caught_up') errors.push(`projection_status=${latest?.projection_status}`);
  if (latest && Number(latest.last_event_sequence) < 5) errors.push(`last_event_sequence=${latest.last_event_sequence}`);
  const stateJson = latest?.state as {
    activeRisks?: Array<{ id?: string }>;
    pendingApprovals?: Array<{ id?: string }>;
  } | undefined;
  if (!stateJson?.activeRisks?.some((risk) => risk.id === 'R-RAW-RAG-BLOCKED')) errors.push('raw_rag_guard_risk_missing');
  if (!stateJson?.pendingApprovals?.some((approval) => approval.id === 'APR-004')) errors.push('raw_rag_approval_gate_missing');

  const report = {
    status: errors.length ? 'PHASE2_EVENT_STORE_COMMIT_FAIL' : 'PHASE2_EVENT_STORE_COMMIT_PASS',
    generatedAt: new Date().toISOString(),
    projectSlug,
    eventCount: eventCount.rows[0].actual,
    canonicalState: latest,
    rawContentIngested: false,
    errors,
  };

  writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify(report, null, 2));
} finally {
  await client.end();
}
