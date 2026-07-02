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
      `SELECT id, project_slug, job_id, job_type, artifact_type, lifecycle_state, path, digest, size_bytes, retention_until, metadata, url, promoted_at, expired_at, created_at, updated_at
       FROM artifact_registry ${where}
       ORDER BY created_at DESC
       LIMIT $${idx}`,
      params,
    );

    return rows.map((row: any) => ({
      id: row.id,
      artifactType: row.artifact_type,
      lifecycleState: row.lifecycle_state,
      path: row.path ?? null,
      url: row.url ?? null,
      digest: row.digest ?? null,
      sizeBytes: row.size_bytes ?? null,
      projectSlug: row.project_slug ?? null,
      jobId: row.job_id ?? null,
      metadata: row.metadata ?? {},
      retentionUntil: row.retention_until ? toIso(row.retention_until) : null,
      createdAt: toIso(row.created_at) || '',
      updatedAt: toIso(row.updated_at) || '',
      promotedAt: row.promoted_at ? toIso(row.promoted_at) : null,
      expiredAt: row.expired_at ? toIso(row.expired_at) : null,
    }));
  } finally {
    client.release();
  }
}

/**
 * Get single artifact detail with lifecycle events.
 */
export async function getArtifactDetail(id: string): Promise<ArtifactDetail | null> {
  const pool = await getPool();
  if (!pool) return null;
  const client = await (pool as any).connect();
  try {
    const { rows } = await client.query(
      `SELECT * FROM artifact_registry WHERE id = $1`,
      [id],
    );
    if (!rows[0]) return null;

    const events = await client.query(
      `SELECT id, event_type, metadata, created_at
       FROM artifact_events WHERE artifact_id = $1 ORDER BY created_at ASC`,
      [id],
    );

    const row = rows[0];
    return {
      id: row.id,
      artifactType: row.artifact_type,
      lifecycleState: row.lifecycle_state,
      path: row.path ?? null,
      url: row.url ?? null,
      digest: row.digest ?? null,
      sizeBytes: row.size_bytes ?? null,
      projectSlug: row.project_slug ?? null,
      jobId: row.job_id ?? null,
      metadata: row.metadata ?? {},
      retentionUntil: row.retention_until ? toIso(row.retention_until) : null,
      createdAt: toIso(row.created_at) || '',
      updatedAt: toIso(row.updated_at) || '',
      promotedAt: row.promoted_at ? toIso(row.promoted_at) : null,
      expiredAt: row.expired_at ? toIso(row.expired_at) : null,
      events: events.rows.map((e: any) => ({
        eventType: e.event_type,
        metadata: e.metadata ?? {},
        createdAt: toIso(e.created_at) || '',
      })),
    };
  } finally {
    client.release();
  }
}