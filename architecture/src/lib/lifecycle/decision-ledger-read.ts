// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

/**
 * Direct read-only ratified/superseded decision resolver over `nous_events`.
 *
 * Reads `lifecycle:decision:ratified` events directly from the immutable event
 * log (`nous_events`) for the server-resolved project instead of requiring the
 * background `invalidation` worker lane to have projected
 * `decision_authority_store`. Replays supersession links (`supersedesId`) in
 * ascending event-id order so superseded decisions are NEVER reported as
 * active. Fails closed if the event scan exceeds its hard bound or contains a
 * supersession cycle.
 */
import { withNousEventClient } from '../events/store.js';
import { DECISION_EVENT_CLASS } from './decision-invalidation-worker.js';
import {
  applySupersession,
  DECISION_RATIFIED_EVENT_TYPE,
  detectSupersessionCycle,
  parseRatifiedDecisionPayload,
  type DecisionAuthorityRef,
  type StoredDecisionAuthority,
} from './invalidation.js';
import {
  resolveRegisteredLifecycleProjectId,
  type ProjectIdentityEnv,
} from './project-identity.js';

export const DECISION_LEDGER_SCAN_LIMIT = 500;
export const DECISION_LEDGER_MAX_ACTIVE = 20;
export const DECISION_LEDGER_MAX_SUPERSEDED = 20;
export const DECISION_LEDGER_MAX_ACTIVE_RATIONALE_CHARS = 400;
export const DECISION_LEDGER_MAX_SUPERSEDED_RATIONALE_CHARS = 240;

export type DirectActiveDecision = {
  decisionId: string;
  rationale: string;
  supersedesId: string | null;
  ratifiedAt: string | null;
};

export type DirectSupersededDecision = {
  decisionId: string;
  rationale: string;
  supersededById: string;
  ratifiedAt: string | null;
};

export type LifecycleDecisionsUnavailableReason =
  | 'project_identity_unmapped'
  | 'database_unavailable'
  | 'decision_ledger_scan_limit_exceeded'
  | 'decision_supersession_cycle';

export type LifecycleDecisionsResult =
  | {
      state: 'ready';
      projectSlug: string;
      projectId: string;
      source: 'nous_events_direct';
      active: DirectActiveDecision[];
      superseded: DirectSupersededDecision[];
      totalActive: number;
      totalSuperseded: number;
    }
  | {
      state: 'unavailable';
      reason: LifecycleDecisionsUnavailableReason;
      active: [];
      superseded: [];
    };

export type RawDecisionEventRow = {
  id: string;
  payload: unknown;
  occurredAt?: string | Date | null;
};

type QueryClient = { query(sql: string, params?: unknown[]): Promise<{ rows: any[] }> };

export type LifecycleDecisionsDeps = {
  databaseUrl?: string;
  client?: QueryClient;
  resolveProjectId?: (slug: string) => string | null;
  env?: ProjectIdentityEnv;
};

function toIso(value: unknown): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function clipText(value: string, maxChars: number): string {
  const trimmed = value.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, Math.max(0, maxChars - 3)).trimEnd()}...`;
}

function compareEventIdAsc(left: string, right: string): number {
  const leftNum = /^\d+$/.test(left);
  const rightNum = /^\d+$/.test(right);
  if (leftNum && rightNum) {
    const diff = BigInt(left) - BigInt(right);
    return diff < 0n ? -1 : diff > 0n ? 1 : 0;
  }
  return left < right ? -1 : left > right ? 1 : 0;
}

type ProjectedDecisionRecord = StoredDecisionAuthority & {
  ratifiedAt: string | null;
  /** Event id of the superseding ratification that marked this decision stale. */
  supersededAtEventId: string | null;
};

export type ProjectedDecisionLedgerResult =
  | {
      ok: true;
      active: DirectActiveDecision[];
      superseded: DirectSupersededDecision[];
      totalActive: number;
      totalSuperseded: number;
    }
  | {
      ok: false;
      reason: 'decision_ledger_scan_limit_exceeded' | 'decision_supersession_cycle';
    };

/**
 * Pure replay of `lifecycle:decision:ratified` events into active and
 * superseded decision lists, aligned with `invalidation.ts` /
 * `planDecisionInvalidation` authority rules.
 *
 * Guarantees:
 * - Superseded decisions are NEVER returned in `active`.
 * - Multi-hop supersession chains (D1 <- D2 <- D3) keep only the latest leaf
 *   active and mark every predecessor superseded with its direct successor.
 * - Unknown predecessors (`unknown_predecessor`), double-supersessions
 *   (`predecessor_already_superseded`), self-supersessions, and conflicting
 *   duplicate `decisionId` events (`decision_id_conflict`) are quarantined and
 *   NEVER admitted as active or allowed to corrupt prior authorities.
 * - Any multi-node supersession cycle fails closed (`decision_supersession_cycle`).
 * - Exceeding `DECISION_LEDGER_SCAN_LIMIT` fails closed so a later supersession
 *   beyond the scan window can never leave a stale predecessor looking active.
 * - `superseded` is ordered by the superseding event's `id` descending so newly
 *   superseded older decisions are never evicted from the bounded `[STALE]` list.
 */
export function projectRatifiedDecisionEvents(
  events: readonly RawDecisionEventRow[],
): ProjectedDecisionLedgerResult {
  if (events.length > DECISION_LEDGER_SCAN_LIMIT) {
    return { ok: false, reason: 'decision_ledger_scan_limit_exceeded' };
  }

  const ordered = [...events].sort((left, right) => compareEventIdAsc(left.id, right.id));

  // Pre-check the batch for multi-node supersession cycles (e.g. D-A <-> D-B)
  // before sequential replay so mutual cycles fail closed instead of looking
  // like two independent unknown_predecessor events.
  const firstParsedIds = new Set<string>();
  const cycleRefs: Array<Pick<DecisionAuthorityRef, 'decisionId' | 'supersedesDecisionId'>> = [];
  for (const row of ordered) {
    const parsed = parseRatifiedDecisionPayload(row.payload);
    if (!parsed.ok) continue;
    const { decisionId, supersedesId } = parsed.decision;
    if (firstParsedIds.has(decisionId)) continue;
    firstParsedIds.add(decisionId);
    if (supersedesId !== null && supersedesId !== decisionId) {
      cycleRefs.push({ decisionId, supersedesDecisionId: supersedesId });
    }
  }
  if (detectSupersessionCycle(cycleRefs)) {
    return { ok: false, reason: 'decision_supersession_cycle' };
  }

  const byId = new Map<string, ProjectedDecisionRecord>();
  const authorities: StoredDecisionAuthority[] = [];

  for (const row of ordered) {
    const parsed = parseRatifiedDecisionPayload(row.payload);
    if (!parsed.ok) continue;
    const decision = parsed.decision;

    const existing = byId.get(decision.decisionId);
    if (existing) {
      // Same eventId = idempotent replay; different eventId = decision_id_conflict
      // (quarantined: original ratified authority stays untouched).
      continue;
    }

    if (decision.supersedesId === null) {
      const rec: ProjectedDecisionRecord = {
        decisionId: decision.decisionId,
        eventId: row.id,
        supersedesDecisionId: null,
        supersededByDecisionId: null,
        state: 'active',
        rationale: decision.rationale,
        ratifiedAt: toIso(row.occurredAt),
        supersededAtEventId: null,
      };
      byId.set(rec.decisionId, rec);
      authorities.push(rec);
      continue;
    }

    const applied = applySupersession({
      decisions: authorities,
      edges: [],
      replacement: decision,
      eventId: row.id,
    });
    if (!applied.ok) {
      if (applied.error.startsWith('decision_cycle:')) {
        return { ok: false, reason: 'decision_supersession_cycle' };
      }
      // Deterministic quarantine parity with `planDecisionInvalidation`:
      // unknown_predecessor, predecessor_already_superseded, self_supersession
      // are ignored rather than admitted as active.
      continue;
    }

    const predecessor = byId.get(applied.predecessor.decisionId);
    if (predecessor) {
      predecessor.state = 'superseded';
      predecessor.supersededByDecisionId = applied.replacement.decisionId;
      predecessor.supersededAtEventId = row.id;
    }

    const rec: ProjectedDecisionRecord = {
      ...applied.replacement,
      ratifiedAt: toIso(row.occurredAt),
      supersededAtEventId: null,
    };
    byId.set(rec.decisionId, rec);
    authorities.push(rec);
  }

  const activeRecords: ProjectedDecisionRecord[] = [];
  const supersededRecords: ProjectedDecisionRecord[] = [];
  for (const item of byId.values()) {
    if (item.state === 'active' && item.supersededByDecisionId === null) {
      activeRecords.push(item);
    } else if (item.supersededByDecisionId !== null) {
      supersededRecords.push(item);
    }
  }

  activeRecords.sort((left, right) => compareEventIdAsc(right.eventId, left.eventId));
  supersededRecords.sort((left, right) => {
    const bySupersedeTime = compareEventIdAsc(
      right.supersededAtEventId ?? right.eventId,
      left.supersededAtEventId ?? left.eventId,
    );
    if (bySupersedeTime !== 0) return bySupersedeTime;
    return compareEventIdAsc(right.eventId, left.eventId);
  });

  const activeAll: DirectActiveDecision[] = activeRecords.map((item) => ({
    decisionId: item.decisionId,
    rationale: clipText(item.rationale, DECISION_LEDGER_MAX_ACTIVE_RATIONALE_CHARS),
    supersedesId: item.supersedesDecisionId,
    ratifiedAt: item.ratifiedAt,
  }));

  const supersededAll: DirectSupersededDecision[] = supersededRecords.map((item) => ({
    decisionId: item.decisionId,
    rationale: clipText(item.rationale, DECISION_LEDGER_MAX_SUPERSEDED_RATIONALE_CHARS),
    supersededById: item.supersededByDecisionId as string,
    ratifiedAt: item.ratifiedAt,
  }));

  return {
    ok: true,
    active: activeAll.slice(0, DECISION_LEDGER_MAX_ACTIVE),
    superseded: supersededAll.slice(0, DECISION_LEDGER_MAX_SUPERSEDED),
    totalActive: activeAll.length,
    totalSuperseded: supersededAll.length,
  };
}

export async function readLifecycleDecisions(
  input: { projectSlug: string },
  deps: LifecycleDecisionsDeps = {},
): Promise<LifecycleDecisionsResult> {
  if (deps.resolveProjectId) {
    const injected = deps.resolveProjectId(input.projectSlug);
    if (!injected) {
      return { state: 'unavailable', reason: 'project_identity_unmapped', active: [], superseded: [] };
    }
  }

  const result = await withNousEventClient(async (client): Promise<LifecycleDecisionsResult> => {
    const projectId = deps.resolveProjectId
      ? deps.resolveProjectId(input.projectSlug)
      : await resolveRegisteredLifecycleProjectId(input.projectSlug, client, deps.env ?? process.env);
    if (!projectId) {
      return { state: 'unavailable', reason: 'project_identity_unmapped', active: [], superseded: [] };
    }

    const queryResult = await client.query(
      `SELECT id::text AS id, payload, occurred_at
       FROM nous_events
       WHERE project_id = $1
         AND event_class = $2
         AND event_type = $3
         AND trust_level = 'canonical'
       ORDER BY id ASC
       LIMIT $4`,
      [projectId, DECISION_EVENT_CLASS, DECISION_RATIFIED_EVENT_TYPE, DECISION_LEDGER_SCAN_LIMIT + 1],
    );

    const rows: RawDecisionEventRow[] = (queryResult.rows || []).map((row) => ({
      id: String(row.id ?? ''),
      payload: row.payload,
      occurredAt: row.occurred_at ?? null,
    }));

    const projected = projectRatifiedDecisionEvents(rows);
    if (!projected.ok) {
      return { state: 'unavailable', reason: projected.reason, active: [], superseded: [] };
    }

    return {
      state: 'ready',
      projectSlug: input.projectSlug,
      projectId,
      source: 'nous_events_direct',
      active: projected.active,
      superseded: projected.superseded,
      totalActive: projected.totalActive,
      totalSuperseded: projected.totalSuperseded,
    };
  }, deps.databaseUrl, deps.client);

  if (!result.ok) {
    return { state: 'unavailable', reason: 'database_unavailable', active: [], superseded: [] };
  }
  return result.value;
}
