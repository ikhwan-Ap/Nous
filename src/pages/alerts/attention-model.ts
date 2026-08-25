// Attention page model — pure, DOM-free projection of the live alerts DTO into
// the operator surfaces (ranked Queue, Map, bounded detail drawer).
//
// The live contract is architecture/src/routes/alerts-routes.ts:
//   GET /api/alerts?severity=&status=&limit=  →  { alerts: Alert[], count }
// and Alert carries ONLY: id, severity, status, source, event_type, summary,
// detail, created_at, acknowledged_by.
//
// The approved mockup additionally shows an authority column ("agent · review"),
// an expected-evidence row, a current pointer and a next safe action. None of
// those has a backing field, so each is projected as an explicit unavailable
// rather than invented. The one derived value that IS honest is the ranking,
// because this module computes it here from severity and recency.

import type { Alert } from '@/types';
import type { MaterialSymbolName } from '@/components/shared/MaterialSymbol';
import type { SolidBadgeVariant } from '@/components/shared/SolidBadge';
import { severityRank, severityVariant, statusVariant } from './alertVisuals';

/** Rendered wherever the alerts contract projects no value at all. */
export const ATTENTION_UNAVAILABLE = 'Unavailable — not projected';

export type AttentionViewKey = 'queue' | 'map';

export interface AttentionView {
  key: AttentionViewKey;
  label: string;
  icon: MaterialSymbolName;
}

/** Queue is the default: the ranked list is the working surface. */
export const ATTENTION_VIEWS: readonly AttentionView[] = [
  { key: 'queue', label: 'Queue', icon: 'notifications' },
  { key: 'map', label: 'Map', icon: 'hub' },
];

const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 60 * MS_PER_MINUTE;
const MS_PER_DAY = 24 * MS_PER_HOUR;

/** A trimmed non-empty string, or null. */
function present(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

/**
 * Age of a recorded timestamp as a compact label.
 * A malformed or absent timestamp is not an age: rendering "NaNm" would present
 * a parse failure as a measurement, so it reports unavailable instead.
 */
export function formatAge(createdAt: string | null | undefined, now: number = Date.now()): string {
  if (!createdAt) return ATTENTION_UNAVAILABLE;
  const ms = new Date(createdAt).getTime();
  if (!Number.isFinite(ms)) return ATTENTION_UNAVAILABLE;
  const diff = now - ms;
  if (diff < 0) return ATTENTION_UNAVAILABLE;
  if (diff < MS_PER_MINUTE) return '<1m';
  if (diff < MS_PER_HOUR) return `${Math.floor(diff / MS_PER_MINUTE)}m`;
  if (diff < MS_PER_DAY) return `${Math.floor(diff / MS_PER_HOUR)}h`;
  return `${Math.floor(diff / MS_PER_DAY)}d`;
}

/** Severity icon, drawn only from the vendored Material Symbol set. */
function severityIcon(severity: Alert['severity']): MaterialSymbolName {
  switch (severity) {
    case 'critical':
      return 'cancel';
    case 'high':
      return 'notifications';
    case 'medium':
      return 'schedule';
    default:
      return 'inventory_2';
  }
}

export interface AttentionRow {
  id: string;
  title: string;
  /** Second line: the recorded detail, else the event type, else nothing. */
  subline: string | null;
  source: string;
  severity: Alert['severity'];
  severityVariant: SolidBadgeVariant;
  status: Alert['status'];
  statusVariant: SolidBadgeVariant;
  icon: MaterialSymbolName;
  age: string;
  /** No owner field exists in the contract, so this is always unavailable. */
  authority: string;
  /** Real DTO field: present only once someone has acknowledged the alert. */
  acknowledgedBy: string | null;
}

/**
 * The ranked attention queue.
 *
 * Ranking is severity first, then most recent — both read from real fields.
 * The sort is applied to a copy so the caller's array is never mutated.
 */
export function attentionQueue(alerts: readonly Alert[], now: number = Date.now()): AttentionRow[] {
  return [...alerts]
    .sort((a, b) => {
      const bySeverity = severityRank(a.severity) - severityRank(b.severity);
      if (bySeverity !== 0) return bySeverity;
      const aTime = new Date(a.created_at).getTime();
      const bTime = new Date(b.created_at).getTime();
      // An unparseable timestamp sorts last rather than poisoning the order.
      if (!Number.isFinite(aTime)) return 1;
      if (!Number.isFinite(bTime)) return -1;
      return bTime - aTime;
    })
    .map((alert) => ({
      id: alert.id,
      title: alert.summary,
      subline: present(alert.detail) ?? present(alert.event_type),
      source: alert.source,
      severity: alert.severity,
      severityVariant: severityVariant(alert.severity),
      status: alert.status,
      statusVariant: statusVariant(alert.status),
      icon: severityIcon(alert.severity),
      age: formatAge(alert.created_at, now),
      // The mockup's "agent · review" / "operator · you" column has no field.
      authority: ATTENTION_UNAVAILABLE,
      acknowledgedBy: present(alert.acknowledged_by),
    }));
}

export interface AttentionMapNode {
  label: string;
  count: number;
  /** Highest severity seen for this source, so the node can carry its tone. */
  variant: SolidBadgeVariant;
}

export interface AttentionMapProjection {
  nodes: AttentionMapNode[];
  total: number;
  /**
   * Always false: the contract carries no task pointer, blocker reference, or
   * expected-evidence reference, so the mockup's task → blocked-by → evidence
   * edges cannot be drawn from live data.
   */
  edgesAvailable: false;
  note: string;
}

/**
 * The Map view: the same loaded alerts grouped by the source that raised them.
 * A grouping, not a graph — see `edgesAvailable`.
 */
export function attentionMap(alerts: readonly Alert[]): AttentionMapProjection {
  const groups = new Map<string, { count: number; rank: number; severity: Alert['severity'] }>();
  for (const alert of alerts) {
    const label = present(alert.source) ?? 'unknown source';
    const existing = groups.get(label);
    const rank = severityRank(alert.severity);
    if (!existing) groups.set(label, { count: 1, rank, severity: alert.severity });
    else {
      existing.count += 1;
      if (rank < existing.rank) {
        existing.rank = rank;
        existing.severity = alert.severity;
      }
    }
  }

  return {
    nodes: [...groups.entries()]
      .sort((a, b) => a[1].rank - b[1].rank || b[1].count - a[1].count)
      .map(([label, group]) => ({
        label,
        count: group.count,
        variant: severityVariant(group.severity),
      })),
    total: alerts.length,
    edgesAvailable: false,
    note:
      'Grouped by the source that raised each alert. The task, blocker, and expected-evidence links are not projected by this contract, so no edge is drawn between them.',
  };
}

export interface AttentionFact {
  label: string;
  value: string;
  /** False when the contract projects nothing for this row. */
  available: boolean;
  mono?: boolean;
}

export interface AttentionDrawer {
  id: string;
  title: string;
  severity: Alert['severity'];
  severityVariant: SolidBadgeVariant;
  status: Alert['status'];
  statusVariant: SolidBadgeVariant;
  icon: MaterialSymbolName;
  facts: AttentionFact[];
}

/**
 * The bounded detail drawer for one selected alert.
 *
 * Every row is either a live DTO field or an explicit unavailable. The drawer
 * is deliberately capped: it is a summary of the recorded alert, not a dump of
 * the object.
 */
export function attentionDrawer(alert: Alert | null, now: number = Date.now()): AttentionDrawer | null {
  if (!alert) return null;

  const unavailable = (label: string): AttentionFact => ({
    label,
    value: ATTENTION_UNAVAILABLE,
    available: false,
  });

  const live = (label: string, value: string | null, mono = false): AttentionFact =>
    value === null ? unavailable(label) : { label, value, available: true, mono };

  const facts: AttentionFact[] = [
    live('Alert ID', present(alert.id), true),
    live('Source', present(alert.source)),
    live('Event type', present(alert.event_type)),
    live('Received', present(alert.created_at)),
    { label: 'Age', value: formatAge(alert.created_at, now), available: true },
    // `detail` is generic free text (the route slices it to 4000 chars and
    // imposes no meaning). Labelling it "Blocked by" would assert a causal
    // relationship the contract never records.
    live('Detail', present(alert.detail)),
    live('Acknowledged by', present(alert.acknowledged_by)),
    {
      // Honest because THIS module computed the order, from these two fields.
      label: 'Ranked because',
      value: `${alert.severity} severity, then most recent first`,
      available: true,
    },
    // Mockup rows with no backing column.
    unavailable('Task / run'),
    unavailable('Expected evidence'),
    unavailable('Current pointer'),
    unavailable('Next safe action'),
  ];

  return {
    id: alert.id,
    title: alert.summary,
    severity: alert.severity,
    severityVariant: severityVariant(alert.severity),
    status: alert.status,
    statusVariant: statusVariant(alert.status),
    icon: severityIcon(alert.severity),
    facts,
  };
}
