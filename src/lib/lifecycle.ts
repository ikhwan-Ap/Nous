export interface LifecycleOverview {
  projectSlug: string;
  projectId: string;
  cursor: { lastEventId: string; updatedAt: string | null };
  planCount: number;
  plans: Array<{
    planId: string;
    planVersion: string;
    state: string;
    requirementCount: number;
    acceptance: { total: number; verified: number; open: number };
  }>;
  tasks: {
    total: number;
    byStatus: Record<string, number>;
    open: Array<{ taskId: string; planId: string; planVersion: string; status: string }>;
  };
  mainResume: {
    rendererVersion: string;
    summary: string;
    summaryTruncated: boolean;
    digest: string;
    sourceDigest: string;
    tokens: number;
    publishedEventId: string;
    publishedAt: string;
  } | null;
  coordinator:
    | { status: 'none' }
    | {
      status: 'active';
      planId: string;
      planVersion: string;
      runId: string;
      generation: number;
      leaseEpoch: number;
      leaseLive: boolean;
      leaseExpiresAt: string | null;
      planDigest: string;
    };
  capabilities: {
    ratifiedDecisions: 'unavailable';
    evidenceVerification: 'unavailable';
    workerLastRun: 'unavailable';
  };
}

export type LifecycleOverviewResponse =
  | { state: 'ready'; overview: LifecycleOverview }
  | { state: 'unavailable'; reason: string };

export interface LifecycleSnapshot {
  health: { status?: string } | null;
  alerts: Array<{ id?: string }> | null;
  /** null when the overview request itself failed. */
  lifecycle: LifecycleOverviewResponse | null;
}

export interface SafeAction {
  label: string;
  to?: string;
}

const BLOCKED_TASK_STATUSES = new Set(['blocked']);
const TERMINAL_TASK_STATUSES = new Set(['done', 'cancelled', 'completed']);

export function lifecycleTaskSummary(
  lifecycle: LifecycleOverviewResponse | null,
): { total: number; open: number; blocked: number } | null {
  if (!lifecycle || lifecycle.state !== 'ready') return null;
  const { tasks } = lifecycle.overview;
  const blocked = tasks.byStatus.blocked ?? 0;
  // Prefer byStatus aggregates when available; fall back to bounded open list.
  const byStatusKeys = Object.keys(tasks.byStatus);
  if (byStatusKeys.length > 0) {
    const terminal = Object.entries(tasks.byStatus)
      .filter(([k]) => TERMINAL_TASK_STATUSES.has(k))
      .reduce((sum, [, v]) => sum + v, 0);
    return { total: tasks.total, open: Math.max(0, tasks.total - terminal), blocked };
  }
  // ponytail: server sent no byStatus breakdown — fall back to bounded open list.
  // Replace with aggregate-only once all Nous versions ship byStatus.
  return {
    total: tasks.total,
    open: tasks.open.length,
    blocked: tasks.open.filter((task) => BLOCKED_TASK_STATUSES.has(task.status)).length,
  };
}

export function nextSafeAction(snapshot: LifecycleSnapshot): SafeAction {
  if (!snapshot.health) return { label: 'Complete local setup: start Nous service and verify connection.' };
  if (snapshot.alerts === null) return { label: 'Open alerts is unavailable; verify the projected service state.' };
  if (snapshot.alerts.length > 0) return { label: 'Review open decisions and alerts.', to: '/alerts' };
  if (!snapshot.lifecycle) return { label: 'Lifecycle overview is unavailable; verify the Nous service.' };
  if (snapshot.lifecycle.state === 'unavailable') {
    return { label: `Lifecycle overview is unavailable (${snapshot.lifecycle.reason}); resolve it before acting.` };
  }
  // ponytail: no lifecycle task page exists yet, so these actions state the
  // work without a clickable link. Add `to` once a real lifecycle task route ships.
  const summary = lifecycleTaskSummary(snapshot.lifecycle);
  if (summary && summary.blocked > 0) {
    return { label: 'Resolve blocked lifecycle tasks in the current plan.' };
  }
  if (summary && summary.open > 0) return { label: 'Continue the open lifecycle tasks in the current plan.' };
  return { label: 'Review current evidence before claiming completion.', to: '/evidence' };
}

/**
 * POST /api/project with the confirm handshake. Local project state must only be
 * committed when the service reports `switched`.
 */
export async function switchProjectWithConfirm(
  slug: string,
  post: (url: string, body: unknown) => Promise<unknown>,
): Promise<{ ok: true; slug: string } | { ok: false; error: string }> {
  try {
    const result = await post('/api/project', { slug, confirm: true }) as { switched?: boolean };
    if (result?.switched !== true) return { ok: false, error: 'project switch was not confirmed by the service.' };
    return { ok: true, slug };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'project switch failed.' };
  }
}

/** Registered project entry with a durable id mapping. */
export interface RegisteredProject {
  slug: string;
  id?: string;
}

/**
 * Resolve a project slug to a stable id from registered mappings.
 * Returns null when no mapping exists, meaning the project cannot be
 * addressed via the lifecycle API. Never assumes slug === id.
 */
export function resolveProjectId(
  slug: string,
  registered: RegisteredProject[],
): string | null {
  const entry = registered.find((p) => p.slug === slug);
  if (!entry || !entry.id) return null;
  return entry.id;
}

/**
 * Staleness threshold for lifecycle projections (compile-time constant).
 * ponytail: 5-minute threshold for the control plane. Make configurable
 * only when a real ops dashboard demands it.
 */
export const PROJECTION_STALE_MS = 5 * 60 * 1000;

/** Determines whether a projection's updated_at timestamp is fresh, stale, or unknown. */
export function projectionAgeState(
  updatedAt: string | null,
  now: Date,
): 'fresh' | 'stale' | 'unknown' {
  if (!updatedAt) return 'unknown';
  const age = now.getTime() - new Date(updatedAt).getTime();
  if (isNaN(age)) return 'unknown';
  return age <= PROJECTION_STALE_MS ? 'fresh' : 'stale';
}

/**
 * Lifecycle workspace projection checklist entry shape as projected to consumers.
 */
export interface WorkspaceChecklistEntry {
  planId: string;
  planVersion: string;
  acceptanceId: string;
  requirementId: string;
  required: boolean;
  verificationOwner: 'agent_verifiable' | 'operator_required';
  status: string;
  closure: 'open' | 'candidate';
  closureReason: string;
  candidateEvidenceRefs?: Array<{ uri: string; trust: string; freshness: string; durable: boolean; maySupportCurrentState: boolean }>;
  isCandidate: boolean;
  isVerified: boolean;
}

export interface WorkspaceProjectionPayload {
  project: { slug: string; id: string };
  cursor: { lastEventId: string; updatedAt: string | null };
  tasks: Array<Record<string, unknown>>;
  dependsOn: Array<Record<string, unknown>>;
  checklist: Array<{
    planId: string;
    planVersion: string;
    acceptanceId: string;
    requirementId: string;
    required: boolean;
    verificationOwner: 'agent_verifiable' | 'operator_required';
    status: string;
    closure: 'open' | 'candidate';
    closureReason: string;
    candidateEvidenceRefs?: Array<{ uri: string; trust: string; freshness: string; durable: boolean; maySupportCurrentState: boolean }>;
  }>;
  truncation: {
    plans: { truncated: boolean; omitted: number };
    tasks: { truncated: boolean; omitted: number };
    dependsOn: { truncated: boolean; omitted: number };
    checklist: { truncated: boolean; omitted: number };
  };
  capabilities: {
    orchestrationSubmission:
      | { state: 'ready'; plans: Array<{ planId: string; planVersion: string; runId: string; generation: number }> }
      | { state: 'unavailable'; reason: string };
    evidenceExistence: { state: 'unavailable'; reason: string };
  };
}

export function mapWorkspaceProjectionToChecklist(
  projection: WorkspaceProjectionPayload,
): WorkspaceChecklistEntry[] {
  return projection.checklist.map((item) => ({
    ...item,
    isCandidate: item.closure === 'candidate',
    // Candidate closure is NEVER accepted/verified closed: evidence existence is unverified.
    isVerified: false,
  }));
}
