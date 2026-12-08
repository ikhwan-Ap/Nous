import {
  type LifecycleWorkerDeps,
} from '../lifecycle-worker.js';
export type WorkerCall = { lane: string; input: Record<string, unknown> };

export function deps(
  calls: WorkerCall[],
  failures: Partial<Record<'projection' | 'invalidation' | 'workspace_projection' | 'milestone' | 'retention' | 'payload_janitor' | 'graphify_schedule' | 'graphify_publication' | 'main_resume' | 'orientation_projection' | 'evidence_publication' | 'evidence_recovery' | 'knowledge' | 'knowledge_publication' | 'knowledge_reconciliation', string>> = {},
  quarantined?: number,
  halted = false,
): LifecycleWorkerDeps {
  return {
    projectLifecycle: async (input) => {
      calls.push({ lane: 'projection', input: input ?? {} });
      return failures.projection
        ? { ok: false, error: failures.projection }
        : { ok: true, eventsProcessed: 2, projectsUpdated: 1, halted: false };
    },
    projectInvalidations: async (input) => {
      calls.push({ lane: 'invalidation', input });
      return failures.invalidation
        ? { ok: false, error: failures.invalidation }
        : {
            ok: true,
            eventsProcessed: quarantined ?? 0 ? quarantined! : 1,
            decisionsApplied: quarantined ? 0 : 1,
            deduped: 0,
            quarantined: quarantined ?? 0,
            halted,
            invalidationPending: false,
            invalidated: 0,
            lastEventId: '12',
          };
    },
    repairWorkspace: async (input) => {
      calls.push({ lane: 'workspace_projection', input });
      return failures.workspace_projection
        ? { ok: false, error: failures.workspace_projection }
        : { ok: true, inspected: 1, repaired: 1, failed: 0 };
    },
    projectMilestones: async (input) => {
      calls.push({ lane: 'milestone', input });
      return failures.milestone
        ? { ok: false, error: failures.milestone }
        : {
            ok: true,
            eventsProcessed: 1,
            milestonesWritten: 1,
            deduped: 0,
            quarantined: 0,
            halted: false,
            lastEventId: '1',
          };
    },
    projectRetention: async (input) => {
      calls.push({ lane: 'retention', input });
      return failures.retention
        ? { ok: false, error: failures.retention }
        : {
            ok: true,
            scanned: 2,
            forgotten: 1,
            marked: 0,
            unmarked: 0,
            expiredRegistry: 1,
            payloadsPendingDeletion: 1,
            skippedReferenced: 0,
            skippedUnverified: 0,
            errors: [],
          };
    },
    projectPayloadJanitor: async (input) => {
      calls.push({ lane: 'payload_janitor', input });
      return failures.payload_janitor
        ? { ok: false, error: failures.payload_janitor }
        : {
            ok: true,
            scanned: 1,
            payloadsDeleted: 1,
            payloadsAlreadyAbsent: 0,
            payloadsSkippedReferenced: 0,
            payloadsSkippedUnverified: 0,
            payloadsSkippedNotContained: 0,
            errors: [],
          };
    },
    projectCompiledContextJanitor: async (input) => {
      calls.push({ lane: 'compiled_context_janitor', input });
      return { ok: true, deleted: 0, legacyDeleted: 0, scanned: 0, retainedEntries: 0, truncated: false };
    },
    projectGraphifySchedule: async (input) => {
      calls.push({ lane: 'graphify_schedule', input });
      return failures.graphify_schedule
        ? { ok: false, error: failures.graphify_schedule }
        : {
            ok: true,
            status: 'prepared',
            workUnits: 1,
            eventsProcessed: 1,
            attempts: 1,
            takeover: false,
            prepared: true,
            skippedMalformed: 0,
            lastEventId: '1',
          };
    },
    projectGraphifyPublication: async (input) => {
      calls.push({ lane: 'graphify_publication', input });
      return failures.graphify_publication
        ? { ok: false, error: failures.graphify_publication }
        : {
            ok: true,
            status: 'published',
            workUnits: 1,
            cursorLastEventId: '1',
            digest: 'a'.repeat(64),
          };
    },
    projectOrientation: async (input) => {
      calls.push({ lane: 'orientation_projection', input });
      return failures.orientation_projection
        ? { ok: false, error: failures.orientation_projection, workUnits: 0 }
        : {
            ok: true,
            status: 'published',
            workUnits: 1,
            inputDigest: 'sha256:' + 'a'.repeat(64),
            markdownDigest: 'sha256:' + 'b'.repeat(64),
          };
    },
    projectMainResume: async (input) => {
      calls.push({ lane: 'main_resume', input });
      return failures.main_resume
        ? { ok: false, error: failures.main_resume, workUnits: 0 }
        : { ok: true, status: 'published', workUnits: 1 };
    },
    projectEvidencePublication: async (input, opts) => {
      calls.push({ lane: 'evidence_publication', input: { ...input, ...opts } });
      return failures.evidence_publication
        ? { ok: false, error: failures.evidence_publication }
        : {
            ok: true,
            contract: 'evidence_publication_worker/v1',
            lane: 'evidence_publication',
            finalized: 1,
            quarantined: 0,
            deferred: 0,
            remaining: 0,
            stageReclaimed: 0,
          };
    },
    projectEvidenceRecovery: async (input, opts) => {
      calls.push({ lane: 'evidence_recovery', input: { ...input, ...opts } });
      return failures.evidence_recovery
        ? { ok: false, error: failures.evidence_recovery }
        : {
            ok: true,
            contract: 'evidence_publication_worker/v1',
            lane: 'evidence_recovery',
            finalized: 1,
            quarantined: 0,
            deferred: 0,
            remaining: 0,
            stageReclaimed: 0,
          };
    },
    projectKnowledge: async (input) => {
      calls.push({ lane: 'knowledge', input });
      return failures.knowledge
        ? { ok: false, error: failures.knowledge as never }
        : { ok: true, status: 'ok', workUnits: 1, quarantined: 0 };
    },
    projectKnowledgePublication: async (input) => {
      calls.push({ lane: 'knowledge_publication', input });
      return failures.knowledge_publication
        ? { ok: false, error: failures.knowledge_publication as never }
        : { ok: true, status: 'ok', workUnits: 1, held: 0, failed: 0, truncated: false };
    },
    projectKnowledgeReconciliation: async (input) => {
      calls.push({ lane: 'knowledge_reconciliation', input });
      return failures.knowledge_reconciliation
        ? { ok: false, error: failures.knowledge_reconciliation as never }
        : { ok: true, status: 'ok', workUnits: 1, degraded: 0, truncated: false };
    },
    // K4 default for the shared stub: no overview. It matches the resolver's own
    // default-off behavior, so every existing lane assertion keeps describing
    // exactly what an unconfigured deployment does.
    resolveKnowledgeOverview: async () => null,
  };
}

/** Evidence deps whose pass quarantined or left a backlog. */
export function evidenceDeps(
  calls: WorkerCall[],
  batch: { finalized: number; quarantined: number; deferred: number; remaining: number },
): LifecycleWorkerDeps {
  return {
    ...deps(calls),
    projectEvidenceRecovery: async (input, opts) => {
      calls.push({ lane: 'evidence_recovery', input: { ...input, ...opts } });
      return {
        ok: true,
        contract: 'evidence_publication_worker/v1',
        lane: 'evidence_recovery',
        stageReclaimed: 0,
        ...batch,
      };
    },
  };
}

/** Milestone deps whose batch reports quarantined events. */
export function milestoneQuarantineDeps(
  calls: WorkerCall[],
  batch: { eventsProcessed: number; milestonesWritten: number; quarantined: number },
): LifecycleWorkerDeps {
  return {
    ...deps(calls),
    projectMilestones: async (input) => {
      calls.push({ lane: 'milestone', input });
      return { ok: true, deduped: 0, halted: false, lastEventId: '9', ...batch };
    },
  };
}