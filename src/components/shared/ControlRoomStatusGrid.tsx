import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { StatusBadge } from './StatusBadge';
import type { ControlRoomKpi, RuntimeState } from '@/pages/control-room/control-room-model';

const labels: Record<RuntimeState, string> = {
  loading: 'Loading',
  live: 'Live',
  empty: 'Empty',
  unavailable: 'Unavailable',
  stale: 'Stale',
  error: 'Error',
};

export function ControlRoomStatusGrid({ items }: { items: ControlRoomKpi[] }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
      {items.map((item) => (
        <Card key={item.label} className="min-w-0">
          <CardHeader className="flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              {item.label}
            </CardTitle>
            <StatusBadge status={labels[item.state]} />
          </CardHeader>
          <CardContent>
            {item.state === 'loading' ? (
              <Skeleton className="h-8 w-20" />
            ) : (
              <div className="text-2xl font-semibold tabular-nums">{item.value ?? '—'}</div>
            )}
            {item.detail && <p className="mt-1 text-xs text-muted-foreground">{item.detail}</p>}
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
