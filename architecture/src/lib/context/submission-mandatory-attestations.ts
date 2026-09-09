import { createHash } from 'node:crypto';
import { ORCHESTRATION_TASK_MAX_COUNT } from '../lifecycle/contracts.js';
import {
  MANDATORY_CONTEXT_DIGEST_SCHEMA_VERSION,
  type MandatoryContextAttestation,
  type MandatoryContextKind,
} from './mandatory-context-authority.js';

export const SUBMISSION_MANDATORY_ATTESTATION_CONTRACT =
  'submission_mandatory_attestations/v2' as const;

/** Scope is resolved against durable submission/execution authority before use. */
export type MandatoryTaskScope = {
  planId: string;
  runId: string;
  generation: number;
  taskId: string;
};
export type ScopedMandatoryContextAttestation = MandatoryContextAttestation & {
  scope: MandatoryTaskScope;
};
export type SubmissionAttestationStamps = { occurredAt: string; receivedAt: string };
export type SubmissionAttestationOptions = {
  priorVersions?: Record<string, { version: number; digest: string }>;
};
export type SubmissionMandatoryAttestationResult =
  | { ok: true; contract: typeof SUBMISSION_MANDATORY_ATTESTATION_CONTRACT; value: ScopedMandatoryContextAttestation[] }
  | { ok: false; error: 'submission_invalid' | 'submission_not_active' | 'invalid_timestamps' };

const ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const VERSION_MAX = 100_000;
const GENERATION_MAX = 2_147_483_647;
const TASK_MAX = ORCHESTRATION_TASK_MAX_COUNT;
const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');
const canonical = (parts: readonly string[]) => parts.map((part) => `${Buffer.byteLength(part, 'utf8')}:${part}`).join('|');

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) =>
      `${JSON.stringify(key)}:${stableJson(record[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function stringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string' && item.trim().length > 0);
}

type FloorPart = { kind: MandatoryContextKind; content: unknown; present: boolean };
function floorParts(row: Record<string, unknown>, task: Record<string, unknown>): FloorPart[] {
  const policy = row.reviewPolicy;
  const planCapabilities = row.capabilityRequirements;
  const taskCapabilities = task.capabilityRequirements;
  return [
    { kind: 'active_task', content: task, present: true },
    { kind: 'acceptance_criterion', content: policy, present: !!policy && typeof policy === 'object'
      && !Array.isArray(policy) && Object.keys(policy).length > 0 },
    // Empty is deny-all, not absence. Include both bounds and isolation; never
    // substitute the wider plan capability set for this task's declared scope.
    { kind: 'scope_bound', content: { planCapabilities, taskCapabilities, isolationMode: row.isolationMode },
      present: stringArray(planCapabilities) && stringArray(taskCapabilities)
        && taskCapabilities.every((capability) => planCapabilities.includes(capability)) },
    { kind: 'stop_condition', content: row.stopConditions,
      present: stringArray(row.stopConditions) && row.stopConditions.length > 0 },
  ];
}

/**
 * Pure metadata projection of a validated submission: four witnesses PER TASK.
 * Full run/generation/task identity is in every record pre-image. No current
 * project-wide task is invented, and a new run cannot adopt the old run's floor.
 * Callers supply durable timestamps; exact retry must not read a fresh clock.
 */
export function deriveSubmissionMandatoryAttestations(
  submission: unknown,
  stamps: SubmissionAttestationStamps,
  options: SubmissionAttestationOptions = {},
): SubmissionMandatoryAttestationResult {
  try {
    if (!submission || typeof submission !== 'object' || Array.isArray(submission)) {
      return { ok: false, error: 'submission_invalid' };
    }
    if (!stamps || typeof stamps !== 'object') return { ok: false, error: 'invalid_timestamps' };
    const { occurredAt, receivedAt } = stamps;
    if (typeof occurredAt !== 'string' || !ISO_RE.test(occurredAt) || !Number.isFinite(Date.parse(occurredAt))
      || typeof receivedAt !== 'string' || !ISO_RE.test(receivedAt) || !Number.isFinite(Date.parse(receivedAt))) {
      return { ok: false, error: 'invalid_timestamps' };
    }
    const row = submission as Record<string, unknown>;
    const { projectId, planId, runId, generation } = row;
    if (typeof projectId !== 'string' || !ID_RE.test(projectId)
      || typeof planId !== 'string' || !ID_RE.test(planId)
      || typeof runId !== 'string' || !ID_RE.test(runId)
      || !Number.isSafeInteger(generation) || Number(generation) < 1 || Number(generation) > GENERATION_MAX) {
      return { ok: false, error: 'submission_invalid' };
    }
    if (row.status !== 'active') return { ok: false, error: 'submission_not_active' };
    if (!Array.isArray(row.tasks) || row.tasks.length === 0 || row.tasks.length > TASK_MAX) {
      return { ok: false, error: 'submission_invalid' };
    }
    const taskIds = new Set<string>();
    const value: ScopedMandatoryContextAttestation[] = [];
    for (const task of row.tasks) {
      if (!task || typeof task !== 'object' || Array.isArray(task)
        || typeof task.taskId !== 'string' || !ID_RE.test(task.taskId) || taskIds.has(task.taskId)) {
        return { ok: false, error: 'submission_invalid' };
      }
      taskIds.add(task.taskId);
      const scope = { planId, runId, generation: Number(generation), taskId: task.taskId };
      const eventScope = canonical([projectId, planId, runId, String(generation), task.taskId]);
      for (const part of floorParts(row, task)) {
        const kindScope = canonical([eventScope, part.kind]);
        const recordId = part.kind === 'active_task' ? task.taskId
          : `submission.${part.kind}.${sha256(kindScope).slice(0, 32)}`;
        const digest = sha256(canonical([kindScope, part.present ? stableJson(part.content) : 'absent']));
        const prior = options.priorVersions ?? {};
        const known = Object.hasOwn(prior, recordId) ? prior[recordId] : undefined;
        const version = known && Number.isSafeInteger(known.version) && known.version >= 1
          ? (known.digest === digest ? known.version : known.version + 1) : 1;
        if (version > VERSION_MAX) return { ok: false, error: 'submission_invalid' };
        value.push({
          projectId, scope, kind: part.kind, recordId, version, digest,
          digestSchemaVersion: MANDATORY_CONTEXT_DIGEST_SCHEMA_VERSION,
          availability: part.present ? 'current' : 'unavailable',
          sourceProvenance: 'orchestration_submission',
          sourceEventId: `submission.${sha256(eventScope).slice(0, 32)}`,
          idempotencyKey: `mca.${sha256(canonical([kindScope, String(version), digest])).slice(0, 32)}`,
          occurredAt, receivedAt,
        });
      }
    }
    return { ok: true, contract: SUBMISSION_MANDATORY_ATTESTATION_CONTRACT, value };
  } catch { return { ok: false, error: 'submission_invalid' }; }
}
