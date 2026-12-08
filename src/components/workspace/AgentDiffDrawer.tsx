// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

import React from 'react';
import { AlertTriangle, Check, Copy, GitBranch, RefreshCw, X } from 'lucide-react';
import type { GitFileDiff, GitSnapshot } from '@/lib/acp-desk';

export const DIFF_DRAWER_CHANNEL_BANNER =
  'Local workspace diff (Channel 1) — bytes stay on disk, only digests & SHAs record in Nous.';

export type DiffLineKind = 'meta' | 'hunk' | 'add' | 'del' | 'context';

/** Classify one unified diff line for semantic syntax highlighting. */
export function classifyDiffLine(line: string): DiffLineKind {
  if (
    line.startsWith('diff --git ')
    || line.startsWith('index ')
    || line.startsWith('--- ')
    || line.startsWith('+++ ')
    || line.startsWith('new file mode ')
    || line.startsWith('deleted file mode ')
  ) {
    return 'meta';
  }
  if (line.startsWith('@@')) return 'hunk';
  if (line.startsWith('+')) return 'add';
  if (line.startsWith('-')) return 'del';
  return 'context';
}

const LINE_CLASSES: Readonly<Record<DiffLineKind, string>> = {
  meta: 'bg-muted/60 text-muted-foreground',
  hunk: 'bg-accent/60 text-accent-foreground',
  add: 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-200',
  del: 'bg-rose-500/15 text-rose-800 dark:text-rose-200',
  context: 'text-foreground',
};

function shortStatusCode(status: string): string {
  const lower = status.toLowerCase();
  if (lower === 'added' || lower === 'untracked') return 'A';
  if (lower === 'deleted') return 'D';
  if (lower === 'renamed') return 'R';
  return 'M';
}

export interface AgentDiffDrawerProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly snapshot: GitSnapshot | null;
  readonly selectedPath: string | null;
  readonly onSelectPath: (path: string) => void;
  readonly diff: GitFileDiff | null;
  readonly inlineDiff?: string;
  readonly loading: boolean;
  readonly error: string | null;
  readonly onRefresh?: () => void;
  readonly onRecordSha?: () => void;
  readonly recordingSha?: boolean;
  readonly shaRecorded?: boolean;
}

/**
 * Transient Channel-1 workspace Diff Drawer.
 *
 * Renders local workspace diffs on demand via hardened `acp_git_snapshot` /
 * `acp_file_diff` IPC without persisting hunks, paths, or branch names into
 * Nous durable storage.
 */
export function AgentDiffDrawer({
  open,
  onClose,
  snapshot,
  selectedPath,
  onSelectPath,
  diff,
  inlineDiff,
  loading,
  error,
  onRefresh,
  onRecordSha,
  recordingSha = false,
  shaRecorded = false,
}: AgentDiffDrawerProps) {
  const [copiedSha, setCopiedSha] = React.useState(false);

  React.useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const activeText = diff?.diff || inlineDiff || '';
  const diffLines = activeText ? activeText.split('\n') : [];
  const headSha = snapshot?.headSha ?? null;
  const baseSha = snapshot?.baseSha ?? null;
  const aheadCommits = snapshot?.aheadCommits ?? [];
  const changedFiles = snapshot?.changedFiles ?? [];
  const sensitiveFiles = snapshot?.sensitiveChangedFiles ?? [];

  const copyHeadSha = () => {
    const sha = headSha || baseSha;
    if (!sha || typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return;
    void navigator.clipboard.writeText(sha).then(() => {
      setCopiedSha(true);
      window.setTimeout(() => setCopiedSha(false), 1800);
    }).catch(() => undefined);
  };

  return (
    <aside
      role="dialog"
      aria-label="Workspace diff drawer"
      className="flex min-h-0 w-[30rem] max-w-[50%] shrink-0 flex-col border-l border-border bg-card"
    >
      <div className="flex flex-none items-center justify-between gap-2 border-b border-border px-3 py-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <GitBranch aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-primary" />
            <span className="truncate text-[12px] font-medium text-foreground">
              {snapshot?.branch || 'Local changes'}
            </span>
            {headSha ? (
              <button
                type="button"
                data-diff-sha-range="true"
                onClick={copyHeadSha}
                title={`Copy full SHA ${headSha}`}
                className="inline-flex items-center gap-1 rounded border border-border bg-background px-1.5 py-px font-mono text-[10px] text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                {baseSha && baseSha !== headSha
                  ? `${baseSha.slice(0, 7)} → ${headSha.slice(0, 7)}`
                  : headSha.slice(0, 7)}
                {aheadCommits.length > 0 ? ` (+${aheadCommits.length})` : ''}
                {copiedSha ? (
                  <Check aria-hidden="true" className="h-2.5 w-2.5 text-emerald-500" />
                ) : (
                  <Copy aria-hidden="true" className="h-2.5 w-2.5" />
                )}
              </button>
            ) : null}
          </div>
          {copiedSha ? (
            <span role="status" className="text-[10px] text-emerald-600 dark:text-emerald-400">
              Copied SHA
            </span>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {onRecordSha ? (
            <button
              type="button"
              disabled={recordingSha}
              onClick={onRecordSha}
              className="h-6 rounded-[var(--radius)] border border-border px-2 text-[11px] text-foreground hover:bg-accent disabled:opacity-50"
            >
              {shaRecorded ? 'SHA recorded' : recordingSha ? 'Recording…' : 'Record SHA'}
            </button>
          ) : null}
          {onRefresh ? (
            <button
              type="button"
              aria-label="Refresh git diff"
              onClick={onRefresh}
              className="flex h-6 w-6 items-center justify-center rounded-[var(--radius)] border border-border text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <RefreshCw aria-hidden="true" className="h-3 w-3" />
            </button>
          ) : null}
          <button
            type="button"
            aria-label="Close diff drawer"
            onClick={onClose}
            className="flex h-6 w-6 items-center justify-center rounded-[var(--radius)] border border-border text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <X aria-hidden="true" className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <p className="flex-none border-b border-border bg-muted/50 px-3 py-1.5 text-[11px] text-muted-foreground">
        {DIFF_DRAWER_CHANNEL_BANNER}
      </p>

      {sensitiveFiles.length > 0 ? (
        <div
          role="alert"
          data-diff-sensitive-files="true"
          className="flex-none border-b border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] text-foreground"
        >
          <p className="flex items-center gap-1.5 font-medium text-amber-800 dark:text-amber-200">
            <AlertTriangle aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
            Sensitive {sensitiveFiles.length === 1 ? 'file' : 'files'} modified ({sensitiveFiles.length}) — contents hidden
          </p>
          <p className="mt-1 font-mono text-[10px] text-foreground">{sensitiveFiles.join(', ')}</p>
        </div>
      ) : null}

      {aheadCommits.length > 0 ? (
        <div
          role="region"
          aria-label="Ahead commits"
          data-diff-ahead-commits="true"
          className="flex-none border-b border-border px-3 py-2"
        >
          <p className="mb-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
            Commits since base (+{aheadCommits.length})
          </p>
          <ul className="max-h-24 space-y-1 overflow-y-auto text-[11px]">
            {aheadCommits.map((commit) => (
              <li key={commit.sha} className="flex items-baseline gap-1.5">
                <span className="shrink-0 font-mono text-[10px] text-primary">
                  {commit.shortSha}
                </span>
                <span className="truncate text-foreground">{commit.subject || '(no subject)'}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {changedFiles.length > 0 ? (
        <div className="flex-none border-b border-border px-3 py-2">
          <p className="mb-1.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
            Changed files ({changedFiles.length})
          </p>
          <ul aria-label="Changed files" className="max-h-36 space-y-1 overflow-y-auto">
            {changedFiles.map((file) => {
              const active = file.path === selectedPath;
              return (
                <li key={file.path}>
                  <button
                    type="button"
                    aria-current={active ? 'true' : undefined}
                    onClick={() => onSelectPath(file.path)}
                    className={active
                      ? 'flex w-full items-center gap-2 rounded border border-border bg-accent px-2 py-1 text-left text-[11px] text-foreground'
                      : 'flex w-full items-center gap-2 rounded px-2 py-1 text-left text-[11px] text-foreground hover:bg-accent/50'}
                  >
                    <span className="w-4 shrink-0 font-mono text-[10px] uppercase text-muted-foreground">
                      {shortStatusCode(file.status)}
                    </span>
                    <span className="min-w-0 flex-1 truncate font-mono">{file.path}</span>
                    <span className="flex shrink-0 items-center gap-1 font-mono text-[10px]">
                      <span className="text-emerald-600 dark:text-emerald-400">+{file.additions}</span>
                      <span className="text-destructive">-{file.deletions}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex flex-none items-center justify-between gap-2 border-b border-border px-3 py-1.5 text-[11px]">
          <span className="min-w-0 truncate font-mono text-foreground">
            {selectedPath || 'Select a file to inspect'}
          </span>
          {diff ? (
            <span className="flex shrink-0 items-center gap-1.5 font-mono text-[10px]">
              <span className="rounded bg-emerald-500/15 px-1.5 py-px text-emerald-700 dark:text-emerald-300">
                +{diff.additions}
              </span>
              <span className="rounded bg-rose-500/15 px-1.5 py-px text-rose-700 dark:text-rose-300">
                -{diff.deletions}
              </span>
            </span>
          ) : null}
        </div>

        <div className="min-h-0 flex-1 overflow-auto bg-background p-2">
          {loading ? (
            <p className="px-1 py-2 text-[12px] text-muted-foreground">Loading local diff…</p>
          ) : error ? (
            <p role="alert" className="rounded border border-destructive/40 bg-destructive/10 px-2.5 py-2 text-[12px] text-destructive">
              {error}
            </p>
          ) : diffLines.length === 0 ? (
            <p className="px-1 py-2 text-[12px] text-muted-foreground">
              {selectedPath ? 'No uncommitted diff for this file.' : 'Choose a changed file above or click an edited file pill in the timeline.'}
            </p>
          ) : (
            <div className="font-mono text-[11px] leading-5">
              {diffLines.map((line, index) => {
                const kind = classifyDiffLine(line);
                return (
                  <div
                    key={index}
                    data-diff-kind={kind}
                    className={`whitespace-pre-wrap break-all px-1.5 ${LINE_CLASSES[kind]}`}
                  >
                    {line || ' '}
                  </div>
                );
              })}
            </div>
          )}
          {diff?.truncated ? (
            <p className="mt-2 rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-[11px] text-amber-700 dark:text-amber-300">
              Diff capped at 64 KiB for transient display.
            </p>
          ) : null}
        </div>
      </div>
    </aside>
  );
}
