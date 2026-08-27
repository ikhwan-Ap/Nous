import { resolveMandatoryContextSnapshot } from './mandatory-context-store.js';
import { buildMandatoryOrientationRecords } from './mandatory-orientation-records.js';
import {
  compileTaskContext,
  type CompiledTaskContext,
  type TaskContextLimits,
} from './task-context-compiler.js';
import type { TaskRecordInput } from './task-context-limits.js';

export const MANDATORY_TASK_PROJECTION_CONTRACT =
  'context_mandatory_task_projection/v1' as const;
export const MANDATORY_TASK_PROJECTION_FLAG =
  'NOUS_MANDATORY_CONTEXT_TASK_ENABLED' as const;

export type MandatoryTaskProjection = {
  contractVersion: typeof MANDATORY_TASK_PROJECTION_CONTRACT;
  /** Exact PostgreSQL BIGSERIAL watermark, never narrowed to a number. */
  watermark: string;
  compiled: CompiledTaskContext;
};

type QueryClient = {
  query(sql: string, params?: unknown[]): Promise<{ rows: any[]; rowCount?: number }>;
};

export type MandatoryTaskProjectionInput = {
  projectId: string;
  taskId: string;
  capsuleId: string;
  capsuleGeneration: number;
  dependencyDigest: string;
  client?: QueryClient;
  databaseUrl?: string;
};

export type MandatoryTaskProjectionDeps = {
  env?: Record<string, string | undefined>;
  resolveSnapshot?: typeof resolveMandatoryContextSnapshot;
  limits?: TaskContextLimits;
};

export type MandatoryTaskProjectionResult = MandatoryTaskProjection | null | false;

const WATERMARK_RE = /^(?:0|[1-9][0-9]{0,38})$/;
const SOURCE_STATE_DIGEST_RE = /^sha256:[a-f0-9]{64}$/;
const ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
const DIGEST_RE = /^[a-f0-9]{64}$/;
const POSTGRES_INTEGER_MAX = 2_147_483_647;

export function isMandatoryContextTaskEnabled(envValue?: string): boolean {
  const raw = (envValue ?? '').trim().toLowerCase();
  return raw === 'true' || raw === '1' || raw === 'yes';
}

/**
 * Resolve one authoritative metadata snapshot and compile it for host dispatch.
 * `null` means disabled before I/O; `false` means enabled but refused.
 */
export async function composeMandatoryTaskProjection(
  input: MandatoryTaskProjectionInput,
  deps: MandatoryTaskProjectionDeps = {},
): Promise<MandatoryTaskProjectionResult> {
  const env = deps.env ?? process.env;
  if (!isMandatoryContextTaskEnabled(env[MANDATORY_TASK_PROJECTION_FLAG])) {
    return null;
  }

  if (!input || typeof input !== 'object') return false;
  if (!ID_RE.test(input.projectId)
    || !ID_RE.test(input.taskId)
    || !ID_RE.test(input.capsuleId)
    || !Number.isSafeInteger(input.capsuleGeneration)
    || input.capsuleGeneration < 1
    || input.capsuleGeneration > POSTGRES_INTEGER_MAX
    || !DIGEST_RE.test(input.dependencyDigest)) return false;
  if (!input.client && !input.databaseUrl) return false;

  const resolve = deps.resolveSnapshot ?? resolveMandatoryContextSnapshot;
  try {
    const snapshot = await resolve(
      input.projectId,
      input.client ? { client: input.client } : { databaseUrl: input.databaseUrl },
    );
    if (!snapshot.ok) return false;
    if (!SOURCE_STATE_DIGEST_RE.test(snapshot.sourceStateDigest)
      || !WATERMARK_RE.test(snapshot.watermark)) return false;

    const mandatory = buildMandatoryOrientationRecords({
      projectId: input.projectId,
      sourceStateDigest: snapshot.sourceStateDigest,
      sources: snapshot.sources,
    });
    if (!mandatory.ok) return false;

    const records: TaskRecordInput[] = mandatory.value.records.map((record) => ({
      ...record,
      state: 'current',
    }));
    const compiled = compileTaskContext({
      projectId: input.projectId,
      taskId: input.taskId,
      capsuleId: input.capsuleId,
      capsuleGeneration: input.capsuleGeneration,
      dependencyDigest: input.dependencyDigest,
      sourceStateDigest: snapshot.sourceStateDigest,
      records,
      ...(deps.limits === undefined ? {} : { limits: deps.limits }),
    });
    if (!compiled.ok) return false;

    return {
      contractVersion: MANDATORY_TASK_PROJECTION_CONTRACT,
      watermark: snapshot.watermark,
      compiled: compiled.value,
    };
  } catch {
    return false;
  }
}
