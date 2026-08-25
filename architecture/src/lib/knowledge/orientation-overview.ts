/**
 * K4 — the production caller that supplies a bounded knowledge overview to the
 * orientation projection lane.
 *
 * THE SEAM THIS CLOSES. `resolveProjectTruth` and `buildKnowledgeOverview` were
 * both complete and proven, and `projectPendingOrientation` has always ACCEPTED
 * a precomputed overview — but nothing in production ever built one. So every
 * live orientation projection published `knowledgeOverview: null` regardless of
 * what the project actually knew, and the K4 producers were reachable only from
 * their own test suites. This module is the missing caller, and it is the whole
 * of the change: no contract moves, no schema is added, no verdict is re-derived.
 *
 * WHY IT LIVES HERE AND NOT IN THE WORKER. The orientation worker is on the
 * SessionStart delivery path, and `NOUS_DEFINITION_OF_DONE.md` K4 requires that
 * path to inject "only a precomputed bounded orientation projection" performing
 * "no evidence scan, Graphify build, distillation, or model call". Its own suite
 * enforces that by refusing any reference to a resolver. The work therefore has
 * to happen somewhere that can afford it — a scheduled lane, before delivery —
 * and that is here. The worker still receives a finished value and still
 * resolves nothing.
 *
 * IT HOLDS NO AUTHORITY OF ITS OWN. Every verdict comes from
 * `resolveProjectTruth` unchanged, and every projection from
 * `buildKnowledgeOverview` unchanged. This module chooses WHICH identities to
 * ask about and nothing else. It ranks nothing, interprets no durable row,
 * re-implements no severity ladder, and cannot report a record better than K3
 * reported it. Its own suite refuses any reference to K3's state vocabulary so a
 * second, driftable copy of that law cannot appear here later.
 *
 * IT IS READ-ONLY. Two statement shapes, both selects: resolve the project
 * scope, then list candidate identities. No write of any kind, no schema act, no
 * cursor, no lock, no new table. It ratifies nothing and publishes nothing —
 * both of those need a reviewer identity, and a scheduled lane minting one for
 * itself is exactly the producer self-PASS the K3 tables refuse.
 *
 * IT IS BOUNDED, AND THE BOUND IS THE LISTING. The candidate listing carries an
 * explicit LIMIT, so the number of resolutions is capped before any of them run
 * rather than trimmed afterwards. The producer's own item and byte caps then
 * bound what survives into the projection, and truncation is disclosed rather
 * than hidden.
 *
 * IT IS DEFAULT-OFF. K4 requires that "nothing in K4 is default-on". Without the
 * explicit flag this function performs no query at all and returns null, which
 * is the exact value orientation already publishes today — so the disabled path
 * is byte-identical to current behavior.
 */

import { withNousEventClient } from '../events/store.js';
import { normalizeProjectSlug } from '../persistence/project-ensure.js';
import { buildKnowledgeOverview, type KnowledgeOverview } from './knowledge-overview.js';
import { resolveProjectTruth, type TruthAnswer } from './truth-resolution.js';

export const K4_ORIENTATION_OVERVIEW_CONTRACT = 'knowledge_orientation_overview/v1' as const;

/**
 * The ceiling on candidate identities considered in one pass.
 *
 * Deliberately larger than the producer's 32-item output cap: the extra headroom
 * is what lets degraded records be COUNTED rather than silently excluded by the
 * listing. A reader who is told "48 considered, 32 authoritative, 16 degraded"
 * is oriented; one shown 32 authoritative records out of an unstated total is
 * misled about how much of the project was actually looked at.
 *
 * It is also the hard bound on work: one resolution runs per listed identity, so
 * capping the listing caps the pass. There is no path here that scans further.
 */
export const ORIENTATION_OVERVIEW_RECORD_MAX = 64;

/** The env flag. Absent or anything but an explicit truth value means off. */
export const ORIENTATION_OVERVIEW_FLAG = 'NOUS_ORIENTATION_KNOWLEDGE_OVERVIEW_ENABLED' as const;

/**
 * Canonical `projects.id` form. Re-checked after resolution as defence in depth:
 * every knowledge table keys by UUID, so a non-uuid scope could only ever raise
 * at the database.
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type QueryClient = {
  query(sql: string, params?: unknown[]): Promise<{ rows: any[]; rowCount?: number }>;
};

export type OrientationOverviewInput = {
  databaseUrl: string;
  /**
   * The lifecycle projection identity. This is intentionally TEXT (for example
   * `life-1` or `nous`), a different namespace from `projects.id`; it is never
   * used to scope a knowledge query or bind the overview body.
   */
  lifecycleProjectId: string;
  /** The E5 identifier space: slug-keyed dependency and authority tables. */
  registeredProjectSlug: string;
  limit?: number;
};

export type ResolvedOrientationKnowledgeOverview = {
  /** The exact accepted K4 body. Never mutated or re-shaped by this caller. */
  overview: KnowledgeOverview;
  /**
   * The slug-resolved `projects.id` that scoped every knowledge read.
   *
   * This binding is scheduler-to-worker input, never manifest/markdown content:
   * it lets the worker prove the body's UUID belongs to the registered durable
   * project while lifecycle projection continues to use its independent TEXT id.
   */
  knowledgeProjectId: string;
  /**
   * True only when the bounded candidate listing returned one extra sentinel
   * beyond the 64 identities resolved into the overview. It names no record and
   * does not alter the builder body; the worker only discloses the bounded scan.
   */
  listingTruncated: boolean;
};

export type OrientationOverviewDeps = {
  client?: QueryClient;
  env?: NodeJS.ProcessEnv;
};

/** The listing reads one sentinel beyond the requested, already-capped work. */
function listingLimitFor(resolutionLimit: number): number {
  return resolutionLimit + 1;
}

/**
 * Whether bounded K4 orientation consumption is explicitly enabled.
 *
 * Mirrors `runtime-state.ts`'s accepted truth-value law rather than inventing a
 * looser one: a flag that admitted more spellings than the surrounding controls
 * would be the one that silently switched a K4 surface on.
 */
export function isOrientationKnowledgeOverviewEnabled(envValue?: string): boolean {
  const raw = (envValue ?? '').trim().toLowerCase();
  return raw === 'true' || raw === '1' || raw === 'yes';
}

const RESOLVE_PROJECT_SQL = 'SELECT id FROM projects WHERE slug = $1 LIMIT 1';

/**
 * The candidate listing: bounded, project-scoped, deterministically ordered.
 *
 * Records are listed WITHOUT consulting publication state on purpose. Filtering
 * to published records here would make this module hold an opinion about what
 * counts as current authority — the exact question `resolveProjectTruth` exists
 * to answer, and the exact place a second authority would take root. An admitted
 * record nobody published resolves to a degraded count, which is the truthful
 * reading: the project recorded an assertion that no review accepted.
 *
 * The ordering is total and depends only on stored values, so the same project
 * state always yields the same candidate window and the same truncation
 * boundary. `knowledge_id` is unique, so ties cannot leave the order engine-
 * dependent.
 *
 * The explicit cast on the scope parameter is the same posture every other
 * knowledge statement takes: an uncast comparison against a `uuid` column leaves
 * resolution to the server, which in a lookup statement reads as "absent".
 */
export const LIST_ORIENTATION_CANDIDATES_SQL = `
  SELECT r.context_id, r.knowledge_kind, r.normalized_local_key, r.knowledge_id
    FROM knowledge_records r
   WHERE r.project_id = $1::uuid
   ORDER BY r.context_id, r.knowledge_kind, r.normalized_local_key, r.knowledge_id
   LIMIT $2::int
`;

/**
 * Build one bounded knowledge overview for a project, or return null.
 *
 * NULL IS A FIRST-CLASS ANSWER, and it is what every unavailable, empty, and
 * failed path returns. The orientation manifest already distinguishes "no
 * overview was projected" from "the field was stripped", and the worker refuses
 * a malformed overview by failing the WHOLE publication. So a half-built body
 * here would not degrade gracefully — it would stop orientation publishing at
 * all. Returning null keeps the lane's existing behavior exactly.
 *
 * The one case that is NOT null is a project whose records exist but could not be
 * read: those become degraded counts with a `blocked` attention state, because a
 * reader must be told the project has knowledge that could not be resolved,
 * never that there is nothing to see.
 */
export async function resolveOrientationKnowledgeOverview(
  input: OrientationOverviewInput,
  deps: OrientationOverviewDeps = {},
): Promise<ResolvedOrientationKnowledgeOverview | null> {
  if (!input || typeof input !== 'object') return null;

  const env = deps.env ?? process.env;
  if (!isOrientationKnowledgeOverviewEnabled(env[ORIENTATION_OVERVIEW_FLAG])) return null;
  if (!input.databaseUrl && !deps.client) return null;

  // Lifecycle identity is intentionally a TEXT namespace, not `projects.id`.
  // It is carried by the outer worker for lifecycle projection/locking only;
  // knowledge scope and body binding begin with the registered slug below.
  if (typeof input.lifecycleProjectId !== 'string' || input.lifecycleProjectId.length === 0) return null;

  // Slug validity is `project-ensure`'s to define, not this module's. A second
  // regex here would fork that authority and could drift into rejecting a slug
  // the registry accepted, making a real project unreachable.
  let slug: string;
  try {
    slug = normalizeProjectSlug(input.registeredProjectSlug);
  } catch {
    return null;
  }
  if (!slug) return null;

  // Callers may request a smaller bounded window; they can never widen beyond
  // the contract cap. One additional LISTING sentinel below detects more records
  // without resolving any more than this validated bound.
  const limit = Math.max(1, Math.min(
    Number.isSafeInteger(input.limit) ? (input.limit as number) : ORIENTATION_OVERVIEW_RECORD_MAX,
    ORIENTATION_OVERVIEW_RECORD_MAX,
  ));

  const outcome = await withNousEventClient(async (client) => {
    // Resolve the trusted scope BEFORE anything is scoped by it.
    const scope = await client.query(RESOLVE_PROJECT_SQL, [slug]);
    const projectId = scope.rows?.[0]?.id ? String(scope.rows[0].id) : '';
    if (!projectId || !UUID_RE.test(projectId)) return null;

    // `projectId` is the durable UUID bound to the registered slug. It is NOT
    // compared to the lifecycle TEXT id: those are intentionally different
    // identifier spaces. The caller returns it privately so the orientation
    // worker can validate the body before dropping identity from delivery.
    const listed = await client.query(
      LIST_ORIENTATION_CANDIDATES_SQL,
      [projectId, listingLimitFor(limit)],
    );
    const candidates = Array.isArray(listed.rows) ? listed.rows : [];
    // A project with no typed knowledge has no overview to publish. An empty
    // body carrying zero counts would look identical to a calm project that
    // genuinely resolved everything, which is a worse answer than absence.
    if (candidates.length === 0) return null;

    // The extra row is a sentinel for disclosure only. Slice BEFORE resolution:
    // it must never become a 65th K3 read or quietly widen work.
    const listingTruncated = candidates.length > limit;
    const rows = candidates.slice(0, limit);
    const answers: TruthAnswer[] = [];
    for (const row of rows) {
      // Bounded to the fixed 64-item window by construction: one resolution per
      // listed identity, with the sentinel excluded above.
      if (answers.length >= limit) break;
      // The stored normalized key is fed back as the lookup key. Normalization
      // is idempotent, so it re-derives the exact identity the row was stored
      // under — and K3 re-checks that derivation against the stored row, so a
      // disagreement fails closed there rather than being assumed away here.
      answers.push(await resolveProjectTruth(client as never, {
        projectId,
        projectSlug: slug,
        contextId: row?.context_id,
        knowledgeKind: row?.knowledge_kind,
        localKey: row?.normalized_local_key,
      }));
    }

    // The producer owns every cap, every guard, and every count from here. A
    // refused build yields null rather than a hand-assembled substitute.
    const built = buildKnowledgeOverview({ projectId, answers });
    return built.ok
      ? { overview: built.value, knowledgeProjectId: projectId, listingTruncated }
      : null;
  }, input.databaseUrl ?? '', deps.client as never);

  // Any failure — an unreachable database, a listing that raised, a client that
  // died mid-pass — is null. Orientation continues to publish without it.
  return outcome.ok ? outcome.value : null;
}
