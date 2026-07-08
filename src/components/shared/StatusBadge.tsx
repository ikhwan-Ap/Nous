// StatusBadge - Status indicator badge
// Used by: Health, Workers, Control Room, Alerts

import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';

type StatusVariant =
  | 'success'
  | 'warning'
  | 'error'
  | 'info'
  | 'neutral'
  | 'active'
  | 'inactive';

interface StatusBadgeProps {
  status: string;
  variant?: StatusVariant;
  className?: string;
}

const variantStyles: Record<StatusVariant, string> = {
  success: 'bg-emerald-500/10 text-emerald-600 border-emerald-500/30',
  warning: 'bg-amber-500/10 text-amber-600 border-amber-500/30',
  error: 'bg-destructive/10 text-destructive border-destructive/30',
  info: 'bg-primary/10 text-primary border-primary/30',
  neutral: 'bg-muted text-muted-foreground border-border',
  active: 'bg-emerald-500/10 text-emerald-600 border-emerald-500/30',
  inactive: 'bg-muted text-muted-foreground border-border',
};

// Auto-detect variant from status string
function detectVariant(status: string): StatusVariant {
  const s = status.toLowerCase();
  if (['ok', 'healthy', 'online', 'active', 'running', 'safe', 'passed'].includes(s))
    return 'success';
  if (['warn', 'warning', 'slow', 'degraded'].includes(s)) return 'warning';
  if (['error', 'fail', 'failed', 'offline', 'down', 'critical', 'unsafe'].includes(s))
    return 'error';
  if (['info', 'pending', 'queued'].includes(s)) return 'info';
  if (['inactive', 'disabled', 'stopped'].includes(s)) return 'inactive';
  return 'neutral';
}

export function StatusBadge({
  status,
  variant,
  className,
}: StatusBadgeProps) {
  const v = variant || detectVariant(status);

  return (
    <Badge
      variant="outline"
      className={cn('font-medium', variantStyles[v], className)}
    >
      <span className="w-1.5 h-1.5 rounded-full mr-1.5 bg-current opacity-70" />
      {status}
    </Badge>
  );
}
