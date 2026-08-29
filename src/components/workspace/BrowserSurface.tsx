import { PenLine, Zap } from 'lucide-react';
import {
  describeBrowserSurface,
  describeCaptureActions,
  type BrowserStatusRead,
  type BrowserTextCaptureRead,
  type CaptureActionKey,
} from '@/lib/browser-capture';

/** Pen draws the text capture; Lightning draws the screenshot flash. */
const ACTION_ICON: Record<CaptureActionKey, typeof PenLine> = {
  text: PenLine,
  screenshot: Zap,
};

/**
 * The Browser surface of the work canvas.
 *
 * Shows the two capture choices and the identity the adapter reported. Every
 * fact on screen comes from the live status read: the session, the bound
 * target and its URL. Nothing is invented, and the surface never renders a
 * failed read as an idle browser.
 *
 * "Flash screenshot" is disabled because the status contract advertises no
 * screenshot capability. The reason is rendered beside the control and wired
 * through aria-describedby, so the boundary is visible rather than discovered
 * by clicking a control that silently does nothing.
 */
export function BrowserSurface({
  read,
  capture,
  capturePending,
  captureError,
  onCaptureText,
}: {
  read: BrowserStatusRead;
  capture: BrowserTextCaptureRead | null;
  capturePending: boolean;
  captureError: boolean;
  onCaptureText: () => void;
}) {
  const surface = describeBrowserSurface(read);
  const actions = describeCaptureActions(read);

  return (
    <section aria-label="Browser" className="flex min-h-0 flex-1 flex-col bg-muted/20">
      <div className="min-h-0 flex-1 overflow-y-auto px-8 py-6 scrollbar-thin">
        <div className="mx-auto max-w-[860px]">
          <div aria-label="Capture choices" className="flex flex-wrap gap-3">
            {actions.map((action) => {
              const Icon = ACTION_ICON[action.key];
              const reasonId = `capture-${action.key}-reason`;
              return (
                <button
                  key={action.key}
                  type="button"
                  disabled={!action.enabled || (action.key === 'text' && capturePending)}
                  onClick={action.key === 'text' ? onCaptureText : undefined}
                  title={`${action.instrument} — ${action.title}`}
                  aria-describedby={reasonId}
                  className="flex min-w-0 flex-1 items-start gap-3 rounded-[var(--radius)] border border-border bg-card px-4 py-3 text-left transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:bg-card"
                >
                  <Icon aria-hidden="true" className="mt-0.5 h-[18px] w-[18px] flex-none text-muted-foreground" />
                  <span className="min-w-0">
                    <span className="block text-[13px] font-medium text-foreground">{action.title}</span>
                    {/* The reason is always rendered, so a disabled control is
                        never left sitting there unexplained. */}
                    <span id={reasonId} className="mt-0.5 block break-words text-xs text-muted-foreground">
                      {action.key === 'text' && capturePending ? 'Pen · reading bounded page text…' : action.reason}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>

          {captureError || capture?.state === 'unavailable' ? (
            <p role="status" className="mt-6 border-t border-border pt-4 text-[13px] text-muted-foreground">
              Text capture is unavailable. No page content was retained.
            </p>
          ) : capture?.state === 'ready' ? (
            <div role="status" className="mt-6 border-t border-border pt-4">
              <p className="text-[11px] uppercase tracking-wide text-muted-foreground/70">Latest text capture</p>
              <p className="mt-2 break-words text-sm text-foreground">{capture.title ?? 'Untitled page'}</p>
              <p className="mt-1 truncate font-mono text-[11.5px] text-muted-foreground">{capture.url ?? 'URL not projected'}</p>
              <p className="mt-2 break-all font-mono text-[11.5px] text-muted-foreground">
                SHA-256 {capture.textDigest}
              </p>
            </div>
          ) : surface.available ? (
            <dl className="mt-6 grid grid-cols-1 gap-x-6 border-t border-border sm:grid-cols-2">
              {[
                { label: 'Session', value: surface.sessionId },
                { label: 'Target', value: surface.targetId },
                { label: 'URL', value: surface.url },
              ].map((row) => (
                <div key={row.label} className="grid grid-cols-[90px_minmax(0,1fr)] gap-3 border-b border-border/60 py-2.5">
                  <dt className="text-xs text-muted-foreground">{row.label}</dt>
                  {/* An absent field is stated, never blanked into a gap that
                      reads as though the value were empty. */}
                  <dd className="min-w-0 truncate font-mono text-[11.5px] text-foreground">
                    {row.value ?? 'Not projected'}
                  </dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className="mt-6 border-t border-border pt-4 text-[13px] leading-relaxed text-muted-foreground">
              {surface.notice}
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
