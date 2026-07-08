// KpiCard - Key Performance Indicator Card
// Used by: Analytics, Health, Control Room

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ArrowUp, ArrowDown, Minus } from 'lucide-react';
import { cn } from '@/lib/utils';

interface KpiCardProps {
  label: string;
  value: number | string;
  change?: number;
  changeType?: 'positive' | 'negative' | 'neutral';
  unit?: string;
  icon?: React.ReactNode;
  className?: string;
}

export function KpiCard({
  label,
  value,
  change,
  changeType = 'neutral',
  unit,
  icon,
  className,
}: KpiCardProps) {
  const formatValue = (val: number | string) => {
    if (typeof val === 'number') {
      return val.toLocaleString();
    }
    return val;
  };

  const ChangeIcon =
    changeType === 'positive'
      ? ArrowUp
      : changeType === 'negative'
        ? ArrowDown
        : Minus;

  const changeColorClass =
    changeType === 'positive'
        ? 'text-emerald-600'
      : changeType === 'negative'
        ? 'text-destructive'
        : 'text-muted-foreground';

  return (
    <Card className={cn('', className)}>
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
        <CardTitle className="text-sm font-medium text-muted-foreground">
          {label}
        </CardTitle>
        {icon && <div className="text-muted-foreground">{icon}</div>}
      </CardHeader>
      <CardContent>
        <div className="text-2xl font-bold">
          {formatValue(value)}
          {unit && <span className="text-sm font-normal ml-1">{unit}</span>}
        </div>
        {change !== undefined && (
          <div className={cn('flex items-center text-xs mt-1', changeColorClass)}>
            <ChangeIcon className="w-3 h-3 mr-1" />
            <span>
              {Math.abs(change).toFixed(1)}% dari sebelumnya
            </span>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
