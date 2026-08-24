/**
 * Canonical slug → lifecycle project id resolution, shared by every read
 * surface that serves a project-scoped lifecycle view.
 *
 * This module deliberately depends on nothing but `contracts.js` so the
 * lifecycle providers (overview, workspace projection, recent work) and the
 * memory recall/status lane can all share one resolver without importing each
 * other. Duplicating the registry query per provider is what let the sibling
 * surfaces drift apart in the first place.
 */
import { ID_RE } from './contracts.js';

export type ProjectIdentityEnv = { NOUS_PROJECT_SLUG?: string; NOUS_PROJECT_ID?: string };

export type ProjectIdentityQueryClient = {
  query(sql: string, params?: unknown[]): Promise<{ rows: any[] }>;
};

/**
 * Registered project slugs are the trust anchor for cross-project identity.
 * Matches the shape enforced at the route boundary and by contracts ID_RE.
 */
export const REGISTERED_SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/;

/**
 * Environment-paired identity for the one startup project.
 *
 * The lifecycle event/state key is a separate identity from the registered
 * project slug, so it is only resolved when the environment explicitly pairs
 * the two. Never assume equality.
 */
export function resolveLifecycleProjectId(
  slug: string,
  env: ProjectIdentityEnv = process.env,
): string | null {
  const registered = (env.NOUS_PROJECT_SLUG ?? '').trim();
  const projectId = (env.NOUS_PROJECT_ID ?? '').trim();
  if (!registered || !projectId || registered !== slug) return null;
  return ID_RE.test(projectId) ? projectId : null;
}

/**
 * Slug → lifecycle project id proven by PostgreSQL project registration.
 *
 * The env pair (NOUS_PROJECT_SLUG/NOUS_PROJECT_ID) only ever describes the one
 * startup project, so it cannot answer for the other registered projects the
 * workspace routes legitimately serve. `projects.slug` is UNIQUE and is the
 * registration authority, so a row there is the durable proof that the slug is
 * a real project rather than caller-supplied text.
 *
 * Identity is still never assumed: the slug is shape-checked before any query,
 * an unregistered slug resolves to null, and the lifecycle key is returned only
 * when it satisfies the same ID_RE the writers validate against. This mirrors
 * the `e.project_id = $3` branch that lifecycle events are stamped with by
 * lifecycle-worker for non-graphify lanes.
 *
 * ponytail: ceiling — no durable column pairs a slug with a *distinct*
 * lifecycle project id today, so a registered project can only be served under
 * the key its own events carry. Upgrade path: read an explicit
 * projects.lifecycle_project_id once such a column exists, instead of relying
 * on the registered slug being the stamped key.
 */
export async function resolveRegisteredLifecycleProjectId(
  slug: string,
  client: ProjectIdentityQueryClient,
  env: ProjectIdentityEnv = process.env,
): Promise<string | null> {
  // Env pairing stays authoritative for the startup project, which is the only
  // case where the lifecycle id may legitimately differ from the slug.
  const envMapped = resolveLifecycleProjectId(slug, env);
  if (envMapped) return envMapped;

  const candidate = slug.trim();
  if (!REGISTERED_SLUG_RE.test(candidate)) return null;

  const registered = await client.query(
    `SELECT slug AS project_id FROM projects WHERE slug = $1 LIMIT 1`,
    [candidate],
  );
  const projectId = registered.rows?.[0]?.project_id;
  if (typeof projectId !== 'string' || !ID_RE.test(projectId)) return null;
  return projectId;
}
