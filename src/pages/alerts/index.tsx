// Attention Page — ranked queue / map projection with a bounded detail drawer.
//
// Live contract: architecture/src/routes/alerts-routes.ts
//   GET /api/alerts?severity=&status=&limit=  →  { alerts: Alert[], count }
//
// The handler reads severity, status and limit ONLY. It has no cursor, no page
// parameter and no total, so this page offers no pager: a Previous/Next control
// here would move nothing. What comes back is a bounded slice and is labelled
// as one.
//
// Both views and the drawer are projections of the same fetched rows — see
// ./attention-model, where the honesty rules are unit-tested.

import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { fetchWithAuth, withProjectSlug, describeApiFailure } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';
import type { Alert, AlertsResponse } from '@/types';
import { MaterialSymbol } from '@/components/shared/MaterialSymbol';
import { SolidBadge } from '@/components/shared/SolidBadge';
import { ErrorAlert } from '@/components/shared/ErrorAlert';
import { LoadingSkeleton } from '@/components/shared/LoadingSkeleton';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { filterAlerts } from './alertVisuals';
import {
  ATTENTION_UNAVAILABLE,
  ATTENTION_VIEWS,
  attentionDrawer,
  attentionMap,
  attentionQueue,
  type AttentionViewKey,
} from './attention-model';

type StatusFilter = 'open' | 'acknowledged' | 'resolved' | 'dismissed' | 'all';
type SeverityFilter = 'critical' | 'high' | 'medium' | 'low' | 'all';

/** The bounded slice this page requests. The endpoint caps at 200. */
const LIMIT = 50;

export function AlertsPage() {
  const activeProject = useAuthStore((s) => s.activeProject);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('open');
  const [severityFilter, setSeverityFilter] = useState<SeverityFilter>('all');
  const [searchFilter, setSearchFilter] = useState('');
  const [view, setView] = useState<AttentionViewKey>('queue');
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const alertsQuery = useQuery({
    queryKey: ['alerts', activeProject, statusFilter, severityFilter],
    queryFn: () => {
      const params = new URLSearchParams();
      if (statusFilter !== 'all') params.set('status', statusFilter);
      if (severityFilter !== 'all') params.set('severity', severityFilter);
      params.set('limit', String(LIMIT));
      return fetchWithAuth<AlertsResponse>(
        withProjectSlug(`/api/alerts?${params.toString()}`, activeProject),
      );
    },
    enabled: !!activeProject,
    staleTime: 30000,
  });

  // A selection from a previous filter/project must not survive into a slice
  // that may no longer contain that row.
  useEffect(() => {
    setSelectedId(null);
  }, [statusFilter, severityFilter, searchFilter, activeProject]);

  const alerts = useMemo(() => alertsQuery.data?.alerts ?? [], [alertsQuery.data]);
  const visible = useMemo(() => filterAlerts(alerts, searchFilter), [alerts, searchFilter]);
  const rows = useMemo(() => attentionQueue(visible), [visible]);
  const map = useMemo(() => attentionMap(visible), [visible]);
  const selected = useMemo<Alert | null>(
    () => visible.find((a) => a.id === selectedId) ?? null,
    [visible, selectedId],
  );
  const drawer = useMemo(() => attentionDrawer(selected), [selected]);

  const isFiltered =
    statusFilter !== 'all' || severityFilter !== 'all' || searchFilter.trim().length > 0;
  const failed = alertsQuery.isError;

  const description = activeProject
    ? failed
      ? 'The attention feed could not be read. This page is not a verdict on what is open.'
      : `${rows.length} shown in this bounded slice — the first ${LIMIT} records this endpoint returns, not a project total.`
    : 'Attention items are project-scoped. Select a project to load its queue.';

  return (
    <div className="mx-auto w-full max-w-6xl space-y-5">
      {/* The heading renders in every state — loading, failed, and empty — so
          the route always has an accessible name. */}
      <header className="border-b border-border pb-4">
        <div className="flex items-start gap-3">
          <span
            className="mt-0.5 inline-flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground"
            aria-hidden="true"
          >
            <MaterialSymbol name="notifications" size={19} />
          </span>
          {/* The shell's stage header names this section ("Attention queue"),
              so the page heading repeated it. The description states what the
              queue currently holds, which the title cannot. */}
          <p className="min-w-0 text-sm text-muted-foreground">{description}</p>
        </div>
      </header>

      {!activeProject ? (
        <Card className="border-dashed shadow-none">
          <CardContent className="px-6 py-12 text-center">
            <MaterialSymbol
              name="notifications"
              size={26}
              className="mx-auto text-muted-foreground/50"
            />
            <h2 className="mt-3 text-sm font-medium text-foreground">No project selected</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Alert data is unavailable until a project is active.
            </p>
          </CardContent>
        </Card>
      ) : (
        <>
          {failed && (
            <ErrorAlert
              title="Attention unavailable"
              message={describeApiFailure(alertsQuery.error)}
            />
          )}

          {/* Filters. Each one is a parameter the handler actually reads. */}
          <Card className="border-border/80 shadow-sm">
            <CardContent className="p-4 sm:p-5">
              <div className="flex flex-col gap-4 lg:flex-row lg:items-end">
                <div className="min-w-0 flex-1">
                  <Label htmlFor="alert-search" className="text-xs font-medium text-muted-foreground">
                    Search this slice
                  </Label>
                  <Input
                    id="alert-search"
                    className="mt-1.5"
                    placeholder="Search summary, source, or event type"
                    value={searchFilter}
                    onChange={(e) => setSearchFilter(e.target.value)}
                  />
                </div>
                <div className="grid grid-cols-2 gap-3 sm:w-[340px]">
                  <div>
                    <Label htmlFor="alert-status" className="text-xs font-medium text-muted-foreground">
                      Status
                    </Label>
                    <Select
                      value={statusFilter}
                      onValueChange={(value) => setStatusFilter(value as StatusFilter)}
                    >
                      <SelectTrigger id="alert-status" className="mt-1.5">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All statuses</SelectItem>
                        <SelectItem value="open">Open</SelectItem>
                        <SelectItem value="acknowledged">Acknowledged</SelectItem>
                        <SelectItem value="resolved">Resolved</SelectItem>
                        <SelectItem value="dismissed">Dismissed</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label htmlFor="alert-severity" className="text-xs font-medium text-muted-foreground">
                      Severity
                    </Label>
                    <Select
                      value={severityFilter}
                      onValueChange={(value) => setSeverityFilter(value as SeverityFilter)}
                    >
                      <SelectTrigger id="alert-severity" className="mt-1.5">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All severities</SelectItem>
                        <SelectItem value="critical">Critical</SelectItem>
                        <SelectItem value="high">High</SelectItem>
                        <SelectItem value="medium">Medium</SelectItem>
                        <SelectItem value="low">Low</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>

          {/* View switch: Queue and Map are two presentations of one slice. */}
          <div className="flex flex-wrap items-center gap-3">
            {/* Plain toggle buttons, not tabs. role=tab would oblige us to own a
                tabpanel, wire aria-controls, and implement roving arrow-key
                focus; a partial tab pattern misleads assistive tech, so the
                honest idiom is a pressed button group. */}
            <div
              role="group"
              aria-label="Attention view"
              className="inline-flex rounded-md border border-border p-0.5"
            >
              {ATTENTION_VIEWS.map((v) => (
                <button
                  key={v.key}
                  type="button"
                  aria-pressed={view === v.key}
                  onClick={() => setView(v.key)}
                  className={`inline-flex items-center gap-1.5 rounded px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                    view === v.key
                      ? 'bg-muted text-foreground'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  <MaterialSymbol name={v.icon} size={14} />
                  {v.label}
                </button>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">
              {view === 'queue'
                ? 'Ranked by severity, then most recent.'
                : 'Grouped by the source that raised each alert.'}
            </p>
          </div>

          {alertsQuery.isLoading ? (
            <LoadingSkeleton type="card" count={3} />
          ) : (
            /* The approved surface is one full-width queue with a drawer that
               slides over it (`.op-drawer{position:absolute;top:0;right:0;
               bottom:0}`), not a permanently reserved second column. `relative`
               is what that overlay anchors to. */
            <div className="relative">
              <section aria-label={view === 'queue' ? 'Attention queue' : 'Attention map'}>
                {visible.length === 0 ? (
                  <Card className="border-dashed shadow-none">
                    <CardContent className="px-6 py-12 text-center">
                      <MaterialSymbol
                        name={failed ? 'cancel' : 'check_circle'}
                        size={26}
                        className="mx-auto text-muted-foreground/50"
                      />
                      <h2 className="mt-3 text-sm font-medium text-foreground">
                        {failed
                          ? 'Attention unavailable'
                          : isFiltered
                            ? 'No alerts match these filters'
                            : 'Nothing needs attention'}
                      </h2>
                      <p className="mt-1 text-sm text-muted-foreground">
                        {failed
                          ? 'The list below is empty because the feed failed, not because the queue is clear.'
                          : isFiltered
                            ? 'Change the search or filters to review other records in this slice.'
                            : 'No alert record was returned for this project.'}
                      </p>
                    </CardContent>
                  </Card>
                ) : view === 'queue' ? (
                  <Card className="overflow-hidden py-0">
                    {/* Wide queue rows: issue, source, age, authority, state. */}
                    <div
                      className="hidden grid-cols-[minmax(0,1fr)_7rem_4rem_9rem] gap-3 border-b bg-muted/40 px-4 py-2 text-[11px] uppercase tracking-wide text-muted-foreground lg:grid"
                      aria-hidden="true"
                    >
                      <span>Issue</span>
                      <span>Source</span>
                      <span>Age</span>
                      <span>State</span>
                    </div>
                    <ul className="divide-y divide-border">
                      {rows.map((row) => {
                        const isOpen = selectedId === row.id;
                        return (
                          <li key={row.id}>
                            <button
                              type="button"
                              aria-expanded={isOpen}
                              aria-controls="attention-drawer"
                              aria-label={`Open attention detail for ${row.title}`}
                              onClick={() => setSelectedId(isOpen ? null : row.id)}
                              className={`grid w-full grid-cols-1 gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring lg:grid-cols-[minmax(0,1fr)_7rem_4rem_9rem] lg:items-center ${
                                isOpen ? 'bg-muted/60' : ''
                              }`}
                            >
                              <span className="flex min-w-0 items-start gap-2.5">
                                <MaterialSymbol
                                  name={row.icon}
                                  size={16}
                                  className="mt-0.5 shrink-0 text-muted-foreground"
                                />
                                <span className="min-w-0">
                                  <span className="block truncate text-sm font-medium text-foreground">
                                    {row.title}
                                  </span>
                                  {row.subline && (
                                    <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                                      {row.subline}
                                    </span>
                                  )}
                                </span>
                              </span>
                              <span className="truncate font-mono text-xs text-muted-foreground">
                                {row.source}
                              </span>
                              <span className="font-mono text-xs tabular-nums text-muted-foreground">
                                {row.age}
                              </span>
                              <span className="flex flex-wrap items-center gap-1.5">
                                <SolidBadge variant={row.severityVariant}>{row.severity}</SolidBadge>
                                <SolidBadge variant={row.statusVariant}>{row.status}</SolidBadge>
                              </span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </Card>
                ) : (
                  <Card className="py-0">
                    <CardContent className="px-4 py-5">
                      <ul className="space-y-2.5">
                        {map.nodes.map((node) => (
                          <li key={node.label} className="flex items-center gap-3">
                            <span className="w-32 shrink-0 truncate font-mono text-xs text-foreground">
                              {node.label}
                            </span>
                            <span className="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-muted">
                              <span
                                className="block h-full rounded-full bg-primary/70"
                                style={{
                                  width: `${map.total > 0 ? (node.count / map.total) * 100 : 0}%`,
                                }}
                              />
                            </span>
                            <SolidBadge variant={node.variant}>{node.count}</SolidBadge>
                          </li>
                        ))}
                      </ul>
                      <p className="mt-4 border-t border-border pt-3 text-xs leading-relaxed text-muted-foreground">
                        {map.note}
                      </p>
                    </CardContent>
                  </Card>
                )}
              </section>

              {/* Bounded detail drawer: closed until an issue is selected, and
                  an overlay rather than a permanently reserved column, which
                  took width to promise detail the operator had not asked for.
                  The region stays MOUNTED while closed because every queue row
                  names it through aria-controls — unmounting it would leave each
                  control announcing a region that is not on the page. */}
              <aside
                id="attention-drawer"
                aria-label="Attention detail"
                aria-live="polite"
                hidden={!drawer}
                className={`absolute inset-y-0 right-0 z-20 w-[min(340px,calc(100%_-_60px))] min-w-0 flex-col overflow-y-auto border-l border-border bg-card shadow-lg ${
                  drawer ? 'flex' : 'hidden'
                }`}
              >
                {drawer && (
                  <>
                  <div className="flex h-11 flex-none items-center border-b border-border px-3">
                    <strong className="min-w-0 flex-1 truncate text-sm font-semibold text-foreground">
                      {drawer.title}
                    </strong>
                    <button
                      type="button"
                      aria-label="Close attention detail"
                      onClick={() => setSelectedId(null)}
                      className="ml-2 inline-flex size-7 flex-none items-center justify-center rounded-md text-lg leading-none text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      ×
                    </button>
                  </div>
                  <div className="px-4 py-4">
                    <div className="flex items-start gap-2.5">
                      <MaterialSymbol
                        name={drawer.icon}
                        size={18}
                        className="mt-0.5 shrink-0 text-muted-foreground"
                      />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <SolidBadge variant={drawer.severityVariant}>
                            {drawer.severity}
                          </SolidBadge>
                          <SolidBadge variant={drawer.statusVariant}>{drawer.status}</SolidBadge>
                        </div>
                      </div>
                    </div>
                    <dl className="mt-4 space-y-2.5 border-t border-border pt-3 text-xs">
                      {drawer.facts.map((fact) => (
                        <div key={fact.label} className="grid grid-cols-[8rem_minmax(0,1fr)] gap-3">
                          <dt className="text-muted-foreground">{fact.label}</dt>
                          <dd
                            className={`min-w-0 break-words ${
                              fact.available
                                ? `text-foreground ${fact.mono ? 'font-mono' : ''}`
                                : 'text-muted-foreground/70 italic'
                            }`}
                          >
                            {fact.value}
                          </dd>
                        </div>
                      ))}
                    </dl>
                    <p className="mt-3 border-t border-border pt-3 text-[11px] leading-relaxed text-muted-foreground">
                      Rows marked “{ATTENTION_UNAVAILABLE}” have no field in the alerts contract.
                      They are shown so the gap is visible rather than filled in.
                    </p>
                  </div>
                  </>
                )}
              </aside>
            </div>
          )}
        </>
      )}
    </div>
  );
}
