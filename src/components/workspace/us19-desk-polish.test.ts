// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AgentDiffDrawer } from './AgentDiffDrawer';
import { AgentMarkdown, MAX_MARKDOWN_CHARS, isSafeHttpUrl } from './AgentMarkdown';
import { AgentPromptComposer, COMPOSER_MAX_ROWS, COMPOSER_MIN_ROWS, computeComposerRows } from './AgentPromptComposer';
import { AgentRecordedPanel, shouldCollapseRecordedPanel } from './AgentRecordedPanel';
import { AgentThreadSidebar, visibleThreadTitle } from './AgentThreadSidebar';
import { AgentThreadToolbar } from './AgentThreadToolbar';
import {
  AgentTimeline,
  PERMISSION_TIMEOUT_LABEL,
  buildTimelineTurns,
  formatSettledPermissionLabel,
} from './AgentTimeline';
import {
  WEB_PREVIEW_FOLDER_REASON,
  WorkspaceFolderChip,
  setWorkspaceCwdViaHost,
} from './WorkspaceFolderChip';
import { applyAcpUpdate, describeHarnessReadinessBadge, type AgentThread } from '@/lib/acp-desk';
import {
  describeContinuedFromBadge,
  describeWorkspaceCwdError,
  extractWorkspaceBasename,
  formatContinueFromLabel,
  formatCredentialSourceLabel,
  inferBrowseRoot,
  parseBrowseDirsResponse,
  parseWorkspaceCwdDto,
  resolveBrowseTargetPath,
} from '@/lib/settings-logic';

function withReactGlobal<T>(fn: () => T): T {
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'React');
  Object.defineProperty(globalThis, 'React', { configurable: true, value: React });
  try {
    return fn();
  } finally {
    if (prior) Object.defineProperty(globalThis, 'React', prior);
    else Reflect.deleteProperty(globalThis, 'React');
  }
}

function makeThread(overrides: Partial<AgentThread> = {}): AgentThread {
  return {
    executionId: 'desktop.exec.us19t1',
    title: 'US-19 test thread',
    status: 'waiting',
    harness: 'cursor-agent',
    messages: [],
    tools: [],
    plan: [],
    files: [],
    permissions: [],
    step: '',
    ...overrides,
  };
}

test('WorkspaceFolderChip renders real basename, full path in title, env badge, and read-only web preview', () => {
  assert.equal(extractWorkspaceBasename('/workspace/nous-live/us19r'), 'us19r');
  assert.equal(extractWorkspaceBasename('/workspace/nous-live/us19r/'), 'us19r');
  assert.equal(extractWorkspaceBasename('C:\\Users\\dev\\my-repo\\'), 'my-repo');
  assert.equal(extractWorkspaceBasename(''), 'Workspace');
  assert.equal(extractWorkspaceBasename(null), 'Workspace');

  const desktopHtml = withReactGlobal(() =>
    renderToStaticMarkup(
      createElement(WorkspaceFolderChip, {
        cwd: '/workspace/nous-live/us19r',
        source: 'env',
        isDesktop: true,
      }),
    ),
  );
  assert.match(desktopHtml, /data-workspace-folder-chip="true"/);
  assert.match(desktopHtml, /<button[^>]*data-workspace-folder-chip="true"/);
  assert.match(desktopHtml, /title="\/workspace\/nous-live\/us19r"/);
  assert.match(desktopHtml, />us19r</);
  assert.match(desktopHtml, />env</);

  const webChipHtml = withReactGlobal(() =>
    renderToStaticMarkup(
      createElement(WorkspaceFolderChip, {
        cwd: '/workspace/nous-live/us19r',
        source: 'default',
        isDesktop: false,
      }),
    ),
  );
  assert.match(webChipHtml, /data-workspace-folder-chip="true"/);
  assert.match(webChipHtml, /data-readonly="true"/);
  assert.doesNotMatch(webChipHtml, /<button/);
  assert.match(webChipHtml, new RegExp(WEB_PREVIEW_FOLDER_REASON));
  assert.match(webChipHtml, /npm run desktop/);

  const webSettingsHtml = withReactGlobal(() =>
    renderToStaticMarkup(
      createElement(WorkspaceFolderChip, {
        cwd: '/workspace/nous-live/us19r',
        source: 'settings',
        isDesktop: false,
        variant: 'settings',
      }),
    ),
  );
  assert.match(webSettingsHtml, /data-workspace-folder-section="true"/);
  assert.match(webSettingsHtml, /data-readonly="true"/);
  assert.match(webSettingsHtml, /Run npm run desktop/);
});

test('WorkspaceFolderChip IPC helper respects all Rust refusals and browse-dirs path helpers stay bounded', async () => {
  assert.deepEqual(
    parseWorkspaceCwdDto({ cwd: '/workspace/repo', source: 'settings' }),
    { cwd: '/workspace/repo', source: 'settings' },
  );
  assert.equal(parseWorkspaceCwdDto({ ok: true, reason: null }), null);
  assert.equal(parseWorkspaceCwdDto({ cwd: '/bad\x00path', source: 'settings' }), null);

  const calls: Array<{ command: string; args?: Record<string, unknown> }> = [];
  const okRes = await setWorkspaceCwdViaHost({
    path: '  /workspace/other-repo  ',
    projectId: 'nous',
    invokeFn: async (command, args) => {
      calls.push({ command, args });
      return { cwd: '/workspace/other-repo', source: 'settings' };
    },
  });
  assert.deepEqual(okRes, {
    ok: true,
    dto: { cwd: '/workspace/other-repo', source: 'settings' },
  });
  assert.deepEqual(calls, [
    {
      command: 'acp_set_workspace_cwd',
      args: { path: '/workspace/other-repo', projectId: 'nous' },
    },
  ]);

  // Every Rust WorkspaceCwdError refusal surfaces cleanly without bypassing.
  const refusals: Array<[string, RegExp]> = [
    ['thread_running', /Stop the running turn/i],
    ['sensitive_directory', /System, credential, or \.git/i],
    ['relative_path', /absolute folder path/i],
    ['not_found', /does not exist/i],
    ['not_a_directory', /not a directory/i],
    ['filesystem_root', /filesystem root/i],
    ['home_directory', /home directory/i],
    ['unauthorized_window', /authorized operator window/i],
    ['host_unavailable', /unavailable/i],
  ];
  for (const [code, pattern] of refusals) {
    const res = await setWorkspaceCwdViaHost({
      path: '/etc',
      invokeFn: async () => {
        throw code;
      },
    });
    assert.equal(res.ok, false, `expected ${code} to fail`);
    if (!res.ok) assert.match(res.error, pattern);
    assert.match(describeWorkspaceCwdError(new Error(code)), pattern);
  }

  // /api/browse-dirs parsing and root inference on POSIX and Windows paths.
  const parsed = parseBrowseDirsResponse({
    current: '.',
    parent: null,
    entries: ['nous-live', 'other-repo', '../escape', 'bad/name', 'ok-dir'],
  });
  assert.deepEqual(parsed, {
    current: '.',
    parent: null,
    entries: ['nous-live', 'other-repo', 'ok-dir'],
  });
  const posixRoot = inferBrowseRoot('/workspace/nous-live/us19r', parsed?.entries ?? []);
  assert.equal(posixRoot, '/workspace');
  assert.equal(
    resolveBrowseTargetPath({ browseRoot: posixRoot, browseCurrent: 'nous-live', entryName: 'us20' }),
    '/workspace/nous-live/us20',
  );
  const winRoot = inferBrowseRoot('C:\\dev\\nous-live\\us19r', ['nous-live', 'other']);
  assert.equal(winRoot, 'C:\\dev');
  assert.equal(
    resolveBrowseTargetPath({ browseRoot: winRoot, browseCurrent: 'nous-live', entryName: 'us20' }),
    'C:\\dev\\nous-live\\us20',
  );
});

test('AgentMarkdown renders safe blocks, blocks hostile links/scripts/entities, handles unterminated fences and huge input', () => {
  // Source safety: zero dangerouslySetInnerHTML, zero markdown npm deps.
  const mdSource = readFileSync(
    join(process.cwd(), 'src', 'components', 'workspace', 'AgentMarkdown.tsx'),
    'utf8',
  );
  assert.equal(/dangerouslySetInnerHTML/.test(mdSource), false);

  // URL validator strictly allows http/https only.
  assert.equal(isSafeHttpUrl('https://example.com/docs?q=1'), 'https://example.com/docs?q=1');
  assert.equal(isSafeHttpUrl('http://127.0.0.1:8080/health'), 'http://127.0.0.1:8080/health');
  for (const hostileUrl of [
    'javascript:alert(1)',
    'JAVASCRIPT:alert(1)',
    'java\tscript:alert(1)',
    'java\nscript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'file:///etc/passwd',
    '//evil.example/xss',
    '',
  ]) {
    assert.equal(isSafeHttpUrl(hostileUrl), null, `expected ${JSON.stringify(hostileUrl)} rejected`);
  }

  const md = [
    'Intro with **bold**, `inline_code`, and [Safe link](https://example.com/a).',
    '',
    '- Unordered item with [Evil JS](javascript:alert(1))',
    '- Data link [Evil Data](data:text/html,<script>alert(1)</script>)',
    '',
    '1. First step',
    '2. Second step',
    '',
    '```ts',
    'const x = "<script>alert(1)</script>";',
    '```',
  ].join('\n');

  const html = withReactGlobal(() =>
    renderToStaticMarkup(createElement(AgentMarkdown, { text: md })),
  );
  assert.match(html, /<strong[^>]*>bold<\/strong>/);
  assert.match(html, /<code[^>]*>inline_code<\/code>/);
  assert.match(html, /<a[^>]*href="https:\/\/example\.com\/a"[^>]*rel="noopener noreferrer"/);
  assert.match(html, /<ul\b/);
  assert.match(html, /<ol\b/);
  assert.match(html, /data-code-lang="ts"/);
  assert.match(html, /aria-label="Copy ts code"/);
  assert.doesNotMatch(html, /href="javascript:/i);
  assert.doesNotMatch(html, /href="data:/i);
  assert.match(html, /<li>Unordered item with Evil JS<\/li>/);
  assert.match(html, /<li>Data link Evil Data<\/li>/);
  assert.doesNotMatch(html, /<script>/i);

  // Hostile script tags, img onerror, svg onload, HTML entities (must not double-decode), and unterminated fence.
  const hostile = [
    '<script>alert(1)</script> <img src=x onerror=alert(2)> <svg onload=alert(3)> &lt;script&gt; &#x3C;svg&#x3E;',
    '',
    '```python',
    'print("unterminated fence")',
  ].join('\n');
  const hostileHtml = withReactGlobal(() =>
    renderToStaticMarkup(createElement(AgentMarkdown, { text: hostile })),
  );
  assert.doesNotMatch(hostileHtml, /<script\b/i);
  assert.doesNotMatch(hostileHtml, /<img\b/i);
  assert.doesNotMatch(hostileHtml, /<svg[^>]*onload/i);
  assert.match(hostileHtml, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(hostileHtml, /&lt;svg onload=alert\(3\)&gt;/);
  assert.match(hostileHtml, /&amp;lt;script&amp;gt;/);
  assert.match(hostileHtml, /&amp;#x3C;svg&amp;#x3E;/);
  assert.match(hostileHtml, /data-code-lang="python"/);
  assert.match(hostileHtml, /unterminated fence/);

  // Huge hostile input (200k chars) finishes quickly without ReDoS and truncates safely.
  const huge = '**[a](javascript:x)'.repeat(10_500);
  assert.ok(huge.length > MAX_MARKDOWN_CHARS);
  const start = performance.now();
  const hugeHtml = withReactGlobal(() =>
    renderToStaticMarkup(createElement(AgentMarkdown, { text: huge })),
  );
  const elapsedMs = performance.now() - start;
  assert.ok(elapsedMs < 500, `huge markdown render took too long: ${elapsedMs.toFixed(1)}ms`);
  assert.match(hugeHtml, /\(output truncated for display\)/);
  assert.doesNotMatch(hugeHtml, /href="javascript:/i);

  // Assistant messages use AgentMarkdown; user messages remain plain text.
  const timelineHtml = withReactGlobal(() =>
    renderToStaticMarkup(
      createElement(AgentTimeline, {
        thread: makeThread({
          messages: [
            { role: 'user', text: '**not bold** [plain](https://example.com)', turnIndex: 1 },
            { role: 'agent', text: '**yes bold** [safe](https://example.com)', turnIndex: 1 },
          ],
        }),
      }),
    ),
  );
  const userIdx = timelineHtml.indexOf('data-message-role="user"');
  const agentIdx = timelineHtml.indexOf('data-message-role="agent"');
  assert.ok(userIdx > 0 && agentIdx > userIdx);
  const userSlice = timelineHtml.slice(userIdx, agentIdx);
  const agentSlice = timelineHtml.slice(agentIdx);
  assert.doesNotMatch(userSlice, /<strong|<a\b|data-agent-markdown/);
  assert.match(userSlice, /\*\*not bold\*\*/);
  assert.match(agentSlice, /data-agent-markdown="true"/);
  assert.match(agentSlice, /<strong[^>]*>yes bold<\/strong>/);
  assert.match(agentSlice, /href="https:\/\/example\.com\/"/);
  assert.equal(
    isSafeHttpUrl('https://en.wikipedia.org/wiki/Rust_(programming_language)'),
    'https://en.wikipedia.org/wiki/Rust_(programming_language)',
  );
});

test('AgentTimeline groups tools strictly by turnIndex, orders replayed turns, omits duplicate Recorded in Nous, and labels timed-out permissions', () => {
  // Even if Turn 1 replay arrived after Turn 2 prompt, ascending turnIndex restores order.
  const turns = buildTimelineTurns(
    [
      { role: 'user', text: 'Second turn prompt', turnIndex: 2 },
      { role: 'agent', text: 'Second turn reply', turnIndex: 2 },
      { role: 'user', text: 'First turn prompt', turnIndex: 1 },
      { role: 'agent', text: 'First turn reply', turnIndex: 1 },
    ],
    [
      { id: 't2', name: 'edit', category: 'write', title: 'Edit turn2.ts', status: 'completed', target: 'src/turn2.ts', turnIndex: 2 },
      { id: 't1', name: 'edit', category: 'write', title: 'Edit turn1.ts', status: 'completed', target: 'src/turn1.ts', turnIndex: 1 },
    ],
  );
  assert.deepEqual(turns.map((t) => t.turnIndex), [1, 2]);
  assert.deepEqual(turns[0]?.tools.map((t) => t.id), ['t1']);
  assert.deepEqual(turns[1]?.tools.map((t) => t.id), ['t2']);

  // Pending permission settling as denied + cancelled (Rust 60s timeout) infers permission_timeout.
  let threads = applyAcpUpdate([], {
    executionId: 'desktop.exec.perm',
    kind: 'permission_pending',
    requestId: 'req-timeout-1',
    title: 'Edit .env',
    category: 'write',
    target: '.env',
    options: [{ optionId: 'allow_once', kind: 'allow_once' }],
  });
  threads = applyAcpUpdate(threads, {
    executionId: 'desktop.exec.perm',
    kind: 'permission',
    requestId: 'req-timeout-1',
    title: 'Edit .env',
    decision: 'denied',
    status: 'cancelled',
  });
  assert.equal(threads[0]?.permissions[0]?.reasonCode, 'permission_timeout');
  assert.equal(
    formatSettledPermissionLabel(threads[0]!.permissions[0]!),
    PERMISSION_TIMEOUT_LABEL,
  );
  assert.equal(
    formatSettledPermissionLabel({ title: 'Run cmd', decision: 'cancelled' }),
    PERMISSION_TIMEOUT_LABEL,
  );
  // Outside-workspace auto-deny (no pending request) keeps 'denied' without false timeout label.
  assert.equal(
    formatSettledPermissionLabel({ title: 'Read /etc/hosts', decision: 'denied', status: 'cancelled' }),
    'denied',
  );

  const html = withReactGlobal(() =>
    renderToStaticMarkup(
      createElement(AgentTimeline, {
        thread: makeThread({
          messages: [
            { role: 'user', text: 'Turn one prompt', turnIndex: 1 },
            { role: 'agent', text: 'Turn one reply', turnIndex: 1 },
            { role: 'user', text: 'Turn two prompt', turnIndex: 2 },
            { role: 'agent', text: 'Turn two reply', turnIndex: 2 },
          ],
          tools: [
            { id: 't1', name: 'edit', category: 'write', title: 'Edit alpha.ts', status: 'completed', target: 'src/alpha.ts', turnIndex: 1 },
            { id: 't2', name: 'edit', category: 'write', title: 'Edit beta.ts', status: 'completed', target: 'src/beta.ts', turnIndex: 2 },
          ],
          permissions: [
            { title: 'Edit .env', decision: 'denied', status: 'cancelled', reasonCode: 'permission_timeout' },
            { title: 'Run tests', decision: 'allowed', status: 'completed' },
          ],
        }),
        evidence: [
          { id: 'ev-1', label: 'Session started', status: 'completed', time: null, executionId: 'desktop.exec.us19t1' },
        ],
      }),
    ),
  );
  const turn1ToolPos = html.indexOf('Edit alpha.ts');
  const turn2PromptPos = html.indexOf('Turn two prompt');
  const turn2ToolPos = html.indexOf('Edit beta.ts');
  assert.ok(turn1ToolPos > 0 && turn2PromptPos > turn1ToolPos && turn2ToolPos > turn2PromptPos);
  // Duplicate inline "Recorded in Nous" block must be removed from AgentTimeline.
  assert.doesNotMatch(html, /Recorded in Nous/);
  assert.match(html, /Permission timed out \(60s\) — cancelled/);
  assert.match(html, /data-permission-timeout="true"/);
});

test('AgentRecordedPanel collapses by default after Turn 1 and maps Jargon #6 labels cleanly', () => {
  assert.equal(shouldCollapseRecordedPanel(makeThread({ messages: [], status: 'waiting' })), false);
  assert.equal(
    shouldCollapseRecordedPanel(makeThread({
      messages: [
        { role: 'user', text: 'Hi', turnIndex: 1 },
        { role: 'agent', text: 'Working…', turnIndex: 1 },
      ],
      status: 'running',
    })),
    false,
  );
  assert.equal(
    shouldCollapseRecordedPanel(makeThread({
      messages: [
        { role: 'user', text: 'Hi', turnIndex: 1 },
        { role: 'agent', text: 'Done.', turnIndex: 1 },
      ],
      status: 'waiting',
    })),
    true,
  );

  assert.equal(formatCredentialSourceLabel('cli_login'), 'CLI sign-in');
  assert.equal(formatCredentialSourceLabel('keychain'), 'OS Keychain');
  assert.equal(formatContinueFromLabel('Continue from desktop.exec.df5bf2c2', 'cursor-agent'), 'Continue from Cursor');
  assert.equal(formatContinueFromLabel('Continue from desktop.exec.df5bf2c2', null), 'Continue from prior session');
  assert.equal(describeContinuedFromBadge('agy'), 'Continue from Agy');
  assert.deepEqual(
    describeHarnessReadinessBadge({ installed: true, signedIn: null, version: '1.5.26' }),
    { label: 'sign-in not checked', tone: 'unverified' },
  );

  const afterTurn1Html = withReactGlobal(() =>
    renderToStaticMarkup(
      createElement(AgentRecordedPanel, {
        thread: makeThread({
          priorExecutionId: 'desktop.exec.df5bf2c2',
          activeSource: 'cli_login',
          handoffContext: {
            fromHarness: 'cursor-agent',
            includesTask: true,
            turnCount: 1,
            activeDecisionCount: 0,
            supersededDecisionCount: 0,
            includesOpenItems: false,
            touchedPathCount: 0,
          },
          messages: [
            { role: 'user', text: 'Turn 1', turnIndex: 1 },
            { role: 'agent', text: 'Reply 1', turnIndex: 1 },
          ],
          status: 'waiting',
        }),
        evidence: [
          {
            id: 'e-cont',
            label: 'Continue from desktop.exec.df5bf2c2',
            status: 'completed',
            time: null,
            executionId: 'desktop.exec.us19t1',
          },
        ],
      }),
    ),
  );
  assert.match(afterTurn1Html, /aria-expanded="false"/);
  assert.match(afterTurn1Html, /data-recorded-active-source="cli_login"/);
  assert.match(afterTurn1Html, />CLI sign-in</);
  assert.doesNotMatch(afterTurn1Html, /source: cli_login/);
  assert.match(afterTurn1Html, /data-continued-from="desktop\.exec\.df5bf2c2"/);
  assert.match(afterTurn1Html, />Continue from Cursor</);
  assert.doesNotMatch(afterTurn1Html, />Continue from desktop\.exec\./);

  const sidebarTitle = visibleThreadTitle(
    {
      executionId: 'desktop.exec.new',
      title: 'Continue from desktop.exec.df5bf2c2',
      historical: false,
    },
    'agy',
  );
  assert.equal(sidebarTitle, 'Continue from Agy');

  const sidebarHtml = withReactGlobal(() =>
    renderToStaticMarkup(
      createElement(AgentThreadSidebar, {
        threads: [
          makeThread({
            executionId: 'desktop.exec.r1',
            title: 'Continue from desktop.exec.old1',
            priorExecutionId: 'desktop.exec.old1',
            historical: true,
            resumable: true,
            activeSource: 'cli_login',
          }),
        ],
        priorHarnessByExecutionId: { 'desktop.exec.old1': 'cursor-agent' },
        selectedId: null,
        onSelect: () => undefined,
        onCreate: () => undefined,
        onOpenHistory: () => undefined,
      }),
    ),
  );
  assert.match(sidebarHtml, />Continue from Cursor</);
  assert.match(sidebarHtml, /data-active-source="cli_login"[^>]*>CLI sign-in</);
});

test('AgentThreadToolbar shows live branch @ headSha + sensitive files banner; Diff Drawer holds baseSha -> headSha (+N)', () => {
  const snapshot = {
    branch: 'gemini/us-19-recut',
    baseSha: '1111111111111111111111111111111111111111',
    headSha: '2222222222222222222222222222222222222222',
    aheadCommits: [
      { sha: '2222222222222222222222222222222222222222', shortSha: '2222222', subject: 'Commit two' },
      { sha: '3333333333333333333333333333333333333333', shortSha: '3333333', subject: 'Commit one' },
    ],
    changedFiles: [
      { path: 'src/index.ts', status: 'modified', additions: 5, deletions: 1 },
    ],
    sensitiveChangedFiles: ['.env', '.git/hooks/pre-commit'],
  };

  const toolbarHtml = withReactGlobal(() =>
    renderToStaticMarkup(
      createElement(AgentThreadToolbar, {
        selected: makeThread({ gitSnapshot: snapshot }),
        activeHarness: 'cursor-agent',
        usageSummary: null,
        gitSnapshot: snapshot,
        activeHeadSha: snapshot.headSha,
        copiedSha: false,
        changedCount: 1,
        threadConfigOptions: [],
        hideThirdPartyAgyModels: false,
        selectedExplicitPicks: {},
        legacySelectedModel: 'auto',
        legacyVisibleModels: [{ id: 'auto', label: 'Auto' }],
        legacyModelIsThirdPartyAgy: false,
        controlBusy: false,
        interruptingId: null,
        continueTargets: [],
        continuingHarness: null,
        onCopyActiveSha: () => undefined,
        onOpenDiff: () => undefined,
        onSelectConfigOption: () => undefined,
        onSelectLegacyModel: () => undefined,
        onInterrupt: () => undefined,
        onResume: () => undefined,
        onContinueInHarness: () => undefined,
      }),
    ),
  );
  // Dogfood #10: live branch @ headSha only in toolbar (no baseSha arrow, no +N commits chip).
  assert.match(toolbarHtml, /data-branch-chip="true"/);
  assert.match(toolbarHtml, />gemini\/us-19-recut</);
  assert.match(toolbarHtml, />2222222</);
  assert.doesNotMatch(toolbarHtml, /1111111→2222222/);
  assert.doesNotMatch(toolbarHtml, /\+2 commits/);
  // Sensitive changed files warning banner shows count + names only.
  assert.match(toolbarHtml, /data-sensitive-files-banner="true"/);
  assert.match(toolbarHtml, /Sensitive files modified \(2\)/);
  assert.match(toolbarHtml, />\.env</);
  assert.match(toolbarHtml, />\.git\/hooks\/pre-commit</);

  const drawerHtml = withReactGlobal(() =>
    renderToStaticMarkup(
      createElement(AgentDiffDrawer, {
        open: true,
        onClose: () => undefined,
        snapshot,
        selectedPath: 'src/index.ts',
        onSelectPath: () => undefined,
        diff: null,
        loading: false,
        error: null,
      }),
    ),
  );
  assert.match(drawerHtml, /1111111 → 2222222 \(\+2\)/);
  assert.match(drawerHtml, /data-diff-ahead-commits="true"/);
  assert.match(drawerHtml, /Commit two/);
  assert.match(drawerHtml, /data-diff-sensitive-files="true"/);
  assert.match(drawerHtml, /\.env, \.git\/hooks\/pre-commit/);
});

test('AgentPromptComposer auto-grows up to 10 rows while preserving IME attributes', () => {
  assert.equal(computeComposerRows(''), COMPOSER_MIN_ROWS);
  assert.equal(computeComposerRows('one line'), COMPOSER_MIN_ROWS);
  assert.equal(computeComposerRows('a\nb\nc\nd\ne'), 5);
  assert.equal(computeComposerRows('line\n'.repeat(20)), COMPOSER_MAX_ROWS);

  const html = withReactGlobal(() =>
    renderToStaticMarkup(
      createElement(AgentPromptComposer, {
        draft: '1\n2\n3\n4\n5\n6',
        composer: {
          disabled: false,
          mode: 'send',
          canSubmit: true,
          canStop: false,
          stopping: false,
          placeholder: 'Message Cursor…',
        },
        composingRef: { current: false },
        onDraftChange: () => undefined,
        onSubmit: () => undefined,
        onInterrupt: () => undefined,
      }),
    ),
  );
  assert.match(html, /<textarea[^>]*id="agent-prompt"[^>]*rows="6"/);
});
