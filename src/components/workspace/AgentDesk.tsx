import React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { Square } from 'lucide-react';
import { AgentThreadSidebar } from '@/components/workspace/AgentThreadSidebar';
import { bootstrapDesktopSession, desktopSessionToken } from '@/lib/desktop-api-transport';
import {
  HISTORY_RESUME_NOTE,
  applyAcpUpdate,
  describeAcpRefusal,
  describeHarnessLoginHint,
  mergeHistoricalThreads,
  recordedForExecution,
  replaceThreads,
  type AgentThread,
  type RecentWorkEntry,
} from '@/lib/acp-desk';

interface DeskReply {
  ok?: boolean;
  reason?: string | null;
  executionId?: string | null;
  harness?: string | null;
  status?: string | null;
}

interface HarnessCard {
  kind: string;
  label: string;
  installed: boolean;
  version: string;
  signedIn: boolean | null;
  authHint: string;
}

interface ModelState {
  current?: string;
  options?: Array<{ id?: string; label?: string }>;
}

const DEFAULT_HARNESS = 'cursor-agent';

const FALLBACK_HARNESSES: readonly HarnessCard[] = [
  { kind: 'cursor-agent', label: 'Cursor', installed: false, version: '', signedIn: null, authHint: '' },
  { kind: 'grok-build', label: 'Grok Build', installed: false, version: '', signedIn: null, authHint: '' },
  { kind: 'agy', label: 'Agy', installed: false, version: '', signedIn: null, authHint: '' },
];

function replyOf(value: unknown): DeskReply {
  return value && typeof value === 'object' ? value as DeskReply : {};
}

export const NO_THREAD_COMPOSER_PLACEHOLDER = 'Open a thread to start a session';

export interface AgentComposerState {
  readonly disabled: boolean;
  readonly canSubmit: boolean;
  readonly placeholder: string;
}

export function describeAgentComposer(input: {
  selected: Pick<AgentThread, 'historical'> | null;
  busy: boolean;
  draft: string;
}): AgentComposerState {
  const disabled = !input.selected || input.selected.historical === true;
  const placeholder = !input.selected
    ? NO_THREAD_COMPOSER_PLACEHOLDER
    : input.selected.historical
      ? HISTORY_RESUME_NOTE
      : 'Tell the agent what to do';
  return {
    disabled,
    canSubmit: !input.busy && !disabled && input.draft.trim().length > 0,
    placeholder,
  };
}

export type SubmitPromptOutcome =
  | { readonly kind: 'blocked'; readonly clearDraft: false }
  | { readonly kind: 'accepted'; readonly clearDraft: true; readonly reply: DeskReply }
  | {
      readonly kind: 'refused';
      readonly clearDraft: false;
      readonly refusalReason: string | null;
      readonly notice: string;
    }
  | { readonly kind: 'error'; readonly clearDraft: false; readonly notice: string };

export async function submitAgentPrompt(input: {
  selected: Pick<AgentThread, 'executionId' | 'historical'> | null;
  draft: string;
  harness: string;
}): Promise<SubmitPromptOutcome> {
  const text = input.draft.trim();
  if (!text || !input.selected || input.selected.historical) {
    return { kind: 'blocked', clearDraft: false };
  }
  try {
    const result = await invoke('acp_prompt', {
      executionId: input.selected.executionId,
      text,
    });
    const reply = replyOf(result);
    if (reply.ok !== true) {
      return {
        kind: 'refused',
        clearDraft: false,
        refusalReason: typeof reply.reason === 'string' ? reply.reason : null,
        notice: describeAcpRefusal(reply.reason ?? null, reply.harness ?? input.harness)
          ?? 'The prompt did not reach the harness.',
      };
    }
    return { kind: 'accepted', clearDraft: true, reply };
  } catch {
    return {
      kind: 'error',
      clearDraft: false,
      notice: 'The prompt did not reach the harness.',
    };
  }
}

export type HistoryResumeOutcome =
  | { readonly kind: 'readonly_history' }
  | { readonly kind: 'reply'; readonly result: unknown }
  | { readonly kind: 'error'; readonly notice: string };

export async function requestHistoryResume(executionId: string): Promise<HistoryResumeOutcome> {
  try {
    const result = await invoke('acp_resume', { executionId });
    const reply = replyOf(result);
    if (reply.reason === 'unknown_thread') return { kind: 'readonly_history' };
    return { kind: 'reply', result };
  } catch {
    return { kind: 'error', notice: 'This window cannot reach the desktop host.' };
  }
}

/**
 * Full-height ACP stage: one thread list, one transcript, one composer.
 *
 * Host PTY controls stay on the work page, behind the diagnostics toggle.
 */
export function AgentDesk({ recorded }: { recorded: readonly RecentWorkEntry[] }) {
  const queryClient = useQueryClient();
  const [threads, setThreads] = React.useState<AgentThread[]>([]);
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [draft, setDraft] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [refusalReason, setRefusalReason] = React.useState<string | null>(null);
  const [harness, setHarness] = React.useState(DEFAULT_HARNESS);
  const [catalog, setCatalog] = React.useState<HarnessCard[]>([]);
  const [model, setModel] = React.useState('default');
  const [modelOptions, setModelOptions] = React.useState<Array<{ id: string; label: string }>>([
    { id: 'default', label: 'Provider default' },
  ]);
  const composingRef = React.useRef(false);
  const sendingRef = React.useRef(false);

  const refresh = React.useCallback(async () => {
    try {
      const status = replyOf(await invoke('acp_status'));
      const reported = typeof status.harness === 'string' && status.harness
        ? status.harness
        : DEFAULT_HARNESS;
      if (typeof status.harness === 'string' && status.harness) setHarness(status.harness);
      if (status.ok === false) {
        setRefusalReason(typeof status.reason === 'string' ? status.reason : null);
        setNotice(describeAcpRefusal(status.reason ?? null, reported));
      } else {
        setRefusalReason(null);
        setNotice(null);
      }
      const cards = await invoke('acp_catalog');
      if (Array.isArray(cards)) setCatalog(cards as HarnessCard[]);
      const models = await invoke('acp_models') as ModelState;
      if (models && Array.isArray(models.options)) {
        const options = models.options.flatMap((option) => {
          if (!option || typeof option.id !== 'string' || typeof option.label !== 'string') return [];
          return [{ id: option.id, label: option.label }];
        });
        if (options.length > 0) setModelOptions(options);
        if (typeof models.current === 'string') setModel(models.current);
      }
      const snapshots = await invoke('acp_threads');
      setThreads((current) => replaceThreads(snapshots, current));
    } catch {
      setNotice('This window cannot reach the desktop host.');
    }
  }, []);

  React.useEffect(() => {
    void refresh();
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void listen('nous://acp', (event) => {
      setThreads((current) => applyAcpUpdate(current, event.payload));
      const payload = event.payload;
      if (payload && typeof payload === 'object' && 'executionId' in payload) {
        const executionId = (payload as { executionId?: unknown }).executionId;
        if (typeof executionId === 'string') {
          setSelectedId((current) => current ?? executionId);
        }
      }
    }, { target: { kind: 'WebviewWindow', label: 'operator' } }).then((stop) => {
      if (cancelled) stop();
      else unlisten = stop;
    }).catch(() => undefined);
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [refresh]);

  React.useEffect(() => {
    if (selectedId || threads.length === 0) return;
    const first = threads[0]?.executionId;
    if (first) setSelectedId(first);
  }, [threads, selectedId]);

  const visibleThreads = mergeHistoricalThreads(threads, recorded);
  const selected = visibleThreads.find((thread) => thread.executionId === selectedId) ?? null;
  const composer = describeAgentComposer({ selected, busy, draft });
  const evidence = recordedForExecution(recorded, selected?.executionId ?? null);
  const loginHint = describeHarnessLoginHint(harness);
  const showLoginHint = catalog.length === 0 || visibleThreads.length === 0 || refusalReason === 'auth_required';

  const after = async (result: unknown) => {
    const reply = replyOf(result);
    if (typeof reply.harness === 'string') setHarness(reply.harness);
    setRefusalReason(reply.ok === false && typeof reply.reason === 'string' ? reply.reason : null);
    setNotice(reply.ok === false ? describeAcpRefusal(reply.reason ?? null, reply.harness ?? harness) : null);
    if (reply.executionId) setSelectedId(reply.executionId);
    await queryClient.invalidateQueries({ queryKey: ['lifecycle-work'] });
    await refresh();
  };

  const openThread = async () => {
    setBusy(true);
    try {
      if (!desktopSessionToken()) await bootstrapDesktopSession();
      const session = desktopSessionToken();
      if (!session) {
        setNotice('Nous did not issue a desktop session. Check the backend.');
        return;
      }
      await after(await invoke('acp_open', { session }));
    } catch {
      setNotice('The host could not open a thread.');
    } finally {
      setBusy(false);
    }
  };

  const send = async () => {
    const text = draft.trim();
    if (sendingRef.current || !text || !selected || selected.historical) return;
    sendingRef.current = true;
    setBusy(true);
    try {
      const outcome = await submitAgentPrompt({ selected, draft, harness });
      if (outcome.kind === 'blocked') return;
      if (outcome.kind === 'refused') {
        setRefusalReason(outcome.refusalReason);
        setNotice(outcome.notice);
        return;
      }
      if (outcome.kind === 'error') {
        setNotice(outcome.notice);
        return;
      }
      setDraft('');
      setRefusalReason(null);
      setNotice(null);
      if (typeof outcome.reply.harness === 'string') setHarness(outcome.reply.harness);
      if (outcome.reply.executionId) setSelectedId(outcome.reply.executionId);
      await queryClient.invalidateQueries({ queryKey: ['lifecycle-work'] });
      await refresh();
    } finally {
      sendingRef.current = false;
      setBusy(false);
    }
  };

  const interrupt = async () => {
    if (!selected || selected.historical) return;
    setBusy(true);
    try {
      await after(await invoke('acp_interrupt', { executionId: selected.executionId }));
    } finally {
      setBusy(false);
    }
  };

  const resume = async () => {
    if (!selected || selected.historical) return;
    setBusy(true);
    try {
      await after(await invoke('acp_resume', { executionId: selected.executionId }));
    } finally {
      setBusy(false);
    }
  };

  const openHistory = async (executionId: string) => {
    setSelectedId(executionId);
    setBusy(true);
    try {
      const outcome = await requestHistoryResume(executionId);
      if (outcome.kind === 'readonly_history') return;
      if (outcome.kind === 'error') {
        setNotice(outcome.notice);
        return;
      }
      await after(outcome.result);
    } finally {
      setBusy(false);
    }
  };

  const harnesses = catalog.length > 0 ? catalog : FALLBACK_HARNESSES;

  return (
    <section aria-label="Agent desk" className="flex min-h-0 flex-1 flex-col bg-background">
      <div className="flex flex-none items-center justify-between gap-3 border-b border-border px-4 py-2">
        <div className="min-w-0">
          <h1 className="text-[13px] font-medium text-foreground">Agent</h1>
          <p className="truncate text-[11px] text-muted-foreground">
            {(harnesses.find((card) => card.kind === harness)?.label ?? 'Checking the harness')} over ACP. Turns are recorded in Nous as evidence, not as a chat log.
          </p>
        </div>
        <div className="flex items-center gap-1" role="group" aria-label="Harness">
          {harnesses.map((card) => (
            <button
              key={card.kind}
              type="button"
              aria-pressed={harness === card.kind}
              title={[card.installed ? 'installed' : 'not installed', card.signedIn === true ? 'signed in' : card.signedIn === false ? 'signed out' : 'sign-in not checked', card.version].filter(Boolean).join(', ')}
              onClick={() => {
                void invoke('acp_select', { kind: card.kind }).then((value) => {
                  const reply = replyOf(value);
                  if (reply.ok === false) {
                    setRefusalReason(typeof reply.reason === 'string' ? reply.reason : null);
                    setNotice(describeAcpRefusal(reply.reason ?? null, card.kind));
                  } else {
                    setHarness(card.kind);
                    void refresh();
                  }
                }).catch(() => setNotice('This window cannot reach the desktop host.'));
              }}
              className={harness === card.kind
                ? 'h-7 rounded-[var(--radius)] border border-border bg-accent px-2 text-[12px] text-foreground'
                : 'h-7 rounded-[var(--radius)] border border-border px-2 text-[12px] text-muted-foreground'}
            >
              {card.label}
              <span className="ml-1 text-[10px] uppercase text-muted-foreground">
                {card.installed ? (card.signedIn === false ? 'signed out' : card.version || 'installed') : 'missing'}
              </span>
            </button>
          ))}
        </div>
      </div>
      {notice && (
        <p role="status" className="border-b border-border px-4 py-2 text-[12px] text-muted-foreground">{notice}</p>
      )}
      {showLoginHint && loginHint ? (
        <div className="border-b border-border px-4 py-2">
          <p className="text-[12px] text-muted-foreground">
            {refusalReason === 'auth_required'
              ? 'Authentication required.'
              : catalog.length === 0
                ? 'Checking the harness.'
                : 'No thread yet.'}
          </p>
          <input
            readOnly
            value={loginHint}
            aria-label="Sign-in hint"
            className="mt-1 w-full bg-transparent font-mono text-[12px] text-foreground focus-visible:outline-none"
          />
        </div>
      ) : null}
      <div className="flex min-h-0 flex-1">
        <AgentThreadSidebar
          threads={visibleThreads}
          selectedId={selectedId}
          onSelect={setSelectedId}
          onCreate={() => { void openThread(); }}
          onOpenHistory={(executionId) => { void openHistory(executionId); }}
          creating={busy}
        />
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3">
            {!selected ? (
              <p className="text-[13px] text-muted-foreground">Open a thread to start a session.</p>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-full border border-border px-2 py-0.5 text-[10px] uppercase tracking-wide text-muted-foreground">
                    {selected.historical ? 'history' : selected.status}
                  </span>
                  {selected.step ? (
                    <span className="min-w-0 truncate text-[12px] text-foreground">Now: {selected.step}</span>
                  ) : null}
                  {selected.usage ? (
                    <span className="text-[11px] text-muted-foreground" aria-label="Context used">{selected.usage}</span>
                  ) : null}
                  {harness === DEFAULT_HARNESS && !selected.historical ? (
                    <label className="text-[11px] text-muted-foreground">
                      Model
                      <select
                        aria-label="Cursor model"
                        value={modelOptions.some((option) => option.id === model) ? model : 'default'}
                        onChange={(event) => {
                          const next = event.target.value;
                          setModel(next);
                          void invoke('acp_model', { model: next }).then((value) => {
                            const reply = replyOf(value);
                            if (reply.ok === false) setNotice(describeAcpRefusal(reply.reason ?? 'model_rejected', harness));
                          });
                        }}
                        className="ml-1 rounded-[var(--radius)] border border-border bg-transparent px-1 text-[12px] text-foreground"
                      >
                        {modelOptions.map((option) => (
                          <option key={option.id} value={option.id}>{option.label}</option>
                        ))}
                      </select>
                    </label>
                  ) : null}
                  <button type="button" onClick={() => { void interrupt(); }} disabled={busy || selected.historical || selected.status !== 'running'} className="flex h-7 items-center gap-1 rounded-[var(--radius)] border border-border px-2 text-[12px] disabled:opacity-50">
                    <Square className="h-3 w-3" /> Interrupt
                  </button>
                  <button type="button" onClick={() => { void resume(); }} disabled={busy || selected.historical} className="h-7 rounded-[var(--radius)] border border-border px-2 text-[12px] disabled:opacity-50">
                    Resume
                  </button>
                </div>
                {selected.historical ? (
                  <p role="status" className="text-[12px] text-muted-foreground">{HISTORY_RESUME_NOTE}</p>
                ) : null}
                {selected.messages.map((message, index) => (
                  message.role === 'thought' ? (
                    <details key={`${message.role}-${index}`} className="text-[12px] text-muted-foreground">
                      <summary className="cursor-pointer text-[10px] uppercase tracking-wide">Thought</summary>
                      <p className="mt-1 italic">{message.text}</p>
                    </details>
                  ) : (
                    <p key={`${message.role}-${index}`} className="text-[13px] text-foreground">
                      <span className="mr-2 text-[10px] uppercase tracking-wide text-muted-foreground">{message.role}</span>
                      {message.text}
                    </p>
                  )
                ))}
                {selected.plan.length > 0 && (
                  <ol aria-label="Plan" className="space-y-1">
                    {selected.plan.map((step, index) => (
                      <li key={`${step.title}-${index}`} className="text-[12px] text-foreground">
                        <span className="mr-2 text-[10px] uppercase text-muted-foreground">{step.status}</span>
                        {step.title}
                      </li>
                    ))}
                  </ol>
                )}
                {selected.tools.length > 0 && (
                  <ul aria-label="Tool calls" className="space-y-1">
                    {selected.tools.map((tool) => (
                      <li key={tool.id}>
                        <details className="rounded-md border border-border px-2 py-1">
                          <summary className="cursor-pointer text-[12px] text-foreground">
                            <span className="mr-2 font-mono text-[11px] uppercase text-muted-foreground">{tool.status}</span>
                            {tool.title}
                          </summary>
                          <p className="mt-1 font-mono text-[11px] text-muted-foreground">
                            {tool.target || tool.name}
                            {tool.sha ? <span className="ml-2" title={tool.sha}>{tool.sha.slice(0, 7)}</span> : null}
                          </p>
                          {tool.diff ? (
                            <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap font-mono text-[11px] text-foreground">{tool.diff}</pre>
                          ) : null}
                        </details>
                      </li>
                    ))}
                  </ul>
                )}
                {selected.permissions.length > 0 && (
                  <ul aria-label="Permissions">
                    {selected.permissions.map((item, index) => (
                      <li key={`${item.title}-${index}`} className="text-[12px] text-foreground">
                        <span className="mr-2 text-[10px] uppercase text-muted-foreground">{item.decision}</span>
                        {item.title}
                      </li>
                    ))}
                  </ul>
                )}
                {selected.files.some((file) => file.status === 'opened') && (
                  <ul aria-label="Files opened">
                    {selected.files.filter((file) => file.status === 'opened').map((file) => (
                      <li key={file.path} className="font-mono text-[12px] text-foreground">{file.path}</li>
                    ))}
                  </ul>
                )}
                {selected.files.some((file) => file.status !== 'opened') && (
                  <ul aria-label="File edits">
                    {selected.files.filter((file) => file.status !== 'opened').map((file) => (
                      <li key={file.path} className="font-mono text-[12px] text-foreground">{file.path}</li>
                    ))}
                  </ul>
                )}
                <div>
                  <h2 className="text-[11px] uppercase tracking-wide text-muted-foreground">Recorded in Nous</h2>
                  {evidence.length === 0 ? (
                    <p className="mt-1 text-[12px] text-muted-foreground">Nothing recorded for this thread yet.</p>
                  ) : (
                    <ul className="mt-1 space-y-1">
                      {evidence.map((entry) => (
                        <li key={entry.id} className="text-[12px] text-foreground">
                          {entry.label}
                          {entry.status ? <span className="ml-2 text-[10px] uppercase text-muted-foreground">{entry.status}</span> : null}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </>
            )}
          </div>
          <form
            className="flex flex-none items-end gap-2 border-t border-border px-4 py-3"
            onSubmit={(event) => {
              event.preventDefault();
              void send();
            }}
          >
            <label htmlFor="agent-prompt" className="sr-only">Prompt</label>
            <textarea
              id="agent-prompt"
              rows={2}
              value={draft}
              disabled={composer.disabled}
              onChange={(event) => setDraft(event.target.value)}
              onCompositionStart={() => { composingRef.current = true; }}
              onCompositionEnd={() => { composingRef.current = false; }}
              onKeyDown={(event) => {
                if (composer.disabled) return;
                if (event.key !== 'Enter' || event.shiftKey) return;
                if (event.nativeEvent.isComposing || composingRef.current) return;
                event.preventDefault();
                void send();
              }}
              placeholder={composer.placeholder}
              className="min-w-0 flex-1 resize-none bg-transparent text-[13px] text-foreground placeholder:text-muted-foreground focus-visible:outline-none"
            />
            <button type="submit" disabled={!composer.canSubmit} className="h-7 rounded-[var(--radius)] border border-border px-2 text-[12px] disabled:opacity-50">
              Send
            </button>
          </form>
        </div>
      </div>
    </section>
  );
}
