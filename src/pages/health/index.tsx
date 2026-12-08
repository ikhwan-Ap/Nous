import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { fetchWithAuth, withProjectSlug } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';
import type { GatesResponse } from '@/types';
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
import {
  buildHealthModel,
  badgeVariant,
  type HealthResponseWithBinding,
  type HealthSubsystem,
} from './health-model';

/**
 * A bounded live status surface. It deliberately shows source facts rather than
 * synthesising a score: operators can open a subsystem to learn what it means.
 */
export function HealthPage() {
  const activeProject = useAuthStore((s) => s.activeProject);
  const [selected, setSelected] = useState<HealthSubsystem | null>(null);

  const healthQuery = useQuery({
    queryKey: ['health'],
    // The live body carries activeProject; the shared type does not declare it,
    // so the page reads it through the model's local extension.
    queryFn: () => fetchWithAuth<HealthResponseWithBinding>('/api/health'),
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
          {/* The shell's stage header already names this section, so the
              page's own "Runtime health" heading printed it twice. The live
              summary is not a restatement of the title — it is a reading — so
              it stays, now as the section's own line. */}
          <p id="health-page-title" className="min-w-0 text-sm text-muted-foreground">
            {model.summary}
          </p>
        </div>
      </header>

      {/* Subsystem cards. Each card carries its own icon, a status pill,
          and only facts a live feed actually projected. A card with no live
          source is not drawn at all rather than filled with a plausible value. */}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {model.subsystems.map((subsystem) => (
          <button
            key={subsystem.id}
            type="button"
            onClick={() => setSelected(subsystem)}
            aria-haspopup="dialog"
            aria-label={`View ${subsystem.title} details`}
            className="group flex flex-col rounded-lg border border-border bg-card p-4 text-left shadow-sm transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="flex items-center gap-2.5">
              <span
                className="inline-flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground transition-colors group-hover:bg-background"
                aria-hidden="true"
              >
                <MaterialSymbol name={subsystem.icon} size={18} />
              </span>
              <span className="min-w-0 flex-1 truncate text-sm font-semibold text-foreground">
                {subsystem.title}
              </span>
              <SolidBadge variant={badgeVariant(subsystem.state)}>
                {subsystem.statusLabel}
              </SolidBadge>
            </span>

            <dl className="mt-3 space-y-1.5 border-t border-border pt-3">
              {subsystem.facts.map((fact) => (
                <div key={fact.label} className="flex items-baseline justify-between gap-3 text-xs">
                  <dt className="shrink-0 text-muted-foreground">{fact.label}</dt>
                  <dd
                    className="min-w-0 truncate text-right font-medium text-foreground"
                    title={fact.value}
                  >
                    {fact.value}
                  </dd>
                </div>
              ))}
            </dl>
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
