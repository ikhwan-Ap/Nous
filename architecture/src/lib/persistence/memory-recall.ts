  /**
   * Nous memory recall — recall, status, and forget APIs.
   *
   * Contracts: memory_recall/v1, memory_status/v1,
   *            memory_forget_plan/v1, memory_forget_apply/v1
   *
   * This file owns recall/status/forget types and APIs, decision authority
   * gating/annotations, query/result mapping, and outbox status query.
   * Shared helpers/types are imported from memory-records.js.
   */

  import { resolveRegisteredLifecycleProjectId } from '../lifecycle/project-identity.js';
  import {
    clampLimit,
    forgetDisabledReject,
    gateDecisionRows,
    hitsFromRows,
    isMemoryForgetEnabled,
    loadPriorDecisionFingerprints,
    MEMORY_CONTINUITY_NOTES,
    MEMORY_FORGET_APPLY_CONTRACT,
    MEMORY_FORGET_PLAN_CONTRACT,
    MEMORY_RECALL_CONTRACT,
    MEMORY_RECALL_SCAN_CAP,
    MEMORY_STATUS_CONTRACT,
    MEMORY_STATUS_LAST_N,
    readProjectDecisionAuthorities,
    selectForgetCandidates,
    withDbClient,
    type DecisionAuthorityAnnotation,
    type MemoryDbFail,
    type MemoryHitView,
    type MemoryHybridDeps,
    type MemoryKind,
    type MemoryQueryClient,
  } from './memory-records.js';

  /**
   * Slug → lifecycle project id for the decision-authority gate.
   *
   * An unresolved slug must stay `null`. Coercing it to `''` used to read the
   * authority store under an empty global identity, which both crosses the
   * project boundary and reports as `missing_project_id` — indistinguishable
   * from a real outage. Callers keep the two cases separately annotated.
   */
  async function resolveMemoryLifecycleProjectId(
    projectSlug: string,
    deps: MemoryHybridDeps,
    client: MemoryQueryClient,
  ): Promise<string | null> {
    if (deps.resolveLifecycleProjectId) return deps.resolveLifecycleProjectId(projectSlug);
    return resolveRegisteredLifecycleProjectId(projectSlug, client);
  }

  /** Distinct from an authority-store outage: identity itself is unknown. */
  function unmappedIdentityNote(projectSlug: string, surface: string): string {
    return `Excluded decision-class hit(s): "${projectSlug}" has no registered lifecycle project identity — decision authority cannot be verified, so ${surface} are continuity only, never current authority proof.`;
  }

  export type MemoryRecallInput = {
    query?: string;
    projectSlug?: string;
    kind?: MemoryKind | 'any';
    sessionId?: string;
    limit?: number;
    includeForgotten?: boolean;
    /**
     * Explicit historical recall: superseded decision hits may be returned with a
     * bounded structured supersession annotation (requestedId, isActive=false,
     * supersededByDecisionId, active authority id/rationale, predecessor chain).
     * Unknown decision IDs remain excluded.
     */
    includeSupersededDecisionAuthority?: boolean;
  };

  export type MemoryStatusInput = {
    projectSlug?: string;
    /** Latest N decisions/briefings. Default 5, max 20. */
    lastN?: number;
  };

  export type MemoryForgetInput = {
    projectSlug?: string;
    recordIds?: string[];
    olderThanDays?: number;
    kind?: MemoryKind | 'any';
    dryRun?: boolean;
  };

  export async function memoryRecall(
    input: MemoryRecallInput,
    deps: MemoryHybridDeps,
  ): Promise<
    | {
        ok: true;
        contract: typeof MEMORY_RECALL_CONTRACT;
        hits: MemoryHitView[];
        hitCount: number;
        notes: string[];
        /** Explicit: recall hits are NOT PASS proof */
        mayTreatAsPassProof: false;
        db: { status: 'ok'; note: string };
      }
    | MemoryDbFail
  > {
    const projectSlug = (input.projectSlug?.trim() || deps.defaultProjectSlug).slice(0, 80);
    const limit = clampLimit(input.limit, 10, 50);
    const query = typeof input.query === 'string' ? input.query.trim().slice(0, 500) : '';
    const kind = input.kind === 'turn' || input.kind === 'checkpoint' ? input.kind : 'any';
    const sessionId = input.sessionId?.trim()?.slice(0, 200) || null;
    const includeForgotten = input.includeForgotten === true;
    const includeSupersededDecisionAuthority = input.includeSupersededDecisionAuthority === true;

    return withDbClient(deps, MEMORY_RECALL_CONTRACT, async (client) => {
      const clauses = ['project_slug = $1'];
      if (!includeForgotten) clauses.push('forgotten_at IS NULL');
      if (kind !== 'any') clauses.push(`kind = $2`);
      if (sessionId) clauses.push(`session_id = $${kind !== 'any' ? 3 : 2}`);
      if (query) clauses.push(`content ILIKE $${(kind !== 'any' ? 3 : 2) + (sessionId ? 1 : 0)} ESCAPE '\\'`);
      const where = clauses.join(' AND ');
      const paramCount = 1 + (kind !== 'any' ? 1 : 0) + (sessionId ? 1 : 0) + (query ? 1 : 0);
      const baseParams = () => {
        const params: unknown[] = [projectSlug];
        if (kind !== 'any') params.push(kind);
        if (sessionId) params.push(sessionId);
        if (query) params.push(`%${query.replace(/[%_]/g, '\\$&')}%`);
        return params;
      };

      // Bounded deterministic overfetch/page: keep scanning (excluding gated
      // decision rows) until we have `limit` eligible hits or the hard cap is hit.
      const scanCap = Math.min(MEMORY_RECALL_SCAN_CAP, Math.max(limit * 8, limit + 16));
      const collected: any[] = [];
      const collectedIds = new Set<string>();
      const collectedAnnotations = new Map<string, DecisionAuthorityAnnotation>();
      let excludedDecisions = 0;
      let offset = 0;
      let hitScanCap = false;

      // Single authority snapshot for the whole recall: read once, then feed the
      // same snapshot into every page gate. This keeps one consistent gating
      // authority across pages (no N+1, no cross-page drift) and lets us emit
      // exactly one aggregated warning for the whole recall.
      const lifecycleProjectId = await resolveMemoryLifecycleProjectId(projectSlug, deps, client);
      // Unmapped identity never reaches the authority store: an empty project id
      // is not a global scope, it is an unanswerable question. Fail closed with
      // its own annotation instead of borrowing the outage message.
      const authorityRead = lifecycleProjectId
        ? await readProjectDecisionAuthorities({ projectId: lifecycleProjectId, client })
        : null;
      const authorities = authorityRead?.ok
        ? authorityRead.authorities
        : null;
      const gateWarnings: string[] = authorityRead === null
        ? [unmappedIdentityNote(projectSlug, 'hits')]
        : authorityRead.ok
          ? []
          : [
              `Excluded decision-class hit(s): decision authority lookup failed (${authorityRead.error}) — memory is continuity only, not current authority proof.`,
            ];

      while (collected.length < limit && offset < scanCap) {
        const fetch = Math.min(Math.max(limit, limit * 2 - collected.length), scanCap - offset);
        const params = [...baseParams(), fetch, offset];
        const sql = `
          SELECT * FROM memory_records
          WHERE ${where}
          ORDER BY created_at DESC, id DESC
          LIMIT $${paramCount + 1}
          OFFSET $${paramCount + 2}
        `;
        const page = (await client.query(sql, params)).rows ?? [];
        if (page.length === 0) break;

        // The pre-read authority snapshot is reused for every page — never per-page.
        const gate = await gateDecisionRows({
          rows: page,
          authorities,
          includeSupersededDecisionAuthority,
        });
        excludedDecisions += gate.excluded;
        for (const row of gate.rows) {
          const id = String(row.id);
          if (collectedIds.has(id)) continue;
          collectedIds.add(id);
          collected.push(row);
          if (collected.length >= limit) break;
        }
        if (gate.annotations) {
          for (const [id, annotation] of gate.annotations) {
            if (!collectedAnnotations.has(id)) collectedAnnotations.set(id, annotation);
          }
        }
        offset += page.length;
        if (offset >= scanCap && collected.length < limit) hitScanCap = true;
      }

      if (authorityRead?.ok && excludedDecisions > 0) {
        gateWarnings.push(
          `Excluded ${excludedDecisions} decision-class hit(s): extracted authority ID(s) not resolvable as active — memory recall does not serve superseded/unknown decision continuity.`,
        );
      }

      const rows = collected;
      const hitIds = rows.map((r: any) => String(r.id));
      // Prior decisions outside this page (older) for accurate isNewDecision when metadata missing
      const priorOutside = await loadPriorDecisionFingerprints(client, projectSlug, hitIds);
      // Remove fingerprints that only appear inside the page — hitsFromRows rebuilds chronologically
      let hitsRaw = hitsFromRows(rows, priorOutside);
      if (collectedAnnotations.size > 0) {
        hitsRaw = hitsRaw.map((h) => {
          const annotation = collectedAnnotations.get(h.id);
          return annotation ? { ...h, decisionAuthority: annotation } : h;
        });
      }
      const hits = hitsRaw.map((h, i) => ({ ...h, score: Math.max(0, 1 - i * 0.02) }));

      return {
        ok: true as const,
        contract: MEMORY_RECALL_CONTRACT,
        hits,
        hitCount: hits.length,
        notes: [
          MEMORY_CONTINUITY_NOTES,
          'Recall returns concise hits + refs only — evidence blobs are not merged.',
          'Default agents must NOT treat hits as PASS / completion proof.',
          'Use recordClass + lastDecisions/lastBriefings (memory_status) for "apa sebelumnya".',
          ...gateWarnings,
          ...(hitScanCap
            ? [`Recall scan cap (${scanCap} rows) reached before filling the requested limit of ${limit}; ${hits.length} eligible hit(s) returned.`]
            : []),
          ...(includeSupersededDecisionAuthority
            ? ['includeSupersededDecisionAuthority=true: superseded decision hits are annotated with active authority + predecessor chain; treat as historical, not current.']
            : []),
        ],
        mayTreatAsPassProof: false as const,
        db: { status: 'ok' as const, note: 'db: ok' },
      };
    });
  }

  export async function memoryStatus(
    input: MemoryStatusInput,
    deps: MemoryHybridDeps,
  ): Promise<
    | {
        ok: true;
        contract: typeof MEMORY_STATUS_CONTRACT;
        projectSlug: string;
        counts: {
          turns: number;
          checkpoints: number;
          forgotten: number;
          totalActive: number;
        };
        outbox: {
          queued: number;
          sent: number;
          failed: number;
          lagMs: number | null;
          oldestQueuedAt: string | null;
        };
        /** Latest decision-class records (prefer checkpoints) for quick "apa sebelumnya" */
        lastDecisions: MemoryHitView[];
        /** Latest briefing-class records */
        lastBriefings: MemoryHitView[];
        forgetEnabled: boolean;
        notes: string[];
        mayTreatAsPassProof: false;
        db: { status: 'ok'; note: string };
      }
    | MemoryDbFail
  > {
    const projectSlug = (input.projectSlug?.trim() || deps.defaultProjectSlug).slice(0, 80);
    const forgetEnabled = isMemoryForgetEnabled(process.env, deps.forgetEnabled);
    const lastN = clampLimit(input.lastN, MEMORY_STATUS_LAST_N, 20);

    return withDbClient(deps, MEMORY_STATUS_CONTRACT, async (client) => {
      const countsRes = await client.query(
        `SELECT
          COUNT(*) FILTER (WHERE kind = 'turn' AND forgotten_at IS NULL)::int AS turns,
          COUNT(*) FILTER (WHERE kind = 'checkpoint' AND forgotten_at IS NULL)::int AS checkpoints,
          COUNT(*) FILTER (WHERE forgotten_at IS NOT NULL)::int AS forgotten,
          COUNT(*) FILTER (WHERE forgotten_at IS NULL)::int AS total_active
        FROM memory_records
        WHERE project_slug = $1`,
        [projectSlug],
      );
      const c = countsRes.rows[0] || {};

      const outboxRes = await client.query(
        `SELECT
          COUNT(*) FILTER (WHERE o.status = 'queued')::int AS queued,
          COUNT(*) FILTER (WHERE o.status = 'sent')::int AS sent,
          COUNT(*) FILTER (WHERE o.status = 'failed')::int AS failed,
          MIN(o.created_at) FILTER (WHERE o.status = 'queued') AS oldest_queued
        FROM memory_outbox o
        INNER JOIN memory_records r ON r.id = o.record_id
        WHERE r.project_slug = $1`,
        [projectSlug],
      );
      const o = outboxRes.rows[0] || {};
      const oldestQueuedAt = o.oldest_queued ? new Date(o.oldest_queued).toISOString() : null;
      const now = (deps.now ?? (() => new Date))();
      const lagMs =
        oldestQueuedAt != null ? Math.max(0, now.getTime() - new Date(oldestQueuedAt).getTime()) : null;

      // Fetch a window of recent active records; classify in JS (covers heuristic + metadata).
      const recentRes = await client.query(
        `SELECT * FROM memory_records
        WHERE project_slug = $1 AND forgotten_at IS NULL
        ORDER BY created_at DESC
        LIMIT $2`,
        [projectSlug, Math.min(100, lastN * 10)],
      );
      const prior = await loadPriorDecisionFingerprints(
        client,
        projectSlug,
        recentRes.rows.map((r: any) => String(r.id)),
      );

      // Gate lastDecisions through the same active-only authority check used by
      // recall; briefings are non-decision and are never dropped here. The
      // authority snapshot is read once for the whole status call and reused.
      const lifecycleProjectId = await resolveMemoryLifecycleProjectId(projectSlug, deps, client);
      const authorityRead = lifecycleProjectId
        ? await readProjectDecisionAuthorities({ projectId: lifecycleProjectId, client })
        : null;
      const authorities = authorityRead?.ok
        ? authorityRead.authorities
        : null;
      const gate = await gateDecisionRows({
        rows: recentRes.rows,
        authorities,
        includeSupersededDecisionAuthority: false,
      });
      const recentHits = hitsFromRows(gate.rows, prior);

      const eligibleDecisions = recentHits.filter((h) => h.recordClass === 'decision');
      const lastDecisions = eligibleDecisions.slice(0, lastN);
      const lastBriefings = recentHits
        .filter((h) => h.recordClass === 'briefing')
        .slice(0, lastN);

      return {
        ok: true as const,
        contract: MEMORY_STATUS_CONTRACT,
        projectSlug,
        counts: {
          turns: Number(c.turns || 0),
          checkpoints: Number(c.checkpoints || 0),
          forgotten: Number(c.forgotten || 0),
          totalActive: Number(c.total_active || 0),
        },
        outbox: {
          queued: Number(o.queued || 0),
          sent: Number(o.sent || 0),
          failed: Number(o.failed || 0),
          lagMs,
          oldestQueuedAt,
        },
        lastDecisions,
        lastBriefings,
        forgetEnabled,
        notes: [
          MEMORY_CONTINUITY_NOTES,
          'Outbox lag is for fan-out observability; V1 target=postgres.',
          'lastDecisions/lastBriefings are continuity snapshots — not PASS proof.',
          ...(authorityRead?.ok && gate.excluded > 0
            ? [`Excluded ${gate.excluded} decision-class hit(s): extracted authority ID(s) not resolvable as active — memory recall does not serve superseded/unknown decision continuity.`]
            : []),
          ...(authorityRead === null
            ? [unmappedIdentityNote(projectSlug, 'lastDecisions')]
            : []),
          ...(authorityRead !== null && !authorityRead.ok
            ? [`Excluded decision-class hit(s): decision authority lookup failed (${authorityRead.error}) — lastDecisions are continuity only, not current authority proof.`]
            : []),
          ...(authorityRead?.ok && gate.excluded > 0
            ? [`lastDecisions underfilled: ${eligibleDecisions.length} eligible decision hit(s) after authority gating in the recent window.`]
            : []),
          ...(authorityRead === null
            ? [`lastDecisions underfilled: "${projectSlug}" has no registered lifecycle project identity.`]
            : []),
          ...(authorityRead !== null && !authorityRead.ok
            ? [`lastDecisions underfilled: authority lookup failed — ${authorityRead.error}`]
            : []),
        ],
        mayTreatAsPassProof: false as const,
        db: { status: 'ok' as const, note: 'db: ok' },
      };
    });
  }

  export async function memoryForgetPlan(
    input: MemoryForgetInput,
    deps: MemoryHybridDeps,
  ): Promise<
    | {
        ok: true;
        contract: typeof MEMORY_FORGET_PLAN_CONTRACT;
        forgetEnabled: true;
        candidates: Array<{ id: string; kind: MemoryKind; createdAt: string }>;
        candidateCount: number;
        notes: string[];
        db: { status: 'ok'; note: string };
      }
    | (MemoryDbFail & { reason?: string; forgetEnabled?: boolean })
  > {
    if (!isMemoryForgetEnabled(process.env, deps.forgetEnabled)) {
      return forgetDisabledReject(MEMORY_FORGET_PLAN_CONTRACT);
    }

    const projectSlug = (input.projectSlug?.trim() || deps.defaultProjectSlug).slice(0, 80);

    return withDbClient(deps, MEMORY_FORGET_PLAN_CONTRACT, async (client) => {
      const candidates = await selectForgetCandidates(client, input, projectSlug);
      return {
        ok: true as const,
        contract: MEMORY_FORGET_PLAN_CONTRACT,
        forgetEnabled: true as const,
        candidates,
        candidateCount: candidates.length,
        notes: [
          MEMORY_CONTINUITY_NOTES,
          'Plan only — no records changed. Call memory_forget_apply with same selectors to soft-delete (forgotten_at).',
          candidates.length === 0
            ? 'No candidates: provide recordIds[] and/or olderThanDays>0.'
            : `${candidates.length} candidate(s) would be soft-forgotten.`,
        ],
        db: { status: 'ok' as const, note: 'db: ok' },
      };
    });
  }

  export async function memoryForgetApply(
    input: MemoryForgetInput,
    deps: MemoryHybridDeps,
  ): Promise<
    | {
        ok: true;
        contract: typeof MEMORY_FORGET_APPLY_CONTRACT;
        forgetEnabled: true;
        forgottenIds: string[];
        forgottenCount: number;
        notes: string[];
        db: { status: 'ok'; note: string };
      }
    | (MemoryDbFail & { reason?: string; forgetEnabled?: boolean })
  > {
    if (!isMemoryForgetEnabled(process.env, deps.forgetEnabled)) {
      return forgetDisabledReject(MEMORY_FORGET_APPLY_CONTRACT);
    }

    const projectSlug = (input.projectSlug?.trim() || deps.defaultProjectSlug).slice(0, 80);
    const now = (deps.now ?? (() => new Date))();

    return withDbClient(deps, MEMORY_FORGET_APPLY_CONTRACT, async (client) => {
      const candidates = await selectForgetCandidates(client, input, projectSlug);
      if (candidates.length === 0) {
        return {
          ok: true as const,
          contract: MEMORY_FORGET_APPLY_CONTRACT,
          forgetEnabled: true as const,
          forgottenIds: [],
          forgottenCount: 0,
          notes: [
            MEMORY_CONTINUITY_NOTES,
            'No matching active records; nothing changed. Provide recordIds[] and/or olderThanDays>0.',
          ],
          db: { status: 'ok' as const, note: 'db: ok — noop' },
        };
      }

      const ids = candidates.map((c) => c.id);
      await client.query(
        `UPDATE memory_records
        SET forgotten_at = $1, updated_at = $1
        WHERE id = ANY($2::text[]) AND forgotten_at IS NULL`,
        [now.toISOString(), ids],
      );

      return {
        ok: true as const,
        contract: MEMORY_FORGET_APPLY_CONTRACT,
        forgetEnabled: true as const,
        forgottenIds: ids,
        forgottenCount: ids.length,
        notes: [
          MEMORY_CONTINUITY_NOTES,
          `Soft-forgot ${ids.length} record(s) (forgotten_at set; rows retained for audit).`,
        ],
        db: { status: 'ok' as const, note: `db: ok — soft-forgot ${ids.length}` },
      };
    });
  }
