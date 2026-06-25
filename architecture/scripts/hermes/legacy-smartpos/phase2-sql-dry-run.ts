// SmartPOS-specific historical/eval script. Not generic Hermes runtime.
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';

const projectSlug = process.env.HERMES_PROJECT_SLUG || 'my-monorepo';
const reportPath = join(process.cwd(), 'projects', 'my-monorepo', 'phase2_projector_dry_run_report.json');
const migrationPath = join(process.cwd(), 'projects', 'my-monorepo', 'phase2_event_store_migration.sql');
const seedPath = join(process.cwd(), 'projects', 'my-monorepo', 'phase2_event_store_seed.sql');
const setupRollbackPath = join(process.cwd(), 'projects', 'my-monorepo', 'phase2_event_store_setup_rollback.sql');
const setupCommitPath = join(process.cwd(), 'projects', 'my-monorepo', 'phase2_event_store_setup_commit.sql');
const validatePath = join(process.cwd(), 'projects', 'my-monorepo', 'phase2_event_store_validate.sql');
const sqlReportPath = join(process.cwd(), 'projects', 'my-monorepo', 'phase2_sql_dry_run_report.json');

type CanonicalRow = Record<string, unknown> & { fingerprint?: string };

type Phase2Report = {
  status: string;
  rawContentIngested: boolean;
  eventCount: number;
  canonicalState: {
    stateVersion: number;
    lastEventSequence: number;
    projectionStatus: string;
    projectionLagMs: number;
    activeTasks: CanonicalRow[];
    activeDecisions: CanonicalRow[];
    activeRisks: CanonicalRow[];
    pendingApprovals: CanonicalRow[];
    agentRuns: CanonicalRow[];
  };
  blocked: string[];
  errors: string[];
};

type EventRow = {
  eventType: string;
  eventClass: string;
  source: string;
  subjectFingerprint: string;
  sequence: number;
  payload: Record<string, unknown>;
};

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

function projectIdSelect(): string {
  return `(SELECT id FROM projects WHERE slug = ${sql(projectSlug)})`;
}

function first(rows: CanonicalRow[], label: string): CanonicalRow {
  const row = rows[0];
  if (!row) throw new Error(`Missing canonical row: ${label}`);
  if (!row.fingerprint) throw new Error(`Missing fingerprint: ${label}`);
  return row;
}

function eventRows(report: Phase2Report): EventRow[] {
  const task = first(report.canonicalState.activeTasks, 'activeTasks');
  const decision = first(report.canonicalState.activeDecisions, 'activeDecisions');
  const risk = first(report.canonicalState.activeRisks, 'activeRisks');
  const approval = first(report.canonicalState.pendingApprovals, 'pendingApprovals');
  const agentRun = first(report.canonicalState.agentRuns, 'agentRuns');
  return [
    { eventType: 'TASK_CREATED', eventClass: 'RAW_EVENT', source: 'telegram_assistant', subjectFingerprint: task.fingerprint!, sequence: 1, payload: task },
    { eventType: 'PM_DECISION_RECORDED', eventClass: 'DECISION_EVENT', source: 'pm_control_layer', subjectFingerprint: decision.fingerprint!, sequence: 2, payload: decision },
    { eventType: 'RISK_REGISTERED', eventClass: 'INSIGHT_EVENT', source: 'risk_register', subjectFingerprint: risk.fingerprint!, sequence: 3, payload: risk },
    { eventType: 'APPROVAL_REQUESTED', eventClass: 'DECISION_EVENT', source: 'approval_gate', subjectFingerprint: approval.fingerprint!, sequence: 4, payload: approval },
    { eventType: 'AGENT_RUN_FINISHED', eventClass: 'FEEDBACK_EVENT', source: 'opencode', subjectFingerprint: agentRun.fingerprint!, sequence: 5, payload: agentRun },
  ];
}

function validate(report: Phase2Report): void {
  const errors: string[] = [];
  if (report.status !== 'PHASE2_PROJECTOR_DRY_RUN_PASS') errors.push(`bad_status=${report.status}`);
  if (report.rawContentIngested) errors.push('rawContentIngested=true');
  if (report.eventCount !== 5) errors.push(`eventCount=${report.eventCount}`);
  if (report.canonicalState.projectionStatus !== 'caught_up') errors.push(`projectionStatus=${report.canonicalState.projectionStatus}`);
  if (report.canonicalState.lastEventSequence !== 5) errors.push(`lastEventSequence=${report.canonicalState.lastEventSequence}`);
  if (!report.blocked.includes('raw_rag')) errors.push('raw_rag_not_blocked');
  if (!report.blocked.includes('postgres_raw_md_import')) errors.push('postgres_raw_md_import_not_blocked');
  if (report.errors.length) errors.push(`report_errors=${report.errors.join(',')}`);
  if (errors.length) throw new Error(`Phase 2 SQL generation blocked: ${errors.join('; ')}`);
}

if (!existsSync(reportPath)) throw new Error(`Missing Phase 2 report: ${reportPath}`);

const report = JSON.parse(readFileSync(reportPath, 'utf8')) as Phase2Report;
validate(report);
const events = eventRows(report);

const migration = [
  'CREATE EXTENSION IF NOT EXISTS "uuid-ossp";',
  '',
  'CREATE TABLE IF NOT EXISTS projects (',
  '  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),',
  '  slug TEXT UNIQUE NOT NULL,',
  '  name TEXT NOT NULL,',
  '  type TEXT,',
  '  lifecycle_stage TEXT,',
  '  created_at TIMESTAMP DEFAULT now(),',
  '  updated_at TIMESTAMP DEFAULT now()',
  ');',
  '',
  'CREATE TABLE IF NOT EXISTS events (',
  '  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),',
  '  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,',
  '  event_type TEXT NOT NULL,',
  '  event_class TEXT NOT NULL,',
  '  source TEXT NOT NULL,',
  '  subject_fingerprint TEXT,',
  '  sequence BIGSERIAL,',
  '  causation_id UUID,',
  '  correlation_id TEXT,',
  '  generation INT DEFAULT 0,',
  '  idempotency_key TEXT UNIQUE,',
  '  confidence NUMERIC(5,4),',
  '  trust_level TEXT,',
  "  payload JSONB NOT NULL DEFAULT '{}'::jsonb,",
  '  created_at TIMESTAMP DEFAULT now()',
  ');',
  '',
  'CREATE INDEX IF NOT EXISTS idx_events_project_sequence ON events(project_id, sequence);',
  'CREATE INDEX IF NOT EXISTS idx_events_type ON events(event_type);',
  'CREATE INDEX IF NOT EXISTS idx_events_fingerprint ON events(subject_fingerprint);',
  'CREATE INDEX IF NOT EXISTS idx_events_correlation ON events(correlation_id);',
  '',
  'CREATE TABLE IF NOT EXISTS canonical_states (',
  '  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),',
  '  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,',
  '  state_version BIGINT NOT NULL,',
  '  last_event_sequence BIGINT NOT NULL,',
  "  projection_status TEXT NOT NULL DEFAULT 'caught_up',",
  '  projection_lag_ms INT DEFAULT 0,',
  "  state JSONB NOT NULL DEFAULT '{}'::jsonb,",
  '  updated_at TIMESTAMP DEFAULT now(),',
  '  UNIQUE(project_id, state_version)',
  ');',
  '',
  'CREATE INDEX IF NOT EXISTS idx_canonical_states_project_latest ON canonical_states(project_id, state_version DESC);',
  'CREATE INDEX IF NOT EXISTS idx_canonical_states_projection_status ON canonical_states(projection_status);',
].join('\n');

const seedLines = [
  "SET client_encoding = 'UTF8';",
  'BEGIN;',
  `INSERT INTO projects (slug, name, type, lifecycle_stage) VALUES (${sql(projectSlug)}, ${sql(projectSlug)}, ${sql('phase2_event_store')}, ${sql('development_trial')}) ON CONFLICT (slug) DO UPDATE SET updated_at = now();`,
];

for (const event of events) {
  const idempotencyKey = [event.source, projectSlug, event.eventType, event.subjectFingerprint, String(event.sequence)].join(':');
  seedLines.push(`INSERT INTO events (project_id, event_type, event_class, source, subject_fingerprint, sequence, causation_id, correlation_id, generation, idempotency_key, confidence, trust_level, payload) SELECT ${projectIdSelect()}, ${sql(event.eventType)}, ${sql(event.eventClass)}, ${sql(event.source)}, ${sql(event.subjectFingerprint)}, ${sql(event.sequence)}, NULL, ${sql(`phase2-dry-run-${event.sequence}`)}, 0, ${sql(idempotencyKey)}, 1.0000, ${sql('high')}, ${json(event.payload)} ON CONFLICT (idempotency_key) DO UPDATE SET payload = EXCLUDED.payload;`);
}

seedLines.push(`INSERT INTO canonical_states (project_id, state_version, last_event_sequence, projection_status, projection_lag_ms, state) SELECT ${projectIdSelect()}, ${sql(report.canonicalState.stateVersion)}, ${sql(report.canonicalState.lastEventSequence)}, ${sql(report.canonicalState.projectionStatus)}, ${sql(report.canonicalState.projectionLagMs)}, ${json(report.canonicalState)} ON CONFLICT (project_id, state_version) DO UPDATE SET last_event_sequence = EXCLUDED.last_event_sequence, projection_status = EXCLUDED.projection_status, projection_lag_ms = EXCLUDED.projection_lag_ms, state = EXCLUDED.state, updated_at = now();`);
seedLines.push(`DO $$ BEGIN IF (SELECT count(*) FROM events WHERE project_id = ${projectIdSelect()} AND (idempotency_key LIKE 'telegram_assistant:${projectSlug}:%' OR idempotency_key LIKE 'pm_control_layer:${projectSlug}:%' OR idempotency_key LIKE 'risk_register:${projectSlug}:%' OR idempotency_key LIKE 'approval_gate:${projectSlug}:%' OR idempotency_key LIKE 'opencode:${projectSlug}:%')) < 5 THEN RAISE EXCEPTION 'phase2 event seed count below 5'; END IF; END $$;`);
seedLines.push(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM canonical_states WHERE project_id = ${projectIdSelect()} AND state_version = ${sql(report.canonicalState.stateVersion)} AND projection_status = 'caught_up') THEN RAISE EXCEPTION 'canonical state caught_up row missing'; END IF; END $$;`);
seedLines.push('ROLLBACK;');

const validateSql = [
  `SELECT 'phase2_event_count' AS check_name, count(*) AS actual, 5 AS expected FROM events e JOIN projects p ON p.id = e.project_id WHERE p.slug = ${sql(projectSlug)} AND e.idempotency_key LIKE '%:${projectSlug}:%';`,
  `SELECT 'phase2_canonical_state' AS check_name, state_version, last_event_sequence, projection_status FROM canonical_states cs JOIN projects p ON p.id = cs.project_id WHERE p.slug = ${sql(projectSlug)} ORDER BY state_version DESC LIMIT 1;`,
  `SELECT 'phase2_raw_rag_blocked' AS check_name, state->'blocked' AS blocked FROM canonical_states cs JOIN projects p ON p.id = cs.project_id WHERE p.slug = ${sql(projectSlug)} ORDER BY state_version DESC LIMIT 1;`,
].join('\n');

const seedWithoutTransaction = seedLines.filter((line) => line !== 'BEGIN;' && line !== 'ROLLBACK;');
const setupRollback = [
  "SET client_encoding = 'UTF8';",
  'BEGIN;',
  migration,
  ...seedWithoutTransaction.filter((line) => line !== "SET client_encoding = 'UTF8';"),
  'ROLLBACK;',
].join('\n');
const setupCommit = [
  "SET client_encoding = 'UTF8';",
  'BEGIN;',
  migration,
  ...seedWithoutTransaction.filter((line) => line !== "SET client_encoding = 'UTF8';"),
  'COMMIT;',
].join('\n');

writeFileSync(migrationPath, `${migration}\n`, 'utf8');
writeFileSync(seedPath, `${seedLines.join('\n')}\n`, 'utf8');
writeFileSync(setupRollbackPath, `${setupRollback}\n`, 'utf8');
writeFileSync(setupCommitPath, `${setupCommit}\n`, 'utf8');
writeFileSync(validatePath, `${validateSql}\n`, 'utf8');
writeFileSync(sqlReportPath, `${JSON.stringify({
  status: 'PHASE2_SQL_DRY_RUN_GENERATED',
  generatedAt: new Date().toISOString(),
  rawContentIngested: false,
  migrationPath,
  seedPath,
  setupRollbackPath,
  setupCommitPath,
  validatePath,
  eventCount: events.length,
  transactionMode: 'ROLLBACK',
  blocked: report.blocked,
}, null, 2)}\n`, 'utf8');
console.log(JSON.stringify({ status: 'PHASE2_SQL_DRY_RUN_GENERATED', migrationPath, seedPath, setupRollbackPath, setupCommitPath, validatePath, sqlReportPath, eventCount: events.length, transactionMode: 'ROLLBACK' }, null, 2));
