/**
 * Artifact query functions: list and detail.
 */

import {
  getPool,
  toIso,
  type ArtifactListItem,
  type ArtifactDetail,
} from './executor-persistence-internal.js';

/**
 * Column list for listArtifacts' SELECT. Stable, exported surface so tests can
 * assert SELECT/DDL parity: every name here must exist on `artifact_registry`
 * across the migration set.
 */
export const ARTIFACT_LIST_SELECT_COLUMNS = [
  'id',
  'project_slug',
  'job_id',
  'job_type',
  'artifact_type',
  'lifecycle_state',
  'path',
  'digest',
  'size_bytes',
  'retention_until',
  'metadata',
  'created_at',
  'updated_at',
] as const;

export const ARTIFACT_EVENT_SELECT_COLUMNS = [
  'id',
  'event_type',
  'metadata',
  'created_at',
] as const;

export const ARTIFACT_DETAIL_SQL = `SELECT ar.id, ar.project_slug, ar.job_id, ar.job_type, ar.artifact_type,
              ar.lifecycle_state, ar.path, ar.content_id, ar.digest, ar.size_bytes,
              ar.retention_until, ar.metadata, ar.created_at, ar.updated_at,
              aci.digest AS content_digest, aci.size_bytes AS content_size_bytes,
              aci.digest_algorithm AS content_digest_algorithm,
              aci.digest_algorithm_version AS content_digest_algorithm_version
       FROM artifact_registry ar
       LEFT JOIN artifact_content_identity aci ON aci.id = ar.content_id AND aci.project_id = ar.project_id
      WHERE ar.id = $1 AND ar.project_slug = $2`;

/** Build the full artifact list SQL (stable export for SELECT/DDL parity tests). */
export function buildArtifactListQuery(where: string, limitParam: string): string {
  return `SELECT ${ARTIFACT_LIST_SELECT_COLUMNS.join(', ')}
       FROM artifact_registry ${where}
       ORDER BY created_at DESC
       LIMIT ${limitParam}`;
}

/**
 * List artifacts with optional filters.
 */
export async function resolveProjectIdForArtifact(artifactId: string, fallbackProjectSlug: string): Promise<string | null> {
  const pool = await getPool();
  if (!pool) return null;
  const client = await (pool as any).connect();
  try {
    const artifact = await client.query(`SELECT project_slug FROM artifact_registry WHERE id = $1`, [artifactId]);
    const project = await client.query(`SELECT id FROM projects WHERE slug = $1`, [artifact.rows[0]?.project_slug || fallbackProjectSlug]);
    return (project.rows[0]?.id as string | undefined) ?? null;
  } finally {
    client.release();
  }
}

export async function listArtifacts(opts: {
  projectSlug?: string;
  type?: string;
  state?: string;
  jobId?: string;
  limit?: number;
}): Promise<ArtifactListItem[]> {
  const pool = await getPool();
  if (!pool) return [];
  const client = await (pool as any).connect();
  try {
    const conditions: string[] = [];
    const params: any[] = [];
    let idx = 1;

    if (opts.projectSlug) {
      conditions.push(`project_slug = $${idx}`);
      params.push(opts.projectSlug);
      idx++;
    }
    if (opts.type) {
      conditions.push(`artifact_type = $${idx}`);
      params.push(opts.type);
      idx++;
    }
    if (opts.state) {
      conditions.push(`lifecycle_state = $${idx}`);
      params.push(opts.state);
      idx++;
    }
    if (opts.jobId) {
      conditions.push(`job_id = $${idx}`);
      params.push(opts.jobId);
      idx++;
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const limit = Math.max(1, Math.min(200, opts.limit ?? 50));
    params.push(limit);

    const { rows } = await client.query(
      buildArtifactListQuery(where, `$${idx}`),
      params,
    );

    return rows.map((row: any) => ({
      id: row.id,
      artifactType: row.artifact_type,
      lifecycleState: row.lifecycle_state,
      path: row.path ?? null,
      digest: row.digest ?? null,
      sizeBytes: row.size_bytes ?? null,
      projectSlug: row.project_slug ?? null,
      jobId: row.job_id ?? null,
      jobType: row.job_type ?? null,
      metadata: row.metadata ?? {},
      retentionUntil: row.retention_until ? toIso(row.retention_until) : null,
      createdAt: toIso(row.created_at) || '',
      updatedAt: toIso(row.updated_at) || '',
    }));
  } finally {
    client.release();
  }
}

function optionalMetadataString(
  metadata: Record<string, unknown>,
  snakeKey: string,
  camelKey: string,
): string | null {
  const value = metadata[snakeKey] ?? metadata[camelKey];
  return typeof value === 'string' && value.trim() ? value : null;
}

function optionalContentString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

export type ArtifactDetailWithContentIdentity = ArtifactDetail & {
  contentId: string | null;
  digestAlgorithm: string | null;
  digestAlgorithmVersion: string | null;
};

/** Map migration-backed rows to the stable frontend detail contract. */
export function mapArtifactDetail(row: any, eventRows: any[]): ArtifactDetailWithContentIdentity {
  const metadata = row.metadata && typeof row.metadata === 'object' ? row.metadata : {};
  const contentId = optionalContentString(row.content_id);
  const joinedDigest = optionalContentString(row.content_digest);
  const joinedAlgorithm = optionalContentString(row.content_digest_algorithm);
  const joinedVersion = optionalContentString(row.content_digest_algorithm_version);
  const joinedSize = row.content_size_bytes == null ? null : Number(row.content_size_bytes);
  const contentBacked = contentId !== null;
  const digest = contentBacked ? joinedDigest : (row.digest ?? null);
  const sizeBytes = contentBacked
    ? (Number.isFinite(joinedSize) ? joinedSize : null)
    : (row.size_bytes ?? null);
  return {
    id: row.id,
    artifactType: row.artifact_type,
    lifecycleState: row.lifecycle_state,
    path: row.path ?? null,
    // API-compatible stable nulls: no url/promoted_at columns exist.
    url: null,
    sourceCommit: optionalMetadataString(metadata, 'source_commit', 'sourceCommit'),
    sourceBranch: optionalMetadataString(metadata, 'source_branch', 'sourceBranch'),
    generatedBy: optionalMetadataString(metadata, 'generated_by', 'generatedBy'),
    digest,
    sizeBytes,
    projectSlug: row.project_slug ?? null,
    jobId: row.job_id ?? null,
    jobType: row.job_type ?? null,
    metadata,
    retentionUntil: row.retention_until ? toIso(row.retention_until) : null,
    createdAt: toIso(row.created_at) || '',
    updatedAt: toIso(row.updated_at) || '',
    promotedAt: null,
    events: eventRows.map((event: any) => {
      const eventMetadata = event.metadata && typeof event.metadata === 'object' ? event.metadata : {};
      return {
        id: event.id,
        eventType: event.event_type,
        fromState: optionalMetadataString(eventMetadata, 'from_state', 'fromState'),
        toState: optionalMetadataString(eventMetadata, 'to_state', 'toState'),
        actor: optionalMetadataString(eventMetadata, 'actor', 'actor'),
        reason: optionalMetadataString(eventMetadata, 'reason', 'reason'),
        metadata: eventMetadata,
        createdAt: toIso(event.created_at) || '',
      };
    }),
    contentId,
    digestAlgorithm: contentBacked ? joinedAlgorithm : null,
    digestAlgorithmVersion: contentBacked ? joinedVersion : null,
  };
}

/**
 * Get single artifact detail with lifecycle events.
 *
 * `projectSlug` is the caller's TRUSTED project scope, never a caller-supplied
 * argument: an artifact id alone is guessable/replayable, and the evidence spec
 * forbids cross-project evidence leakage. An id outside the scope resolves to
 * null — indistinguishable from "no such artifact", so scoping leaks nothing.
 */
export async function getArtifactDetail(
  id: string,
  projectSlug: string,
): Promise<ArtifactDetailWithContentIdentity | null> {
  if (!projectSlug) return null;
  const pool = await getPool();
  if (!pool) return null;
  const client = await (pool as any).connect();
  try {
    const { rows } = await client.query(ARTIFACT_DETAIL_SQL, [id, projectSlug]);
    if (!rows[0]) return null;

    const events = await client.query(
      `SELECT ${ARTIFACT_EVENT_SELECT_COLUMNS.join(', ')}
       FROM artifact_events WHERE artifact_id = $1 ORDER BY created_at ASC`,
      [id],
    );

    return mapArtifactDetail(rows[0], events.rows);
  } finally {
    client.release();
  }
}