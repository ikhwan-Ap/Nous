import { useState } from 'react';
import { ChevronDown, LockKeyhole } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { StatusBadge } from './StatusBadge';
import type {
  ControlRoomChecklistSection,
  DeliveryState,
  RuntimeState,
} from '@/pages/control-room/control-room-model';

const deliveryLabels: Record<DeliveryState, string> = {
  'fixture-ready': 'Fixture ready',
  'live-wired': 'Live wired',
  accepted: 'Accepted',
};

const runtimeLabels: Record<RuntimeState, string> = {
  loading: 'Loading',
  live: 'Live',
  empty: 'Empty',
  unavailable: 'Unavailable',
  stale: 'Stale',
  error: 'Error',
};

const complete = (state: RuntimeState) => state === 'live' || state === 'empty';
const initiallyExpanded = (section: ControlRoomChecklistSection) =>
  ['stale', 'unavailable', 'error'].includes(section.state)
  || section.items.some((entry) => ['stale', 'unavailable', 'error'].includes(entry.state));

function sectionId(value: string): string {
  return `control-room-${value.toLowerCase().replace(/[^a-z0-9_-]+/g, '-')}`;
}

export function ControlRoomChecklist({ sections }: { sections: ControlRoomChecklistSection[] }) {
  const [expanded, setExpanded] = useState<Set<string>>(
    () => new Set(sections.filter(initiallyExpanded).map((section) => section.id)),
  );

  return (
    <div className="space-y-3">
      {sections.map((section) => {
        const open = expanded.has(section.id);
        const bodyId = sectionId(section.id);
        const done = section.items.filter((entry) => complete(entry.state)).length;
        return (
          <Card key={section.id}>
            <button
              type="button"
              className="w-full p-4 text-left transition-colors hover:bg-muted/40"
              aria-expanded={open}
              aria-controls={bodyId}
              onClick={() => setExpanded((current) => {
                const next = new Set(current);
                if (next.has(section.id)) next.delete(section.id);
                else next.add(section.id);
                return next;
              })}
            >
              <span className="flex items-center gap-3">
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold">{section.title}</span>
                  <span className="block truncate text-xs text-muted-foreground">{section.description}</span>
                </span>
                <span className="hidden items-center gap-2 sm:flex">
                  <StatusBadge status={deliveryLabels[section.delivery]} />
                  <StatusBadge status={runtimeLabels[section.state]} />
                </span>
                <span className="text-xs tabular-nums text-muted-foreground">{done}/{section.items.length}</span>
                <ChevronDown className={`size-4 transition-transform ${open ? 'rotate-180' : ''}`} />
              </span>
            </button>
            {open && (
              <CardContent id={bodyId} className="space-y-2 border-t pt-4">
                {section.items.map((entry) => (
                  <div key={entry.label} className="flex items-start gap-3 rounded-md border bg-muted/20 p-3">
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-2 text-sm font-medium">
                        {entry.label}
                        <StatusBadge status={runtimeLabels[entry.state]} />
                      </span>
                      <span className="mt-1 block text-xs text-muted-foreground">{entry.detail}</span>
                    </span>
                    <span className="flex items-center gap-1 text-xs text-muted-foreground">
                      <LockKeyhole className="size-3" />
                      {entry.mutationAllowed ? 'Bounded action' : 'Read only'}
                    </span>
                  </div>
                ))}
              </CardContent>
            )}
          </Card>
        );
      })}
    </div>
  );
}
