// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ACP_TEXT_LIMIT } from './acp-types';
import { replayAcpTranscript } from './acp-replay';
import {
  PERMISSION_THREAD_GRANT_MAX_USES,
  PERMISSION_THREAD_GRANT_TTL_MINUTES,
  applyAcpUpdate,
  applyGitSnapshot,
  applyPendingPermissionsSnapshot,
  countCodepoints,
  describeConfigOptionChoice,
  filterVisibleConfigOption,
  normalizeToolStatus,
  parseContextUsage,
  parseGitSnapshot,
  pickPermissionOptionId,
  pickSafeDefaultConfigChoice,
  removePendingPermission,
  resolveConfigOptionDisplayValue,
  resolveLegacyModelDisplayValue,
} from './acp-desk';
import { AgentConfigOptionsPicker } from '../components/workspace/AgentDesk';
import { AgentDiffDrawer, DIFF_DRAWER_CHANNEL_BANNER, classifyDiffLine } from '../components/workspace/AgentDiffDrawer';
import { AgentPermissionBar, respondPermissionViaHost } from '../components/workspace/AgentPermissionBar';
import { AgentPlanCard, formatPlanAsMarkdown } from '../components/workspace/AgentPlanCard';
import { AgentThinkingCard } from '../components/workspace/AgentThinkingCard';
import { AgentTimeline } from '../components/workspace/AgentTimeline';
import { AgentToolCard, groupTimelineTools } from '../components/workspace/AgentToolCard';
import { THIRD_PARTY_AGY_BADGE } from './settings-types';

const EXEC = 'desktop.exec.replay';

function line(message: unknown): string {
  return JSON.stringify(message);
}

const TRANSCRIPT = [
  line({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId: 'acp-1',
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Reading ' } },
    },
  }),
  line({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId: 'acp-1',
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'the README.' } },
    },
  }),
  line({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId: 'acp-1',
      update: {
        sessionUpdate: 'plan',
        entries: [
          { content: 'Read README.md', status: 'in_progress' },
          { content: 'List top-level folders', status: 'pending' },
        ],
      },
    },
  }),
  line({
    jsonrpc: '2.0',
    method: 'session/request_permission',
    params: { sessionId: 'acp-1', toolCall: { title: 'Read README.md' } },
  }),
  line({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId: 'acp-1',
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'call-1',
        title: 'Read README.md',
        kind: 'read',
        status: 'in_progress',
        locations: [{ path: 'README.md' }],
      },
    },
  }),
  line({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId: 'acp-1',
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call-1',
        title: 'Read README.md',
        kind: 'read',
        status: 'completed',
        locations: [{ path: 'README.md' }],
      },
    },
  }),
];

test('a recorded ACP transcript becomes one readable thread', () => {
  const [thread] = replayAcpTranscript(TRANSCRIPT, EXEC);
  assert.ok(thread);
  assert.equal(thread.messages[0]?.text, 'Reading the README.');
  assert.equal(thread.plan.length, 2);
  assert.equal(thread.plan[0]?.status, 'in_progress');
  assert.equal(thread.permissions[0]?.title, 'Read README.md');
  assert.equal(thread.permissions[0]?.decision, 'pending');
  assert.equal(thread.tools.length, 1);
  assert.equal(thread.tools[0]?.status, 'completed');
  assert.equal(thread.tools[0]?.target, 'README.md');
  assert.equal(thread.files[0]?.path, 'README.md');
  assert.equal(thread.step, '');
});

const CURSOR = [
  line({ jsonrpc: '2.0', id: 3, method: 'session/set_config_option', params: { sessionId: 'acp-cursor', configId: 'model', value: 'gpt-5' } }),
  line({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'acp-cursor', update: { sessionUpdate: 'session_info_update', title: 'Read the README' } } }),
  line({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'acp-cursor', update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Checking the workspace.' } } } }),
  line({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'acp-cursor', update: { sessionUpdate: 'tool_call', toolCallId: 'read-1', kind: 'read', title: 'Read README.md', status: 'completed', locations: [{ path: 'README.md' }] } } }),
  line({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'acp-cursor', update: { sessionUpdate: 'tool_call_update', toolCallId: 'edit-1', kind: 'edit', title: 'Edit README.md', status: 'completed', locations: [{ path: 'README.md' }], content: [{ type: 'diff', path: 'README.md', oldText: 'old', newText: 'new' }], rawOutput: { sha: 'abc123def456' } } } }),
  line({ jsonrpc: '2.0', id: 4, method: 'session/request_permission', params: { sessionId: 'acp-cursor', toolCall: { title: 'Edit README.md' }, options: [{ optionId: 'allow' }, { optionId: 'reject' }] } }),
  line({ jsonrpc: '2.0', id: 5, method: 'session/cancel', params: { sessionId: 'acp-cursor' } }),
];

test('a cursor sequence keeps model, thought, opened file, diff, sha, permission, cancel, and load', () => {
  const [cancelled] = replayAcpTranscript(CURSOR, EXEC);
  assert.equal(cancelled?.model, 'gpt-5');
  assert.equal(cancelled?.title, 'Read the README');
  assert.equal(cancelled?.messages[0]?.role, 'thought');
  assert.equal(cancelled?.messages[0]?.text, 'Checking the workspace.');
  assert.equal(cancelled?.files.find((file) => file.status === 'opened')?.path, 'README.md');
  const edit = cancelled?.tools.find((tool) => tool.id === 'edit-1');
  assert.equal(edit?.diff?.includes('+new'), true);
  assert.equal(edit?.sha, 'abc123def456');
  assert.equal(cancelled?.permissions[0]?.decision, 'pending');
  assert.equal(cancelled?.status, 'interrupted');
  const [thread] = replayAcpTranscript([
    ...CURSOR,
    line({ jsonrpc: '2.0', id: 6, method: 'session/load', params: { sessionId: 'acp-cursor' } }),
  ], EXEC);
  assert.equal(thread?.status, 'waiting');
  assert.equal(thread?.tools.find((tool) => tool.id === 'edit-1')?.sha, 'abc123def456');
});

test('cancel is a status the desk can show without inventing a transcript', () => {
  const started = replayAcpTranscript(TRANSCRIPT, EXEC);
  const [thread] = applyAcpUpdate(started, {
    executionId: EXEC,
    kind: 'status',
    status: 'interrupted',
  });
  assert.equal(thread?.status, 'interrupted');
  assert.equal(thread?.messages[0]?.text, 'Reading the README.');
});

test('full US-07 turn replays thought timer, 3x read grouping, plan, edit, usage, messageId coalescing, and all 5 tool states', () => {
  const fullTurn = [
    line({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'acp-us07',
        update: { sessionUpdate: 'user_message_chunk', messageId: 'u-1', content: { type: 'text', text: 'Inspect and patch api.ts' } },
      },
    }),
    line({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'acp-us07',
        update: { sessionUpdate: 'agent_thought_chunk', messageId: 'th-1', content: { type: 'text', text: 'First ' } },
      },
    }),
    line({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'acp-us07',
        update: { sessionUpdate: 'agent_thought_chunk', messageId: 'th-1', content: { type: 'text', text: 'reading files.' } },
      },
    }),
    line({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'acp-us07',
        update: { sessionUpdate: 'tool_call', toolCallId: 'r1', kind: 'read', title: 'Read api.ts', status: 'completed', locations: [{ path: './src/lib/api.ts' }] },
      },
    }),
    line({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'acp-us07',
        update: { sessionUpdate: 'tool_call', toolCallId: 'r2', kind: 'grep', title: 'Search desk', status: 'completed', locations: [{ path: 'src/lib/acp-desk.ts' }] },
      },
    }),
    line({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'acp-us07',
        update: { sessionUpdate: 'tool_call', toolCallId: 'r3', kind: 'view', title: 'View README', status: 'completed', locations: [{ path: 'README.md' }] },
      },
    }),
    line({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'acp-us07',
        update: {
          sessionUpdate: 'plan',
          entries: [
            { content: 'Inspect sources', status: 'completed' },
            { content: 'Patch API adapter', status: 'in_progress' },
            { content: 'Run tests', status: 'pending' },
          ],
        },
      },
    }),
    line({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'acp-us07',
        update: { sessionUpdate: 'tool_call', toolCallId: 'e1', kind: 'edit', title: 'Edit api.ts', status: 'inProgress', locations: [{ path: 'src/lib/api.ts' }] },
      },
    }),
    line({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'acp-us07',
        update: { sessionUpdate: 'tool_call', toolCallId: 'c1', kind: 'bash', title: 'npm test', status: 'failed', rawInput: { command: 'npm test' } },
      },
    }),
    line({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'acp-us07',
        update: { sessionUpdate: 'tool_call', toolCallId: 'c2', kind: 'shell', title: 'cat .env', status: 'declined', rawInput: { command: 'cat .env' } },
      },
    }),
    line({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'acp-us07',
        update: { sessionUpdate: 'tool_call', toolCallId: 'c3', kind: 'terminal', title: 'sleep 99', status: 'stopped', rawInput: { command: 'sleep 99' } },
      },
    }),
    line({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'acp-us07',
        update: { sessionUpdate: 'usage_update', used: 160_000, size: 200_000 },
      },
    }),
    line({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'acp-us07',
        update: { sessionUpdate: 'agent_message_chunk', messageId: 'm-1', content: { type: 'text', text: 'Patched ' } },
      },
    }),
    line({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'acp-us07',
        update: { sessionUpdate: 'agent_message_chunk', messageId: 'm-1', content: { type: 'text', text: 'api.ts cleanly.' } },
      },
    }),
    line({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'acp-us07',
        update: { sessionUpdate: 'agent_message_chunk', messageId: 'm-2', content: { type: 'text', text: 'Ready for review.' } },
      },
    }),
  ];

  const [thread] = replayAcpTranscript(fullTurn, EXEC, { startTimeMs: 1_000, stepMs: 500 });
  assert.ok(thread);
  assert.equal(thread.thinkingActive, false);
  assert.equal(thread.thinkingMs, 1_000);
  assert.equal(thread.messages.find((m) => m.role === 'thought')?.text, 'First reading files.');
  const agentMsgs = thread.messages.filter((m) => m.role === 'agent');
  assert.equal(agentMsgs.length, 2);
  assert.equal(agentMsgs[0]?.text, 'Patched api.ts cleanly.');
  assert.equal(agentMsgs[1]?.text, 'Ready for review.');
  assert.equal(thread.openedFiles?.length, 3);
  assert.equal(thread.openedFiles?.[0]?.path, 'src/lib/api.ts');
  assert.equal(thread.editedFiles?.[0]?.path, 'src/lib/api.ts');

  const groups = groupTimelineTools(thread.tools);
  assert.equal(groups[0]?.kind, 'read_group');
  if (groups[0]?.kind === 'read_group') {
    assert.equal(groups[0].tools.length, 3);
  }
  const states = new Set(thread.tools.map((t) => normalizeToolStatus(t.status)));
  assert.deepEqual(
    [...states].sort(),
    ['completed', 'declined', 'failed', 'inProgress', 'stopped'],
  );

  const usage = parseContextUsage(thread.usage);
  assert.deepEqual(usage, { used: 160_000, size: 200_000, percent: 80, tone: 'warn', label: '80%' });
  assert.equal(parseContextUsage('190000/200000')?.tone, 'critical');
  assert.equal(parseContextUsage('50000/200000')?.tone, 'normal');

  // Render timeline + cards with React SSR to verify markup and zero dangling aria-controls.
  const priorReact = Object.getOwnPropertyDescriptor(globalThis, 'React');
  Object.defineProperty(globalThis, 'React', { configurable: true, value: React });
  try {
    const html = renderToStaticMarkup(createElement(AgentTimeline, {
      thread,
      evidence: [],
      onOpenDiff: () => undefined,
    }));
    assert.match(html, /role="log"/);
    assert.match(html, /aria-live="polite"/);
    assert.match(html, /Thought for 1\.0s/);
    assert.match(html, /Opened 3 files/);
    assert.match(html, /Proposed Plan/);
    assert.match(html, /data-tool-status="inProgress"/);
    assert.match(html, /data-tool-status="completed"/);
    assert.match(html, /data-tool-status="failed"/);
    assert.match(html, /data-tool-status="declined"/);
    assert.match(html, /data-tool-status="stopped"/);
    assert.match(html, /Patched api\.ts cleanly\./);

    const activeThoughtHtml = renderToStaticMarkup(createElement(AgentThinkingCard, {
      text: 'Analyzing diff hunks',
      active: true,
      startedAt: Date.now() - 2_000,
      durationMs: 0,
    }));
    assert.match(activeThoughtHtml, /Thinking · /);
    assert.match(activeThoughtHtml, /data-thinking-active="true"/);

    const singleToolHtml = renderToStaticMarkup(createElement(AgentToolCard, {
      tool: { id: 'e2', name: 'edit', category: 'write', title: 'Edit app.ts', status: 'completed', target: 'src/app.ts' },
      diffStat: { path: 'src/app.ts', status: 'modified', additions: 5, deletions: 2 },
      onOpenDiff: () => undefined,
    }));
    assert.match(singleToolHtml, /\+5/);
    assert.match(singleToolHtml, /-2/);

    const longPlan = Array.from({ length: 10 }, (_, idx) => ({
      title: `Step ${idx + 1}`,
      status: idx < 3 ? 'completed' : 'pending',
    }));
    const planHtml = renderToStaticMarkup(createElement(AgentPlanCard, { entries: longPlan }));
    assert.match(planHtml, /3\/10/);
    assert.match(planHtml, /Show all 10 steps/);
    assert.match(formatPlanAsMarkdown(longPlan), /- \[x\] Step 1/);
  } finally {
    if (priorReact) Object.defineProperty(globalThis, 'React', priorReact);
    else Reflect.deleteProperty(globalThis, 'React');
  }
});

test('OQ-2 agy configOptions badge claude-* as third-party via agy, never auto-default, and allow explicit pick', () => {
  const fixturePath = join(process.cwd(), 'src', 'lib', '__fixtures__', 'acp-wire', 'agy-init-new.jsonl');
  const lines = readFileSync(fixturePath, 'utf8').trim().split('\n');
  const [thread] = replayAcpTranscript(lines, EXEC);
  assert.ok(thread?.configOptions && thread.configOptions.length >= 3);

  const modelOption = thread.configOptions.find((opt) => opt.id === 'model');
  assert.ok(modelOption);
  assert.equal(modelOption.currentValue, 'gemini-4-neon');

  // Default hideThirdPartyAgyModels=false keeps claude-* visible and badged.
  const shown = filterVisibleConfigOption('agy', modelOption, false);
  const claudeChoice = shown.options.find((c) => c.id.startsWith('claude-'));
  assert.ok(claudeChoice);
  assert.deepEqual(describeConfigOptionChoice('agy', shown, claudeChoice), {
    label: claudeChoice.label,
    isThirdPartyAgy: true,
    badge: THIRD_PARTY_AGY_BADGE,
  });

  // Never auto-default to claude-* even when only claude-* options exist or currentValue is missing.
  const onlyClaude = {
    ...modelOption,
    currentValue: undefined,
    options: shown.options.filter((c) => c.id.startsWith('claude-')),
  };
  assert.equal(pickSafeDefaultConfigChoice('agy', onlyClaude), null);
  assert.equal(resolveConfigOptionDisplayValue('agy', onlyClaude), '');
  assert.equal(
    resolveConfigOptionDisplayValue('agy', { ...onlyClaude, currentValue: claudeChoice.id }),
    '',
  );
  assert.equal(
    pickSafeDefaultConfigChoice('agy', { ...modelOption, currentValue: undefined })?.id,
    'gemini-4-neon',
  );
  // Unset or unpicked claude-* currentValue falls back to safe non-third-party default (I5).
  assert.equal(
    resolveConfigOptionDisplayValue('agy', { ...modelOption, currentValue: undefined }),
    'gemini-4-neon',
  );
  const unpickedClaude = { ...modelOption, currentValue: claudeChoice.id };
  assert.equal(resolveConfigOptionDisplayValue('agy', unpickedClaude), 'gemini-4-neon');

  // Unpicked third-party model identified via badge description also falls back to safe default.
  const badgedProxyOption = {
    ...modelOption,
    currentValue: 'partner-sonnet',
    options: [
      { id: 'partner-sonnet', label: 'Partner Sonnet', description: THIRD_PARTY_AGY_BADGE },
      { id: 'gemini-4-neon', label: 'Gemini 4 Neon' },
    ],
  };
  assert.equal(resolveConfigOptionDisplayValue('agy', badgedProxyOption), 'gemini-4-neon');

  // Explicit operator selection of claude-* is preserved and renders the OQ-2 badge pill.
  assert.equal(resolveConfigOptionDisplayValue('agy', unpickedClaude, claudeChoice.id), claudeChoice.id);

  // If options later change and drop the explicitly picked claude-* id, fall back to safe default.
  const droppedExplicitOption = {
    ...unpickedClaude,
    options: shown.options.filter((c) => c.id !== claudeChoice.id),
  };
  assert.equal(
    resolveConfigOptionDisplayValue('agy', droppedExplicitOption, claudeChoice.id),
    'gemini-4-neon',
  );

  // Legacy fallback model selector obeys the same OQ-2 safe-default and label-badge rules.
  const legacyOptions = [
    { id: 'claude-opus-5-5', label: 'Claude Opus 5.5 (third-party via agy)' },
    { id: 'partner-model', label: `Partner (${THIRD_PARTY_AGY_BADGE})` },
    { id: 'gemini-4-neon', label: 'Gemini 4 Neon' },
  ];
  assert.equal(resolveLegacyModelDisplayValue('agy', 'claude-opus-5-5', legacyOptions), 'gemini-4-neon');
  assert.equal(resolveLegacyModelDisplayValue('agy', 'partner-model', legacyOptions), 'gemini-4-neon');
  assert.equal(
    resolveLegacyModelDisplayValue('agy', 'claude-opus-5-5', legacyOptions, 'claude-opus-5-5'),
    'claude-opus-5-5',
  );

  // Replaying current_mode_update must NOT clobber model or thought_level configOptions (I5).
  const [afterModeUpdate] = replayAcpTranscript([
    ...lines,
    line({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'acp-agy',
        update: { sessionUpdate: 'current_mode_update', currentModeId: 'plan' },
      },
    }),
  ], EXEC);
  assert.equal(afterModeUpdate?.configOptions?.length, thread.configOptions.length);
  assert.equal(afterModeUpdate?.configOptions?.find((o) => o.id === 'model')?.currentValue, 'gemini-4-neon');
  assert.equal(afterModeUpdate?.configOptions?.find((o) => o.id === 'thought_level')?.currentValue, 'high');
  const updatedMode = afterModeUpdate?.configOptions?.find((o) => o.id === 'mode');
  assert.equal(updatedMode?.currentValue, 'plan');
  assert.equal(updatedMode?.options.length, 4);

  // When hidden explicitly, claude-* models are filtered out.
  const hidden = filterVisibleConfigOption('agy', modelOption, true);
  assert.equal(hidden.options.some((c) => c.id.startsWith('claude-')), false);

  const priorReact = Object.getOwnPropertyDescriptor(globalThis, 'React');
  Object.defineProperty(globalThis, 'React', { configurable: true, value: React });
  try {
    // Unpicked server-pushed claude-* currentValue falls back to gemini-4-neon in production picker.
    const unpickedHtml = renderToStaticMarkup(createElement(AgentConfigOptionsPicker, {
      harness: 'agy',
      configOptions: [unpickedClaude],
      onSelectOption: () => undefined,
    }));
    assert.match(unpickedHtml, /value="gemini-4-neon" selected=""/);
    assert.doesNotMatch(unpickedHtml, /data-badge="third-party-via-agy"/);

    // Explicitly picked claude-* renders selected with the OQ-2 badge pill.
    const pickedHtml = renderToStaticMarkup(createElement(AgentConfigOptionsPicker, {
      harness: 'agy',
      configOptions: [unpickedClaude],
      explicitSelections: { model: claudeChoice.id },
      onSelectOption: () => undefined,
    }));
    assert.match(pickedHtml, new RegExp(`value="${claudeChoice.id}" selected=""`));
    assert.match(pickedHtml, /third-party via agy/);
    assert.match(pickedHtml, /data-badge="third-party-via-agy"/);
  } finally {
    if (priorReact) Object.defineProperty(globalThis, 'React', priorReact);
    else Reflect.deleteProperty(globalThis, 'React');
  }
});

test('AgentPermissionBar handles pathless 30m/25 thread grant, disables thread grant on sensitive files, and invokes acp_respond_permission', async () => {
  let threads = applyAcpUpdate([], {
    executionId: EXEC,
    kind: 'permission_pending',
    requestId: 'req-shell-1',
    title: 'Run shell command',
    category: 'command',
    target: 'npm test',
    options: [
      { optionId: 'allow_once', label: 'Allow', kind: 'allow_once' },
      { optionId: 'reject_once', label: 'Reject', kind: 'reject_once' },
    ],
  });
  assert.equal(threads[0]?.pendingPermissions?.length, 1);
  assert.equal(threads[0]?.pendingPermissions?.[0]?.allowThreadOption, true);
  assert.equal(pickPermissionOptionId(threads[0]?.pendingPermissions?.[0]?.options ?? [], 'allow'), 'allow_once');
  assert.equal(pickPermissionOptionId(threads[0]?.pendingPermissions?.[0]?.options ?? [], 'decline'), 'reject_once');

  // Hydrating authoritative PendingPermissionDto for a sensitive file disables thread grant (OQ-3).
  threads = applyPendingPermissionsSnapshot(threads, [{
    requestId: 'req-env-2',
    executionId: EXEC,
    title: 'Read .env',
    category: 'read',
    target: '.env',
    reasonCode: 'sensitive_file',
    toolKind: 'read',
    allowThreadOption: false,
    options: [
      { optionId: 'allow_once', label: 'Allow', kind: 'allow_once' },
      { optionId: 'reject_once', label: 'Reject', kind: 'reject_once' },
    ],
  }]);
  assert.equal(threads[0]?.pendingPermissions?.[0]?.allowThreadOption, false);

  const priorReact = Object.getOwnPropertyDescriptor(globalThis, 'React');
  Object.defineProperty(globalThis, 'React', { configurable: true, value: React });
  try {
    const pathlessHtml = renderToStaticMarkup(createElement(AgentPermissionBar, {
      pending: [{
        requestId: 'req-shell-1',
        executionId: EXEC,
        title: 'Run shell command',
        category: 'command',
        target: 'npm test',
        reasonCode: 'unresolved_target',
        allowThreadOption: true,
        options: [{ optionId: 'allow_once', kind: 'allow_once' }, { optionId: 'reject_once', kind: 'reject_once' }],
      }],
      onRespond: () => undefined,
    }));
    assert.match(pathlessHtml, /Approve/);
    assert.match(pathlessHtml, new RegExp(`${PERMISSION_THREAD_GRANT_TTL_MINUTES}m / ${PERMISSION_THREAD_GRANT_MAX_USES} uses`));
    assert.match(pathlessHtml, /Decline/);

    const sensitiveHtml = renderToStaticMarkup(createElement(AgentPermissionBar, {
      pending: threads[0]?.pendingPermissions ?? [],
      onRespond: () => undefined,
    }));
    assert.match(sensitiveHtml, /Sensitive workspace file/);
    assert.doesNotMatch(sensitiveHtml, /Always allow in thread/);
  } finally {
    if (priorReact) Object.defineProperty(globalThis, 'React', priorReact);
    else Reflect.deleteProperty(globalThis, 'React');
  }

  // Verify respondPermissionViaHost calls acp_respond_permission cleanly.
  const calls: Array<{ command: string; args: unknown }> = [];
  const priorWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      __TAURI_INTERNALS__: {
        invoke: async (command: string, args: unknown) => {
          calls.push({ command, args });
          return { ok: true, reason: null };
        },
      },
    },
  });
  try {
    const outcome = await respondPermissionViaHost({
      requestId: 'req-shell-1',
      optionId: 'allow_once',
      allowInThread: true,
    });
    assert.deepEqual(outcome, { ok: true, reason: null });
    assert.deepEqual(calls, [{
      command: 'acp_respond_permission',
      args: { requestId: 'req-shell-1', optionId: 'allow_once', allowInThread: true },
    }]);
  } finally {
    if (priorWindow) Object.defineProperty(globalThis, 'window', priorWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  }

  threads = removePendingPermission(threads, EXEC, 'req-env-2');
  assert.equal(threads[0]?.pendingPermissions?.length, 0);
});

test('I4: permission outcome removes ONLY the exact requestId and never wipes concurrent pending AskUser prompts', () => {
  // Missing requestId on permission_pending fails closed for interactive pendingPermissions.
  let threads = applyAcpUpdate([], {
    executionId: EXEC,
    kind: 'permission_pending',
    title: 'Missing id prompt',
    category: 'command',
    target: 'echo hi',
  });
  assert.equal(threads[0]?.pendingPermissions ?? undefined, undefined);

  // Add a pathless AskUser request (req-shell-1).
  threads = applyAcpUpdate([], {
    executionId: EXEC,
    kind: 'permission_pending',
    requestId: 'req-shell-1',
    title: 'Run shell',
    category: 'command',
    target: 'npm test',
    reasonCode: 'unresolved_target',
    toolKind: 'command',
    allowThreadOption: true,
    options: [{ optionId: 'allow_once', kind: 'allow_once' }, { optionId: 'reject_once', kind: 'reject_once' }],
  });
  assert.equal(threads[0]?.pendingPermissions?.length, 1);

  // Concurrent auto-allowed workspace read emits kind='permission' WITHOUT requestId:
  // MUST NOT clear the unrelated pending AskUser prompt!
  threads = applyAcpUpdate(threads, {
    executionId: EXEC,
    kind: 'permission',
    title: 'Read src/app.ts',
    decision: 'allowed',
    status: 'completed',
  });
  assert.deepEqual(
    threads[0]?.pendingPermissions?.map((p) => p.requestId),
    ['req-shell-1'],
  );
  assert.equal(threads[0]?.step, 'Run shell');
  assert.equal(threads[0]?.permissions.some((p) => p.decision === 'pending'), true);

  // Add a second pending prompt with the EXACT SAME title ('Run shell') and a sensitive-file prompt.
  threads = applyAcpUpdate(threads, {
    executionId: EXEC,
    kind: 'permission_pending',
    requestId: 'req-shell-2',
    title: 'Run shell',
    category: 'command',
    target: 'cargo test',
    reasonCode: 'unresolved_target',
    toolKind: 'command',
    allowThreadOption: true,
  });
  threads = applyAcpUpdate(threads, {
    executionId: EXEC,
    kind: 'permission_pending',
    requestId: 'req-env-3',
    title: 'Read .env',
    category: 'read',
    target: '.env',
    reasonCode: 'sensitive_file',
    toolKind: 'read',
    allowThreadOption: false,
  });
  assert.equal(threads[0]?.pendingPermissions?.find((p) => p.requestId === 'req-env-3')?.allowThreadOption, false);

  // Resolving req-shell-1 by exact requestId removes ONLY req-shell-1, leaving req-shell-2 and req-env-3 intact.
  threads = applyAcpUpdate(threads, {
    executionId: EXEC,
    kind: 'permission',
    requestId: 'req-shell-1',
    title: 'Run shell',
    decision: 'allowed',
    status: 'completed',
  });
  assert.deepEqual(
    threads[0]?.pendingPermissions?.map((p) => p.requestId),
    ['req-shell-2', 'req-env-3'],
  );
  assert.equal(threads[0]?.step, 'Run shell');
});

test('AgentDiffDrawer renders Channel-1 banner, unified diff hunks, and filters sensitive snapshot files', () => {
  const snapshot = parseGitSnapshot({
    branch: 'gemini/us-07-timeline-permbar',
    baseSha: '1111111111111111111111111111111111111111',
    headSha: '2222222222222222222222222222222222222222',
    aheadCommits: [{ sha: '2222222222222222222222222222222222222222', shortSha: '2222222', subject: 'US-07 update' }],
    changedFiles: [
      { path: 'src/lib/acp-desk.ts', status: 'modified', additions: 12, deletions: 3 },
      { path: '.env', status: 'untracked', additions: 1, deletions: 0 },
    ],
  });
  assert.ok(snapshot);
  assert.equal(snapshot.changedFiles.length, 1);
  assert.equal(snapshot.changedFiles[0]?.path, 'src/lib/acp-desk.ts');

  const threads = applyGitSnapshot(
    applyAcpUpdate([], { executionId: EXEC, kind: 'status', status: 'waiting' }),
    EXEC,
    snapshot,
  );
  assert.equal(threads[0]?.baseSha, '1111111111111111111111111111111111111111');
  assert.equal(threads[0]?.headSha, '2222222222222222222222222222222222222222');

  assert.equal(classifyDiffLine('diff --git a/x b/x'), 'meta');
  assert.equal(classifyDiffLine('@@ -1,2 +1,3 @@'), 'hunk');
  assert.equal(classifyDiffLine('+added line'), 'add');
  assert.equal(classifyDiffLine('-removed line'), 'del');
  assert.equal(classifyDiffLine(' unchanged'), 'context');

  const priorReact = Object.getOwnPropertyDescriptor(globalThis, 'React');
  Object.defineProperty(globalThis, 'React', { configurable: true, value: React });
  try {
    const html = renderToStaticMarkup(createElement(AgentDiffDrawer, {
      open: true,
      onClose: () => undefined,
      snapshot,
      selectedPath: 'src/lib/acp-desk.ts',
      onSelectPath: () => undefined,
      diff: {
        path: 'src/lib/acp-desk.ts',
        diff: '--- a/src/lib/acp-desk.ts\n+++ b/src/lib/acp-desk.ts\n@@ -1,1 +1,2 @@\n-old\n+new',
        additions: 1,
        deletions: 1,
        truncated: false,
      },
      loading: false,
      error: null,
    }));
    assert.match(html, new RegExp(DIFF_DRAWER_CHANNEL_BANNER.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/&/g, '&amp;')));
    assert.match(html, /1111111 → 2222222/);
    assert.match(html, /data-diff-kind="add"/);
    assert.match(html, /data-diff-kind="del"/);
  } finally {
    if (priorReact) Object.defineProperty(globalThis, 'React', priorReact);
    else Reflect.deleteProperty(globalThis, 'React');
  }
});

test('OQ-4 fallback_replay_pending and fallback_replay_cancelled plumb cleanly onto thread state', () => {
  let threads = applyAcpUpdate([], {
    executionId: EXEC,
    kind: 'fallback_replay_pending',
    requestId: 'fb-1',
    fromHarness: 'cursor-agent',
    toHarness: 'agy',
    reasonCode: 'rate_limit',
    promptBytes: 42,
    contextScope: { includesPrompt: true, includesK5StartContext: true, includesRehydratedSummary: false },
    expiresInMs: 60_000,
  });
  assert.equal(threads[0]?.pendingFallbackReplay?.requestId, 'fb-1');
  assert.equal(threads[0]?.pendingFallbackReplay?.toHarness, 'agy');

  threads = applyAcpUpdate(threads, {
    executionId: EXEC,
    kind: 'fallback_replay_cancelled',
    requestId: 'fb-1',
    fromHarness: 'cursor-agent',
    toHarness: 'agy',
    reasonCode: 'consent_required',
  });
  assert.equal(threads[0]?.pendingFallbackReplay, null);
});

test('US-18 rework: replayAcpTranscript tracks multi-turn turnIndex on messages and tools and clamps codepoint-safely', () => {
  const longToolId = `call-${'a'.repeat(110)}`;
  const multiTurn = [
    // Turn 1 via user_message_chunk (two streamed chunks without messageId coalesce on turn 1).
    line({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'acp-mt',
        update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Inspect ' } },
      },
    }),
    line({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'acp-mt',
        update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'calc.py' } },
      },
    }),
    line({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'acp-mt',
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: longToolId,
          kind: 'read',
          title: 'Read calc.py',
          status: 'completed',
          locations: [{ path: 'calc.py' }],
        },
      },
    }),
    line({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'acp-mt',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Turn 1 answer.' } },
      },
    }),
    // Turn 2 via session/prompt + user_message_chunk (does not double-increment turnIndex).
    line({
      jsonrpc: '2.0',
      id: 10,
      method: 'session/prompt',
      params: { sessionId: 'acp-mt', prompt: [{ type: 'text', text: 'Now edit calc.py' }] },
    }),
    line({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'acp-mt',
        update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Now edit calc.py' } },
      },
    }),
    line({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'acp-mt',
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'edit-calc-2',
          kind: 'edit',
          title: 'Edit calc.py',
          status: 'completed',
          locations: [{ path: 'calc.py' }],
        },
      },
    }),
    line({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'acp-mt',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: `${'x'.repeat(ACP_TEXT_LIMIT - 1)}🚀overflow` },
        },
      },
    }),
    // Turn 3 via session/prompt followed directly by messageId-less user_message_chunk (no intervening agent msg on turn 3 -> turn 4).
    line({
      jsonrpc: '2.0',
      id: 11,
      method: 'session/prompt',
      params: { sessionId: 'acp-mt', prompt: [{ type: 'text', text: 'Quick follow-up A' }] },
    }),
    line({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'acp-mt',
        update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Quick follow-up A' } },
      },
    }),
    line({
      jsonrpc: '2.0',
      id: 12,
      method: 'session/prompt',
      params: { sessionId: 'acp-mt', prompt: [{ type: 'text', text: 'Quick follow-up B' }] },
    }),
    line({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'acp-mt',
        update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Quick follow-up B' } },
      },
    }),
  ];

  const [thread] = replayAcpTranscript(multiTurn, EXEC);
  assert.ok(thread);

  assert.equal(thread.messages.length, 6);
  assert.equal(thread.messages[0]?.role, 'user');
  assert.equal(thread.messages[0]?.text, 'Inspect calc.py');
  assert.equal(thread.messages[0]?.turnIndex, 1);
  assert.equal(thread.messages[1]?.role, 'agent');
  assert.equal(thread.messages[1]?.text, 'Turn 1 answer.');
  assert.equal(thread.messages[1]?.turnIndex, 1);

  assert.equal(thread.messages[2]?.role, 'user');
  assert.equal(thread.messages[2]?.text, 'Now edit calc.py');
  assert.equal(thread.messages[2]?.turnIndex, 2);
  assert.equal(thread.messages[3]?.role, 'agent');
  assert.equal(thread.messages[3]?.turnIndex, 2);
  const turn2ReplyText = thread.messages[3]?.text ?? '';
  const wellFormedFn = (turn2ReplyText as unknown as { isWellFormed?: () => boolean }).isWellFormed;
  assert.equal(typeof wellFormedFn, 'function');
  assert.equal(wellFormedFn?.call(turn2ReplyText), true);
  assert.equal(countCodepoints(turn2ReplyText), ACP_TEXT_LIMIT);
  assert.equal(turn2ReplyText.endsWith('🚀'), true);

  // Two consecutive messageId-less user turns separated by session/prompt stay distinct.
  assert.equal(thread.messages[4]?.text, 'Quick follow-up A');
  assert.equal(thread.messages[4]?.turnIndex, 3);
  assert.equal(thread.messages[5]?.text, 'Quick follow-up B');
  assert.equal(thread.messages[5]?.turnIndex, 4);

  // Tools preserve exact turnIndex and >80-char toolCallId (capped at 160, not 80).
  assert.equal(thread.tools.length, 2);
  assert.equal(thread.tools[0]?.id, longToolId);
  assert.equal(thread.tools[0]?.turnIndex, 1);
  assert.equal(thread.tools[1]?.id, 'edit-calc-2');
  assert.equal(thread.tools[1]?.turnIndex, 2);
});
