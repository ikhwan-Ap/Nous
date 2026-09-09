import pg from 'pg';
import { ORCHESTRATION_TASK_MAX_COUNT } from '../lifecycle/contracts.js';
import type { MandatoryTaskScope, ScopedMandatoryContextAttestation } from './submission-mandatory-attestations.js';
import { createResolveActiveSubmission } from '../persistence/orchestration-submissions.js';
import {
  MANDATORY_CONTEXT_SOURCE_MAX,
  MANDATORY_CONTEXT_KINDS,
  canonicalMandatorySourceStateDigest,
  validateMandatoryContextAttestation,
  type MandatoryContextAttestation,
  type MandatoryContextHead,
} from './mandatory-context-authority.js';

type Options = { databaseUrl?: string; client?: { query(sql: string, params?: unknown[]): Promise<{ rows: any[]; rowCount?: number }> } };
type Result = { ok: true; status: 'appended' | 'deduped'; eventSequence: string } | { ok: false; error: string };
const columns = `project_id, context_kind, record_id, version, digest, digest_schema_version,
 availability, source_provenance, source_event_id, idempotency_key, occurred_at, received_at`;
const values = (input: MandatoryContextAttestation) => [input.projectId, input.kind, input.recordId, input.version,
  input.digest, input.digestSchemaVersion, input.availability, input.sourceProvenance, input.sourceEventId,
  input.idempotencyKey, input.occurredAt, input.receivedAt];

async function connection<T>(opts: Options, action: (client: Options['client']) => Promise<T>): Promise<T> {
  if (opts.client) return action(opts.client);
  if (!opts.databaseUrl) throw new Error('no_database_url');
  const client = new pg.Client({ connectionString: opts.databaseUrl });
  await client.connect();
  try { return await action(client); } finally { await client.end(); }
}

/**
 * Serialize every writer for ONE project on that project's own lock row.
 *
 * The fence is the full project id, never a hash of it: pg_advisory_xact_lock
 * folds arbitrary ids into 32 bits, so two distinct projects can collide onto
 * one lock and serialize against each other. Project isolation is a stated law
 * of this slice, so lock identity must be project identity.
 *
 * Establishing the row is idempotent, and the FOR UPDATE that follows runs in
 * the caller's transaction, so the fence is held until that transaction ends.
 */
async function fenceProject(client: NonNullable<Options['client']>, projectId: string): Promise<void> {
  await client.query(
    'INSERT INTO public.mandatory_context_project_locks (project_id) VALUES ($1) ON CONFLICT (project_id) DO NOTHING',
    [projectId],
  );
  const fenced = await client.query(
    'SELECT project_id FROM public.mandatory_context_project_locks WHERE project_id=$1 FOR UPDATE',
    [projectId],
  );
  // A concurrent establisher that has not committed leaves DO NOTHING with
  // nothing to return; without a held row there is no fence, so fail closed.
  if (!fenced.rows[0]) throw new Error('mandatory_context_fence_unavailable');
}

function equalRow(row: any, input: MandatoryContextAttestation): boolean {
  return row.project_id === input.projectId && row.context_kind === input.kind && row.record_id === input.recordId
    && Number(row.version) === input.version && row.digest === input.digest
    && row.digest_schema_version === input.digestSchemaVersion && row.availability === input.availability
    && row.source_provenance === input.sourceProvenance && row.source_event_id === input.sourceEventId
    && row.idempotency_key === input.idempotencyKey
    && new Date(row.occurred_at).toISOString() === new Date(input.occurredAt).toISOString()
    && new Date(row.received_at).toISOString() === new Date(input.receivedAt).toISOString();
}

const taskColumns = `${columns}, plan_id, run_id, generation, task_id`;
const scopeValues = (scope: MandatoryTaskScope) => [scope.planId, scope.runId, scope.generation, scope.taskId];

function validTaskScope(scope: unknown): scope is MandatoryTaskScope {
  if (!scope || typeof scope !== 'object' || Array.isArray(scope)) return false;
  const value = scope as Record<string, unknown>;
  return Object.keys(value).length === 4
    && ['planId', 'runId', 'taskId'].every((key) => Object.hasOwn(value, key)
      && typeof value[key] === 'string' && /^[A-Za-z0-9_.:-]{1,160}$/.test(value[key]))
    && Object.hasOwn(value, 'generation') && Number.isSafeInteger(value.generation)
    && Number(value.generation) > 0 && Number(value.generation) <= 2_147_483_647;
}

async function persistValidatedAttestation(
  input: ScopedMandatoryContextAttestation,
  client: NonNullable<Options['client']>,
): Promise<{ status: 'appended' | 'deduped'; eventSequence: string }> {
  const replay = await client.query(`SELECT event_sequence, ${taskColumns} FROM public.task_mandatory_context_events WHERE project_id=$1 AND idempotency_key=$2`, [input.projectId, input.idempotencyKey]);
  if (replay.rows[0]) {
    const row = replay.rows[0];
    if (!equalRow(row, input) || row.plan_id !== input.scope.planId || row.run_id !== input.scope.runId
      || Number(row.generation) !== input.scope.generation || row.task_id !== input.scope.taskId) {
      throw new Error('idempotency_conflict');
    }
    // Reconstructible head: an exact replay can repair a missing projection.
    await upsertTaskHead(input, String(row.event_sequence), client);
    return { status: 'deduped', eventSequence: String(row.event_sequence) };
  }
  const headResult = await client.query(`SELECT ${taskColumns}, event_sequence FROM public.task_mandatory_context_heads
    WHERE project_id=$1 AND context_kind=$2 AND record_id=$3 AND plan_id=$4 AND run_id=$5 AND generation=$6 AND task_id=$7 FOR UPDATE`,
  [input.projectId, input.kind, input.recordId, ...scopeValues(input.scope)]);
  const current = headResult.rows[0];
  if (current) {
    const sameIdentity = Number(current.version) === input.version && current.digest === input.digest;
    const nextIdentity = input.version === Number(current.version) + 1 && input.digest !== current.digest;
    if (!sameIdentity && !nextIdentity) throw new Error('version_conflict');
  } else if (input.version !== 1) throw new Error('version_conflict');
  const inserted = await client.query(`INSERT INTO public.task_mandatory_context_events (${taskColumns})
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING event_sequence`,
  [...values(input), ...scopeValues(input.scope)]);
  const sequence = String(inserted.rows[0].event_sequence);
  await upsertTaskHead(input, sequence, client);
  return { status: 'appended', eventSequence: sequence };
}

async function upsertTaskHead(input: ScopedMandatoryContextAttestation, sequence: string, client: NonNullable<Options['client']>) {
  await client.query(`INSERT INTO public.task_mandatory_context_heads (${taskColumns}, event_sequence)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
    ON CONFLICT (project_id, plan_id, run_id, generation, task_id, context_kind, record_id) DO UPDATE SET
    version=EXCLUDED.version,digest=EXCLUDED.digest,digest_schema_version=EXCLUDED.digest_schema_version,
    availability=EXCLUDED.availability,source_provenance=EXCLUDED.source_provenance,
    source_event_id=EXCLUDED.source_event_id,idempotency_key=EXCLUDED.idempotency_key,
    occurred_at=EXCLUDED.occurred_at,received_at=EXCLUDED.received_at,event_sequence=EXCLUDED.event_sequence,updated_at=clock_timestamp()
    WHERE task_mandatory_context_heads.event_sequence < EXCLUDED.event_sequence`,
  [...values(input), ...scopeValues(input.scope), sequence]);
}

/**
 * Persist a complete derived floor on the caller's OPEN transaction.
 * Validation happens for the whole batch before the first write; any refusal
 * is returned before durable state moves, and any later error aborts the
 * caller's transaction. This is the atomic seam submission registration uses.
 */
export const SUBMISSION_MANDATORY_BATCH_MAX = ORCHESTRATION_TASK_MAX_COUNT * MANDATORY_CONTEXT_KINDS.length;

export async function ingestMandatoryContextAttestationsOnOpenTransaction(
  raw: unknown[],
  client: NonNullable<Options['client']>,
): Promise<{ ok: true; appended: number; deduped: number } | { ok: false; error: string }> {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > SUBMISSION_MANDATORY_BATCH_MAX || !client) return { ok: false, error: 'invalid_mandatory_context_batch' };
  const validated: ScopedMandatoryContextAttestation[] = [];
  try {
    for (const item of raw) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return { ok: false, error: 'invalid_mandatory_context_batch' };
      const { scope, ...attestation } = item as ScopedMandatoryContextAttestation;
      if (!validTaskScope(scope)) return { ok: false, error: 'invalid_task_scope' };
      const checked = validateMandatoryContextAttestation(attestation);
      if (!checked.ok) return checked;
      validated.push({ ...checked.value, scope: { ...scope } });
    }
  } catch { return { ok: false, error: 'invalid_mandatory_context_batch' }; }
  const projectId = validated[0].projectId;
  if (validated.some((item) => item.projectId !== projectId)) return { ok: false, error: 'mixed_project_batch' };
  try {
    await fenceProject(client, projectId);
    let appended = 0;
    let deduped = 0;
    for (const item of validated) {
      const result = await persistValidatedAttestation(item, client);
      if (result.status === 'appended') appended += 1;
      else deduped += 1;
    }
    return { ok: true, appended, deduped };
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    return { ok: false, error: ['idempotency_conflict', 'version_conflict'].includes(message) ? message : 'mandatory_context_ingestion_failed' };
  }
}

export async function ingestMandatoryContextAttestation(raw: unknown, opts: Options = {}): Promise<Result> {
  const checked = validateMandatoryContextAttestation(raw);
  if (!checked.ok) return checked;
  const input = checked.value;

  // Bounded projectId validation before any DB interaction
  if (!/^[A-Za-z0-9_.:-]{1,160}$/.test(input.projectId)) {
    return { ok: false, error: 'invalid_project_id' };
  }

  try {
    return await connection(opts, async (client) => {
      if (!client) throw new Error('no_database_url');
      await client.query('BEGIN');
      try {
        await fenceProject(client, input.projectId);

        const replay = await client.query(`SELECT event_sequence, ${columns} FROM public.mandatory_context_events WHERE project_id=$1 AND idempotency_key=$2`, [input.projectId, input.idempotencyKey]);
        if (replay.rows[0]) {
          if (!equalRow(replay.rows[0], input)) throw new Error('idempotency_conflict');
          await client.query('COMMIT');
          return { ok: true as const, status: 'deduped' as const, eventSequence: String(replay.rows[0].event_sequence) };
        }

        // For UPDATE on head ensures we don't race with rebuild DELETE
        const headResult = await client.query(`SELECT ${columns}, event_sequence FROM public.mandatory_context_heads WHERE project_id=$1 AND context_kind=$2 AND record_id=$3 FOR UPDATE`, [input.projectId, input.kind, input.recordId]);
        const head = headResult.rows[0];
        if (head) {
          const sameIdentity = Number(head.version) === input.version && head.digest === input.digest;
          const nextIdentity = input.version === Number(head.version) + 1 && input.digest !== head.digest;
          if (!sameIdentity && !nextIdentity) throw new Error('version_conflict');
        } else if (input.version !== 1) throw new Error('version_conflict');

        const inserted = await client.query(`INSERT INTO public.mandatory_context_events (${columns}) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING event_sequence`, values(input));
        // PRESERVE EXACT STRING IDENTITY - never convert to JS Number
        const sequence = String(inserted.rows[0].event_sequence);

        await client.query(`INSERT INTO public.mandatory_context_heads (${columns}, event_sequence) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
          ON CONFLICT (project_id, context_kind, record_id) DO UPDATE SET
          version=EXCLUDED.version,digest=EXCLUDED.digest,digest_schema_version=EXCLUDED.digest_schema_version,
          availability=EXCLUDED.availability,source_provenance=EXCLUDED.source_provenance,
          source_event_id=EXCLUDED.source_event_id,idempotency_key=EXCLUDED.idempotency_key,
          occurred_at=EXCLUDED.occurred_at,received_at=EXCLUDED.received_at,event_sequence=EXCLUDED.event_sequence,updated_at=clock_timestamp()`, [...values(input), sequence]);
        await client.query('COMMIT');
        return { ok: true as const, status: 'appended' as const, eventSequence: sequence };
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
      }
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    return { ok: false, error: ['no_database_url','idempotency_conflict','version_conflict','invalid_project_id'].includes(message) ? message : 'mandatory_context_ingestion_failed' };
  }
}

function head(row: any): MandatoryContextHead {
  return { projectId: row.project_id, kind: row.context_kind, recordId: row.record_id,
    version: Number(row.version), digest: row.digest, digestSchemaVersion: row.digest_schema_version,
    availability: row.availability, sourceProvenance: row.source_provenance, sourceEventId: row.source_event_id,
    idempotencyKey: row.idempotency_key, occurredAt: new Date(row.occurred_at).toISOString(),
    // Exact decimal identity: pg returns BIGINT as a string, and it stays one.
    receivedAt: new Date(row.received_at).toISOString(), eventSequence: String(row.event_sequence) };
}

export type MandatoryTaskSnapshotIdentity = MandatoryTaskScope & {
  projectId: string;
  capsuleId: string;
  capsuleDigest: string;
  capsuleGeneration: number;
  dependencyDigest: string;
};

/** Read-only exact task authority and heads from one repeatable snapshot. */
export async function resolveMandatoryTaskContextSnapshot(identity: MandatoryTaskSnapshotIdentity, opts: Options = {}) {
  try {
    const { projectId, capsuleId, capsuleDigest, capsuleGeneration, dependencyDigest, ...scope } = identity;
    if (!validTaskScope(scope) || typeof projectId !== 'string' || !/^[A-Za-z0-9_.:-]{1,160}$/.test(projectId)) {
      return { ok: false as const, error: 'invalid_task_scope' };
    }
    return await connection(opts, async (client) => {
      if (!client) throw new Error('no_database_url');
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      try {
        const active = await createResolveActiveSubmission({ client })({ projectId, planId: scope.planId, runId: scope.runId });
        const task = active?.tasks.find((item) => item.taskId === scope.taskId);
        if (!active || active.runId !== scope.runId || active.generation !== scope.generation
          || !task || task.capsuleId !== capsuleId || task.capsuleDigest !== capsuleDigest
          || task.capsuleGeneration !== capsuleGeneration || task.dependencyDigest !== dependencyDigest) {
          throw new Error('task_authority_changed');
        }
        const params = [projectId, ...scopeValues(scope)];
        const result = await client.query(`SELECT ${columns}, event_sequence FROM public.task_mandatory_context_heads
          WHERE project_id=$1 AND plan_id=$2 AND run_id=$3 AND generation=$4 AND task_id=$5
          ORDER BY context_kind, record_id LIMIT $6`, [...params, MANDATORY_CONTEXT_SOURCE_MAX + 1]);
        const latest = await client.query(`SELECT COALESCE(MAX(event_sequence),0)::TEXT AS watermark
          FROM public.task_mandatory_context_events
          WHERE project_id=$1 AND plan_id=$2 AND run_id=$3 AND generation=$4 AND task_id=$5`, params);
        if (result.rows.length > MANDATORY_CONTEXT_SOURCE_MAX) throw new Error('source_limit_exceeded');
        const heads = result.rows.map(head);
        const watermark = String(latest.rows[0]?.watermark ?? '0');
        await client.query('COMMIT');
        return { ok: true as const,
          sources: heads.map((item) => ({ projectId: item.projectId, kind: item.kind, recordId: item.recordId,
            version: item.version, digest: item.digest, availability: item.availability })),
          sourceStateDigest: canonicalMandatorySourceStateDigest(heads, watermark), watermark };
      } catch (error) { await client.query('ROLLBACK').catch(() => undefined); throw error; }
    });
  } catch { return { ok: false as const, error: 'mandatory_task_context_resolution_failed' }; }
}

export async function resolveMandatoryContextSnapshot(projectId: string, opts: Options = {}) {
  if (!/^[A-Za-z0-9_.:-]{1,160}$/.test(projectId)) return { ok: false as const, error: 'invalid_project_id' };
  try {
    return await connection(opts, async (client) => {
      if (!client) throw new Error('no_database_url');
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      try {
        const result = await client.query(`SELECT ${columns}, event_sequence FROM public.mandatory_context_heads WHERE project_id=$1 ORDER BY context_kind, record_id LIMIT $2`, [projectId, MANDATORY_CONTEXT_SOURCE_MAX + 1]);
        // PRESERVE EXACT STRING WATERMARK IDENTITY - never convert to JS Number
        const watermarkResult = await client.query(
          // MAX must aggregate the BIGINT and only then render it: casting per
          // row first makes MAX lexicographic, where '9' beats '10' and a moved
          // watermark reads as unchanged. COALESCE runs on the bigint too, so
          // an empty project yields '0' rather than NULL.
          "SELECT COALESCE(MAX(event_sequence), 0)::TEXT AS watermark FROM public.mandatory_context_events WHERE project_id=$1",
          [projectId],
        );
        await client.query('COMMIT');
        if (result.rows.length > MANDATORY_CONTEXT_SOURCE_MAX) return { ok: false as const, error: 'source_limit_exceeded' };
        const heads = result.rows.map(head);
        // Exact decimal watermark, never narrowed through a JS number.
        const watermark = String(watermarkResult.rows[0]?.watermark ?? '0');
        return { ok: true as const, sources: heads.map(({ eventSequence: _, idempotencyKey: __, occurredAt: ___, receivedAt: ____, sourceProvenance: _____, sourceEventId: ______, digestSchemaVersion: _______, ...source }) => source), sourceStateDigest: canonicalMandatorySourceStateDigest(heads, watermark), watermark };
      } catch (error) { await client.query('ROLLBACK').catch(() => undefined); throw error; }
    });
  } catch { return { ok: false as const, error: 'mandatory_context_resolution_failed' }; }
}

export async function rebuildMandatoryContextHeads(projectId: string, opts: Options = {}) {
  // INPUT VALIDATION PARITY WITH RESOLVE
  if (!/^[A-Za-z0-9_.:-]{1,160}$/.test(projectId)) return { ok: false as const, error: 'invalid_project_id' };
  try {
    return await connection(opts, async (client) => {
      if (!client) throw new Error('no_database_url');
      await client.query('BEGIN');
      try {
        await fenceProject(client, projectId);
        await client.query('DELETE FROM public.mandatory_context_heads WHERE project_id=$1', [projectId]);
        await client.query(`INSERT INTO public.mandatory_context_heads (${columns}, event_sequence)
          SELECT DISTINCT ON (project_id,context_kind,record_id) ${columns}, event_sequence
          FROM public.mandatory_context_events WHERE project_id=$1
          ORDER BY project_id,context_kind,record_id,event_sequence DESC`, [projectId]);
        const counted = await client.query('SELECT count(*)::int AS count FROM public.mandatory_context_heads WHERE project_id=$1', [projectId]);
        await client.query('COMMIT');
        return { ok: true as const, status: 'rebuilt' as const, count: Number(counted.rows[0].count) };
      } catch (error) { await client.query('ROLLBACK').catch(() => undefined); throw error; }
    });
  } catch { return { ok: false as const, error: 'mandatory_context_rebuild_failed' }; }
}
