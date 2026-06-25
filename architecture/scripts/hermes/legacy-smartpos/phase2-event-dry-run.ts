// SmartPOS-specific historical/eval script. Not generic Hermes runtime.
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { createHermesEvent } from '../event-types.js';
import { createEmptyCanonicalState, projectCanonicalState } from '../projector.stub.js';

type MetadataReport = {
  rawContentIngested: boolean;
  counts?: {
    documentMetadata?: number;
    authorityEdges?: number;
    conflictRefs?: number;
    retrievalAllowlist?: number;
  };
};

const projectId = process.env.HERMES_PROJECT_SLUG || 'my-monorepo';
const reportPath = join(process.cwd(), 'projects', 'my-monorepo', 'metadata_scaffold_report.json');
const outPath = join(process.cwd(), 'projects', 'my-monorepo', 'phase2_projector_dry_run_report.json');

if (!existsSync(reportPath)) throw new Error(`Missing metadata scaffold report: ${reportPath}`);

const metadata = JSON.parse(readFileSync(reportPath, 'utf8')) as MetadataReport;
if (metadata.rawContentIngested) throw new Error('Phase 2 dry-run blocked: rawContentIngested=true');

const eventSeed = [
  createHermesEvent({
    eventId: 'evt-phase2-001',
    projectId,
    eventType: 'TASK_CREATED',
    eventClass: 'RAW_EVENT',
    source: 'telegram_assistant',
    subjectFingerprint: 'task:phase1-operational-closure',
    sequence: 1,
    payload: {
      id: 'T-059',
      title: 'Phase 1 operational closure complete',
      status: 'verified',
      riskLevel: 'high',
    },
  }),
  createHermesEvent({
    eventId: 'evt-phase2-002',
    projectId,
    eventType: 'PM_DECISION_RECORDED',
    eventClass: 'DECISION_EVENT',
    source: 'pm_control_layer',
    subjectFingerprint: 'decision:phase2-scaffold-only',
    sequence: 2,
    payload: {
      id: 'DEC-PHASE2-SCAFFOLD',
      status: 'active',
      decision: 'Phase 2 starts as event store and canonical state scaffold only',
    },
  }),
  createHermesEvent({
    eventId: 'evt-phase2-003',
    projectId,
    eventType: 'RISK_REGISTERED',
    eventClass: 'INSIGHT_EVENT',
    source: 'risk_register',
    subjectFingerprint: 'risk:raw-rag-blocked',
    sequence: 3,
    payload: {
      id: 'R-RAW-RAG-BLOCKED',
      title: 'Raw RAG and Postgre raw import remain blocked',
      riskLevel: 'critical',
      status: 'active',
    },
  }),
  createHermesEvent({
    eventId: 'evt-phase2-004',
    projectId,
    eventType: 'APPROVAL_REQUESTED',
    eventClass: 'DECISION_EVENT',
    source: 'approval_gate',
    subjectFingerprint: 'approval:raw-rag-expansion',
    sequence: 4,
    payload: {
      id: 'APR-004',
      status: 'pending',
      reason: 'Raw 1k markdown/RAG expansion remains blocked until PM review',
    },
  }),
  createHermesEvent({
    eventId: 'evt-phase2-005',
    projectId,
    eventType: 'AGENT_RUN_FINISHED',
    eventClass: 'FEEDBACK_EVENT',
    source: 'opencode',
    subjectFingerprint: 'agent-run:phase1-smoke-test',
    sequence: 5,
    payload: {
      status: 'pass',
      tests: ['/validate all', '/validate rag', '/rag stock', '/rag payment', 'typecheck'],
    },
  }),
];

const canonicalState = projectCanonicalState(createEmptyCanonicalState(projectId), eventSeed);
const errors: string[] = [];

if (canonicalState.lastEventSequence !== 5) errors.push('last_event_sequence_mismatch');
if (canonicalState.projectionStatus !== 'caught_up') errors.push(`projection_status=${canonicalState.projectionStatus}`);
if (canonicalState.activeTasks.length !== 1) errors.push(`active_tasks=${canonicalState.activeTasks.length}`);
if (canonicalState.activeDecisions.length !== 1) errors.push(`active_decisions=${canonicalState.activeDecisions.length}`);
if (canonicalState.activeRisks.length !== 1) errors.push(`active_risks=${canonicalState.activeRisks.length}`);
if (canonicalState.pendingApprovals.length !== 1) errors.push(`pending_approvals=${canonicalState.pendingApprovals.length}`);
if (canonicalState.agentRuns.length !== 1) errors.push(`agent_runs=${canonicalState.agentRuns.length}`);
if (metadata.counts?.retrievalAllowlist !== 7) errors.push(`retrieval_allowlist=${metadata.counts?.retrievalAllowlist ?? 'unknown'}`);

const report = {
  status: errors.length ? 'PHASE2_PROJECTOR_DRY_RUN_FAIL' : 'PHASE2_PROJECTOR_DRY_RUN_PASS',
  generatedAt: new Date().toISOString(),
  rawContentIngested: false,
  metadataCounts: metadata.counts,
  eventCount: eventSeed.length,
  eventTypes: eventSeed.map((event) => event.eventType),
  canonicalState,
  blocked: ['raw_rag', 'postgres_raw_md_import', 'autonomous_action_brain'],
  errors,
};

writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
console.log(JSON.stringify({ status: report.status, eventCount: report.eventCount, projectionStatus: canonicalState.projectionStatus, lastEventSequence: canonicalState.lastEventSequence, errors }, null, 2));
