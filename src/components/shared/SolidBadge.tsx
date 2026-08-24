import { cn } from '@/lib/utils';

export type SolidBadgeVariant = 'success' | 'danger' | 'warning' | 'info' | 'neutral';

const variantClassName: Record<SolidBadgeVariant, string> = {
  success: 'bg-emerald-600 text-white',
  danger: 'bg-red-600 text-white',
  warning: 'bg-amber-400 text-slate-950',
  info: 'bg-cyan-400 text-slate-950',
  neutral: 'bg-slate-600 text-white',
};

export interface SolidBadgeProps {
  children: React.ReactNode;
  variant?: SolidBadgeVariant;
  className?: string;
}

/** A compact, solid semantic status badge with Bootstrap-style contrast. */
export function SolidBadge({ children, variant = 'neutral', className }: SolidBadgeProps) {
  return (
    <span className={cn('inline-flex items-center rounded px-2 py-0.5 text-xs font-semibold leading-4', variantClassName[variant], className)}>
      {children}
    </span>
  );
}
