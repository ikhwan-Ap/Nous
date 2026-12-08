// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ACP_HARNESS_KINDS } from './acp-types';
import {
  CLAUDE_LOGIN_NOTE,
  HELD_FALLBACK_HARNESSES,
  OQ5_OWNER_SKIPPED_STATUS,
  PROVIDER_IDS,
  type EffectiveSettingsDto,
  type ProviderStatusDto,
} from './settings-types';
import {
  createDefaultGlobalSettings,
  createDefaultProviderSettings,
  HARNESS_DISPLAY_LABELS,
  harnessDisplayLabel,
  listContinueTargets,
  parseResumableThreads,
  validateSelectedModelId,
} from './settings-logic';
import {
  describeAcpRefusal,
  describeHarnessLoginHint,
  filterCompactTopBarHarnesses,
  filterVisibleConfigOption,
  pickPermissionOptionId,
} from './acp-desk';
import { harnessPill } from '../components/workspace/AgentThreadSidebar';
import { ProviderSettingsSection } from '../components/settings/ProviderSettingsSection';
import { AgentDesk, ClaudeLoginNotice } from '../components/workspace/AgentDesk';

const EXPECTED_CLAUDE_LOGIN_NOTE =
  'Claude runs through your own Claude Code login. Anthropic\'s terms restrict third-party apps from using Claude.ai subscription logins, so using a Pro or Max login here may put your account at risk. To avoid this, use an API key, Amazon Bedrock or Google Vertex AI (turn on "API key only" in Settings).';

test('CLAUDE_LOGIN_NOTE matches the owner-mandated verbatim copy', () => {
  assert.equal(CLAUDE_LOGIN_NOTE, EXPECTED_CLAUDE_LOGIN_NOTE);
});

test('claude-code harness id, label, defaults, and held-fallback wiring are registered', () => {
  assert.ok((ACP_HARNESS_KINDS as readonly string[]).includes('claude-code'));
  assert.ok((PROVIDER_IDS as readonly string[]).includes('claude-code'));
  assert.ok((HELD_FALLBACK_HARNESSES as readonly string[]).includes('claude-code'));

  // Branding rule: product label is "Claude", never "Claude Code".
  assert.equal(HARNESS_DISPLAY_LABELS['claude-code'], 'Claude');
  assert.equal(harnessDisplayLabel('claude-code'), 'Claude');
  assert.equal(harnessPill('claude-code'), 'Claude');

  const claudeDefaults = createDefaultProviderSettings('claude-code');
  assert.equal(claudeDefaults.claudeApiKeyOnly, false);
  const globalDefaults = createDefaultGlobalSettings();
  assert.equal(globalDefaults.providers['claude-code'].claudeApiKeyOnly, false);

  assert.equal(validateSelectedModelId('opus[1m]').ok, true);
  assert.equal(validateSelectedModelId('us.anthropic.claude-sonnet-4-5-v1:0').ok, true);
  assert.equal(validateSelectedModelId('claude-sonnet-4-5@20250929').ok, true);
});

test('Claude refusal copy, login hint, bypass stripping, and allow_always exclusion behave cleanly', () => {
  assert.match(describeHarnessLoginHint('claude-code') ?? '', /claude/);

  const authMsg = describeAcpRefusal('auth_required', 'claude-code') ?? '';
  assert.match(authMsg, /claude/);
  assert.match(authMsg, /will not start a login/i);

  const missingAdapter = describeAcpRefusal('harness_missing', 'claude-code') ?? '';
  assert.match(missingAdapter, /npm i -g @agentclientprotocol\/claude-agent-acp \(Node >= 22\)/);

  const missingCli = describeAcpRefusal('claude_cli_missing', 'claude-code') ?? '';
  assert.match(missingCli, /Install Claude Code, then run `claude` in a terminal to sign in\./);

  const unsupported = describeAcpRefusal('harness_unsupported', 'other') ?? '';
  assert.doesNotMatch(unsupported, /NOUS_HARNESS=claude-code is not driven by this desk/);

  const modelRejected = describeAcpRefusal('model_rejected', 'claude-code') ?? '';
  assert.match(modelRejected, /Claude/);

  // Defense-in-depth TS mode filter strips bypassPermissions.
  const filteredMode = filterVisibleConfigOption('claude-code', {
    id: 'mode',
    label: 'Mode',
    category: 'mode',
    type: 'select',
    currentValue: 'bypassPermissions',
    options: [
      { id: 'default', label: 'Default' },
      { id: 'plan', label: 'Plan' },
      { id: 'bypassPermissions', label: 'Bypass Permissions' },
    ],
  });
  assert.deepEqual(filteredMode.options.map((o) => o.id), ['default', 'plan']);
  assert.equal(filteredMode.currentValue, 'default');

  // Permission option picker prefers allow-once and never selects allow_always.
  assert.equal(
    pickPermissionOptionId(
      [
        { optionId: 'allow-with-updates', label: 'Always Allow', kind: 'allow_always' },
        { optionId: 'allow-once', label: 'Allow', kind: 'allow_once' },
        { optionId: 'reject', label: 'Reject', kind: 'reject_once' },
      ],
      'allow',
    ),
    'allow-once',
  );
  assert.equal(
    pickPermissionOptionId(
      [
        { optionId: 'allow-with-updates', label: 'Always Allow', kind: 'allow_always' },
        { optionId: 'reject', label: 'Reject', kind: 'reject_once' },
      ],
      'allow',
    ),
    'allow',
  );
  assert.equal(
    pickPermissionOptionId(
      [
        { optionId: 'allow-once', label: 'Allow', kind: 'allow_once' },
        { optionId: 'reject', label: 'Reject', kind: 'reject_once' },
      ],
      'decline',
    ),
    'reject',
  );
});

test('listContinueTargets and parseResumableThreads support held claude-code', () => {
  const withoutClaude = listContinueTargets('cursor-agent', [
    { kind: 'cursor-agent', label: 'Cursor', installed: true },
    { kind: 'agy', label: 'Agy', installed: true },
    { kind: 'claude-code', label: 'Claude', installed: false },
    { kind: 'grok-build', label: 'Grok Build', installed: false },
  ]);
  assert.deepEqual(withoutClaude.map((t) => t.harness), ['agy']);

  const withClaude = listContinueTargets('cursor-agent', [
    { kind: 'cursor-agent', label: 'Cursor', installed: true },
    { kind: 'agy', label: 'Agy', installed: true },
    { kind: 'claude-code', label: 'Claude', installed: true },
    { kind: 'grok-build', label: 'Grok Build', installed: false },
  ]);
  assert.deepEqual(withClaude.map((t) => t.harness), ['agy', 'claude-code']);
  const claudeTarget = withClaude.find((t) => t.harness === 'claude-code');
  assert.equal(claudeTarget?.label, 'Claude');
  assert.equal(claudeTarget?.buttonLabel, 'Continue in Claude');
  assert.equal(claudeTarget?.acceptanceHeld, true);

  const parsed = parseResumableThreads([
    {
      executionId: 'desktop.exec.claude.01',
      harness: 'claude-code',
      acpSessionId: 'claude-sess-1',
      cwdDigest: 'a'.repeat(64),
      title: 'Claude session',
      status: 'waiting',
      baseSha: null,
      headSha: null,
      activeSource: 'cli_login',
      updatedAt: '2026-12-08T10:00:00.000Z',
    },
  ]);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0]?.harness, 'claude-code');
});

test('ProviderSettingsSection and AgentDesk visibly render CLAUDE_LOGIN_NOTE and API key only toggle', () => {
  const defaults = createDefaultGlobalSettings();
  const effective: EffectiveSettingsDto = {
    useOsKeychain: defaults.useOsKeychain,
    hideThirdPartyAgyModels: defaults.hideThirdPartyAgyModels,
    providers: defaults.providers,
    permissions: defaults.permissions,
    fallback: defaults.fallback,
    effectiveFallbackOrder: ['cursor-agent', 'agy'],
    provenance: { 'providers.claude-code.claudeApiKeyOnly': 'default' },
    envOverrides: {},
    ownerSkippedDefaults: defaults.ownerSkippedDefaults,
  };
  const claudeStatus: ProviderStatusDto = {
    provider: 'claude-code',
    label: 'Claude',
    enabled: true,
    installed: true,
    signedIn: true,
    authMode: 'cli_login',
    authModeDecisionStatus: OQ5_OWNER_SKIPPED_STATUS,
    apiKey: { kind: 'keychain', configured: false },
    activeSource: 'cli_login',
    envShadowingKeychain: false,
    keyringAvailable: true,
    fallbackEligible: false,
    acceptanceHeld: true,
  };

  const settingsHtml = renderToStaticMarkup(
    createElement(ProviderSettingsSection, {
      scope: 'global',
      effective,
      statuses: [claudeStatus],
      saving: false,
      onUpdateTopLevel: async () => undefined,
      onUpdateProvider: async () => undefined,
      onSecretSaved: () => undefined,
      onDeleteSecret: async () => undefined,
    }),
  );
  // HTML-unescape quotes/apostrophes for exact verbatim content check.
  const unescapeHtml = (s: string) =>
    s.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  assert.ok(
    unescapeHtml(settingsHtml).includes(EXPECTED_CLAUDE_LOGIN_NOTE),
    'ProviderSettingsSection must render CLAUDE_LOGIN_NOTE verbatim',
  );
  assert.equal(
    settingsHtml.match(/data-claude-login-note="true"/g)?.length,
    1,
    'ProviderSettingsSection must render CLAUDE_LOGIN_NOTE exactly once',
  );
  assert.equal(
    settingsHtml.match(/id="claude-api-key-only"/g)?.length,
    1,
    'ProviderSettingsSection must render the API key only switch exactly once',
  );
  assert.match(settingsHtml, /API key only/);
  assert.match(settingsHtml, /--hide-claude-auth/);
  assert.match(settingsHtml, /acceptance held \(live unproven\)/);
  assert.match(settingsHtml, /signed in/);

  const deskClaudeNoteHtml = renderToStaticMarkup(
    createElement(ClaudeLoginNotice, { harness: 'claude-code' }),
  );
  assert.ok(
    unescapeHtml(deskClaudeNoteHtml).includes(EXPECTED_CLAUDE_LOGIN_NOTE),
    'ClaudeLoginNotice on the desk must visibly render CLAUDE_LOGIN_NOTE when claude-code is selected',
  );
  assert.match(deskClaudeNoteHtml, /data-claude-login-note="true"/);

  const deskCursorNoteHtml = renderToStaticMarkup(
    createElement(ClaudeLoginNotice, { harness: 'cursor-agent' }),
  );
  assert.equal(deskCursorNoteHtml, '');

  const queryClient = new QueryClient();
  const deskDefaultHtml = renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(AgentDesk, { recorded: [] }),
    ),
  );
  // Held Claude stays hidden from the compact top bar by default (first release is Cursor + Agy)
  // and reappears when explicitly selected or enabled.
  assert.doesNotMatch(deskDefaultHtml, /data-harness-kind="claude-code"/);
  assert.equal(
    unescapeHtml(deskDefaultHtml).includes(EXPECTED_CLAUDE_LOGIN_NOTE),
    false,
    'AgentDesk must not render CLAUDE_LOGIN_NOTE when another harness is selected',
  );
  assert.deepEqual(
    filterCompactTopBarHarnesses(
      [
        { kind: 'cursor-agent', label: 'Cursor' },
        { kind: 'agy', label: 'Agy' },
        { kind: 'claude-code', label: 'Claude' },
      ],
      { selectedHarness: 'claude-code' },
    ).map((card) => card.kind),
    ['cursor-agent', 'agy', 'claude-code'],
  );
});
