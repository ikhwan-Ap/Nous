import { X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { describeInspector, type InspectorSelection } from '@/lib/shell-design';

/**
 * Read-only detail panel for the active canvas, or one item it selected.
 * A pure projection of its props: the contract decides whether a passed
 * selection belongs to this route. The composer is deliberately inert —
 * the frontend cannot dispatch to a host.
 */
export function InspectorPanel(
  { pathname, selection = null, activeProject = null, onClose }: {
    pathname: string;
    selection?: InspectorSelection | null;
    activeProject?: string | null;
    onClose: () => void;
  },
) {
  const inspector = describeInspector(pathname, selection, activeProject);

  // The landmark names what is actually on screen, so an item panel is not
  // announced as canvas-wide detail.
  const label = inspector.scope === 'item' ? 'Item details' : 'Canvas details';

  return (
    <aside
      aria-label={label}
      className="flex h-full flex-col gap-3 border-l border-border bg-card p-4 text-sm"
    >
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold text-foreground">{inspector.title}</p>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">{inspector.summary}</p>
        </div>
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7 flex-shrink-0 rounded-[var(--radius)] text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          onClick={onClose}
          aria-label={`Close ${label.toLowerCase()}`}
        >
          <X aria-hidden="true" className="h-4 w-4" />
        </Button>
      </div>

      {inspector.details.length > 0 && (
        // The capped row list is the one thing here that can outgrow the
        // panel, so it owns its overflow. min-h-0 lets it shrink inside the
        // flex column instead of pushing the aside past the dock height.
        // It holds only text, so nothing inside it can take focus — without
        // its own tab stop a keyboard operator could not scroll to the rows
        // below the fold.
        <dl
          tabIndex={0}
          role="group"
          aria-label={label}
          className="min-h-0 flex-1 space-y-2 overflow-y-auto scrollbar-thin rounded-[var(--radius)] border border-border px-3 py-2 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {inspector.details.map((row, i) => (
            // Rows are an ordered read-only projection and labels are not
            // unique, so position is what distinguishes them.
            <div key={`${i}-${row.label}`}>
              <dt className="font-medium text-foreground">{row.label}</dt>
              <dd className="mt-0.5 leading-5 text-muted-foreground">{row.value}</dd>
            </div>
          ))}
        </dl>
      )}

      {inspector.truncated && (
        <p className="text-xs text-muted-foreground">{inspector.truncatedNotice}</p>
      )}

      <p className="text-xs text-muted-foreground">
        Read-only projection. Nothing here mutates lifecycle state.
      </p>

      <div className="mt-auto space-y-2">
        <label htmlFor="inspector-composer" className="text-xs font-medium text-muted-foreground">
          {inspector.scope === 'item' ? 'Ask about this item' : 'Ask about this canvas'}
        </label>
        <textarea
          id="inspector-composer"
          rows={2}
          disabled
          readOnly
          value=""
          aria-describedby="inspector-composer-notice"
          placeholder={inspector.chat.notice}
          className="w-full resize-none rounded-[var(--radius)] border border-border bg-muted px-3 py-2 text-xs text-muted-foreground"
        />
        <p id="inspector-composer-notice" className="text-xs text-muted-foreground">
          {inspector.chat.notice}
        </p>
      </div>
    </aside>
  );
}
