import React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { Loader, Play, Square } from 'lucide-react';
import { bootstrapDesktopSession, desktopSessionToken } from '@/lib/desktop-api-transport';
import {
  applyAcpUpdate,
  describeAcpRefusal,
  recordedForExecution,
  replaceThreads,
  type AgentThread,
  type RecordedActivity,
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

function replyOf(value: unknown): DeskReply {
  return value && typeof value === 'object' ? value as DeskReply : {};
}

/**
 * Threads, the live turn, and the Nous rows for that execution.
 *
 * This is the ACP desk. The composer below it still belongs to the existing
 * host-control pane and is not this surface.
 */
export function AgentDesk({ recorded }: { recorded: readonly RecordedActivity[] }) {
  const queryClient = useQueryClient();
  const [threads, setThreads] = React.useState<AgentThread[]>([]);
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [draft, setDraft] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [harness, setHarness] = React.useState('grok-build');
  const [catalog, setCatalog] = React.useState<HarnessCard[]>([]);
  const [model, setModel] = React.useState('default');
  const [modelOptions, setModelOptions] = React.useState<Array<{ id: string; label: string }>>([
    { id: 'default', label: 'Provider default' },
  ]);

  const refresh = React.useCallback(async () => {
    try {
      const status = replyOf(await invoke('acp_status'));
      const reported = typeof status.harness === 'string' ? status.harness : 'grok-build';
      if (typeof status.harness === 'string') setHarness(status.harness);
      if (status.ok === false) setNotice(describeAcpRefusal(status.reason ?? null, reported));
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
      const next = replaceThreads(snapshots);
      setThreads(next);
      setSelectedId((current) => current ?? next[0]?.executionId ?? null);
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

  const selected = threads.find((thread) => thread.executionId === selectedId) ?? null;
  const evidence = recordedForExecution(recorded, selected?.executionId ?? null);

  const after = async (result: unknown) => {
    const reply = replyOf(result);
    if (typeof reply.harness === 'string') setHarness(reply.harness);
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
    if (!text || !selected) return;
    setBusy(true);
    setDraft('');
    try {
      await after(await invoke('acp_prompt', { executionId: selected.executionId, text }));
    } catch {
      setDraft(text);
      setNotice('The prompt did not reach the harness.');
    } finally {
      setBusy(false);
    }
  };

  const interrupt = async () => {
    if (!selected) return;
    setBusy(true);
    try {
      await after(await invoke('acp_interrupt', { executionId: selected.executionId }));
    } finally {
      setBusy(false);
    }
  };

  const resume = async () => {
    if (!selected) return;
    setBusy(true);
    try {
      await after(await invoke('acp_resume', { executionId: selected.executionId }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label="Agent desk" className="mx-8 mt-6 rounded-xl border border-border bg-card">
      <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-2">
        <div className="min-w-0">
          <h2 className="text-[13px] font-medium text-foreground">Agent</h2>
          <p className="truncate text-[11px] text-muted-foreground">
            {(catalog.find((card) => card.kind === harness)?.label ?? 'Checking the harness')} over ACP. Turns are recorded in Nous as evidence, not as a chat log.
          </p>
        </div>
        <div className="flex items-center gap-1" role="group" aria-label="Harness">
          {(catalog.length > 0 ? catalog : [
            { kind: 'grok-build', label: 'Grok Build', installed: false, version: '', signedIn: null, authHint: '' },
            { kind: 'cursor-agent', label: 'Cursor', installed: false, version: '', signedIn: null, authHint: '' },
          ]).map((card) => (
            <button
              key={card.kind}
              type="button"
              aria-pressed={harness === card.kind}
              title={[card.installed ? 'installed' : 'not installed', card.signedIn === true ? 'signed in' : card.signedIn === false ? 'signed out' : 'sign-in not checked', card.version].filter(Boolean).join(', ')}
              onClick={() => {
                void invoke('acp_select', { kind: card.kind }).then((value) => {
                  const reply = replyOf(value);
                  if (reply.ok === false) setNotice(describeAcpRefusal(reply.reason ?? null, card.kind));
                  else void refresh();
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
        <button
          type="button"
          onClick={() => { void openThread(); }}
          disabled={busy}
          className="flex h-7 items-center gap-1 rounded-[var(--radius)] border border-border px-2 text-[12px] text-foreground hover:bg-accent disabled:opacity-60"
        >
          {busy ? <Loader className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
          New thread
        </button>
      </div>
      {notice && (
        <p role="status" className="border-b border-border px-4 py-2 text-[12px] text-muted-foreground">{notice}</p>
      )}
      <div className="grid min-h-[280px] grid-cols-[200px_minmax(0,1fr)]">
        <ul aria-label="Threads" className="border-r border-border">
          {threads.length === 0 && (
            <li className="px-3 py-3 text-[12px] text-muted-foreground">No thread yet.</li>
          )}
          {threads.map((thread) => (
            <li key={thread.executionId}>
              <button
                type="button"
                onClick={() => setSelectedId(thread.executionId)}
                aria-current={thread.executionId === selectedId}
                className="flex w-full flex-col items-start gap-0.5 px-3 py-2 text-left hover:bg-accent aria-[current=true]:bg-accent"
              >
                <span className="w-full truncate text-[12px] text-foreground">{thread.title}</span>
                <span className="text-[10px] uppercase tracking-wide text-muted-foreground">{thread.status}</span>
              </button>
            </li>
          ))}
        </ul>
        <div className="flex min-w-0 flex-col">
          {!selected ? (
            <p className="px-4 py-4 text-[13px] text-muted-foreground">Open a thread to start a session.</p>
          ) : (
            <>
              <div className="flex items-center gap-2 border-b border-border px-4 py-2">
                <span className="rounded-full border border-border px-2 py-0.5 text-[10px] uppercase tracking-wide text-muted-foreground">
                  {selected.status}
                </span>
                {selected.step ? (
                  <span className="min-w-0 truncate text-[12px] text-foreground">Now: {selected.step}</span>
                ) : null}
                {selected.usage ? (
                  <span className="text-[11px] text-muted-foreground" aria-label="Context used">{selected.usage}</span>
                ) : null}
                {harness === 'cursor-agent' ? (
                  <label className="ml-auto text-[11px] text-muted-foreground">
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
                <button type="button" onClick={() => { void interrupt(); }} disabled={busy || selected.status !== 'running'} className="flex h-7 items-center gap-1 rounded-[var(--radius)] border border-border px-2 text-[12px] disabled:opacity-50">
                  <Square className="h-3 w-3" /> Interrupt
                </button>
                <button type="button" onClick={() => { void resume(); }} disabled={busy} className="h-7 rounded-[var(--radius)] border border-border px-2 text-[12px] disabled:opacity-50">
                  Resume
                </button>
              </div>
              <div className="max-h-64 space-y-3 overflow-auto px-4 py-3">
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
              </div>
              <form
                className="flex items-end gap-2 border-t border-border px-4 py-3"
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
                  onChange={(event) => setDraft(event.target.value)}
                  placeholder="Tell the agent what to do"
                  className="min-w-0 flex-1 resize-none bg-transparent text-[13px] text-foreground placeholder:text-muted-foreground focus-visible:outline-none"
                />
                <button type="submit" disabled={busy || draft.trim().length === 0} className="h-7 rounded-[var(--radius)] border border-border px-2 text-[12px] disabled:opacity-50">
                  Send
                </button>
              </form>
              <div className="border-t border-border px-4 py-3">
                <h3 className="text-[11px] uppercase tracking-wide text-muted-foreground">Recorded in Nous</h3>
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
      </div>
    </section>
  );
}
