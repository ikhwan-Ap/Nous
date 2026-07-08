// SmokeRuntimeProbe - Runtime probe routes table

import type { SmokeRoute } from '@/types';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { StatusBadge } from '@/components/shared/StatusBadge';

interface Props {
  routeEntries: [string, SmokeRoute][];
  runtimeProbe?: { path?: string } | null;
}

export function SmokeRuntimeProbe({ routeEntries, runtimeProbe }: Props) {
  const getRouteStatus = (route: SmokeRoute) => {
    const ready =
      route.routeContentReady &&
      (!route.apiErrors || route.apiErrors.length === 0) &&
      (!route.pageErrors || route.pageErrors.length === 0) &&
      !route.pickerStuck;
    if (ready) return { variant: 'success' as const, text: 'PASS' };
    if (route.pickerStuck) return { variant: 'warning' as const, text: 'STUCK' };
    return { variant: 'error' as const, text: 'FAIL' };
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm">Runtime Probe Routes</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b">
                <th className="text-left p-2">Route</th>
                <th className="text-left p-2">API Calls</th>
                <th className="text-left p-2">Errors</th>
                <th className="text-left p-2">Page Errors</th>
                <th className="text-left p-2">Ready</th>
              </tr>
            </thead>
            <tbody>
              {routeEntries.map(([name, route]) => {
                const status = getRouteStatus(route);
                return (
                  <tr key={name} className="border-b">
                    <td className="p-2 font-mono text-xs">{name}</td>
                    <td className="p-2">{route.apiCallCount ?? 0}</td>
                    <td className="p-2">
                      <StatusBadge
                        status={`${route.apiErrors?.length ?? 0}`}
                        variant={route.apiErrors && route.apiErrors.length > 0 ? 'error' : 'neutral'}
                      />
                    </td>
                    <td className="p-2">
                      <StatusBadge
                        status={`${route.pageErrors?.length ?? 0}`}
                        variant={route.pageErrors && route.pageErrors.length > 0 ? 'error' : 'neutral'}
                      />
                    </td>
                    <td className="p-2">
                      <StatusBadge status={status.text} variant={status.variant} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {runtimeProbe?.path && (
          <p className="text-xs text-muted-foreground mt-2 font-mono">
            Source: {runtimeProbe.path}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
