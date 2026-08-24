/**
 * Pure view model for the Evidence (artifact registry) operator page.
 *
 * Every function here is total and side-effect free so the page stays a thin
 * renderer and the honesty rules are unit-testable:
 *
 *   1. An absent value renders as the em dash. Nothing is substituted, rounded
 *      into existence, or inferred from a neighbouring field.
 *   2. A capability with no canonical source is reported UNAVAILABLE with the
 *      contract reason. It is never faked with illustrative data.
 *   3. Counts describe the bounded slice the endpoint returned, never a
 *      registry-wide total the API does not expose.
 *
 * Contract under test is the live surface:
 *   architecture/src/routes/artifact-routes.ts
 *   architecture/src/lib/persistence/artifact-query.ts
 */

import type { MaterialSymbolName } from '@/components/shared/MaterialSymbol';
import type { SolidBadgeVariant } from '@/components/shared/SolidBadge';

/** Rendered wherever the service reported no value. Never substituted with 0. */
export const DASH = '—';

/**
 * The list endpoint caps at `limit` and exposes no cursor, page count, or
 * total. Whatever it returns is a bounded slice and must be labelled as one.
 */
export const LIST_LIMIT = 100;

/** Retention inside this window is worth flagging before it lapses. */
export const RETENTION_WARNING_DAYS = 7;

const MS_PER_DAY = 1000 * 60 * 60 * 24;

// ---------------------------------------------------------------------------
// Scalar formatters
// ---------------------------------------------------------------------------

/**
 * A byte count as an operator-readable size.
 * Only a finite number is a measurement; null/undefined/NaN/Infinity are the
 * absence of one and render as the em dash rather than "0 B", which would
 * assert an empty artifact the registry never measured.
 */
export function formatBytes(bytes: number | null | undefined): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return DASH;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export type RetentionTone = 'danger' | 'warning' | 'neutral' | 'none';

export interface RetentionInfo {
  label: string;
  tone: RetentionTone;
}

/**
 * Retention as a label plus the urgency tone the row should carry.
 *
 * A malformed timestamp is indistinguishable from an absent one for rendering
 * purposes: both mean "this deadline is not known", so both yield the em dash.
 * Rendering `NaNd left` would present a parse failure as a measurement.
 */
export function retentionInfo(until: string | null | undefined): RetentionInfo {
  if (!until) return { label: DASH, tone: 'none' };
  const ms = new Date(until).getTime();
  if (!Number.isFinite(ms)) return { label: DASH, tone: 'none' };
  const diff = ms - Date.now();
  if (diff < 0) return { label: 'Expired', tone: 'danger' };
  const days = Math.ceil(diff / MS_PER_DAY);
  return {
    label: days <= 1 ? '< 1d left' : `${days}d left`,
    tone: days <= RETENTION_WARNING_DAYS ? 'warning' : 'neutral',
  };
}

/**
 * An identifier shortened for a dense column while staying recognisable.
 * Short values are returned whole: truncating them would lose identity without
 * saving space.
 */
export function shortId(id: string | null | undefined, head = 12): string {
  if (typeof id !== 'string') return DASH;
  const trimmed = id.trim();
  if (!trimmed) return DASH;
  return trimmed.length <= head ? trimmed : `${trimmed.slice(0, head)}…`;
}

/**
 * A digest shortened head-and-tail. Both ends are kept because operators
 * compare digests by their extremities; a head-only truncation makes two
 * different digests look identical.
 */
export function shortDigest(digest: string | null | undefined): string {
  if (typeof digest !== 'string') return DASH;
  const trimmed = digest.trim();
  if (!trimmed) return DASH;
  if (trimmed.length <= 20) return trimmed;
  return `${trimmed.slice(0, 12)}…${trimmed.slice(-4)}`;
}

/** A timestamp as a short absolute date, or the em dash when unparseable. */
export function formatDate(value: string | null | undefined): string {
  if (!value) return DASH;
  const ms = new Date(value).getTime();
  if (!Number.isFinite(ms)) return DASH;
  return new Date(ms).toLocaleDateString();
}

/** A timestamp as a date and time, for the lifecycle history. */
export function formatDateTime(value: string | null | undefined): string {
  if (!value) return DASH;
  const ms = new Date(value).getTime();
  if (!Number.isFinite(ms)) return DASH;
  return new Date(ms).toLocaleString();
}

/**
 * The digest algorithm and its version as one label.
 * The version is only meaningful beside an algorithm, so a version without one
 * is dropped rather than rendered as a bare number.
 */
export function digestAlgorithmLabel(
  algorithm: string | null | undefined,
  version: string | null | undefined,
): string {
  const algo = typeof algorithm === 'string' ? algorithm.trim() : '';
  if (!algo) return DASH;
  const ver = typeof version === 'string' ? version.trim() : '';
  return ver ? `${algo} v${ver}` : algo;
}

// ---------------------------------------------------------------------------
// Lifecycle state presentation
// ---------------------------------------------------------------------------

/**
 * Display order for the summary chips. States the registry may add later are
 * unknown here, so they sort after the known set rather than being hidden.
 */
export const STATE_ORDER: readonly string[] = [
  'generated',
  'verified',
  'active',
  'promoted',
  'released',
  'superseded',
  'archived',
  'stale',
  'expired',
];

/**
 * The solid badge tone for a lifecycle state.
 * An unrecognised state is neutral: a state this build does not know about
 * must not be coloured as success or danger on a guess.
 */
export function stateVariant(state: string | null | undefined): SolidBadgeVariant {
  switch (state) {
    case 'verified':
    case 'active':
    case 'promoted':
    case 'released':
      return 'success';
    case 'generated':
      return 'info';
    case 'stale':
      return 'warning';
    case 'expired':
      return 'danger';
    case 'superseded':
    case 'archived':
      return 'neutral';
    default:
      return 'neutral';
  }
}

/**
 * The Material Symbol that carries a state's meaning.
 * Drawn only from the vendored set, so no glyph is requested that the local
 * icon module cannot render.
 */
export function stateIcon(state: string | null | undefined): MaterialSymbolName {
  switch (state) {
    case 'verified':
    case 'active':
    case 'promoted':
    case 'released':
      return 'check_circle';
    case 'expired':
      return 'cancel';
    case 'stale':
    case 'generated':
      return 'schedule';
    default:
      return 'inventory_2';
  }
}

/**
 * What a state says about version currency, where the registry state alone
 * proves it. `superseded` is a retired predecessor and `promoted` is current —
 * both are read from the lifecycle state string the API does return. The edge
 * that links the two is NOT exposed, so no predecessor is ever named.
 */
export function lineageNote(state: string | null | undefined): string | null {
  if (state === 'superseded') return 'Retired predecessor version';
  if (state === 'promoted') return 'Current version';
  return null;
}

// ---------------------------------------------------------------------------
// Bounded slice summary
// ---------------------------------------------------------------------------

export interface StateCount {
  state: string;
  count: number;
  variant: SolidBadgeVariant;
  icon: MaterialSymbolName;
}

export interface LedgerSummary {
  /** Rows in the returned slice. Not a registry total. */
  shown: number;
  /** True when the slice is exactly the cap, so more rows may exist. */
  bounded: boolean;
  /** Counts per lifecycle state actually present, in canonical order. */
  states: StateCount[];
  /** Rows whose retention lapses inside the warning window. */
  expiringSoon: number;
}

interface Summarisable {
  lifecycleState: string;
  retentionUntil?: string | null;
}

/**
 * Summarise the returned slice.
 * Every number here is derived from rows actually present; nothing is
 * extrapolated to the registry as a whole.
 */
export function summarise(rows: readonly Summarisable[]): LedgerSummary {
  const counts = new Map<string, number>();
  let expiringSoon = 0;
  for (const row of rows) {
    const state = typeof row.lifecycleState === 'string' && row.lifecycleState.trim()
      ? row.lifecycleState
      : 'unknown';
    counts.set(state, (counts.get(state) ?? 0) + 1);
    if (retentionInfo(row.retentionUntil).tone === 'warning') expiringSoon += 1;
  }

  const known = STATE_ORDER.filter((s) => counts.has(s));
  const unknown = [...counts.keys()].filter((s) => !STATE_ORDER.includes(s)).sort();

  return {
    shown: rows.length,
    bounded: rows.length >= LIST_LIMIT,
    states: [...known, ...unknown].map((state) => ({
      state,
      count: counts.get(state) ?? 0,
      variant: stateVariant(state),
      icon: stateIcon(state),
    })),
    expiringSoon,
  };
}

// ---------------------------------------------------------------------------
// Capabilities the live contract does not back
// ---------------------------------------------------------------------------

export interface CapabilityNote {
  key: 'checklist' | 'map';
  icon: MaterialSymbolName;
  title: string;
  /** Why it is unavailable, stated against the live contract. */
  reason: string;
}

/**
 * Views an evidence page is often expected to offer, and the contract reason
 * each one cannot be drawn here.
 *
 * These stay declared-and-unavailable rather than omitted so an operator can
 * see that the capability was considered and is genuinely absent, instead of
 * wondering whether it is hidden behind a filter. Rendering either of them
 * with sample nodes or sample criteria would put illustrative data on a
 * production evidence surface, which is exactly what must never happen.
 */
export const UNAVAILABLE_CAPABILITIES: readonly CapabilityNote[] = [
  {
    key: 'checklist',
    icon: 'checklist',
    title: 'Verification checklist',
    reason:
      'No acceptance-criteria source is joined to the artifact registry, so no per-artifact checklist can be derived.',
  },
  {
    key: 'map',
    icon: 'hub',
    title: 'Relationship map',
    reason:
      'The artifact detail query does not select a version-lineage edge, so no relationship graph can be drawn.',
  },
];

// ---------------------------------------------------------------------------
// Detail facts
// ---------------------------------------------------------------------------

export interface DetailFact {
  label: string;
  value: string;
  /** Monospace suits identifiers, digests, and paths. */
  mono?: boolean;
  /** A long value spans the full grid instead of one cell. */
  wide?: boolean;
}

interface DetailLike {
  projectSlug?: string | null;
  jobId?: string | null;
  jobType?: string | null;
  sizeBytes?: number | null;
  digest?: string | null;
  digestAlgorithm?: string | null;
  digestAlgorithmVersion?: string | null;
  path?: string | null;
  sourceBranch?: string | null;
  sourceCommit?: string | null;
  generatedBy?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
}

function present(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

/**
 * The fact rows for one artifact's expanded detail.
 *
 * A fact whose source field is absent is DROPPED, not rendered as an em dash:
 * in an expanded panel a list of dashes is noise, and the summary row above
 * already shows the columns that must always hold a slot. `promotedAt` and
 * `url` are permanently null in the mapper (no such columns), so they are not
 * offered as facts at all.
 */
export function detailFacts(detail: DetailLike | null | undefined): DetailFact[] {
  if (!detail) return [];
  const facts: DetailFact[] = [];
  const push = (label: string, value: string | null, opts: { mono?: boolean; wide?: boolean } = {}) => {
    if (value !== null) facts.push({ label, value, ...opts });
  };

  push('Project', present(detail.projectSlug));

  const jobId = present(detail.jobId);
  const jobType = present(detail.jobType);
  // Each half is validated before composition: a null id beside a present type
  // would otherwise render "null (worker_evidence)", a value no field carried.
  push('Job', jobId ? (jobType ? `${jobId} (${jobType})` : jobId) : null, { mono: true });

  const size = typeof detail.sizeBytes === 'number' && Number.isFinite(detail.sizeBytes)
    ? formatBytes(detail.sizeBytes)
    : null;
  push('Size', size);

  const algorithm = digestAlgorithmLabel(detail.digestAlgorithm, detail.digestAlgorithmVersion);
  push('Digest algorithm', algorithm === DASH ? null : algorithm, { mono: true });
  push('Source branch', present(detail.sourceBranch), { mono: true });
  push('Source commit', present(detail.sourceCommit), { mono: true });
  push('Generated by', present(detail.generatedBy));
  push('Created', detail.createdAt ? formatDateTime(detail.createdAt) : null);
  push('Updated', detail.updatedAt ? formatDateTime(detail.updatedAt) : null);
  push('Digest', present(detail.digest), { mono: true, wide: true });
  push('Pointer path', present(detail.path), { mono: true, wide: true });

  return facts;
}

interface EventLike {
  eventType?: string | null;
  fromState?: string | null;
  toState?: string | null;
  actor?: string | null;
  reason?: string | null;
  createdAt?: string | null;
}

export interface HistoryEntry {
  eventType: string;
  when: string;
  transition: string | null;
  actor: string | null;
  reason: string | null;
  variant: SolidBadgeVariant;
  icon: MaterialSymbolName;
}

/**
 * The lifecycle history for the expanded panel, newest first.
 *
 * These come from `artifact_events` and are therefore canonical — this is the
 * one timeline on this page backed by real recorded transitions. The tone is
 * taken from the state the event moved TO, so the history reads with the same
 * colour language as the ledger row.
 */
export function historyEntries(events: readonly EventLike[] | null | undefined): HistoryEntry[] {
  if (!Array.isArray(events)) return [];
  return events
    .map((event) => {
      const from = present(event.fromState);
      const to = present(event.toState);
      return {
        eventType: present(event.eventType) ?? 'event',
        when: formatDateTime(event.createdAt),
        transition: from || to ? `${from ?? DASH} → ${to ?? DASH}` : null,
        actor: present(event.actor),
        reason: present(event.reason),
        variant: stateVariant(to),
        icon: stateIcon(to),
      };
    })
    .reverse();
}
