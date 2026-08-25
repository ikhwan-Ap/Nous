// SmokeRuntimeProbe - Runtime probe routes table
//
// Uses the same SolidBadge vocabulary as the rest of the Acceptance surface.
// The tinted shared StatusBadge renders destructive-on-dark at ~2.4:1, below
// the WCAG AA floor for UI text, so a FAIL verdict was the least readable cell
// in the table — exactly the one an operator must not miss.

import type { SmokeRoute } from '@/types';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { SolidBadge, type SolidBadgeVariant } from '@/components/shared/SolidBadge';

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
    if (ready) return { variant: 'success' as SolidBadgeVariant, text: 'PASS' };
    if (route.pickerStuck) return { variant: 'warning' as SolidBadgeVariant, text: 'STUCK' };
    return { variant: 'danger' as SolidBadgeVariant, text: 'FAIL' };
  };

  /** A non-zero error count is danger; zero is a real, neutral measurement. */
  const countVariant = (count: number): SolidBadgeVariant => (count > 0 ? 'danger' : 'neutral');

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
                      <SolidBadge variant={countVariant(route.apiErrors?.length ?? 0)}>
                        {route.apiErrors?.length ?? 0}
                      </SolidBadge>
                    </td>
                    <td className="p-2">
                      <SolidBadge variant={countVariant(route.pageErrors?.length ?? 0)}>
                        {route.pageErrors?.length ?? 0}
                      </SolidBadge>
                    </td>
                    <td className="p-2">
                      <SolidBadge variant={status.variant}>{status.text}</SolidBadge>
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
