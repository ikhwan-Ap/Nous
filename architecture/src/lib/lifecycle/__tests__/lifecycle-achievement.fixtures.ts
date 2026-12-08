import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type {
  AchievementDeps,
  AchievementInput,
  AtomicAchievementDeps,
} from '../achievement.js';
import type {
  DependencyFingerprint,
  EvidencePointer,
  LifecyclePlan,
} from '../contracts.js';

const achievementRoots: string[] = [];

export function getAchievementRoots(): string[] {
  return achievementRoots;
}

export function workspaceRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'nous-achievement-'));
  achievementRoots.push(root);
  return root;
}

export function sha256(contents: string): string {
  return createHash('sha256').update(contents).digest('hex');
}

export function writeCanonicalArtifact(
  root: string,
  slug: string,
  kind: 'runtime' | 'nous-workspace',
  relPath: string,
  contents: string,
): { pointer: string; digest: string; sizeBytes: number; abs: string } {
  const abs = join(root, 'projects', slug, kind, ...relPath.split('/'));
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, contents);
  return {
    pointer: `nous://project/${slug}/${kind}/${encodeURIComponent(relPath)}`,
    digest: sha256(contents),
    sizeBytes: Buffer.byteLength(contents),
    abs,
  };
}

export const now = '2026-08-14T12:00:00.000Z';
export const pointer: EvidencePointer = {
  uri: 'artifact://task-2-report',
  trust: 'evidence',
  freshness: 'current',
  durable: true,
  maySupportCurrentState: true,
};

export function plan(): LifecyclePlan {
  return {
    schemaVersion: '1',
    planId: 'nous-lifecycle',
    planVersion: 'v1',
    state: 'verified',
    requirements: [{ requirementId: 'req-1', title: 'Achievement' }],
    acceptanceCriteria: [{
      acceptanceId: 'acc-1',
      requirementId: 'req-1',
      required: true,
      closureClass: 'deterministic',
      status: 'verified',
      approvalStatus: 'not_required',
      blockers: [],
      evidence: [pointer],
    }],
  };
}

export function fingerprint(
  kind: DependencyFingerprint['kind'],
  ref: string,
  digest = 'a'.repeat(64),
): DependencyFingerprint {
  return { kind, ref, digest, observedAt: now };
}

export function input(): AchievementInput {
  const dependencies = [
    fingerprint('plan_version', 'nous-lifecycle@v1'),
    fingerprint('evidence', pointer.uri),
  ];
  return {
    projectId: 'nous',
    projectSlug: 'nous',
    sessionId: 'session-1',
    generation: 2,
    currentPlanVersion: 'v1',
    plan: plan(),
    expectedDependencies: dependencies,
    currentDependencies: structuredClone(dependencies),
    planPath: 'projects/nous/nous-workspace/plans/NOUS_LIFECYCLE_MVP.md',
  };
}

export function deps(
  calls: string[],
  overrides: Partial<AchievementDeps> = {},
): AchievementDeps {
  return {
    inspectPointer: async (value) => ({
      ok: true,
      pointer: value,
      checkpointRef: { artifactId: 'task-2-report' },
      mustRevalidate: true,
    }),
    checkpoint: async (request) => {
      calls.push(`checkpoint:${request.idempotencyKey}`);
      return {
        ok: true,
        checkpointId: 'mem-1',
        deduped: false,
        mustRevalidate: true,
      };
    },
    movePlan: async () => {
      calls.push('move');
      return { ok: true, status: 'moved' };
    },
    rollbackPlanMove: async () => {
      calls.push('rollback-move');
      return { ok: true };
    },
    appendEvent: async (event) => {
      calls.push(`event:${event.idempotencyKey}`);
      return { ok: true, eventId: 'event-1', deduped: false };
    },
    now: () => new Date(now),
    ...overrides,
  };
}

export type AchievementSqlCall = { sql: string; params: unknown[] };

export function projectedState(overrides: Partial<{ generation: number; state: LifecyclePlan['state'] }> = {}) {
  const projectedPlan = plan();
  projectedPlan.state = overrides.state ?? 'verified';
  return {
    schemaVersion: '1',
    projectId: 'nous',
    lastEventId: '10',
    plans: {
      'nous-lifecycle@v1': {
        plan: projectedPlan,
        lastEventId: '10',
        lastGeneration: overrides.generation ?? 2,
      },
    },
    tasks: {},
    hostSessions: {},
  };
}

export function atomicClient(
  calls: AchievementSqlCall[],
  projection = projectedState(),
): { query(sql: string, params?: unknown[]): Promise<{ rows: any[]; rowCount?: number }> } {
  const created = new Date(now);
  return {
    async query(sql, params = []) {
      calls.push({ sql, params });
      if (sql.includes('FROM lifecycle_projection_state')) {
        return { rows: [{ state: projection, last_event_id: '10' }] };
      }
      if (sql.includes('INSERT INTO memory_records')) {
        return { rows: [{ id: 'mem-atomic-1' }], rowCount: 1 };
      }
      if (sql.includes('SELECT * FROM memory_records')) {
        return {
          rows: [{
            id: 'mem-atomic-1', project_slug: 'nous', project_id: 'project-uuid',
            kind: 'checkpoint', content: String(params[0] ?? ''),
            evidence_ref: { artifactId: 'task-2-report' },
            trust_tier: 'checkpoint_pointer', session_id: 'session-1',
            metadata: {}, forgotten_at: null, created_at: created, updated_at: created,
          }],
        };
      }
      if (sql.includes('INSERT INTO nous_events')) {
        return { rows: [{ id: '11' }], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    },
  };
}

export function atomicDeps(
  root: string,
  client: ReturnType<typeof atomicClient>,
): AtomicAchievementDeps {
  return {
    nousRoot: root,
    artifactRegistry: { getCase: () => null },
    inspectEvidence: async () => ({
      ok: true,
      contract: 'evidence_inspect/v1',
      sourceType: 'evidence',
      freshness: 'fresh',
      claimClass: 'historical',
      maySupportClaim: true,
      mustRevalidate: true,
      recommendedCheckOrder: ['repo_status'],
      exists: true,
      promotedAt: null,
      path: null,
      caseId: null,
      artifactId: 'task-2-report',
      trustLabel: 'promoted',
      notes: [],
      dualPromoteHint: '',
    }),
    memory: {
      resolveProjectId: async () => 'project-uuid',
    },
    client,
    now: () => new Date(now),
  };
}