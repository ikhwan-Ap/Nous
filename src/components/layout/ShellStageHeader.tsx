/**
 * The stage header, as shell chrome.
 *
 * The approved mockup has one `.stage-head` inside `.stage`, above every
 * surface, and anchors the Details overlay to it (`.details{top:44px}`). It
 * also names each section in that row, so the header is shared chrome rather
 * than a Work decoration.
 *
 * The shipped header lived only in `WorkPage`, while Details opens on
 * `/evidence` and `/structure` too — so on those routes the overlay started
 * 44px below a header that did not exist, and the gap showed the canvas
 * behind it.
 *
 * Work keeps its own header: only that canvas knows WHICH work is open, and a
 * generic section title would overwrite it. So this renders for the sections
 * the mockup names, and stands down on Work.
 */

import { Maximize2, Minimize2, PanelRight, PanelRightClose } from 'lucide-react';
import { SHELL_STAGE_HEADER_HEIGHT, type StageIdentity } from '@/lib/shell-design';

export function ShellStageHeader({
  identity,
  details,
  onToggleDetails,
  focus,
  onToggleFocus,
}: {
  identity: StageIdentity;
  details: { open: boolean; available: boolean };
  onToggleDetails: () => void;
  focus: { active: boolean };
  onToggleFocus: () => void;
}) {
  return (
    // The mockup's `.stage-head{height:44px}`, which is also the offset the
    // Details overlay anchors to. One constant owns both, because a header and
    // an overlay that disagree leave a seam the operator can see.
    <div
      className="flex flex-none items-center gap-2 border-b border-border px-8"
      style={{ height: SHELL_STAGE_HEADER_HEIGHT }}
    >
      <div aria-label="Section identity" className="flex min-w-0 flex-1 items-center gap-1.5">
        {identity.crumb && (
          <span id="stage-crumb" className="flex-none text-[13px] text-muted-foreground">
            {identity.crumb} /
          </span>
        )}
        {/* The route's accessible name, and the only one on screen.
            Each page used to own an <h1> saying the same thing, which printed
            the identity twice once this header existed. It is a heading here
            rather than in the page because it renders unconditionally — the
            guarantee the page-level rule was protecting was that a loading
            route is never an unnamed grey block. */}
        <h1 id="stage-identity" className="min-w-0 truncate text-[13px] font-semibold text-foreground">
          {identity.title}
        </h1>
        {identity.status && (
          <span id="stage-detail" className="min-w-0 truncate font-mono text-[11.5px] text-muted-foreground">
            {identity.status}
          </span>
        )}
      </div>
      {/* `.stage-actions`. Browser is absent here on purpose: the browser
          adapter is an optional trusted adapter owned by the Work canvas, and
          drawing its control on a section that cannot reach it would offer an
          action the surface does not have. */}
      <div aria-label="Stage actions" className="flex flex-none items-center gap-0.5">
        {/* Offered only where Details can actually open. The shell describes
            three canvases; on the others there is nothing to show, not "not
            yet" — so the control is absent rather than permanently disabled.
            A button that can never act reads as a promise the surface does not
            keep, which is why the stage had its dead controls removed once
            already.

            Each icon names the state the control will move to, so it is
            readable without opening the tooltip. */}
        {details.available && (
        <button
          type="button"
          onClick={onToggleDetails}
          aria-pressed={details.open}
          aria-label={details.open ? 'Close Details' : 'Open Details'}
          title={details.open ? 'Close Details' : 'Open Details'}
          className="flex h-7 w-7 flex-none items-center justify-center rounded-[var(--radius)] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {details.open
            ? <PanelRightClose aria-hidden="true" className="h-4 w-4" />
            : <PanelRight aria-hidden="true" className="h-4 w-4" />}
        </button>
        )}
        <button
          type="button"
          onClick={onToggleFocus}
          aria-pressed={focus.active}
          aria-label={focus.active ? 'Exit focus' : 'Focus canvas'}
          title={focus.active ? 'Exit focus' : 'Focus canvas'}
          className="flex h-7 w-7 flex-none items-center justify-center rounded-[var(--radius)] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {focus.active
            ? <Minimize2 aria-hidden="true" className="h-4 w-4" />
            : <Maximize2 aria-hidden="true" className="h-4 w-4" />}
        </button>
      </div>
    </div>
  );
}
