// SmokeAcceptanceGates - A1 "gate checklist": one status-icon set, wide rows,
// a gate opens a full accessible explanation. A passed check is verified; it
// never means the plan is achieved. Values the DTO does not project read as an
// explicit "Unavailable" rather than a fabricated PASS.

import { useState } from 'react';
import type { SmokeSummaryResponse, SmokeChecklistV2 } from '@/types';
import { Card, CardContent } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { SolidBadge, type SolidBadgeVariant } from '@/components/shared/SolidBadge';
import { MaterialSymbol, type MaterialSymbolName } from '@/components/shared/MaterialSymbol';
import { buildSmokeGates, type SmokeGate, type GateState } from './smoke-gates';

interface Props {
  summary?: SmokeSummaryResponse;
  checklist?: SmokeChecklistV2;
}

// One icon vocabulary (Material Symbols): pass=check_circle, pending=schedule,
// blocked=cancel. No mixed or hand-drawn glyphs.
const stateIcon: Record<GateState, MaterialSymbolName> = {
  pass: 'check_circle',
  pending: 'schedule',
  blocked: 'cancel',
};

const stateIconColor: Record<GateState, string> = {
  pass: 'text-emerald-600',
  pending: 'text-amber-600',
  blocked: 'text-red-600',
};

function statusVariant(state: GateState, status: string): SolidBadgeVariant {
  if (status === 'unavailable') return 'neutral';
  if (state === 'pass') return 'success';
  if (state === 'blocked') return 'danger';
  return 'warning';
}

export function SmokeAcceptanceGates({ summary, checklist }: Props) {
  const model = buildSmokeGates({ summary, checklist });
  const [openGate, setOpenGate] = useState<SmokeGate | null>(null);

  const facts: [string, string][] = openGate
    ? [
        ['Authority', openGate.authority],
        ['State', openGate.status],
        ['Task / run', openGate.taskRun],
        ['Expected evidence', openGate.expectedEvidence],
        ['Current evidence', openGate.currentEvidence],
        ['Next action', openGate.nextAction],
        ['Manual required', openGate.manualRequired == null ? 'Unavailable — not projected' : openGate.manualRequired ? 'Yes' : 'No'],
      ]
    : [];

  return (
    <Card>
      <CardContent className="pt-6 pb-4">
        <div className="flex items-baseline justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold">Acceptance gates</h2>
            <p className="mt-0.5 text-[13px] text-muted-foreground">
              A passed check is verified; it never means the plan is achieved. Open a gate for what it means.
            </p>
          </div>
          <p className="shrink-0 text-xs text-muted-foreground tabular-nums">
            {model.passed} pass · {model.pending} pending · {model.blocked} blocked
          </p>
        </div>

        {/* Wide check rows. Each row is a button that opens the detail modal. */}
        <div className="mt-4 divide-y divide-border rounded-lg border border-border">
          {model.gates.map((gate) => (
            <button
              key={gate.id}
              type="button"
              onClick={() => setOpenGate(gate)}
              aria-haspopup="dialog"
              className="grid w-full grid-cols-[auto_minmax(0,1.6fr)_110px_minmax(0,1fr)] items-center gap-3 px-3 py-2.5 text-left transition-colors hover:bg-muted/50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary sm:gap-4"
            >
              <span className="inline-grid h-7 w-7 place-items-center rounded-md bg-muted">
                <MaterialSymbol
                  name={stateIcon[gate.state]}
                  size={18}
                  className={stateIconColor[gate.state]}
                  title={gate.state}
                />
              </span>
              <span className="min-w-0">
                <span className="block truncate text-sm font-medium text-foreground">{gate.title}</span>
                <span className="block truncate text-xs text-muted-foreground">{gate.authority}</span>
              </span>
              <span>
                <SolidBadge variant={statusVariant(gate.state, gate.status)}>{gate.status}</SolidBadge>
              </span>
              <span className="hidden truncate text-xs text-muted-foreground sm:block">
                {gate.currentEvidence}
              </span>
            </button>
          ))}
        </div>
      </CardContent>

      {/* Accessible detail modal (Radix: focus trap, Escape, aria-modal). */}
      <Dialog open={openGate !== null} onOpenChange={(o) => !o && setOpenGate(null)}>
        <DialogContent className="sm:max-w-md">
          {openGate && (
            <>
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2 text-base">
                  <MaterialSymbol
                    name={stateIcon[openGate.state]}
                    size={18}
                    className={stateIconColor[openGate.state]}
                    title={openGate.state}
                  />
                  {openGate.title}
                </DialogTitle>
                <DialogDescription>{openGate.lead}</DialogDescription>
              </DialogHeader>
              <dl className="grid grid-cols-[130px_minmax(0,1fr)] gap-x-3 gap-y-2 text-sm">
                {facts.map(([label, value]) => (
                  <div key={label} className="contents">
                    <dt className="text-muted-foreground">{label}</dt>
                    <dd className="font-medium break-words text-foreground">{value}</dd>
                  </div>
                ))}
              </dl>
            </>
          )}
        </DialogContent>
      </Dialog>
    </Card>
  );
}
