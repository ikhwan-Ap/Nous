// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

import * as React from 'react';
import { Check, Copy } from 'lucide-react';

/** Hard input cap matching `ACP_TEXT_LIMIT` to keep parsing strictly linear and bounded. */
export const MAX_MARKDOWN_CHARS = 64_000;
const MAX_BLOCKS = 1_024;
const MAX_INLINE_TOKENS = 4_096;
const FENCE_LANG_RE = /^[A-Za-z0-9_+#.-]{1,24}$/;
const UNORDERED_ITEM_RE = /^\s*[-*+]\s+(.*)$/;
const ORDERED_ITEM_RE = /^\s*\d+\.\s+(.*)$/;

type MarkdownBlock =
  | { readonly kind: 'code'; readonly lang: string; readonly code: string }
  | { readonly kind: 'ul'; readonly items: readonly string[] }
  | { readonly kind: 'ol'; readonly items: readonly string[] }
  | { readonly kind: 'p'; readonly text: string };

/** Validate a link URL strictly to `http:` or `https:` (never `javascript:`, `data:`, etc.). */
export function isSafeHttpUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  if (/[\u0000-\u0020\u007f]/.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.href;
  } catch {
    return null;
  }
}

function sanitizeLang(raw: string): string {
  const token = raw.trim().split(/\s+/)[0] ?? '';
  return FENCE_LANG_RE.test(token) ? token : 'code';
}

function parseMarkdownBlocks(source: string): MarkdownBlock[] {
  const lines = source.split(/\r?\n/);
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length && blocks.length < MAX_BLOCKS) {
    const line = lines[i] ?? '';
    const trimmed = line.trim();
    if (!trimmed) {
      i += 1;
      continue;
    }

    if (trimmed.startsWith('```')) {
      const lang = sanitizeLang(trimmed.slice(3));
      i += 1;
      const codeLines: string[] = [];
      while (i < lines.length) {
        const next = lines[i] ?? '';
        if (next.trim().startsWith('```')) {
          i += 1;
          break;
        }
        codeLines.push(next);
        i += 1;
      }
      blocks.push({ kind: 'code', lang, code: codeLines.join('\n') });
      continue;
    }

    const ulMatch = UNORDERED_ITEM_RE.exec(line);
    if (ulMatch) {
      const items: string[] = [];
      while (i < lines.length) {
        const m = UNORDERED_ITEM_RE.exec(lines[i] ?? '');
        if (!m) break;
        items.push(m[1] ?? '');
        i += 1;
      }
      blocks.push({ kind: 'ul', items });
      continue;
    }

    const olMatch = ORDERED_ITEM_RE.exec(line);
    if (olMatch) {
      const items: string[] = [];
      while (i < lines.length) {
        const m = ORDERED_ITEM_RE.exec(lines[i] ?? '');
        if (!m) break;
        items.push(m[1] ?? '');
        i += 1;
      }
      blocks.push({ kind: 'ol', items });
      continue;
    }

    const paraLines: string[] = [line];
    i += 1;
    while (i < lines.length) {
      const next = lines[i] ?? '';
      const nextTrimmed = next.trim();
      if (
        !nextTrimmed
        || nextTrimmed.startsWith('```')
        || UNORDERED_ITEM_RE.test(next)
        || ORDERED_ITEM_RE.test(next)
      ) {
        break;
      }
      paraLines.push(next);
      i += 1;
    }
    blocks.push({ kind: 'p', text: paraLines.join('\n') });
  }

  return blocks;
}

function renderInline(text: string, depth = 0): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  let i = 0;
  let plainStart = 0;
  let key = 0;
  let tokens = 0;

  const flushPlain = (end: number) => {
    if (end > plainStart) {
      nodes.push(text.slice(plainStart, end));
    }
  };

  while (i < text.length && tokens < MAX_INLINE_TOKENS) {
    const ch = text[i];

    if (ch === '`') {
      const close = text.indexOf('`', i + 1);
      const newline = text.indexOf('\n', i + 1);
      if (close > i + 1 && (newline < 0 || close < newline)) {
        flushPlain(i);
        nodes.push(
          <code
            key={`c-${key++}`}
            className="rounded border border-border bg-muted/70 px-1 py-px font-mono text-[12px] text-foreground"
          >
            {text.slice(i + 1, close)}
          </code>,
        );
        tokens += 1;
        i = close + 1;
        plainStart = i;
        continue;
      }
    }

    if (ch === '*' && text[i + 1] === '*' && depth < 2) {
      const close = text.indexOf('**', i + 2);
      if (close > i + 2) {
        flushPlain(i);
        nodes.push(
          <strong key={`b-${key++}`} className="font-semibold text-foreground">
            {renderInline(text.slice(i + 2, close), depth + 1)}
          </strong>,
        );
        tokens += 1;
        i = close + 2;
        plainStart = i;
        continue;
      }
    }

    if (ch === '[') {
      const closeBracket = text.indexOf(']', i + 1);
      const nlBracket = text.indexOf('\n', i + 1);
      if (
        closeBracket > i + 1
        && (nlBracket < 0 || closeBracket < nlBracket)
        && text[closeBracket + 1] === '('
      ) {
        const nlParen = text.indexOf('\n', closeBracket + 2);
        const maxScan = Math.min(text.length, closeBracket + 2 + 2050);
        const limit = nlParen >= 0 ? Math.min(nlParen, maxScan) : maxScan;
        let closeParen = -1;
        let parenDepth = 0;
        for (let j = closeBracket + 2; j < limit; j += 1) {
          const c = text[j];
          if (c === '(') {
            parenDepth += 1;
          } else if (c === ')') {
            if (parenDepth === 0) {
              closeParen = j;
              break;
            }
            parenDepth -= 1;
          }
        }
        if (closeParen > closeBracket + 2) {
          const label = text.slice(i + 1, closeBracket);
          const rawUrl = text.slice(closeBracket + 2, closeParen);
          const safeHref = isSafeHttpUrl(rawUrl);
          flushPlain(i);
          if (safeHref) {
            nodes.push(
              <a
                key={`a-${key++}`}
                href={safeHref}
                target="_blank"
                rel="noopener noreferrer"
                className="underline decoration-muted-foreground/60 underline-offset-2 text-primary hover:opacity-80"
              >
                {label}
              </a>,
            );
          } else {
            nodes.push(label);
          }
          tokens += 1;
          i = closeParen + 1;
          plainStart = i;
          continue;
        }
      }
    }

    i += 1;
  }

  flushPlain(text.length);
  return nodes;
}

function FencedCodeBlock({ lang, code }: { readonly lang: string; readonly code: string }) {
  const [copied, setCopied] = React.useState(false);
  const timerRef = React.useRef<number | null>(null);

  React.useEffect(() => () => {
    if (timerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(timerRef.current);
    }
  }, []);

  const handleCopy = () => {
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return;
    void navigator.clipboard.writeText(code).then(() => {
      setCopied(true);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => {
        setCopied(false);
        timerRef.current = null;
      }, 1800);
    }).catch(() => undefined);
  };

  return (
    <div
      data-markdown-code-block="true"
      className="my-2 overflow-hidden rounded-[var(--radius)] border border-border bg-card"
    >
      <div className="flex items-center justify-between gap-2 border-b border-border bg-muted/50 px-2.5 py-1 text-[11px]">
        <span data-code-lang={lang} className="font-mono text-muted-foreground">
          {lang}
        </span>
        <button
          type="button"
          onClick={handleCopy}
          aria-label={`Copy ${lang} code`}
          className="inline-flex h-5 items-center gap-1 rounded border border-border bg-background px-1.5 text-[10px] text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {copied ? (
            <>
              <Check aria-hidden="true" className="h-3 w-3 text-emerald-500" />
              Copied
            </>
          ) : (
            <>
              <Copy aria-hidden="true" className="h-3 w-3 text-muted-foreground" />
              Copy
            </>
          )}
        </button>
      </div>
      <pre className="overflow-x-auto p-2.5 font-mono text-[12px] leading-relaxed text-foreground">
        <code>{code}</code>
      </pre>
    </div>
  );
}

/**
 * Zero-dependency, zero-HTML-injection Markdown renderer for assistant replies.
 * Supports fenced code blocks (+ language label & Copy), inline code, bold,
 * ordered/unordered lists, paragraphs, and strictly `http(s)` links.
 */
export function AgentMarkdown({ text }: { readonly text: string }): React.ReactElement {
  const truncated = text.length > MAX_MARKDOWN_CHARS;
  const bounded = truncated ? text.slice(0, MAX_MARKDOWN_CHARS) : text;
  const blocks = React.useMemo(() => parseMarkdownBlocks(bounded), [bounded]);

  return (
    <div data-agent-markdown="true" className="space-y-2 break-words text-[13px] leading-relaxed text-foreground">
      {blocks.map((block, index) => {
        if (block.kind === 'code') {
          return <FencedCodeBlock key={`code-${index}`} lang={block.lang} code={block.code} />;
        }
        if (block.kind === 'ul') {
          return (
            <ul key={`ul-${index}`} className="list-disc space-y-1 pl-5">
              {block.items.map((item, itemIdx) => (
                <li key={itemIdx}>{renderInline(item)}</li>
              ))}
            </ul>
          );
        }
        if (block.kind === 'ol') {
          return (
            <ol key={`ol-${index}`} className="list-decimal space-y-1 pl-5">
              {block.items.map((item, itemIdx) => (
                <li key={itemIdx}>{renderInline(item)}</li>
              ))}
            </ol>
          );
        }
        return (
          <p key={`p-${index}`} className="whitespace-pre-wrap">
            {renderInline(block.text)}
          </p>
        );
      })}
      {truncated ? (
        <p className="text-[11px] text-muted-foreground">(output truncated for display)</p>
      ) : null}
    </div>
  );
}
