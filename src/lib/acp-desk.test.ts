import test from 'node:test';
import assert from 'node:assert/strict';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AgentThreadSidebar } from '../components/workspace/AgentThreadSidebar';
import {
  ACP_PROMPT_LIMIT_BYTES,
  ACP_TEXT_LIMIT,
} from './acp-types';
import {
  applyAcpUpdate,
  applyContextStatus,
  clipCodepoints,
  countCodepoints,
  describeAcpRefusal,
  describeHarnessLoginHint,
  describeHarnessReadinessBadge,
  dismissFallbackNotice,
  ensureOpenedThread,
  filterCompactTopBarHarnesses,
  isHeldHarnessExplicitlyEnabled,
  mergeHistoricalThreads,
  mergeResumableThreads,
  parseGitSnapshot,
  recordedForExecution,
  replaceThreads,
  restoreDraftIfEmpty,
  shouldShowHarnessLoginHint,
  type AgentThread,
} from './acp-desk';
import { parseResumableThreads } from './settings-logic';

test('chunks from the agent append onto one message and a tool stays one row', () => {
  let threads = applyAcpUpdate([], {
    executionId: 'desktop.exec.1',
    kind: 'message',
    role: 'agent',
    text: 'Hel',
    status: 'running',
  });
  threads = applyAcpUpdate(threads, {
    executionId: 'desktop.exec.1',
    kind: 'message',
    role: 'agent',
    text: 'lo',
    status: 'running',
  });
  threads = applyAcpUpdate(threads, {
    executionId: 'desktop.exec.1',
    kind: 'tool',
    toolId: 't1',
    toolName: 'edit',
    title: 'Edit adapter',
    status: 'in_progress',
    path: 'src/lib/api.ts',
  });
  threads = applyAcpUpdate(threads, {
    executionId: 'desktop.exec.1',
    kind: 'tool',
    toolId: 't1',
    toolName: 'edit',
    title: 'Edit adapter',
    status: 'completed',
    path: 'src/lib/api.ts',
  });
  threads = applyAcpUpdate(threads, {
    executionId: 'desktop.exec.1',
    kind: 'plan',
    entries: [{ title: 'Read the seam', status: 'completed' }],
    status: 'running',
  });
  assert.equal(threads.length, 1);
  assert.equal(threads[0]?.messages[0]?.text, 'Hello');
  assert.equal(threads[0]?.tools.length, 1);
  assert.equal(threads[0]?.tools[0]?.status, 'completed');
  assert.equal(threads[0]?.files[0]?.path, 'src/lib/api.ts');
  assert.equal(threads[0]?.plan[0]?.title, 'Read the seam');
});

test('a snapshot replaces the live list and evidence is matched by execution', () => {
  const threads = replaceThreads([{
    executionId: 'desktop.exec.2',
    title: 'Inspect',
    status: 'waiting',
    harness: 'grok-build',
    messages: [{ role: 'user', text: 'Look' }],
    tools: [],
    plan: [],
    files: [],
  }]);
  assert.equal(threads[0]?.title, 'Inspect');
  const recorded = recordedForExecution([
    { id: '1', label: 'Agent reply', status: 'completed', time: null, executionId: 'desktop.exec.2' },
    { id: '2', label: 'Other', time: null, executionId: 'desktop.exec.9' },
  ], 'desktop.exec.2');
  assert.deepEqual(recorded.map((entry) => entry.id), ['1']);
});

test('auth and a missing binary name the owner action', () => {
  assert.match(describeAcpRefusal('auth_required', 'grok-build') ?? '', /grok login --device-auth/);
  assert.match(describeAcpRefusal('auth_required', 'cursor-agent') ?? '', /Authentication required/);
  assert.match(describeAcpRefusal('auth_required', 'cursor-agent') ?? '', /NO_OPEN_BROWSER=1 cursor-agent login/);
  assert.match(describeAcpRefusal('auth_required', 'agy') ?? '', /agy acp --login/);
  assert.match(describeAcpRefusal('harness_missing', 'grok-build') ?? '', /not on PATH/);
  assert.equal(describeAcpRefusal(null, 'grok-build'), null);
  assert.equal(describeHarnessLoginHint('cursor-agent'), 'NO_OPEN_BROWSER=1 cursor-agent login');
  assert.equal(describeHarnessLoginHint('grok-build'), 'grok login --device-auth');
  assert.equal(describeHarnessLoginHint('agy'), 'agy acp --login');
});

test('turn idle timeout and cancel-kill reasons render honest plain sentences', () => {
  assert.equal(
    describeAcpRefusal('turn_idle_timeout', 'cursor-agent'),
    'Cursor stopped responding for 15 minutes; the turn was cancelled.',
  );
  assert.equal(
    describeAcpRefusal('turn_idle_timeout', 'agy', { idleTimeoutSecs: 900 }),
    'Agy stopped responding for 15 minutes; the turn was cancelled.',
  );
  assert.equal(
    describeAcpRefusal('turn_idle_timeout', 'cursor-agent', { idleTimeoutSecs: 300 }),
    'Cursor stopped responding for 5 minutes; the turn was cancelled.',
  );
  assert.equal(
    describeAcpRefusal('turn_idle_timeout', 'agy', { idleTimeoutSecs: 60 }),
    'Agy stopped responding for 1 minute; the turn was cancelled.',
  );
  assert.equal(
    describeAcpRefusal('turn_idle_timeout', 'agy', { idleTimeoutSecs: 45 }),
    'Agy stopped responding for 45 seconds; the turn was cancelled.',
  );
  assert.equal(
    describeAcpRefusal('turn_idle_timeout', 'cursor-agent', { idleTimeoutSecs: 90 }),
    'Cursor stopped responding for 1m 30s; the turn was cancelled.',
  );
  assert.equal(
    describeAcpRefusal('harness_killed_after_cancel', 'cursor-agent'),
    'Cursor did not finish cancelling and its process was stopped. Send another message to continue.',
  );
  assert.equal(
    describeAcpRefusal('turn_max_duration_exceeded', 'claude-code'),
    'Claude reached the configured maximum turn duration; the turn was cancelled.',
  );
  assert.equal(
    describeAcpRefusal('harness_timeout', 'grok-build'),
    'Grok Build timed out before completing the request.',
  );
  assert.equal(
    describeAcpRefusal('cancel_pending', 'cursor-agent'),
    'Cursor is still cancelling the current turn.',
  );
  assert.equal(
    describeAcpRefusal('thread_running', 'agy'),
    'Stop the running turn before switching harnesses.',
  );
  assert.equal(
    describeAcpRefusal('harness_exited', 'agy'),
    'Agy exited unexpectedly. Send another message to restart it.',
  );
  assert.doesNotMatch(
    describeAcpRefusal('turn_idle_timeout', 'cursor-agent') ?? '',
    /did not accept/i,
  );
  assert.doesNotMatch(
    describeAcpRefusal('harness_killed_after_cancel', 'cursor-agent') ?? '',
    /did not accept/i,
  );
});

test('describeHarnessReadinessBadge renders sign-in not checked when signedIn is null and never masks as installed', () => {
  assert.deepEqual(
    describeHarnessReadinessBadge({ installed: true, signedIn: null, version: '1.5.26' }),
    { label: 'sign-in not checked', tone: 'unverified' },
  );
  assert.deepEqual(
    describeHarnessReadinessBadge({ installed: true, signedIn: null, version: '' }),
    { label: 'sign-in not checked', tone: 'unverified' },
  );
  assert.deepEqual(
    describeHarnessReadinessBadge({ installed: true, signedIn: false, version: '1.2' }),
    { label: 'signed out', tone: 'signed_out' },
  );
  assert.deepEqual(
    describeHarnessReadinessBadge({ installed: true, signedIn: true, version: '1.2' }),
    { label: '1.2', tone: 'ready' },
  );
  assert.deepEqual(
    describeHarnessReadinessBadge({ installed: true, signedIn: true, version: '' }),
    { label: 'signed in', tone: 'ready' },
  );
  assert.deepEqual(
    describeHarnessReadinessBadge({ installed: false, signedIn: null, version: '' }),
    { label: 'missing', tone: 'missing' },
  );
});

test('filterCompactTopBarHarnesses hides held grok-build and claude-code unless enabled or selected', () => {
  const all = [
    { kind: 'cursor-agent', label: 'Cursor' },
    { kind: 'grok-build', label: 'Grok Build' },
    { kind: 'agy', label: 'Agy' },
    { kind: 'claude-code', label: 'Claude' },
  ];

  // Default untouched settings (even with Rust's default enabled=true and provenance='default') keep only Cursor + Agy.
  const untouchedSettings = {
    providers: {
      'cursor-agent': { enabled: true, binaryPath: '', launchArgs: [], authMode: 'cli_login', apiKey: { kind: 'keychain', configured: false } },
      agy: { enabled: true, binaryPath: '', launchArgs: [], authMode: 'cli_login', apiKey: { kind: 'keychain', configured: false } },
      'grok-build': { enabled: true, binaryPath: '', launchArgs: [], authMode: 'cli_login', apiKey: { kind: 'keychain', configured: false } },
      'claude-code': { enabled: true, binaryPath: '', launchArgs: [], authMode: 'cli_login', apiKey: { kind: 'keychain', configured: false }, claudeApiKeyOnly: false },
    },
    fallback: { fallbackOrder: ['cursor-agent', 'agy'] },
    provenance: {
      'providers.grok-build.enabled': 'default',
      'providers.claude-code.enabled': 'default',
    },
  };
  assert.equal(isHeldHarnessExplicitlyEnabled('grok-build', untouchedSettings), false);
  assert.equal(isHeldHarnessExplicitlyEnabled('claude-code', untouchedSettings), false);
  assert.deepEqual(
    filterCompactTopBarHarnesses(all, { selectedHarness: 'cursor-agent', effectiveSettings: untouchedSettings }).map((c) => c.kind),
    ['cursor-agent', 'agy'],
  );

  // Selected or active thread harness surfaces that held harness.
  assert.deepEqual(
    filterCompactTopBarHarnesses(all, { selectedHarness: 'claude-code', effectiveSettings: untouchedSettings }).map((c) => c.kind),
    ['cursor-agent', 'agy', 'claude-code'],
  );
  assert.deepEqual(
    filterCompactTopBarHarnesses(all, {
      selectedHarness: 'cursor-agent',
      activeThreadHarness: 'grok-build',
      effectiveSettings: untouchedSettings,
    }).map((c) => c.kind),
    ['cursor-agent', 'grok-build', 'agy'],
  );

  // Explicitly configured/enabled held harness surfaces in the top bar unless disabled.
  const claudeConfigured = {
    ...untouchedSettings,
    providers: {
      ...untouchedSettings.providers,
      'claude-code': { ...untouchedSettings.providers['claude-code'], claudeApiKeyOnly: true },
      'grok-build': { ...untouchedSettings.providers['grok-build'], binaryPath: '/usr/local/bin/grok' },
    },
  };
  assert.equal(isHeldHarnessExplicitlyEnabled('claude-code', claudeConfigured), true);
  assert.equal(isHeldHarnessExplicitlyEnabled('grok-build', claudeConfigured), true);
  assert.deepEqual(
    filterCompactTopBarHarnesses(all, { selectedHarness: 'cursor-agent', effectiveSettings: claudeConfigured }).map((c) => c.kind),
    ['cursor-agent', 'grok-build', 'agy', 'claude-code'],
  );

  // Explicitly disabled held harness stays hidden unless currently selected.
  const grokDisabled = {
    ...claudeConfigured,
    providers: {
      ...claudeConfigured.providers,
      'grok-build': { ...claudeConfigured.providers['grok-build'], enabled: false },
    },
  };
  assert.equal(isHeldHarnessExplicitlyEnabled('grok-build', grokDisabled), false);
});

test('shouldShowHarnessLoginHint hides hint when signed in and shows on signed-out, unverified empty, or auth_required', () => {
  assert.equal(
    shouldShowHarnessLoginHint({
      harnessCard: { installed: true, signedIn: true },
      catalogLoaded: true,
      threadCount: 0,
      refusalReason: null,
    }),
    false,
  );
  assert.equal(
    shouldShowHarnessLoginHint({
      harnessCard: { installed: true, signedIn: true },
      catalogLoaded: true,
      threadCount: 0,
      refusalReason: 'auth_required',
    }),
    true,
  );
  assert.equal(
    shouldShowHarnessLoginHint({
      harnessCard: { installed: true, signedIn: false },
      catalogLoaded: true,
      threadCount: 2,
      refusalReason: null,
    }),
    true,
  );
  assert.equal(
    shouldShowHarnessLoginHint({
      harnessCard: { installed: true, signedIn: null },
      catalogLoaded: true,
      threadCount: 0,
      refusalReason: null,
    }),
    true,
  );
  assert.equal(
    shouldShowHarnessLoginHint({
      harnessCard: { installed: true, signedIn: null },
      catalogLoaded: true,
      threadCount: 1,
      refusalReason: null,
    }),
    false,
  );
  assert.equal(
    shouldShowHarnessLoginHint({
      harnessCard: null,
      catalogLoaded: false,
      threadCount: 0,
      refusalReason: null,
    }),
    true,
  );
});

test('restoreDraftIfEmpty restores only when empty and ensureOpenedThread seeds without duplicating', () => {
  assert.equal(restoreDraftIfEmpty('', 'original prompt'), 'original prompt');
  assert.equal(restoreDraftIfEmpty('typed meanwhile', 'original prompt'), 'typed meanwhile');

  const seeded = ensureOpenedThread([], {
    executionId: 'desktop.exec.draft1',
    harness: 'agy',
    status: 'waiting',
  });
  assert.equal(seeded.length, 1);
  assert.equal(seeded[0]?.executionId, 'desktop.exec.draft1');
  assert.equal(seeded[0]?.harness, 'agy');
  assert.equal(seeded[0]?.status, 'waiting');

  const deduped = ensureOpenedThread(seeded, {
    executionId: 'desktop.exec.draft1',
    harness: 'agy',
    status: 'waiting',
  });
  assert.equal(deduped.length, 1);
});

test('applyAcpUpdate preserves 92-char agy toolId and settles edited file status', () => {
  const longId = 'call-12345678-1234-1234-1234-1234567890ab-composer_call_abcdef01-2345-6789-abcd-ef0123456789';
  assert.equal(longId.length, 92);
  let threads = applyAcpUpdate([], {
    executionId: 'desktop.exec.agy92',
    kind: 'tool',
    toolId: longId,
    toolName: 'edit',
    title: 'Edit src/lib.rs',
    status: 'in_progress',
    path: 'src/lib.rs',
  });
  threads = applyAcpUpdate(threads, {
    executionId: 'desktop.exec.agy92',
    kind: 'tool',
    toolId: longId,
    toolName: 'edit',
    title: 'Edit src/lib.rs',
    status: 'cancelled',
    path: 'src/lib.rs',
  });
  assert.equal(threads[0]?.tools.length, 1);
  assert.equal(threads[0]?.tools[0]?.id, longId);
  assert.equal(threads[0]?.tools[0]?.status, 'cancelled');
  assert.equal(threads[0]?.editedFiles?.[0]?.status, 'cancelled');
});

test('refresh keeps client permissions and snapshot thinking, files, and config', () => {
  let prior: AgentThread[] = applyAcpUpdate([], {
    executionId: 'desktop.exec.keep',
    kind: 'permission',
    title: 'Edit adapter',
    decision: 'allowed',
    status: 'waiting',
  });
  prior = applyAcpUpdate(prior, {
    executionId: 'desktop.exec.keep',
    kind: 'tool',
    toolId: 't-keep',
    toolName: 'edit',
    title: 'Edit adapter',
    status: 'completed',
    path: 'src/lib/api.ts',
  });
  prior = applyAcpUpdate(prior, {
    executionId: 'desktop.exec.keep',
    kind: 'message',
    role: 'thought',
    text: 'Looking',
    status: 'running',
  });
  prior = applyAcpUpdate(prior, {
    executionId: 'desktop.exec.keep',
    kind: 'permission_pending',
    title: 'Run tests',
    status: 'waiting',
  });
  const refreshed = replaceThreads([{
    executionId: 'desktop.exec.keep',
    title: 'Keep',
    status: 'running',
    harness: 'cursor-agent',
    messages: [],
    tools: [],
    plan: [],
    headSha: 'abcdef1234567890',
    thinkingActive: false,
    thinkingMs: 40,
    configOptions: [{ id: 'model', label: 'Model', category: 'session', type: 'select', currentValue: 'auto', options: [] }],
  }], prior);
  assert.equal(refreshed[0]?.permissions.length, 2);
  assert.equal(refreshed[0]?.permissions.some((item) => item.decision === 'pending'), true);
  assert.equal(refreshed[0]?.files[0]?.path, 'src/lib/api.ts');
  assert.equal(refreshed[0]?.thinkingMs, 40);
  assert.equal(refreshed[0]?.thinkingActive, false);
  assert.equal(refreshed[0]?.headSha, 'abcdef1234567890');
  assert.equal(refreshed[0]?.configOptions?.[0]?.id, 'model');
  assert.equal(refreshed[0]?.step, 'Run tests');

  const partial = replaceThreads([{
    executionId: 'desktop.exec.keep',
    title: 'Keep',
    status: 'running',
    harness: 'cursor-agent',
  }], refreshed);
  assert.equal(partial[0]?.files[0]?.path, 'src/lib/api.ts');
  assert.equal(partial[0]?.thinkingMs, 40);
  assert.equal(partial[0]?.configOptions?.[0]?.id, 'model');
  assert.equal(partial[0]?.permissions.length, 2);
});

test('history rows merge by execution id and invent nothing the recent-work row did not carry', () => {
  const live: AgentThread[] = [{
    executionId: 'desktop.exec.live',
    title: 'Live turn',
    status: 'running',
    harness: 'cursor-agent',
    messages: [{ role: 'agent', text: 'Working' }],
    tools: [],
    plan: [],
    files: [{ path: 'src/pages/WorkPage.tsx', status: 'edited' }],
    permissions: [],
    step: '',
    headSha: 'abc1234',
  }];
  const merged = mergeHistoricalThreads(live, [
    {
      id: 'chatter',
      label: 'tool:Write',
      time: '2026-09-11T10:00:00.000Z',
      executionId: 'desktop.exec.tool',
      status: 'completed',
    },
    {
      id: 'host',
      label: 'host:file:changed',
      time: null,
      executionId: 'desktop.exec.host',
    },
    {
      id: 'same',
      label: 'Should not duplicate the live thread',
      time: null,
      executionId: 'desktop.exec.live',
      status: 'running',
    },
    {
      id: 'blank',
      label: 'No identity',
      time: null,
      executionId: null,
    },
    {
      id: 'hist',
      label: 'Audit the auth flow',
      time: '2026-09-11T11:00:00.000Z',
      executionId: 'desktop.exec.hist',
      status: 'completed',
      outcome: 'finished',
    },
    {
      id: 'hist-again',
      label: 'A later row for the same execution',
      time: null,
      executionId: 'desktop.exec.hist',
      status: 'completed',
    },
  ]);
  assert.equal(merged.length, 2);
  assert.equal(merged[0]?.harness, 'cursor-agent');
  assert.equal(merged[0]?.headSha, 'abc1234');
  const history = merged[1];
  assert.equal(history?.historical, true);
  assert.equal(history?.status, 'history');
  assert.equal(history?.title, 'Audit the auth flow');
  assert.equal(history?.harness, '');
  assert.deepEqual(history?.messages, []);
  assert.deepEqual(history?.files, []);
  assert.equal(history?.headSha, undefined);
  assert.equal(history?.recordedStatus, 'completed');
  assert.equal(history?.recordedOutcome, 'finished');
  assert.equal(history?.recordedTime, '2026-09-11T11:00:00.000Z');
});

test('thread step clears when permissions settle or status leaves running', () => {
  let threads = applyAcpUpdate([], {
    executionId: 'desktop.exec.step',
    kind: 'permission_pending',
    title: 'Run tests',
    status: 'running',
  });
  assert.equal(threads[0]?.step, 'Run tests');

  // Settling the permission with no remaining pending items clears step.
  threads = applyAcpUpdate(threads, {
    executionId: 'desktop.exec.step',
    kind: 'permission',
    title: 'Run tests',
    decision: 'allowed',
    status: 'running',
  });
  assert.equal(threads[0]?.step, '');
  assert.equal(threads[0]?.permissions.some((item) => item.decision === 'pending'), false);

  // Active tool step while running clears when status leaves running via event.
  threads = applyAcpUpdate(threads, {
    executionId: 'desktop.exec.step',
    kind: 'tool',
    toolId: 't-step',
    toolName: 'edit',
    title: 'Edit adapter',
    status: 'in_progress',
  });
  assert.equal(threads[0]?.step, 'Edit adapter');

  const doneByEvent = applyAcpUpdate(threads, {
    executionId: 'desktop.exec.step',
    kind: 'status',
    status: 'waiting',
  });
  assert.equal(doneByEvent[0]?.step, '');

  // Active step while running also clears when replaceThreads moves status out of running.
  const waitingSnapshot = replaceThreads([{
    executionId: 'desktop.exec.step',
    title: 'Step',
    status: 'waiting',
    harness: 'cursor-agent',
  }], threads);
  assert.equal(waitingSnapshot[0]?.step, '');

  const doneSnapshot = replaceThreads([{
    executionId: 'desktop.exec.step',
    title: 'Step',
    status: 'done',
    harness: 'cursor-agent',
  }], threads);
  assert.equal(doneSnapshot[0]?.step, '');
});

test('replaceThreads filters absolute and parent-traversal paths in snapshot files', () => {
  const threads = replaceThreads([{
    executionId: 'desktop.exec.paths',
    title: 'Paths',
    status: 'waiting',
    harness: 'cursor-agent',
    files: [
      { path: 'src/pages/WorkPage.tsx', status: 'edited' },
      { path: '/etc/passwd', status: 'opened' },
      { path: '../outside.env', status: 'opened' },
      { path: 'src/../../secret.txt', status: 'edited' },
      { path: '', status: 'opened' },
    ],
  }]);
  assert.deepEqual(threads[0]?.files, [{ path: 'src/pages/WorkPage.tsx', status: 'edited' }]);
});

test('mergeResumableThreads attaches post-restart H9 rows without fabricating non-resumable history fields', () => {
  const live: AgentThread[] = [{
    executionId: 'desktop.exec.live',
    title: 'Active work',
    status: 'waiting',
    harness: 'cursor-agent',
    messages: [],
    tools: [],
    plan: [],
    files: [],
    permissions: [],
    step: '',
  }];
  const resumable = [
    {
      executionId: 'desktop.exec.live',
      harness: 'cursor-agent' as const,
      acpSessionId: 'sess-live',
      cwdDigest: 'a'.repeat(64),
      title: 'Cursor session',
      status: 'waiting',
      baseSha: '1'.repeat(40),
      headSha: '2'.repeat(40),
      activeSource: 'cli_login' as const,
      updatedAt: '2026-12-07T09:00:00.000Z',
    },
    {
      executionId: 'desktop.exec.restart1',
      harness: 'agy' as const,
      acpSessionId: 'sess-restart1',
      cwdDigest: 'a'.repeat(64),
      title: 'Antigravity session',
      status: 'waiting',
      baseSha: '3'.repeat(40),
      headSha: '4'.repeat(40),
      activeSource: 'keychain' as const,
      updatedAt: '2026-12-07T08:00:00.000Z',
    },
  ];
  const recorded = [
    {
      id: 'rec-old',
      label: 'Read-only historical run',
      status: 'completed',
      outcome: 'done',
      time: '2026-12-06T10:00:00.000Z',
      executionId: 'desktop.exec.readonly',
    },
  ];

  const merged = mergeResumableThreads(live, resumable, recorded);
  assert.equal(merged.length, 3);
  assert.equal(merged[0]?.executionId, 'desktop.exec.live');
  assert.equal(merged[0]?.activeSource, 'cli_login');
  assert.equal(merged[0]?.headSha, '2'.repeat(40));

  const restartRow = merged[1];
  assert.equal(restartRow?.executionId, 'desktop.exec.restart1');
  assert.equal(restartRow?.resumable, true);
  assert.equal(restartRow?.historical, true);
  assert.equal(restartRow?.harness, 'agy');
  assert.equal(restartRow?.activeSource, 'keychain');
  assert.equal(restartRow?.headSha, '4'.repeat(40));

  const readOnlyRow = merged[2];
  assert.equal(readOnlyRow?.executionId, 'desktop.exec.readonly');
  assert.equal(readOnlyRow?.resumable, undefined);
  assert.equal(readOnlyRow?.harness, '');
  assert.equal(readOnlyRow?.activeSource, undefined);
  assert.equal(readOnlyRow?.headSha, undefined);

  const priorReact = Object.getOwnPropertyDescriptor(globalThis, 'React');
  Object.defineProperty(globalThis, 'React', { configurable: true, value: React });
  try {
    const html = renderToStaticMarkup(createElement(AgentThreadSidebar, {
      threads: merged,
      selectedId: 'desktop.exec.restart1',
      onSelect: () => undefined,
      onCreate: () => undefined,
      onOpenHistory: () => undefined,
    }));
    assert.match(html, /data-thread-kind="resumable"/);
    assert.match(html, /Resumable/);
    assert.match(html, /4444444/);
    assert.match(html, /keychain/);
  } finally {
    if (priorReact) Object.defineProperty(globalThis, 'React', priorReact);
    else Reflect.deleteProperty(globalThis, 'React');
  }
});

test('applyAcpUpdate tracks context_status, thread_continued, provider_fallback banner, and dismissal', () => {
  let threads = applyAcpUpdate([], {
    executionId: 'desktop.exec.ctx1',
    kind: 'thread_continued',
    priorExecutionId: 'desktop.exec.prev0',
    fromHarness: 'cursor-agent',
    toHarness: 'agy',
    activeSource: 'keychain',
    status: 'waiting',
    handoff: {
      fromHarness: 'cursor-agent',
      includesTask: true,
      turnCount: 3,
      activeDecisionCount: 2,
      supersededDecisionCount: 1,
      includesOpenItems: true,
      touchedPathCount: 4,
    },
  });
  assert.equal(threads[0]?.priorExecutionId, 'desktop.exec.prev0');
  assert.equal(threads[0]?.harness, 'agy');
  assert.equal(threads[0]?.activeSource, 'keychain');
  assert.deepEqual(threads[0]?.handoffContext, {
    fromHarness: 'cursor-agent',
    includesTask: true,
    turnCount: 3,
    activeDecisionCount: 2,
    supersededDecisionCount: 1,
    includesOpenItems: true,
    touchedPathCount: 4,
  });
  assert.equal(threads[0]?.recordedFacts?.some((f) => f.category === 'session'), true);

  threads = applyAcpUpdate(threads, {
    executionId: 'desktop.exec.ctx1',
    kind: 'context_status',
    k5Attached: true,
    capsuleId: 'capsule-xyz-99',
  });
  assert.equal(threads[0]?.k5Attached, true);
  assert.equal(threads[0]?.k5CapsuleId, 'capsule-xyz-99');
  // Existing handoffContext stays preserved across K5-only status updates and snapshot refreshes.
  assert.equal(threads[0]?.handoffContext?.turnCount, 3);
  threads = replaceThreads(
    [{ executionId: 'desktop.exec.ctx1', title: 'Continued', status: 'waiting', harness: 'agy' }],
    threads,
  );
  assert.equal(threads[0]?.handoffContext?.activeDecisionCount, 2);

  threads = applyContextStatus(threads, {
    executionId: 'desktop.exec.ctx1',
    k5Attached: false,
    handoff: {
      fromHarness: 'cursor-agent',
      includesTask: true,
      turnCount: 2,
      activeDecisionCount: 1,
      supersededDecisionCount: 0,
      includesOpenItems: false,
      touchedPathCount: 1,
    },
  });
  assert.equal(threads[0]?.k5Attached, false);
  assert.equal(threads[0]?.k5CapsuleId, null);
  assert.equal(threads[0]?.handoffContext?.turnCount, 2);
  assert.equal(threads[0]?.handoffContext?.activeDecisionCount, 1);

  threads = applyAcpUpdate(threads, {
    executionId: 'desktop.exec.ctx1',
    kind: 'provider_fallback',
    fromHarness: 'agy',
    toHarness: 'cursor-agent',
    reasonCode: 'rate_limit',
    activeSource: 'cli_login',
  });
  assert.equal(threads[0]?.harness, 'cursor-agent');
  assert.equal(threads[0]?.activeSource, 'cli_login');
  assert.equal(threads[0]?.fallbackNotice?.kind, 'confirmed');
  assert.equal(threads[0]?.recordedFacts?.some((f) => f.category === 'fallback'), true);

  threads = dismissFallbackNotice(threads, 'desktop.exec.ctx1');
  assert.equal(threads[0]?.fallbackNotice, null);
});

test('US-18 parity: 64K limits, turnIndex preservation, sensitiveChangedFiles, and resumable model/options', () => {
  assert.equal(ACP_PROMPT_LIMIT_BYTES, 65_536);
  assert.equal(ACP_TEXT_LIMIT, 64_000);

  // 40,000-char reply is preserved without 8,000-char clipping, and turnIndex tracks turns cleanly.
  const longText = 'L'.repeat(40_000);
  let threads = applyAcpUpdate([], {
    executionId: 'desktop.exec.us18',
    kind: 'message',
    role: 'user',
    text: 'Turn 1',
    status: 'running',
    turnIndex: 1,
  });
  threads = applyAcpUpdate(threads, {
    executionId: 'desktop.exec.us18',
    kind: 'tool',
    toolId: 'read-calc-1',
    toolName: 'read',
    toolCategory: 'read',
    title: 'Read calc.py',
    status: 'running',
    target: 'calc.py',
    path: 'calc.py',
    opened: true,
    diff: '',
    sha: '',
    turnIndex: 1,
  });
  threads = applyAcpUpdate(threads, {
    executionId: 'desktop.exec.us18',
    kind: 'tool',
    toolId: 'read-calc-1',
    status: 'completed',
    turnIndex: 1,
  });
  threads = applyAcpUpdate(threads, {
    executionId: 'desktop.exec.us18',
    kind: 'message',
    role: 'agent',
    text: longText,
    status: 'waiting',
    turnIndex: 1,
  });
  threads = applyAcpUpdate(threads, {
    executionId: 'desktop.exec.us18',
    kind: 'message',
    role: 'user',
    text: 'Turn 2',
    status: 'running',
    turnIndex: 2,
  });

  assert.equal(threads[0]?.messages.length, 3);
  assert.equal(threads[0]?.messages[0]?.turnIndex, 1);
  assert.equal(threads[0]?.messages[1]?.text.length, 40_000);
  assert.equal(threads[0]?.messages[1]?.turnIndex, 1);
  assert.equal(threads[0]?.messages[2]?.turnIndex, 2);
  assert.equal(threads[0]?.tools[0]?.title, 'Read calc.py');
  assert.equal(threads[0]?.tools[0]?.status, 'completed');
  assert.equal(threads[0]?.tools[0]?.turnIndex, 1);

  // Snapshot refresh preserves 40,000-char messages and turnIndex on messages and tools.
  const refreshed = replaceThreads([{
    executionId: 'desktop.exec.us18',
    title: 'Calc check',
    status: 'waiting',
    harness: 'cursor-agent',
    messages: [{ role: 'agent', text: longText, turnIndex: 1 }],
    tools: [{
      id: 'read-calc-1',
      name: 'read',
      category: 'read',
      title: 'Read calc.py',
      status: 'completed',
      target: 'calc.py',
      diff: '',
      sha: '',
      turnIndex: 1,
    }],
  }]);
  assert.equal(refreshed[0]?.messages[0]?.text.length, 40_000);
  assert.equal(refreshed[0]?.messages[0]?.turnIndex, 1);
  assert.equal(refreshed[0]?.tools[0]?.turnIndex, 1);

  // GitSnapshot keeps sensitive paths out of changedFiles while exposing sensitiveChangedFiles.
  const snap = parseGitSnapshot({
    branch: 'main',
    baseSha: '1'.repeat(40),
    headSha: '2'.repeat(40),
    aheadCommits: [],
    changedFiles: [
      { path: 'src/app.ts', status: 'modified', additions: 2, deletions: 1 },
      { path: '.env', status: 'untracked', additions: 1, deletions: 0 },
    ],
    sensitiveChangedFiles: ['.env', '.git/hooks/pre-commit', 'certs.pem', '../escape.key'],
  });
  assert.ok(snap);
  assert.deepEqual(snap.changedFiles.map((f) => f.path), ['src/app.ts']);
  assert.deepEqual(snap.sensitiveChangedFiles, ['.env', '.git/hooks/pre-commit', 'certs.pem']);

  // parseResumableThreads preserves persisted selectedModel and selectedOptions.
  const rows = parseResumableThreads([{
    executionId: 'desktop.exec.us18',
    harness: 'cursor-agent',
    acpSessionId: 'sess-1',
    cwdDigest: 'a'.repeat(64),
    title: 'Refactor auth verifier',
    status: 'waiting',
    selectedModel: 'gpt-5-pro',
    selectedOptions: { thought_level: 'high' },
    activeSource: 'cli_login',
    updatedAt: '2026-12-08T00:00:00.000Z',
  }]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.selectedModel, 'gpt-5-pro');
  assert.deepEqual(rows[0]?.selectedOptions, { thought_level: 'high' });

  // Minor 2: mergeResumableThreads hydrates persisted selectedModel onto pre-resume cards and live threads missing model.
  const merged = mergeResumableThreads([], rows, []);
  assert.equal(merged.length, 1);
  assert.equal(merged[0]?.model, 'gpt-5-pro');
  const liveNoModel: AgentThread = {
    executionId: 'desktop.exec.us18',
    title: 'Refactor auth verifier',
    status: 'waiting',
    harness: 'cursor-agent',
    messages: [],
    tools: [],
    plan: [],
    files: [],
    permissions: [],
    step: '',
  };
  const enrichedLive = mergeResumableThreads([liveNoModel], rows, []);
  assert.equal(enrichedLive[0]?.model, 'gpt-5-pro');
});

test('US-18 rework: codepoint-safe TEXT_LIMIT clamping (emoji straddling 64,000) and strict sameTurn coalescing', () => {
  const isWellFormed = (value: string): boolean => {
    const nativeFn = (value as unknown as { isWellFormed?: () => boolean }).isWellFormed;
    assert.equal(typeof nativeFn, 'function');
    return Boolean(nativeFn?.call(value));
  };

  // Single payload with non-BMP emoji straddling UTF-16 index 63,999..64,000 retains 64,000 codepoints cleanly.
  const straddling = `${'a'.repeat(ACP_TEXT_LIMIT - 1)}🚀tail`;
  const clipped = clipCodepoints(straddling, ACP_TEXT_LIMIT);
  assert.equal(isWellFormed(clipped), true);
  assert.equal(countCodepoints(clipped), ACP_TEXT_LIMIT);
  assert.equal(clipped.endsWith('🚀'), true);

  let threads = applyAcpUpdate([], {
    executionId: 'desktop.exec.emoji',
    kind: 'message',
    role: 'agent',
    text: straddling,
    status: 'running',
    turnIndex: 1,
  });
  const singleText = threads[0]?.messages[0]?.text ?? '';
  assert.equal(isWellFormed(singleText), true);
  assert.equal(countCodepoints(singleText), ACP_TEXT_LIMIT);
  assert.equal(singleText.endsWith('🚀'), true);

  // Streaming chunks across the 64,000-codepoint boundary stay well-formed without lone surrogates.
  let streamed = applyAcpUpdate([], {
    executionId: 'desktop.exec.emoji.stream',
    kind: 'message',
    role: 'agent',
    text: 'b'.repeat(ACP_TEXT_LIMIT - 1),
    status: 'running',
    turnIndex: 1,
  });
  streamed = applyAcpUpdate(streamed, {
    executionId: 'desktop.exec.emoji.stream',
    kind: 'message',
    role: 'agent',
    text: '🚀overflow',
    status: 'waiting',
    turnIndex: 1,
  });
  const streamedText = streamed[0]?.messages[0]?.text ?? '';
  assert.equal(isWellFormed(streamedText), true);
  assert.equal(countCodepoints(streamedText), ACP_TEXT_LIMIT);
  assert.equal(streamedText.endsWith('🚀'), true);

  // Valid 64,000-codepoint message with multiple non-BMP emojis is NOT prematurely truncated by UTF-16 length.
  const validRustMsg = `${'🚀'.repeat(10)}${'c'.repeat(ACP_TEXT_LIMIT - 10)}`;
  assert.equal(validRustMsg.length, ACP_TEXT_LIMIT + 10);
  const replaced = replaceThreads([{
    executionId: 'desktop.exec.emoji.snap',
    title: 'Emoji snap',
    status: 'waiting',
    harness: 'cursor-agent',
    messages: [{ role: 'agent', text: validRustMsg, turnIndex: 1 }],
  }]);
  const snapText = replaced[0]?.messages[0]?.text ?? '';
  assert.equal(isWellFormed(snapText), true);
  assert.equal(countCodepoints(snapText), ACP_TEXT_LIMIT);
  assert.equal(snapText, validRustMsg);

  // Tagged turnIndex never coalesces onto an untagged legacy message (strict sameTurn).
  let mixed = applyAcpUpdate([], {
    executionId: 'desktop.exec.turns',
    kind: 'message',
    role: 'agent',
    text: 'Legacy untagged ',
    status: 'running',
  });
  mixed = applyAcpUpdate(mixed, {
    executionId: 'desktop.exec.turns',
    kind: 'message',
    role: 'agent',
    text: 'continuation',
    status: 'running',
  });
  assert.equal(mixed[0]?.messages.length, 1);
  assert.equal(mixed[0]?.messages[0]?.text, 'Legacy untagged continuation');

  mixed = applyAcpUpdate(mixed, {
    executionId: 'desktop.exec.turns',
    kind: 'message',
    role: 'agent',
    text: 'Tagged turn 2',
    status: 'waiting',
    turnIndex: 2,
  });
  assert.equal(mixed[0]?.messages.length, 2);
  assert.equal(mixed[0]?.messages[0]?.turnIndex, undefined);
  assert.equal(mixed[0]?.messages[1]?.turnIndex, 2);
  assert.equal(mixed[0]?.messages[1]?.text, 'Tagged turn 2');
});

test('US-23 rate_limit, provider_error, harness_error, error event, and queue DTO state', () => {
  assert.equal(
    describeAcpRefusal('rate_limit', 'agy', { resetAt: '2026-11-09T01:05:00Z' }),
    'Agy reached its usage or rate limit (resets at 2026-11-09T01:05:00Z). Try again later or switch harnesses.',
  );
  assert.equal(
    describeAcpRefusal('rate_limit', 'agy'),
    'Agy reached its usage or rate limit. Try again later or switch harnesses.',
  );
  assert.equal(
    describeAcpRefusal('provider_error', 'agy', { errorMessage: 'Bad Gateway: Failed to connect' }),
    'Agy: Bad Gateway: Failed to connect',
  );
  assert.equal(
    describeAcpRefusal('harness_error', 'agy', {
      errorCode: -32603,
      errorMessage: 'Internal error: invalid MCP config',
    }),
    'Agy: Internal error: invalid MCP config',
  );
  assert.equal(
    describeAcpRefusal('queue_full', 'agy'),
    'Too many follow-up messages are already queued for this thread. Wait for the current turn to finish.',
  );

  // kind: "error" sets lastError banner and new user message clears it.
  let threads = applyAcpUpdate([], {
    executionId: 'desktop.exec.err1',
    kind: 'error',
    reason: 'rate_limit',
    harness: 'agy',
    providerCode: 'RESOURCE_EXHAUSTED',
    resetAt: '2026-11-09T01:05:00Z',
    status: 'done',
  });
  assert.equal(threads[0]?.lastError?.reason, 'rate_limit');
  assert.equal(threads[0]?.lastError?.resetAt, '2026-11-09T01:05:00Z');
  assert.match(threads[0]?.lastError?.message ?? '', /resets at 2026-11-09T01:05:00Z/);

  threads = applyAcpUpdate(threads, {
    executionId: 'desktop.exec.err1',
    kind: 'message',
    role: 'user',
    text: 'Retry',
    status: 'running',
  });
  assert.equal(threads[0]?.lastError, null);

  // kind: "queue" and snapshot replaceThreads expose queuedPrompts and queuedMessages.
  threads = applyAcpUpdate(threads, {
    executionId: 'desktop.exec.err1',
    kind: 'queue',
    queuedPrompts: 2,
    queuedMessages: ['follow-up one', 'follow-up two'],
    status: 'running',
  });
  assert.equal(threads[0]?.queuedPrompts, 2);
  assert.deepEqual(threads[0]?.queuedMessages, ['follow-up one', 'follow-up two']);

  threads = replaceThreads(
    [{
      executionId: 'desktop.exec.err1',
      title: 'Queued thread',
      status: 'running',
      harness: 'agy',
      queuedPrompts: 1,
      queuedMessages: ['follow-up two'],
    }],
    threads,
  );
  assert.equal(threads[0]?.queuedPrompts, 1);
  assert.deepEqual(threads[0]?.queuedMessages, ['follow-up two']);
});
