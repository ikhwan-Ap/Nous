import { X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { describeInspector } from '@/lib/shell-design';

/**
 * Read-only context panel for the active canvas.
 * The composer is deliberately inert: the frontend cannot dispatch to a host.
 */
export function InspectorPanel({ pathname, onClose }: { pathname: string; onClose: () => void }) {
  const inspector = describeInspector(pathname);

  return (
    <aside
      aria-label="Context inspector"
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
          aria-label="Close context inspector"
        >
          <X aria-hidden="true" className="h-4 w-4" />
        </Button>
      </div>

      <p className="rounded-[var(--radius)] border border-border px-3 py-2 text-xs text-muted-foreground">
        Read-only projection. Nothing here mutates lifecycle state.
      </p>

      <div className="mt-auto space-y-2">
        <label htmlFor="inspector-composer" className="text-xs font-medium text-muted-foreground">
          Ask about this context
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
