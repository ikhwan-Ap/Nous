// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

import * as React from 'react';
import { Square } from 'lucide-react';
import type { AgentComposerState } from '@/lib/acp-desk-actions';

export const COMPOSER_MIN_ROWS = 2;
export const COMPOSER_MAX_ROWS = 10;

export function computeComposerRows(draft: string): number {
  if (!draft) return COMPOSER_MIN_ROWS;
  const lineCount = draft.split('\n').length;
  return Math.min(COMPOSER_MAX_ROWS, Math.max(COMPOSER_MIN_ROWS, lineCount));
}

export interface AgentPromptComposerProps {
  readonly draft: string;
  readonly composer: AgentComposerState;
  readonly composingRef: React.MutableRefObject<boolean>;
  readonly onDraftChange: (value: string) => void;
  readonly onSubmit: () => void;
  readonly onInterrupt: () => void;
}

export function AgentPromptComposer({
  draft,
  composer,
  composingRef,
  onDraftChange,
  onSubmit,
  onInterrupt,
}: AgentPromptComposerProps): React.ReactElement {
  const textareaRef = React.useRef<HTMLTextAreaElement | null>(null);
  const rows = computeComposerRows(draft);

  React.useEffect(() => {
    const el = textareaRef.current;
    if (!el || typeof window === 'undefined') return;
    el.style.height = 'auto';
    const computed = window.getComputedStyle(el);
    const lineHeight = Number.parseFloat(computed.lineHeight) || 20;
    const paddingTop = Number.parseFloat(computed.paddingTop) || 0;
    const paddingBottom = Number.parseFloat(computed.paddingBottom) || 0;
    const maxHeight = Math.ceil(lineHeight * COMPOSER_MAX_ROWS + paddingTop + paddingBottom);
    const nextHeight = Math.min(el.scrollHeight, maxHeight);
    if (nextHeight > 0) {
      el.style.height = `${nextHeight}px`;
    }
    el.style.overflowY = el.scrollHeight > maxHeight ? 'auto' : 'hidden';
  }, [draft]);

  return (
    <form
      className="flex flex-none items-end gap-2 border-t border-border px-4 py-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (composer.canSubmit) onSubmit();
      }}
    >
      <label htmlFor="agent-prompt" className="sr-only">Prompt</label>
      <textarea
        ref={textareaRef}
        id="agent-prompt"
        rows={rows}
        value={draft}
        disabled={composer.disabled}
        onChange={(event) => onDraftChange(event.target.value)}
        onCompositionStart={() => { composingRef.current = true; }}
        onCompositionEnd={() => { composingRef.current = false; }}
        onKeyDown={(event) => {
          if (composer.disabled) return;
          if (event.key !== 'Enter' || event.shiftKey) return;
          if (event.nativeEvent.isComposing || composingRef.current) return;
          event.preventDefault();
          if (composer.canSubmit) onSubmit();
        }}
        placeholder={composer.placeholder}
        className="min-w-0 flex-1 resize-none bg-transparent text-[13px] leading-5 text-foreground placeholder:text-muted-foreground focus-visible:outline-none"
      />
      {composer.mode === 'stop' ? (
        <button
          type="button"
          data-composer-action="stop"
          disabled={!composer.canStop}
          title={composer.stopping ? 'Stopping current turn' : 'Stop current turn'}
          onClick={onInterrupt}
          className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[var(--radius)] border border-destructive/60 bg-destructive px-3 text-[12px] font-medium text-destructive-foreground hover:bg-destructive/90 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Square aria-hidden="true" className="h-3 w-3 fill-current" />
          {composer.stopping ? 'Stopping…' : 'Stop'}
        </button>
      ) : (
        <button
          type="submit"
          data-composer-action="send"
          disabled={!composer.canSubmit}
          className="h-8 shrink-0 rounded-[var(--radius)] border border-border px-3 text-[12px] font-medium text-foreground hover:bg-accent disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          Send
        </button>
      )}
    </form>
  );
}
