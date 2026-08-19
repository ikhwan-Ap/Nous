// Workers Page - External worker management (simplified version)
// Simplified: main structure only, sub-components to be implemented

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { fetchWithAuth } from '@/lib/api';
import type { ExternalWorkerStatus } from '@/types';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { KpiCard } from '@/components/shared/KpiCard';
import { LoadingSkeleton } from '@/components/shared/LoadingSkeleton';
import { ExternalWorkerWiring } from '@/components/workers/ExternalWorkerWiring';
import { AccountGateway } from '@/components/workers/AccountGateway';

type SubTab = 'external-worker' | 'account-gateway';

export function WorkersPage() {
  const [activeSubTab, setActiveSubTab] = useState<SubTab>('external-worker');

  const statusQuery = useQuery({
    queryKey: ['external-workers', 'status'],
    queryFn: () => fetchWithAuth<ExternalWorkerStatus>('/api/external-workers/status'),
  });

  const modelsQuery = useQuery({
    queryKey: ['9router', 'models'],
    queryFn: () => fetchWithAuth<any>('/api/9router/models'),
  });

  const subTabs = [
    { id: 'external-worker' as const, label: 'External Worker Wiring' },
    { id: 'account-gateway' as const, label: 'Account Gateway' },
  ];

  if (statusQuery.isLoading || modelsQuery.isLoading) {
    return <LoadingSkeleton type="card" count={2} />;
  }

  return (
    <div className="space-y-6">
      {/* Sub-tab navigation */}
      <div className="border-b">
        <div className="flex gap-2">
          {subTabs.map((tab) => (
            <Button
              key={tab.id}
              variant={activeSubTab === tab.id ? 'default' : 'ghost'}
              size="sm"
              onClick={() => setActiveSubTab(tab.id)}
            >
              {tab.label}
            </Button>
          ))}
        </div>
      </div>

      {/* Runtime Status */}
      <Card>
        <CardHeader>
          <CardTitle className="text-sm">Runtime Status</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid gap-4 md:grid-cols-5">
            <KpiCard
              label="Router"
              value={modelsQuery.data?.online ? 'Online' : 'Offline'}
            />
            <KpiCard
              label="OpenCode"
              value={statusQuery.data?.cli?.opencode?.available ? 'Found' : 'Missing'}
            />
            <KpiCard
              label="Claude Code"
              value={statusQuery.data?.cli?.claudeCode?.available ? 'Found' : 'Missing'}
            />
            <KpiCard
              label="Max Batches"
              value={statusQuery.data?.concurrency?.maxActiveBatches ?? '—'}
            />
            <KpiCard
              label="Judge Slots"
              value={statusQuery.data?.parallel?.judgeSemaphore ?? '—'}
            />
          </div>
        </CardContent>
      </Card>

      {/* Content based on active sub-tab */}
      {activeSubTab === 'external-worker' && <ExternalWorkerWiring />}

      {activeSubTab === 'account-gateway' && <AccountGateway />}

      {/* PM Control Panel */}
      <Card>
        <CardHeader>
          <CardTitle>PM Control Panel</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-xs text-muted-foreground mb-3">
            Execution mode advisory only. No autonomous execution.
          </p>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
            <div className="bg-muted rounded p-3 text-center">
              <div className="text-xs text-muted-foreground uppercase tracking-wide">
                Execution Mode
              </div>
              <div className="text-sm font-bold mt-1">Advisory</div>
            </div>
            <div className="bg-muted rounded p-3 text-center">
              <div className="text-xs text-muted-foreground uppercase tracking-wide">
                Patch
              </div>
              <div className="text-sm font-bold mt-1">
                {statusQuery.data?.externalWorkers?.enabled ? 'Gated' : 'Disabled'}
              </div>
            </div>
            <div className="bg-muted rounded p-3 text-center">
              <div className="text-xs text-muted-foreground uppercase tracking-wide">
                Safe Commands
              </div>
              <div className="text-sm font-bold mt-1">
                {statusQuery.data?.externalWorkers?.enabled ? 'Allowlist' : 'Disabled'}
              </div>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

