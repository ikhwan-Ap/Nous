const SEVERITY_BADGE: Record<string, string> = {
  critical: 'badge badge-error',
  high: 'badge badge-warning',
  medium: 'badge badge-warning badge-outline',
  low: 'badge badge-ghost',
  info: 'badge badge-ghost badge-outline',
};

const SEVERITY_COLOR: Record<string, string> = {
  critical: 'text-error',
  high: 'text-warning',
  medium: 'text-yellow-600',
  low: 'text-base-content/50',
  info: 'text-base-content/30',
};

const STATUS_BADGE: Record<string, string> = {
  open: 'badge-error badge-outline',
  acknowledged: 'badge-warning badge-outline',
  resolved: 'badge-success badge-outline',
  dismissed: 'badge-ghost',
  ok: 'badge-success',
  error: 'badge-error',
  warn: 'badge-warning',
  timeout: 'badge-warning',
  success: 'badge-success',
  warning: 'badge-warning',
};

const LEVEL_BADGE: Record<string, string> = {
  success: 'badge-success',
  warning: 'badge-warning',
  error: 'badge-error',
  critical: 'badge-error',
  high: 'badge-warning',
  medium: 'badge-warning badge-outline',
  low: 'badge-ghost',
};

export function severityBadge(severity: string): string {
  return SEVERITY_BADGE[severity] || 'badge badge-ghost';
}

export function severityColor(severity: string): string {
  return SEVERITY_COLOR[severity] || 'text-base-content/50';
}

export function statusBadge(status: string): string {
  return STATUS_BADGE[status] || 'badge-ghost';
}

export function getLevelBadge(level: string): string {
  return LEVEL_BADGE[level] || 'badge-ghost';
}
