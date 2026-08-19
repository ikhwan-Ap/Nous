/**
 * G4 — bounded Graphify structure hints for frozen task capsules.
 *
 * Structure-only: hints carry (published digest, node id, source_file path) and one
 * `graphify` fingerprint bound to the CURRENT `last_published_digest`. Graphify
 * never proves PASS and is never memory/achievement authority, so only
 * task/acceptance/decision authority kinds are consumable here — checkpoint and
 * evidence annotations are excluded by kind.
 *
 * Metadata is never selected, so no raw annotation metadata can reach a capsule.
 */
import {
  buildTaskCapsule,
  type TaskCapsuleBuildInput,
  type TaskCapsuleBuildResult,
  type TaskCapsuleFingerprint,
  type TaskCapsuleGraphHint,
} from '../context/task-capsule.js';

/** Strict upper bound on hints handed to one capsule. */
export const GRAPHIFY_CAPSULE_HINT_MAX = 20;
/** Only structure-consumable authority kinds; never checkpoint/evidence. */
export const GRAPHIFY_HINT_AUTHORITY_KINDS = ['task', 'acceptance', 'decision'] as const;

const ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
/** Node IDs follow the annotation contract bound (VARCHAR(240)), not the 160-char ID bound. */
const NODE_ID_RE = /^[A-Za-z0-9_.:-]{1,240}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const CONTROL_RE = /[\x00-\x1f\x7f]/;
const MAX_AUTHORITY_IDS = 100;
const SELECT_LIMIT = 500;

type QueryClient = { query(sql: string, params?: unknown[]): Promise<{ rows: any[] }> };

export type GraphifyCapsuleHintsInput = {
  client: QueryClient;
  lifecycleProjectId: string;
  /** Task/acceptance/decision authority IDs already active for this capsule. */
  authorityIds: string[];
  /** Capsule read scope; a node outside every scope is excluded. */
  readScope: string[];
};

export type GraphifyCapsuleHintsResult =
  | { ok: true; graphHints: TaskCapsuleGraphHint[]; fingerprint: TaskCapsuleFingerprint | null }
  | { ok: false; error: string };

function normalizedPath(value: unknown): string | null {
  if (
    typeof value !== 'string'
    || !value
    || value.length > 240
    || value !== value.trim()
    || value.includes('\\')
    || CONTROL_RE.test(value)
    || value.startsWith('/')
    || /^[A-Za-z]:/.test(value)
  ) return null;
  const path = value.replace(/^\.\//, '').replace(/\/$/, '');
  if (!path || path.split('/').some((part) => !part || part === '.' || part === '..')) return null;
  return path;
}

function inScope(path: string, scopes: string[]): boolean {
  return scopes.some((scope) => scope === '.' || path === scope || path.startsWith(`${scope}/`));
}

export async function buildGraphifyCapsuleHints(
  input: GraphifyCapsuleHintsInput,
): Promise<GraphifyCapsuleHintsResult> {
  if (!ID_RE.test(input.lifecycleProjectId ?? '')) return { ok: false, error: 'invalid_project_id' };
  if (!Array.isArray(input.authorityIds) || input.authorityIds.length > MAX_AUTHORITY_IDS) {
    return { ok: false, error: 'invalid_authority_ids' };
  }
  const authorityIds = input.authorityIds.filter((id) => ID_RE.test(id));
  const scopes = (Array.isArray(input.readScope) ? input.readScope : [])
    .map(normalizedPath)
    .filter((scope): scope is string => scope !== null);
  if (authorityIds.length === 0 || scopes.length === 0) {
    return { ok: true, graphHints: [], fingerprint: null };
  }

  try {
    const snapshot = await input.client.query(
      `SELECT s.last_published_digest,
              a.node_id, a.authority_ref, a.authority_kind, a.graph_digest, a.status,
              a.metadata->>'source_file' AS source_file
         FROM graphify_build_state s
         LEFT JOIN graph_lifecycle_annotations a
           ON a.project_id = s.project_id
          AND a.graph_digest = s.last_published_digest
          AND a.status = 'active'
          AND a.authority_kind = ANY($2)
          AND a.authority_ref = ANY($3)
        WHERE s.project_id = $1
        ORDER BY a.node_id ASC NULLS LAST
        LIMIT $4`,
      [
        input.lifecycleProjectId,
        [...GRAPHIFY_HINT_AUTHORITY_KINDS],
        authorityIds,
        SELECT_LIMIT,
      ],
    );
    const snapshotRows = snapshot.rows ?? [];
    const digest = snapshotRows[0]?.last_published_digest
      ? String(snapshotRows[0].last_published_digest)
      : '';
    // No publication yet → no structure authority to hint from.
    if (!SHA256_RE.test(digest)) return { ok: true, graphHints: [], fingerprint: null };

    const selectedRows = snapshotRows.filter((row) => row.node_id !== null && row.node_id !== undefined);

    const seen = new Set<string>();
    const hints: TaskCapsuleGraphHint[] = [];
    for (const row of selectedRows) {
      // Defensive re-checks: a lenient client must not widen scope/status.
      if (String(row.status) !== 'active') continue;
      if (String(row.graph_digest) !== digest) continue;
      if (!GRAPHIFY_HINT_AUTHORITY_KINDS.includes(String(row.authority_kind) as never)) continue;
      if (!authorityIds.includes(String(row.authority_ref))) continue;
      const nodeId = String(row.node_id);
      const path = normalizedPath(row.source_file);
      if (!NODE_ID_RE.test(nodeId) || !path || !inScope(path, scopes)) continue;
      if (seen.has(nodeId)) continue;
      seen.add(nodeId);
      hints.push({ graphDigest: digest, nodeId, path });
    }
    hints.sort((left, right) => (left.nodeId < right.nodeId ? -1 : left.nodeId > right.nodeId ? 1 : 0));
    return {
      ok: true,
      graphHints: hints.slice(0, GRAPHIFY_CAPSULE_HINT_MAX),
      fingerprint: { kind: 'graphify', ref: input.lifecycleProjectId, digest },
    };
  } catch {
    return { ok: false, error: 'graphify_capsule_hints_failed' };
  }
}

/**
 * Real assembly seam: build a frozen task capsule whose Graphify hints come
 * ONLY from the published-annotation provider. Caller-supplied `graphHints` and
 * any caller `graphify` fingerprint are replaced, never merged, so a coordinator
 * cannot inject structure claims the published digest does not support.
 */
export async function assembleTaskCapsuleWithGraphHints(input: {
  client: QueryClient;
  lifecycleProjectId: string;
  capsule: TaskCapsuleBuildInput;
}): Promise<TaskCapsuleBuildResult> {
  const hints = await buildGraphifyCapsuleHints({
    client: input.client,
    lifecycleProjectId: input.lifecycleProjectId,
    authorityIds: [
      ...(input.capsule.activeAuthorityIds ?? []),
      ...(input.capsule.acceptanceIds ?? []),
      input.capsule.taskId,
    ],
    readScope: input.capsule.readScope ?? [],
  });
  if (!hints.ok) return hints;
  const fingerprints = (input.capsule.fingerprints ?? []).filter(
    (item) => item?.kind !== 'graphify',
  );
  return buildTaskCapsule({
    ...input.capsule,
    graphHints: hints.graphHints,
    fingerprints: hints.fingerprint ? [...fingerprints, hints.fingerprint] : fingerprints,
  });
}
