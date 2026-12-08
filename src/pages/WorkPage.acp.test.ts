// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import test from 'node:test';
import React, { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router';
import { AgentThreadSidebar, shortExecutionId } from '../components/workspace/AgentThreadSidebar';
import {
  AgentDesk,
  NO_THREAD_COMPOSER_PLACEHOLDER,
  describeAgentComposer,
  draftComposerPlaceholder,
  requestHistoryResume,
  shouldShowResumeAction,
  submitAgentPrompt,
} from '../components/workspace/AgentDesk';
import { HISTORY_RESUME_NOTE, mergeHistoricalThreads, type AgentThread } from '../lib/acp-desk';
import { WorkPage } from './WorkPage';

const root = process.cwd();

function withTauri(value: boolean, run: () => void): void {
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'isTauri');
  Object.defineProperty(globalThis, 'isTauri', { configurable: true, value });
  try {
    run();
  } finally {
    if (prior) Object.defineProperty(globalThis, 'isTauri', prior);
    else Reflect.deleteProperty(globalThis, 'isTauri');
  }
}

async function withMockTauriInvoke<T>(
  handler: (command: string, args: unknown) => Promise<unknown> | unknown,
  run: () => Promise<T>,
): Promise<T> {
  const priorWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      __TAURI_INTERNALS__: {
        invoke: async (command: string, args: unknown) => handler(command, args),
      },
    },
  });
  try {
    return await run();
  } finally {
    if (priorWindow) Object.defineProperty(globalThis, 'window', priorWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  }
}

function headingTexts(html: string, tag: 'h1' | 'h2' | 'h3'): string[] {
  const re = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'g');
  const out: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(html))) {
    out.push((match[1] ?? '').replace(/<[^>]+>/g, '').trim());
  }
  return out;
}

function danglingAriaControls(html: string): string[] {
  const ids = new Set<string>();
  for (const match of html.matchAll(/\bid="([^"]+)"/g)) {
    if (match[1]) ids.add(match[1]);
  }
  const missing: string[] = [];
  for (const match of html.matchAll(/\baria-controls="([^"]+)"/g)) {
    const raw = match[1] ?? '';
    for (const target of raw.split(/\s+/).filter(Boolean)) {
      if (!ids.has(target)) missing.push(target);
    }
  }
  return missing;
}

function providers(node: ReactNode): ReactNode {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return createElement(QueryClientProvider, { client }, node);
}

function renderWorkPage(): string {
  const priorReact = Object.getOwnPropertyDescriptor(globalThis, 'React');
  Object.defineProperty(globalThis, 'React', { configurable: true, value: React });
  try {
    return renderToStaticMarkup(providers(
      createElement(MemoryRouter, { initialEntries: ['/'] },
        createElement(Routes, null,
          createElement(Route, {
            element: createElement(Outlet, {
              context: {
                details: { open: false, available: true },
                onToggleDetails: () => undefined,
                focus: { active: false, toggleLabel: 'Focus canvas' },
                onToggleFocus: () => undefined,
              },
            }),
          }, createElement(Route, { index: true, element: createElement(WorkPage) })),
        ),
      ),
    ));
  } finally {
    if (priorReact) Object.defineProperty(globalThis, 'React', priorReact);
    else Reflect.deleteProperty(globalThis, 'React');
  }
}

function thread(partial: Pick<AgentThread, 'executionId' | 'title' | 'status' | 'harness'> & Partial<AgentThread>): AgentThread {
  return {
    messages: [],
    tools: [],
    plan: [],
    files: [],
    permissions: [],
    step: '',
    ...partial,
  };
}

function invokeArgumentText(source: string): string[] {
  const calls: string[] = [];
  const re = /\binvoke\s*\(/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(source))) {
    let index = match.index + match[0].length;
    let depth = 1;
    const start = index;
    while (index < source.length && depth > 0) {
      const ch = source[index];
      if (ch === '(') depth += 1;
      else if (ch === ')') depth -= 1;
      else if (ch === '\'' || ch === '"' || ch === '`') {
        const quote = ch;
        index += 1;
        while (index < source.length && source[index] !== quote) {
          if (source[index] === '\\') index += 1;
          index += 1;
        }
      }
      index += 1;
    }
    calls.push(source.slice(start, Math.max(start, index - 1)));
  }
  return calls;
}

function productionSources(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) productionSources(full, out);
    else if ((extname(full) === '.ts' || extname(full) === '.tsx') && !full.includes('.test.')) out.push(full);
  }
  return out;
}

test('the rendered Tauri work stage mounts one h1, Agent desk, no dangling aria-controls, and omits legacy composer and HostSessionPane', () => {
  withTauri(true, () => {
    const html = renderWorkPage();
    assert.deepEqual(headingTexts(html, 'h1'), ['Agent']);
    assert.match(html, /aria-label="Agent desk"/);
    assert.match(html, /data-workspace-folder-chip="true"/);
    assert.doesNotMatch(html, /data-web-preview-banner/);
    assert.doesNotMatch(html, /aria-label="Work identity"/);
    assert.doesNotMatch(html, /aria-label="Work composer"/);
    assert.doesNotMatch(html, /Host PTY Diagnostics/);
    assert.doesNotMatch(html, /id="host-pty-diagnostics"/);
    assert.deepEqual(danglingAriaControls(html), []);
    assert.doesNotMatch(html, /Live host output/);
    assert.doesNotMatch(html, /aria-label="Host session"/);
    assert.doesNotMatch(html, /max-h-64/);
  });
});

test('the web preview keeps the work composer, renders one h1, and does not mount the desk', () => {
  withTauri(false, () => {
    const html = renderWorkPage();
    assert.deepEqual(headingTexts(html, 'h1'), ['No work yet']);
    assert.deepEqual(danglingAriaControls(html), []);
    assert.match(html, /aria-label="Work composer"/);
    assert.match(html, /data-web-preview-banner="true"/);
    assert.match(html, /npm run desktop/);
    assert.match(html, /No work yet/);
    assert.doesNotMatch(html, /aria-label="Browser"/);
    assert.doesNotMatch(html, /aria-label="Agent desk"/);
    assert.doesNotMatch(html, /Live host output/);
    assert.doesNotMatch(html, /Host PTY Diagnostics/);
  });
});

test('the thread sidebar shows live harness and sha, and a read-only history row', () => {
  const html = renderToStaticMarkup(createElement(AgentThreadSidebar, {
    threads: [
      thread({
        executionId: 'desktop.exec.running',
        title: 'Fix the adapter',
        status: 'running',
        harness: 'cursor-agent',
        headSha: 'abcdef1234567890',
      }),
      thread({
        executionId: 'desktop.exec.waiting',
        title: 'Waiting on review',
        status: 'waiting',
        harness: 'agy',
      }),
      thread({
        executionId: 'desktop.exec.hist',
        title: 'desktop.exec.hist',
        status: 'history',
        harness: 'grok-build',
        historical: true,
        headSha: 'ffff111222333444',
        recordedStatus: 'completed',
        recordedOutcome: 'finished',
        recordedTime: '2026-09-11T11:00:00.000Z',
      }),
    ],
    selectedId: 'desktop.exec.hist',
    onSelect: () => undefined,
    onCreate: () => undefined,
    onOpenHistory: () => undefined,
  }));
  assert.match(html, /3 threads/);
  assert.match(html, /New thread/);
  assert.match(html, /Fix the adapter/);
  assert.match(html, />Cursor</);
  assert.match(html, />Agy</);
  assert.match(html, /data-status="running"/);
  assert.match(html, /data-status="waiting"/);
  assert.match(html, /data-status="history"/);
  assert.match(html, /abcdef1/);
  const historyAt = html.indexOf('data-thread-kind="history"');
  assert.ok(historyAt > 0);
  const historyRow = html.slice(historyAt, historyAt + 900);
  assert.doesNotMatch(historyRow, /Grok|ffff111/);
  assert.match(html, /Recorded work/);
  assert.match(html, /completed/);
  assert.match(html, /finished/);
  assert.match(html, /aria-current="true"/);
  assert.match(html, new RegExp(HISTORY_RESUME_NOTE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(html, /title="desktop\.exec\.running"/);
});

test('shortExecutionId strips desktop.exec. before truncating and preserves full id in title', () => {
  assert.equal(shortExecutionId('desktop.exec.1111aaaa'), '1111aaaa');
  assert.equal(shortExecutionId('desktop.exec.2222bbbb'), '2222bbbb');
  assert.equal(shortExecutionId('desktop.exec.1111aaaa2222bbbb'), '1111aaaa…');
  assert.equal(shortExecutionId('exec-1234567890abcdef'), 'exec-123…');
  const html = renderToStaticMarkup(createElement(AgentThreadSidebar, {
    threads: [
      thread({
        executionId: 'desktop.exec.1111aaaa',
        title: 'First historical run',
        status: 'history',
        harness: '',
        historical: true,
        recordedStatus: 'completed',
      }),
      thread({
        executionId: 'desktop.exec.2222bbbb',
        title: 'Second historical run',
        status: 'history',
        harness: '',
        historical: true,
        recordedStatus: 'completed',
      }),
    ],
    selectedId: null,
    onSelect: () => undefined,
    onCreate: () => undefined,
    onOpenHistory: () => undefined,
  }));
  assert.match(html, /1111aaaa/);
  assert.match(html, /2222bbbb/);
  assert.doesNotMatch(html, /desktop\.…/);
  assert.match(html, /title="desktop\.exec\.1111aaaa"/);
  assert.match(html, /title="desktop\.exec\.2222bbbb"/);
});

test('the desk derives history from recent work, preselects cursor, enables draft-first composer, and hides held harnesses by default', () => {
  const html = renderToStaticMarkup(providers(createElement(AgentDesk, {
    recorded: [{
      id: 'hist',
      label: 'Audit the auth flow',
      status: 'completed',
      outcome: 'finished',
      time: '2026-09-11T11:00:00.000Z',
      executionId: 'desktop.exec.hist',
    }],
  })));
  assert.deepEqual(headingTexts(html, 'h1'), ['Agent']);
  assert.match(html, /aria-label="Agent desk"/);
  assert.match(html, /Audit the auth flow/);
  assert.match(html, /aria-pressed="true"[^>]*>Cursor/);
  assert.match(html, /data-harness-kind="agy"/);
  assert.doesNotMatch(html, /data-harness-kind="grok-build"/);
  assert.doesNotMatch(html, /data-harness-kind="claude-code"/);
  // Draft-first composer is enabled with no selected thread, carrying the Cursor placeholder.
  assert.match(html, /<textarea[^>]*id="agent-prompt"/);
  assert.doesNotMatch(html, /<textarea[^>]*id="agent-prompt"[^>]*disabled/);
  assert.match(html, new RegExp(`placeholder="${NO_THREAD_COMPOSER_PLACEHOLDER}"`));
  assert.match(html, /<button type="submit"[^>]*data-composer-action="send"[^>]*disabled=""[^>]*>Send<\/button>/);
  assert.match(html, /aria-label="Copy sign-in command"/);
  assert.doesNotMatch(html, /max-h-64/);
  assert.match(html, /Checking the harness/);
});

test('openHistory calls acp_resume and stays read-only on unknown_thread', async () => {
  const calls: Array<{ command: string; args: unknown }> = [];
  const recorded = [{
    id: 'hist-1',
    label: 'Audit the auth flow',
    status: 'completed',
    outcome: 'finished',
    time: '2026-09-11T11:00:00.000Z',
    executionId: 'desktop.exec.hist1',
  }];
  await withMockTauriInvoke(
    (command, args) => {
      calls.push({ command, args });
      return { ok: false, reason: 'unknown_thread', executionId: null, harness: null, status: null };
    },
    async () => {
      const outcome = await requestHistoryResume('desktop.exec.hist1');
      assert.deepEqual(outcome, { kind: 'readonly_history' });
    },
  );
  assert.deepEqual(calls, [{ command: 'acp_resume', args: { executionId: 'desktop.exec.hist1' } }]);

  // Live threads stay empty so the selected row remains read-only history with composer disabled.
  const merged = mergeHistoricalThreads([], recorded);
  const selected = merged.find((item) => item.executionId === 'desktop.exec.hist1') ?? null;
  assert.equal(selected?.historical, true);
  assert.equal(selected?.status, 'history');
  assert.deepEqual(describeAgentComposer({ selected, controlBusy: false, draft: 'Follow up' }), {
    disabled: true,
    mode: 'send',
    canSubmit: false,
    canStop: false,
    stopping: false,
    placeholder: HISTORY_RESUME_NOTE,
  });

  // When WP-12 rehydrates a thread, requestHistoryResume forwards the reply for refresh/promotion.
  await withMockTauriInvoke(
    () => ({ ok: true, reason: null, executionId: 'desktop.exec.hist1', harness: 'cursor-agent', status: 'waiting' }),
    async () => {
      const resumed = await requestHistoryResume('desktop.exec.hist1');
      assert.equal(resumed.kind, 'reply');
    },
  );
});

test('composer supports draft-first send, keeps Stop enabled during running turns, gates Resume, and preserves draft on failure', async () => {
  // Draft-first composer stays enabled when selected === null with harness-specific placeholder.
  assert.equal(draftComposerPlaceholder('cursor-agent'), 'Message Cursor…');
  assert.equal(draftComposerPlaceholder('agy'), 'Message Antigravity…');
  assert.deepEqual(describeAgentComposer({ selected: null, harness: 'cursor-agent', controlBusy: false, draft: 'Audit auth' }), {
    disabled: false,
    mode: 'send',
    canSubmit: true,
    canStop: false,
    stopping: false,
    placeholder: 'Message Cursor…',
  });
  assert.deepEqual(describeAgentComposer({ selected: null, harness: 'agy', controlBusy: false, draft: '' }), {
    disabled: false,
    mode: 'send',
    canSubmit: false,
    canStop: false,
    stopping: false,
    placeholder: 'Message Antigravity…',
  });

  const live = thread({
    executionId: 'desktop.exec.live1',
    title: 'Active thread',
    status: 'waiting',
    harness: 'cursor-agent',
  });
  assert.deepEqual(describeAgentComposer({ selected: live, controlBusy: false, draft: '   ' }), {
    disabled: false,
    mode: 'send',
    canSubmit: false,
    canStop: false,
    stopping: false,
    placeholder: 'Tell the agent what to do',
  });
  assert.deepEqual(describeAgentComposer({ selected: live, controlBusy: false, draft: 'Audit auth' }), {
    disabled: false,
    mode: 'send',
    canSubmit: true,
    canStop: false,
    stopping: false,
    placeholder: 'Tell the agent what to do',
  });

  // While acp_prompt is pending (sending: true) and status === 'running', Stop is enabled and never blocked by sending/controlBusy.
  const running = thread({
    executionId: 'desktop.exec.run1',
    title: 'Running thread',
    status: 'running',
    harness: 'cursor-agent',
  });
  assert.deepEqual(
    describeAgentComposer({
      selected: running,
      controlBusy: true,
      sending: true,
      interruptingId: null,
      draft: '',
    }),
    {
      disabled: false,
      mode: 'stop',
      canSubmit: false,
      canStop: true,
      stopping: false,
      placeholder: 'Tell the agent what to do',
    },
  );
  // While interruptingId matches the running thread, composer enters Stopping… state and disables repeat clicks.
  assert.deepEqual(
    describeAgentComposer({
      selected: running,
      controlBusy: false,
      sending: true,
      interruptingId: 'desktop.exec.run1',
      draft: '',
    }),
    {
      disabled: false,
      mode: 'stop',
      canSubmit: false,
      canStop: false,
      stopping: true,
      placeholder: 'Tell the agent what to do',
    },
  );

  // Resume is shown only on historical && resumable or live status === 'interrupted'.
  assert.equal(shouldShowResumeAction(null), false);
  assert.equal(shouldShowResumeAction(live), false);
  assert.equal(shouldShowResumeAction(running), false);
  assert.equal(shouldShowResumeAction({ ...live, status: 'done' }), false);
  assert.equal(shouldShowResumeAction({ ...live, status: 'interrupted' }), true);
  assert.equal(shouldShowResumeAction({ ...live, historical: true, resumable: false, status: 'history' }), false);
  assert.equal(shouldShowResumeAction({ ...live, historical: true, resumable: true, status: 'history' }), true);

  // Blank draft with selected === null: blocked with zero IPC calls.
  const blankCalls: Array<{ command: string; args: unknown }> = [];
  await withMockTauriInvoke(
    (command, args) => {
      blankCalls.push({ command, args });
      return { ok: true };
    },
    async () => {
      const outcome = await submitAgentPrompt({
        selected: null,
        draft: '   ',
        harness: 'cursor-agent',
        ensureSession: async () => 'sess-1',
      });
      assert.deepEqual(outcome, { kind: 'blocked', clearDraft: false });
    },
  );
  assert.equal(blankCalls.length, 0);

  // Draft-first send with selected === null: calls acp_open, reports opened executionId, then calls acp_prompt.
  const draftFirstCalls: Array<{ command: string; args: unknown }> = [];
  const openedEvents: Array<{ executionId: string; harness: string; status: string | null }> = [];
  await withMockTauriInvoke(
    (command, args) => {
      draftFirstCalls.push({ command, args });
      if (command === 'acp_open') {
        return { ok: true, reason: null, executionId: 'desktop.exec.opened1', harness: 'agy', status: 'waiting' };
      }
      if (command === 'acp_prompt') {
        return { ok: true, reason: null, executionId: 'desktop.exec.opened1', harness: 'agy', status: 'waiting' };
      }
      return { ok: false };
    },
    async () => {
      const outcome = await submitAgentPrompt({
        selected: null,
        draft: '  Audit auth  ',
        harness: 'agy',
        ensureSession: async () => 'sess-draft-1',
        onThreadOpened: (opened) => openedEvents.push(opened),
      });
      assert.equal(outcome.kind, 'accepted');
      assert.equal(outcome.clearDraft, true);
      if (outcome.kind === 'accepted') {
        assert.equal(outcome.reply.executionId, 'desktop.exec.opened1');
      }
    },
  );
  assert.deepEqual(draftFirstCalls, [
    { command: 'acp_open', args: { session: 'sess-draft-1' } },
    { command: 'acp_prompt', args: { executionId: 'desktop.exec.opened1', text: 'Audit auth' } },
  ]);
  assert.deepEqual(openedEvents, [
    { executionId: 'desktop.exec.opened1', harness: 'agy', status: 'waiting' },
  ]);

  // Draft-first send when acp_open fails: preserves draft (clearDraft: false) and never calls acp_prompt.
  const failedOpenCalls: Array<{ command: string; args: unknown }> = [];
  await withMockTauriInvoke(
    (command, args) => {
      failedOpenCalls.push({ command, args });
      return { ok: false, reason: 'auth_required', executionId: null, harness: 'agy', status: null };
    },
    async () => {
      const outcome = await submitAgentPrompt({
        selected: null,
        draft: 'Audit auth',
        harness: 'agy',
        ensureSession: async () => 'sess-draft-2',
      });
      assert.equal(outcome.kind, 'refused');
      assert.equal(outcome.clearDraft, false);
      if (outcome.kind === 'refused') {
        assert.equal(outcome.refusalReason, 'auth_required');
        assert.match(outcome.notice, /agy acp --login/);
      }
    },
  );
  assert.deepEqual(failedOpenCalls, [{ command: 'acp_open', args: { session: 'sess-draft-2' } }]);

  // I-2: Draft-first send when acp_open fails with harness_error surfaces redacted errorMessage.
  await withMockTauriInvoke(
    () => ({
      ok: false,
      reason: 'harness_error',
      errorCode: -32603,
      errorMessage: 'Internal error: invalid MCP schema',
      executionId: null,
      harness: 'agy',
      status: null,
    }),
    async () => {
      const outcome = await submitAgentPrompt({
        selected: null,
        draft: 'Audit auth',
        harness: 'agy',
        ensureSession: async () => 'sess-draft-err',
      });
      assert.equal(outcome.kind, 'refused');
      assert.equal(outcome.clearDraft, false);
      if (outcome.kind === 'refused') {
        assert.equal(outcome.refusalReason, 'harness_error');
        assert.equal(outcome.notice, 'Agy: Internal error: invalid MCP schema');
      }
    },
  );

  // Refused prompt: preserves draft and surfaces refusal reason + plain-English notice (incl. US-26 reasons).
  const refusedCalls: Array<{ command: string; args: unknown }> = [];
  await withMockTauriInvoke(
    (command, args) => {
      refusedCalls.push({ command, args });
      return { ok: false, reason: 'turn_idle_timeout', idleTimeoutSecs: 300, executionId: null, harness: 'cursor-agent', status: 'interrupted' };
    },
    async () => {
      const outcome = await submitAgentPrompt({ selected: live, draft: 'Audit auth', harness: 'cursor-agent' });
      assert.deepEqual(outcome, {
        kind: 'refused',
        clearDraft: false,
        refusalReason: 'turn_idle_timeout',
        notice: 'Cursor stopped responding for 5 minutes; the turn was cancelled.',
      });
    },
  );
  assert.deepEqual(refusedCalls, [{ command: 'acp_prompt', args: { executionId: 'desktop.exec.live1', text: 'Audit auth' } }]);

  // IPC error: preserves draft and surfaces transport notice.
  await withMockTauriInvoke(
    () => {
      throw new Error('bridge offline');
    },
    async () => {
      const outcome = await submitAgentPrompt({ selected: live, draft: 'Audit auth', harness: 'cursor-agent' });
      assert.deepEqual(outcome, {
        kind: 'error',
        clearDraft: false,
        notice: 'The prompt did not reach the harness.',
      });
    },
  );

  // Accepted prompt: trims sent text and clears draft.
  await withMockTauriInvoke(
    (_command, args) => {
      assert.deepEqual(args, { executionId: 'desktop.exec.live1', text: 'Audit auth' });
      return { ok: true, reason: null, executionId: 'desktop.exec.live1', harness: 'cursor-agent', status: 'running' };
    },
    async () => {
      const outcome = await submitAgentPrompt({ selected: live, draft: '  Audit auth  ', harness: 'cursor-agent' });
      assert.equal(outcome.kind, 'accepted');
      assert.equal(outcome.clearDraft, true);
    },
  );
});

test('no Tauri invoke arguments contain login', () => {
  const sources = productionSources(join(root, 'src'));
  let seen = 0;
  for (const file of sources) {
    const source = readFileSync(file, 'utf8');
    if (!/\binvoke\s*\(/.test(source)) continue;
    for (const args of invokeArgumentText(source)) {
      seen += 1;
      assert.equal(/login/i.test(args), false, `${file} passes login to invoke`);
    }
  }
  assert.ok(seen > 0, 'expected at least one invoke call to scan');
  const desk = readFileSync(join(root, 'src', 'components', 'workspace', 'AgentDesk.tsx'), 'utf8');
  const deskActions = readFileSync(join(root, 'src', 'lib', 'acp-desk-actions.ts'), 'utf8');
  const deskComposer = readFileSync(join(root, 'src', 'components', 'workspace', 'AgentPromptComposer.tsx'), 'utf8');
  const deskBundle = [
    desk,
    deskActions,
    deskComposer,
    readFileSync(join(root, 'src', 'components', 'workspace', 'AgentDeskHeader.tsx'), 'utf8'),
    readFileSync(join(root, 'src', 'components', 'workspace', 'AgentThreadToolbar.tsx'), 'utf8'),
    readFileSync(join(root, 'src', 'components', 'workspace', 'AgentFallbackReplayBar.tsx'), 'utf8'),
    readFileSync(join(root, 'src', 'components', 'workspace', 'AgentConfigOptionsPicker.tsx'), 'utf8'),
  ].join('\n');
  const page = readFileSync(join(root, 'src', 'pages', 'WorkPage.tsx'), 'utf8');
  assert.match(deskActions, /const DEFAULT_HARNESS = 'cursor-agent'/);
  assert.match(desk, /useState\(DEFAULT_HARNESS\)/);
  assert.match(desk, /: DEFAULT_HARNESS/);
  assert.doesNotMatch(deskBundle, /max-h-64/);
  assert.match(deskComposer, /onCompositionStart/);
  assert.match(page, /resolveWorkSurfaceMode\(/);
  assert.match(page, /primarySurface === 'acp_desk'/);
  assert.match(page, /flex min-h-0 flex-1 flex-col/);
  assert.doesNotMatch(page, /Host PTY Diagnostics|HostSessionPane|DesktopHostStatus|BrowserSurface/);
  assert.match(page, /surface\.hideLegacyComposer \? null/);

  // US-23 M-1: initial acp_status refusal in refresh() forwards full refusal detail context.
  const refreshStart = desk.indexOf("const status = replyOf(await invoke('acp_status'));");
  const refreshEnd = desk.indexOf("const cards = await invoke('acp_catalog');", refreshStart);
  assert.ok(refreshStart > 0 && refreshEnd > refreshStart, 'refresh() acp_status block must exist');
  const refreshStatusBlock = desk.slice(refreshStart, refreshEnd);
  assert.match(refreshStatusBlock, /idleTimeoutSecs:\s*status\.idleTimeoutSecs/);
  assert.match(refreshStatusBlock, /resetAt:\s*status\.resetAt/);
  assert.match(refreshStatusBlock, /errorMessage:\s*status\.errorMessage/);
  assert.match(refreshStatusBlock, /errorCode:\s*status\.errorCode/);
});
