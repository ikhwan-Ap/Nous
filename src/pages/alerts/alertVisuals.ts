// Pure, DOM-free helpers for the Attention (Alerts) page.
// Kept separate from index.tsx so behavior is unit-testable with node:test,
// which is the frontend test runner in this workspace (no DOM harness).

import type { Alert } from '@/types';
import type { SolidBadgeVariant } from '@/components/shared/SolidBadge';

export type AlertSeverity = Alert['severity'];
export type AlertStatus = Alert['status'];

/** Solid badge variant for a severity. Truthful, high-contrast mapping. */
export function severityVariant(severity: AlertSeverity): SolidBadgeVariant {
  switch (severity) {
    case 'critical':
      return 'danger';
    case 'high':
      return 'warning';
    case 'medium':
      return 'info';
    case 'low':
      return 'neutral';
  }
}

/** Solid badge variant for a lifecycle status. */
export function statusVariant(status: AlertStatus): SolidBadgeVariant {
  switch (status) {
    case 'open':
      return 'danger';
    case 'acknowledged':
      return 'info';
    case 'resolved':
      return 'success';
    case 'dismissed':
      return 'neutral';
  }
}

/** Ordering weight so the most urgent severities sort first. */
export function severityRank(severity: AlertSeverity): number {
  switch (severity) {
    case 'critical':
      return 0;
    case 'high':
      return 1;
    case 'medium':
      return 2;
    case 'low':
      return 3;
  }
}

/**
 * Client-side text filter over the currently loaded page of alerts.
 * Matches summary, source, or event_type, case-insensitively.
 * An empty/whitespace query returns the input unchanged.
 */
export function filterAlerts(alerts: Alert[], query: string): Alert[] {
  const q = query.trim().toLowerCase();
  if (!q) return alerts;
  return alerts.filter(
    (a) =>
      a.summary.toLowerCase().includes(q) ||
      a.source.toLowerCase().includes(q) ||
      (a.event_type ?? '').toLowerCase().includes(q)
  );
}

export interface AlertKpis {
  open: number;
  acknowledged: number;
  critical: number;
  high: number;
  total: number;
}

/**
 * Counts derived strictly from the loaded page of alerts.
 * These describe what is shown, not a server-side grand total
 * (AlertsResponse carries no total field).
 */
export function deriveKpis(alerts: Alert[]): AlertKpis {
  return {
    open: alerts.filter((a) => a.status === 'open').length,
    acknowledged: alerts.filter((a) => a.status === 'acknowledged').length,
    critical: alerts.filter((a) => a.severity === 'critical').length,
    high: alerts.filter((a) => a.severity === 'high').length,
    total: alerts.length,
  };
}
