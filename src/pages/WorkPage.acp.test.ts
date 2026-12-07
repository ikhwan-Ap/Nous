// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import test from 'node:test';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import { AgentThreadSidebar } from '../components/workspace/AgentThreadSidebar';
import { AgentDesk } from '../components/workspace/AgentDesk';
import { HISTORY_RESUME_NOTE, type AgentThread } from '../lib/acp-desk';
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

function providers(node: ReactNode): ReactNode {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return createElement(QueryClientProvider, { client }, node);
}

function renderWorkPage(): string {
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

test('the desktop stage source mounts the desk and keeps host diagnostics collapsed', () => {
  const page = readFileSync(join(root, 'src', 'pages', 'WorkPage.tsx'), 'utf8');
  const deskBranch = page.slice(page.indexOf("primarySurface === 'acp_desk'"));
  assert.match(deskBranch, /<AgentDesk /);
  assert.match(deskBranch, /className="flex min-h-0 flex-1 flex-col"/);
  assert.match(deskBranch, /Host PTY Diagnostics/);
  assert.match(deskBranch, /aria-expanded=\{diagnosticsOpen\}/);
  assert.match(deskBranch, /surface\.mountDiagnosticsPane \?/);
  assert.match(deskBranch, /<HostSessionPane/);
  assert.doesNotMatch(page, /max-h-64/);
  assert.match(page, /const \[diagnosticsOpen, setDiagnosticsOpen\] = React\.useState\(false\)/);
});

test('the web preview keeps the work composer and does not mount the desk', () => {
  withTauri(false, () => {
    const html = renderWorkPage();
    assert.match(html, /aria-label="Work composer"/);
    assert.match(html, /No work yet/);
    assert.match(html, /aria-label="Browser"/);
    assert.match(html, /Focus canvas/);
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

test('the desk derives history from recent work and preselects cursor', () => {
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
  assert.match(html, /aria-label="Agent desk"/);
  assert.match(html, /Audit the auth flow/);
  assert.match(html, /aria-pressed="true"[^>]*>Cursor/);
  assert.match(html, /id="agent-prompt"/);
  assert.doesNotMatch(html, /max-h-64/);
  assert.match(html, /Checking the harness/);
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
  const page = readFileSync(join(root, 'src', 'pages', 'WorkPage.tsx'), 'utf8');
  assert.match(desk, /const DEFAULT_HARNESS = 'cursor-agent'/);
  assert.match(desk, /useState\(DEFAULT_HARNESS\)/);
  assert.match(desk, /: DEFAULT_HARNESS/);
  assert.doesNotMatch(desk, /max-h-64/);
  assert.match(desk, /onCompositionStart/);
  assert.match(page, /resolveWorkSurfaceMode\(/);
  assert.match(page, /primarySurface === 'acp_desk'/);
  assert.match(page, /flex min-h-0 flex-1 flex-col/);
  assert.match(page, /Host PTY Diagnostics/);
  assert.match(page, /const \[diagnosticsOpen, setDiagnosticsOpen\] = React\.useState\(false\)/);
  assert.match(page, /showDiagnostics: diagnosticsOpen/);
  assert.match(page, /surface\.hideLegacyComposer \? null/);
  const paneAt = page.indexOf('<HostSessionPane');
  const composerAt = page.indexOf('aria-label="Work composer"');
  assert.ok(paneAt > composerAt);
});
