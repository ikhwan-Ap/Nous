import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { fetchWithAuth, withProjectSlug } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';
import type { GatesResponse, HealthResponse } from '@/types';
import { MaterialSymbol } from '@/components/shared/MaterialSymbol';
import { SolidBadge } from '@/components/shared/SolidBadge';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { buildHealthModel, badgeVariant, type HealthSubsystem } from './health-model';

/**
 * A bounded live status surface. It deliberately shows source facts rather than
 * synthesising a score: operators can open a subsystem to learn what it means.
 */
export function HealthPage() {
  const activeProject = useAuthStore((s) => s.activeProject);
  const [selected, setSelected] = useState<HealthSubsystem | null>(null);

  const healthQuery = useQuery({
    queryKey: ['health'],
    queryFn: () => fetchWithAuth<HealthResponse>('/api/health'),
  });

  const gatesQuery = useQuery({
    queryKey: ['gates', activeProject],
    queryFn: () =>
      fetchWithAuth<GatesResponse>(withProjectSlug('/api/governance/gates')),
    enabled: !!activeProject,
  });

  const model = buildHealthModel({
    activeProject,
    health: {
      data: healthQuery.data,
      loading: healthQuery.isLoading,
      error: healthQuery.isError ? healthQuery.error?.message || 'Health feed unavailable' : undefined,
    },
    gates: {
      data: gatesQuery.data,
      loading: gatesQuery.isLoading,
      error: gatesQuery.isError ? gatesQuery.error?.message || 'Gates feed unavailable' : undefined,
    },
  });

  return (
    <section className="space-y-5" aria-labelledby="health-page-title">
      <header className="border-b border-border pb-4">
        <div className="flex items-start gap-3">
          <span
            className="mt-0.5 inline-flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground"
            aria-hidden="true"
          >
            <MaterialSymbol name="check_circle" size={19} />
          </span>
          <div className="min-w-0">
            <h1 id="health-page-title" className="text-base font-semibold text-foreground">
              Runtime health
            </h1>
            <p className="mt-1 text-sm text-muted-foreground">
              {model.summary}
            </p>
          </div>
        </div>
      </header>

      <div className="overflow-hidden rounded-lg border border-border bg-card shadow-sm">
        {model.subsystems.map((subsystem, index) => (
          <button
            key={subsystem.id}
            type="button"
            onClick={() => setSelected(subsystem)}
            aria-haspopup="dialog"
            aria-label={`View ${subsystem.title} details`}
            className={`group grid w-full grid-cols-[2.25rem_minmax(0,1fr)_auto] items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring md:grid-cols-[2.25rem_minmax(0,1.25fr)_auto_minmax(0,1fr)] xl:grid-cols-[2.25rem_minmax(10rem,1.25fr)_auto_repeat(3,minmax(0,1fr))] ${index > 0 ? 'border-t border-border' : ''}`}
          >
            <span
              className="inline-flex size-8 items-center justify-center rounded-md bg-muted text-muted-foreground transition-colors group-hover:bg-background"
              aria-hidden="true"
            >
              <MaterialSymbol name={subsystem.icon} size={18} />
            </span>
            <span className="min-w-0 text-sm font-semibold text-foreground">
              {subsystem.title}
            </span>
            <SolidBadge variant={badgeVariant(subsystem.state)}>
              {subsystem.statusLabel}
            </SolidBadge>
            {subsystem.facts.map((fact, factIndex) => (
              <span
                key={fact.label}
                className={`${factIndex === 0 ? 'hidden md:block' : 'hidden xl:block'} min-w-0 text-xs`}
              >
                <span className="block truncate text-muted-foreground">{fact.label}</span>
                <span className="block truncate font-medium text-foreground" title={fact.value}>
                  {fact.value}
                </span>
              </span>
            ))}
            <span className="sr-only">Open for a plain-language explanation and all facts.</span>
          </button>
        ))}
      </div>

      {healthQuery.data?.note ? (
        <p className="border-l-2 border-border pl-3 text-sm text-muted-foreground">
          <span className="font-medium text-foreground">Server note:</span>{' '}
          {healthQuery.data.note}
        </p>
      ) : null}

      <Dialog
        open={selected !== null}
        onOpenChange={(open) => {
          if (!open) setSelected(null);
        }}
      >
        <DialogContent showCloseButton={false} className="gap-5 p-5 sm:max-w-md">
          {selected ? (
            <>
              <DialogHeader className="pr-8 text-left">
                <div className="mb-1 flex items-center gap-2">
                  <span
                    className="inline-flex size-8 items-center justify-center rounded-md bg-muted text-muted-foreground"
                    aria-hidden="true"
                  >
                    <MaterialSymbol name={selected.icon} size={18} />
                  </span>
                  <SolidBadge variant={badgeVariant(selected.state)}>
                    {selected.statusLabel}
                  </SolidBadge>
                </div>
                <DialogTitle>{selected.title}</DialogTitle>
                <DialogDescription>{selected.meaning}</DialogDescription>
              </DialogHeader>

              <dl className="divide-y divide-border rounded-md border border-border text-sm">
                {selected.facts.map((fact) => (
                  <div
                    key={fact.label}
                    className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)] gap-4 px-3 py-2.5"
                  >
                    <dt className="text-muted-foreground">{fact.label}</dt>
                    <dd className="break-words text-right font-medium text-foreground">
                      {fact.value}
                    </dd>
                  </div>
                ))}
              </dl>

              <DialogClose
                aria-label="Close details"
                className="absolute top-3 right-3 inline-flex size-8 items-center justify-center rounded-md border border-border bg-background text-lg leading-none text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                ×
              </DialogClose>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </section>
  );
}
