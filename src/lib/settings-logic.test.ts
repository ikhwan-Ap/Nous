// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SettingsDrawer } from '../components/settings/SettingsDrawer';
import {
  AgentRecordedPanel,
  TWO_CHANNEL_EXPLAINER,
  describeContextCapsuleChip,
} from '../components/workspace/AgentRecordedPanel';
import { applyAcpUpdate, type AgentThread } from './acp-desk';
import {
  DEFAULT_AUTO_FALLBACK_ENABLED,
  DEFAULT_HIDE_THIRD_PARTY_AGY_MODELS,
  HEADLESS_KEYRING_MESSAGE,
  OQ4_REPLAY_POLICY_CALLOUT,
  REDACTED_KEYCHAIN_CAPTION,
  buildSettingsUpdatePatch,
  continueThreadViaHost,
  createDefaultFallbackSettings,
  createDefaultGlobalSettings,
  describeCredentialSource,
  describeFallbackReplayPrompt,
  describeSettingsModelOptions,
  hasForbiddenConsentField,
  isValidEnvVarName,
  isValidK2Adapter,
  listContinueTargets,
  parseResumableThreads,
  resolveEffectiveSetting,
  respondFallbackReplayViaHost,
  resumeThreadViaHost,
  sanitizeFallbackPatch,
  saveKeychainSecretSafely,
  validateK2Endpoint,
  validateLaunchArgsInput,
} from './settings-logic';
import {
  CROSS_HARNESS_REPLAY_CONFIRMATION,
  OQ5_OWNER_SKIPPED_STATUS,
  SENSITIVE_FILE_POLICY,
  THIRD_PARTY_AGY_BADGE,
  type DiagnosticsSnapshotDto,
  type ProviderStatusDto,
  type SettingsViewDto,
} from './settings-types';

function withReactGlobal<T>(run: () => T): T {
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'React');
  Object.defineProperty(globalThis, 'React', { configurable: true, value: React });
  try {
    return run();
  } finally {
    if (prior) Object.defineProperty(globalThis, 'React', prior);
    else Reflect.deleteProperty(globalThis, 'React');
  }
}

function sampleViewAndDiagnostics(): {
  view: SettingsViewDto;
  statuses: ProviderStatusDto[];
  diagnostics: DiagnosticsSnapshotDto;
} {
  const global = createDefaultGlobalSettings();
  const view: SettingsViewDto = {
    global,
    projectId: 'nous',
    projectOverride: null,
    effective: {
      useOsKeychain: global.useOsKeychain,
      hideThirdPartyAgyModels: global.hideThirdPartyAgyModels,
      providers: global.providers,
      permissions: global.permissions,
      fallback: global.fallback,
      effectiveFallbackOrder: ['cursor-agent', 'agy'],
      provenance: {
        useOsKeychain: 'default',
        hideThirdPartyAgyModels: 'default',
        'fallback.autoFallbackEnabled': 'default',
      },
      envOverrides: {},
      ownerSkippedDefaults: global.ownerSkippedDefaults,
    },
  };
  const statuses: ProviderStatusDto[] = [
    {
      provider: 'cursor-agent',
      label: 'Cursor',
      enabled: true,
      installed: true,
      signedIn: true,
      authMode: 'cli_login',
      authModeDecisionStatus: OQ5_OWNER_SKIPPED_STATUS,
      apiKey: { kind: 'keychain', configured: false },
      activeSource: 'cli_login',
      envShadowingKeychain: false,
      keyringAvailable: true,
      fallbackEligible: true,
      acceptanceHeld: false,
    },
    {
      provider: 'agy',
      label: 'Agy',
      enabled: true,
      installed: true,
      signedIn: true,
      authMode: 'cli_login',
      authModeDecisionStatus: OQ5_OWNER_SKIPPED_STATUS,
      apiKey: { kind: 'keychain', configured: true },
      activeSource: 'env',
      envShadowingKeychain: true,
      overridingEnvVar: 'GEMINI_API_KEY',
      keyringAvailable: true,
      fallbackEligible: true,
      acceptanceHeld: false,
    },
    {
      provider: 'grok-build',
      label: 'Grok Build',
      enabled: true,
      installed: false,
      signedIn: null,
      authMode: 'cli_login',
      authModeDecisionStatus: OQ5_OWNER_SKIPPED_STATUS,
      apiKey: { kind: 'keychain', configured: false },
      activeSource: 'none',
      envShadowingKeychain: false,
      keyringAvailable: false,
      keyringReason: 'headless_no_dbus',
      fallbackEligible: false,
      acceptanceHeld: true,
    },
    {
      provider: 'jev',
      label: 'K2 System One (Jev)',
      enabled: true,
      installed: true,
      signedIn: null,
      authMode: 'api_key',
      authModeDecisionStatus: OQ5_OWNER_SKIPPED_STATUS,
      apiKey: { kind: 'keychain', configured: true },
      activeSource: 'keychain',
      envShadowingKeychain: false,
      keyringAvailable: true,
      fallbackEligible: false,
      acceptanceHeld: false,
      adapter: 'jev',
      endpoint: 'https://jev.internal/v1',
      selectedModel: 'grok-3-mini',
    },
  ];
  const diagnostics: DiagnosticsSnapshotDto = {
    keyringAvailable: true,
    keyringBackend: 'linux-secret-service',
    useOsKeychain: true,
    useOsKeychainDecisionStatus: OQ5_OWNER_SKIPPED_STATUS,
    platformVerification: {
      linuxSecretService: 'available',
      macosKeychain: 'UNPROVEN',
      windowsCredentialManager: 'UNPROVEN',
    },
    providers: statuses.map((s) => ({
      provider: s.provider,
      label: s.label,
      activeSource: s.activeSource,
      configured: s.apiKey.kind === 'keychain' ? s.apiKey.configured : s.activeSource === 'env',
      envShadowingKeychain: s.envShadowingKeychain,
      overridingEnvVar: s.overridingEnvVar,
      installed: s.installed,
      signedIn: s.signedIn,
      acceptanceHeld: s.acceptanceHeld,
    })),
    activeHarness: 'cursor-agent',
    childRunning: false,
    effectiveFallbackOrder: ['cursor-agent', 'agy'],
    stderrExcerpt: 'no errors <script>window.__xss=1</script>',
  };
  return { view, statuses, diagnostics };
}

test('OQ-1/OQ-2/OQ-3/OQ-5 defaults: autoFallbackEnabled defaults true, hideThirdPartyAgyModels false, sensitiveFilePolicy ask', () => {
  assert.equal(DEFAULT_AUTO_FALLBACK_ENABLED, true);
  assert.equal(DEFAULT_HIDE_THIRD_PARTY_AGY_MODELS, false);
  const fb = createDefaultFallbackSettings();
  assert.equal(fb.autoFallbackEnabled, true);
  assert.deepEqual(fb.fallbackOrder, ['cursor-agent', 'agy']);
  assert.equal(fb.maxHops, 1);
  assert.equal(fb.cooldownSeconds, 300);
  assert.equal(fb.crossHarnessReplayConfirmation, CROSS_HARNESS_REPLAY_CONFIRMATION);
  assert.equal('crossVendorFallbackConsent' in fb, false);

  const global = createDefaultGlobalSettings();
  assert.equal(global.fallback.autoFallbackEnabled, true);
  assert.equal(global.hideThirdPartyAgyModels, false);
  assert.equal(global.useOsKeychain, true);
  assert.equal(global.permissions.sensitiveFilePolicy, SENSITIVE_FILE_POLICY);
  assert.equal(global.ownerSkippedDefaults.useOsKeychain, OQ5_OWNER_SKIPPED_STATUS);
  assert.equal(global.ownerSkippedDefaults.authMode, OQ5_OWNER_SKIPPED_STATUS);
});

test('keychain secret is cleared immediately after save (success and failure), redacted, and never echoed', async () => {
  const secretSentinel = ['sk', 'live', 'super-secret-value-99887766'].join('-');
  let draft = secretSentinel;
  let clearedBeforeResolve = false;
  let receivedInIpc: { provider: string; secret: string } | null = null;

  const success = await saveKeychainSecretSafely({
    provider: 'jev',
    draft,
    clearDraft: () => {
      draft = '';
    },
    invokeSecretSet: async (provider, secret) => {
      receivedInIpc = { provider, secret };
      // Yield one microtask so we can prove draft was cleared synchronously right after dispatch.
      await Promise.resolve();
      clearedBeforeResolve = draft === '';
      return {
        provider: 'jev',
        label: 'K2 System One (Jev)',
        enabled: true,
        installed: true,
        signedIn: null,
        authMode: 'api_key',
        authModeDecisionStatus: OQ5_OWNER_SKIPPED_STATUS,
        apiKey: { kind: 'keychain', configured: true },
        activeSource: 'keychain',
        envShadowingKeychain: false,
        keyringAvailable: true,
        fallbackEligible: false,
        acceptanceHeld: false,
      };
    },
  });

  assert.equal(success.ok, true);
  assert.equal(draft, '');
  assert.equal(clearedBeforeResolve, true, 'secret draft must be cleared immediately after dispatch');
  assert.deepEqual(receivedInIpc, { provider: 'jev', secret: secretSentinel });
  assert.equal(JSON.stringify(success).includes(secretSentinel), false, 'secret must never echo back');

  // Even when the IPC throws an error containing the secret, draft clears and return value does not echo it.
  let failingDraft = secretSentinel;
  const failed = await saveKeychainSecretSafely({
    provider: 'jev',
    draft: failingDraft,
    clearDraft: () => {
      failingDraft = '';
    },
    invokeSecretSet: async () => {
      throw new Error(`HostUnavailable: rejected ${secretSentinel}`);
    },
  });
  assert.equal(failed.ok, false);
  assert.equal(failingDraft, '');
  assert.equal(JSON.stringify(failed).includes(secretSentinel), false);
  assert.match(failed.error ?? '', /unavailable/i);

  // Redaction & set/not-set status presentation.
  const configuredCred = describeCredentialSource({
    activeSource: 'keychain',
    apiKey: { kind: 'keychain', configured: true },
    envShadowingKeychain: false,
    keyringAvailable: true,
  });
  assert.equal(configuredCred.secretStatus, 'set');
  assert.equal(configuredCred.redactedCaption, REDACTED_KEYCHAIN_CAPTION);
  assert.equal(configuredCred.envShadowWarning, null);

  const unsetCred = describeCredentialSource({
    activeSource: 'none',
    apiKey: { kind: 'keychain', configured: false },
    envShadowingKeychain: false,
    keyringAvailable: true,
  });
  assert.equal(unsetCred.secretStatus, 'not set');
  assert.equal(unsetCred.redactedCaption, 'Not set');

  const envShadowed = describeCredentialSource({
    activeSource: 'env',
    apiKey: { kind: 'keychain', configured: true },
    envShadowingKeychain: true,
    overridingEnvVar: 'GEMINI_API_KEY',
    keyringAvailable: true,
  });
  assert.equal(envShadowed.envShadowWarning, 'Overridden by env var (GEMINI_API_KEY)');

  // Empty/whitespace overridingEnvVar never produces a shadow badge.
  const emptyEnvShadow = describeCredentialSource({
    activeSource: 'keychain',
    apiKey: { kind: 'keychain', configured: true },
    envShadowingKeychain: true,
    overridingEnvVar: '   ',
    keyringAvailable: true,
  });
  assert.equal(emptyEnvShadow.envShadowWarning, null);

  // Headless Linux without keyring surfaces explicit env-only explanation.
  const headlessCred = describeCredentialSource({
    activeSource: 'none',
    apiKey: { kind: 'keychain', configured: false },
    envShadowingKeychain: false,
    keyringAvailable: false,
  });
  assert.equal(headlessCred.keyringBlockedMessage, HEADLESS_KEYRING_MESSAGE);
});

test('resolveEffectiveSetting honors env > project > global > default and ignores blank env overrides', () => {
  assert.deepEqual(resolveEffectiveSetting('global-v', 'project-v', '   ', 'default-v'), {
    effective: 'project-v',
    sourceLayer: 'project',
    overridden: true,
  });
  assert.deepEqual(resolveEffectiveSetting('global-v', 'project-v', '  ENV_VAL  ', 'default-v'), {
    effective: 'ENV_VAL',
    sourceLayer: 'env',
    overridden: true,
  });
  assert.deepEqual(resolveEffectiveSetting('global-v', undefined, '', 'default-v'), {
    effective: 'global-v',
    sourceLayer: 'global',
    overridden: false,
  });
  assert.deepEqual(resolveEffectiveSetting(undefined, undefined, null, 'default-v'), {
    effective: 'default-v',
    sourceLayer: 'default',
    overridden: false,
  });
});

test('OQ-4 consent toggle is completely absent from logic, patches, and rendered SettingsDrawer', () => {
  const rejectedCamel = sanitizeFallbackPatch({
    autoFallbackEnabled: true,
    crossVendorFallbackConsent: true,
  } as Record<string, unknown>);
  assert.equal(rejectedCamel.ok, false);

  const rejectedSnake = sanitizeFallbackPatch({
    cross_vendor_fallback_consent: true,
  } as Record<string, unknown>);
  assert.equal(rejectedSnake.ok, false);

  assert.equal(hasForbiddenConsentField({ fallback: { crossVendorFallbackConsent: true } }), true);
  assert.throws(
    () =>
      buildSettingsUpdatePatch({
        fallback: { autoFallbackEnabled: true, crossVendorFallbackConsent: true } as unknown as NonNullable<
          Parameters<typeof buildSettingsUpdatePatch>[0]['fallback']
        >,
      }),
    /forbidden_cross_vendor_fallback_consent/,
  );

  // SSR render of SettingsDrawer confirms autoFallbackEnabled ON, zero consent toggle, jev K2 fields, and XSS escaping.
  const { view, statuses, diagnostics } = sampleViewAndDiagnostics();
  const html = withReactGlobal(() =>
    renderToStaticMarkup(
      createElement(SettingsDrawer, {
        open: true,
        onClose: () => undefined,
        projectId: 'nous',
        advertisedModelsByHarness: {
          agy: [
            { id: 'claude-opus-4-6', label: 'Claude Opus 4.6 (third-party via agy)' },
            { id: 'gemini-4-neon', label: 'Gemini 4 Neon' },
          ],
        },
        initialView: view,
        initialStatuses: statuses,
        initialDiagnostics: diagnostics,
      }),
    ),
  );

  assert.doesNotMatch(html, /crossVendorFallbackConsent/i);
  assert.doesNotMatch(html, /always allow for project/i);
  assert.doesNotMatch(html, /remember.*replay/i);
  assert.match(html, /Auto-fallback \(ACP desk\)/);
  assert.match(html, /role="switch"[^>]*aria-checked="true"[^>]*id="fallback-auto-enabled"/);
  assert.match(html, new RegExp(OQ4_REPLAY_POLICY_CALLOUT.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(html, /activeSource: cli_login/);
  assert.match(html, /activeSource: keychain/);
  assert.match(html, /Overridden by env var \(GEMINI_API_KEY\)/);
  assert.match(html, /data-secret-status="set"/);
  assert.match(html, /data-secret-status="not set"/);
  assert.match(html, /data-redacted-secret="true"/);
  assert.match(html, /data-provider-card="cursor-agent"/);
  assert.match(html, /data-provider-card="agy"/);
  assert.doesNotMatch(html, /data-provider-card="(?:claude-code|grok-build|jev)"/);
  // XSS in diagnostics stderrExcerpt must be escaped, never raw <script>.
  assert.doesNotMatch(html, /<script>window\.__xss=1<\/script>/);
  assert.match(html, /&lt;script&gt;window\.__xss=1&lt;\/script&gt;/);
  // Zero <h1> inside SettingsDrawer.
  assert.doesNotMatch(html, /<h1\b/);
  // OQ-2 default in Settings: gemini-4-neon selected by default, NOT claude-opus-4-6.
  assert.match(html, /value="gemini-4-neon" selected=""/);
  assert.match(html, /Claude Opus 4\.6 — third-party via agy/);

  // Guard Jev adapter options: strictly jev, grok-build, cursor-agent — never agy.
  assert.equal(isValidK2Adapter('jev'), true);
  assert.equal(isValidK2Adapter('grok-build'), true);
  assert.equal(isValidK2Adapter('cursor-agent'), true);
  assert.equal(isValidK2Adapter('agy'), false);
  assert.equal(isValidEnvVarName('XAI_API_KEY'), true);
  assert.equal(isValidEnvVarName('bad-var'), false);
  assert.equal(validateK2Endpoint('https://api.example.com/v1').ok, true);
  assert.equal(validateK2Endpoint('ftp://bad.example.com').ok, false);
  assert.equal(validateLaunchArgsInput('--verbose').ok, true);
  assert.equal(validateLaunchArgsInput('--login').ok, false);
  assert.equal(validateLaunchArgsInput('--always-approve').ok, false);
  assert.equal(validateLaunchArgsInput('sk-1234567890abcdef').ok, false);
});

test('OQ-2 settings model safety: claude-* and third-party-via-agy badged, never default, explicit pick allowed', () => {
  const agyOptions = [
    { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6' },
    { id: 'partner-proxy-1', label: `Partner Proxy (${THIRD_PARTY_AGY_BADGE})` },
    { id: 'gemini-4-neon', label: 'Gemini 4 Neon' },
  ];

  // Unpicked or claude-* currentModel falls back to gemini-4-neon; options remain visible and badged.
  const defaultView = describeSettingsModelOptions({
    harness: 'agy',
    options: agyOptions,
    currentModel: 'claude-sonnet-4-6',
    hideThirdPartyAgyModels: false,
  });
  assert.equal(defaultView.selectedValue, 'gemini-4-neon');
  assert.equal(defaultView.selectedBadge, null);
  assert.equal(defaultView.options.length, 3);
  const claudeItem = defaultView.options.find((o) => o.id === 'claude-sonnet-4-6');
  assert.equal(claudeItem?.badge, THIRD_PARTY_AGY_BADGE);
  assert.equal(claudeItem?.canBeDefault, false);
  assert.equal(claudeItem?.canBeAutoFallback, false);
  const partnerItem = defaultView.options.find((o) => o.id === 'partner-proxy-1');
  assert.equal(partnerItem?.badge, THIRD_PARTY_AGY_BADGE);
  assert.equal(partnerItem?.canBeDefault, false);

  // Even when only claude-* options exist, default stays empty rather than auto-selecting claude-*.
  const onlyThirdParty = describeSettingsModelOptions({
    harness: 'agy',
    options: [{ id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6' }],
    currentModel: 'claude-sonnet-4-6',
    hideThirdPartyAgyModels: false,
  });
  assert.equal(onlyThirdParty.selectedValue, '');

  // Explicit pick of claude-* IS allowed and displays the OQ-2 badge.
  const explicitPick = describeSettingsModelOptions({
    harness: 'agy',
    options: agyOptions,
    currentModel: 'claude-sonnet-4-6',
    hideThirdPartyAgyModels: false,
    explicitSelection: 'claude-sonnet-4-6',
  });
  assert.equal(explicitPick.selectedValue, 'claude-sonnet-4-6');
  assert.equal(explicitPick.selectedBadge, THIRD_PARTY_AGY_BADGE);

  // Explicit hideThirdPartyAgyModels=true filters out claude-* and third-party-via-agy choices.
  const hiddenView = describeSettingsModelOptions({
    harness: 'agy',
    options: agyOptions,
    currentModel: 'claude-sonnet-4-6',
    hideThirdPartyAgyModels: true,
    explicitSelection: 'claude-sonnet-4-6',
  });
  assert.equal(hiddenView.hasThirdPartyHidden, true);
  assert.deepEqual(
    hiddenView.options.map((o) => o.id),
    ['gemini-4-neon'],
  );
  assert.equal(hiddenView.selectedValue, 'gemini-4-neon');
});

test('OQ-4 per-replay confirmation required every time with zero auto-confirm and zero remember option', async () => {
  const firstPayload = {
    executionId: 'desktop.exec.fb1',
    kind: 'fallback_replay_pending' as const,
    requestId: 'req-replay-1',
    fromHarness: 'cursor-agent' as const,
    toHarness: 'agy' as const,
    reasonCode: 'rate_limit',
    promptBytes: 128,
    contextScope: {
      includesPrompt: true as const,
      includesK5StartContext: true,
      includesRehydratedSummary: true,
    },
    expiresInMs: 60_000,
  };

  const model = describeFallbackReplayPrompt(firstPayload);
  assert.equal(model.allowRemember, false);
  assert.equal(model.autoConfirm, false);
  assert.equal(model.fromLabel, 'Cursor');
  assert.equal(model.toLabel, 'Agy');
  assert.equal(model.expiresSeconds, 60);
  assert.ok(model.scopeItems.some((s) => s.includes('128 bytes')));
  assert.ok(model.scopeItems.some((s) => /K5 task start-context/i.test(s)));
  assert.ok(model.scopeItems.some((s) => /continuity handoff/i.test(s)));

  const calls: Array<{ command: string; args: unknown }> = [];
  const confirmed = await respondFallbackReplayViaHost({
    requestId: 'req-replay-1',
    confirmed: true,
    invokeFn: async (command, args) => {
      calls.push({ command, args });
      return { ok: true, reason: null, status: 'confirmed' };
    },
  });
  assert.equal(confirmed.ok, true);
  assert.deepEqual(calls, [
    { command: 'acp_respond_fallback_replay', args: { requestId: 'req-replay-1', confirmed: true } },
  ]);

  // After a first confirmed fallback, a second fallback_replay_pending STILL requires fresh confirmation.
  let threads = applyAcpUpdate([], firstPayload);
  assert.equal(threads[0]?.pendingFallbackReplay?.requestId, 'req-replay-1');
  threads = applyAcpUpdate(threads, {
    executionId: 'desktop.exec.fb1',
    kind: 'provider_fallback',
    fromHarness: 'cursor-agent',
    toHarness: 'agy',
    reasonCode: 'rate_limit',
    activeSource: 'cli_login',
  });
  assert.equal(threads[0]?.pendingFallbackReplay, null);
  assert.equal(threads[0]?.fallbackNotice?.kind, 'confirmed');

  threads = applyAcpUpdate(threads, {
    ...firstPayload,
    requestId: 'req-replay-2',
    fromHarness: 'agy',
    toHarness: 'cursor-agent',
  });
  assert.equal(threads[0]?.pendingFallbackReplay?.requestId, 'req-replay-2');

  const declineCalls: Array<{ command: string; args: unknown }> = [];
  const declined = await respondFallbackReplayViaHost({
    requestId: 'req-replay-2',
    confirmed: false,
    invokeFn: async (command, args) => {
      declineCalls.push({ command, args });
      return { ok: true, reason: null, status: 'cancelled' };
    },
  });
  assert.equal(declined.ok, true);
  assert.equal(declined.status, 'cancelled');
  assert.deepEqual(declineCalls, [
    { command: 'acp_respond_fallback_replay', args: { requestId: 'req-replay-2', confirmed: false } },
  ]);

  // Transport error surfaces visible errorMessage (never swallowed).
  const failed = await respondFallbackReplayViaHost({
    requestId: 'req-replay-3',
    confirmed: true,
    invokeFn: async () => {
      throw new Error('bridge offline');
    },
  });
  assert.equal(failed.ok, false);
  assert.match(failed.errorMessage ?? '', /cannot reach the desktop host/i);
});

test('H9 resumable thread parsing, Continue targets, Resume / Continue IPC mapping, and visible errors', async () => {
  const validDigest = 'a'.repeat(64);
  const validHead = 'b'.repeat(40);
  const parsed = parseResumableThreads([
    {
      executionId: 'desktop.exec.old1',
      harness: 'cursor-agent',
      acpSessionId: 'sess-1',
      cwdDigest: validDigest,
      title: 'Cursor session',
      status: 'waiting',
      baseSha: '1'.repeat(40),
      headSha: validHead,
      activeSource: 'cli_login',
      updatedAt: '2026-12-07T10:00:00.000Z',
    },
    // Malformed rows are filtered cleanly.
    {
      executionId: 'desktop.exec.bad',
      harness: 'unknown-harness',
      acpSessionId: 'sess-bad',
      cwdDigest: validDigest,
      title: 'Bad',
      status: 'waiting',
      activeSource: 'none',
      updatedAt: '2026-12-07T10:00:00.000Z',
    },
    {
      executionId: 'desktop.exec.bad-digest',
      harness: 'agy',
      acpSessionId: 'sess-bad2',
      cwdDigest: 'not-a-sha256',
      title: 'Bad digest',
      status: 'waiting',
      activeSource: 'none',
      updatedAt: '2026-12-07T10:00:00.000Z',
    },
  ]);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0]?.executionId, 'desktop.exec.old1');
  assert.equal(parsed[0]?.headSha, validHead);

  // Continue targets offer alternate harnesses (Grok only when installed).
  const targetsWithoutGrok = listContinueTargets('cursor-agent', [
    { kind: 'cursor-agent', label: 'Cursor', installed: true },
    { kind: 'agy', label: 'Agy', installed: true },
    { kind: 'grok-build', label: 'Grok Build', installed: false },
  ]);
  assert.deepEqual(
    targetsWithoutGrok.map((t) => ({ harness: t.harness, buttonLabel: t.buttonLabel })),
    [{ harness: 'agy', buttonLabel: 'Continue in Agy' }],
  );

  const targetsWithGrok = listContinueTargets('agy', [
    { kind: 'cursor-agent', label: 'Cursor', installed: true },
    { kind: 'agy', label: 'Agy', installed: true },
    { kind: 'grok-build', label: 'Grok Build', installed: true },
  ]);
  assert.deepEqual(
    targetsWithGrok.map((t) => t.buttonLabel),
    ['Continue in Cursor', 'Continue in Grok Build'],
  );

  // Resume success and refusal/error visibility.
  const resumeCalls: Array<{ command: string; args: unknown }> = [];
  const resumedOk = await resumeThreadViaHost({
    executionId: 'desktop.exec.old1',
    harness: 'cursor-agent',
    session: 'sess-tok-1',
    invokeFn: async (command, args) => {
      resumeCalls.push({ command, args });
      return { ok: true, reason: null, executionId: 'desktop.exec.old1', harness: 'cursor-agent', status: 'waiting' };
    },
  });
  assert.equal(resumedOk.ok, true);
  assert.equal(resumedOk.errorMessage, null);
  assert.deepEqual(resumeCalls, [
    { command: 'acp_resume', args: { executionId: 'desktop.exec.old1', session: 'sess-tok-1' } },
  ]);

  const resumedRefused = await resumeThreadViaHost({
    executionId: 'desktop.exec.old1',
    harness: 'cursor-agent',
    invokeFn: async () => ({ ok: false, reason: 'resume_unavailable', executionId: null, harness: 'cursor-agent', status: null }),
  });
  assert.equal(resumedRefused.ok, false);
  assert.equal(resumedRefused.reason, 'resume_unavailable');
  assert.match(resumedRefused.errorMessage ?? '', /did not resume/i);

  const resumedThrow = await resumeThreadViaHost({
    executionId: 'desktop.exec.old1',
    harness: 'cursor-agent',
    invokeFn: async () => {
      throw new Error('ipc down');
    },
  });
  assert.equal(resumedThrow.ok, false);
  assert.match(resumedThrow.errorMessage ?? '', /cannot reach the desktop host/i);

  // Continue in <harness> success and refusal/error visibility.
  const contCalls: Array<{ command: string; args: unknown }> = [];
  const continuedOk = await continueThreadViaHost({
    priorExecutionId: 'desktop.exec.old1',
    targetHarness: 'agy',
    session: 'sess-tok-1',
    invokeFn: async (command, args) => {
      contCalls.push({ command, args });
      return {
        ok: true,
        reason: null,
        executionId: 'desktop.exec.new2',
        priorExecutionId: 'desktop.exec.old1',
        harness: 'agy',
        status: 'waiting',
      };
    },
  });
  assert.equal(continuedOk.ok, true);
  assert.equal(continuedOk.executionId, 'desktop.exec.new2');
  assert.equal(continuedOk.priorExecutionId, 'desktop.exec.old1');
  assert.deepEqual(contCalls, [
    {
      command: 'acp_continue_thread',
      args: { priorExecutionId: 'desktop.exec.old1', targetHarness: 'agy', session: 'sess-tok-1' },
    },
  ]);

  const continuedRefused = await continueThreadViaHost({
    priorExecutionId: 'desktop.exec.old1',
    targetHarness: 'agy',
    invokeFn: async () => ({ ok: false, reason: 'no_default_model', executionId: null, harness: 'agy', status: null }),
  });
  assert.equal(continuedRefused.ok, false);
  assert.match(continuedRefused.errorMessage ?? '', /non-third-party default model/i);

  const continuedThrow = await continueThreadViaHost({
    priorExecutionId: 'desktop.exec.old1',
    targetHarness: 'agy',
    invokeFn: async () => {
      throw new Error('host unreachable');
    },
  });
  assert.equal(continuedThrow.ok, false);
  assert.match(continuedThrow.errorMessage ?? '', /Continue in Agy|continue in Agy/i);
});

test('AgentRecordedPanel renders K5 badge, activeSource only when present, links, and escapes XSS payloads', () => {
  const threadWithK5: AgentThread = {
    executionId: 'desktop.exec.rec1',
    priorExecutionId: 'desktop.exec.prior99',
    title: 'Fix settings',
    status: 'waiting',
    harness: 'cursor-agent',
    messages: [],
    tools: [],
    plan: [],
    files: [],
    permissions: [],
    step: '',
    baseSha: '1111111111111111111111111111111111111111',
    headSha: '2222222222222222222222222222222222222222',
    activeSource: 'keychain',
    k5Attached: true,
    k5CapsuleId: 'cap-abcdef1234567890',
    recordedFacts: [
      {
        id: 'tool:t1',
        label: 'Edit <img src=x onerror=alert(1)>',
        category: 'write',
        status: 'completed',
        path: 'src/lib/settings-logic.ts',
        headSha: '2222222222222222222222222222222222222222',
        digest: 'c'.repeat(64),
      },
    ],
  };

  const html = withReactGlobal(() =>
    renderToStaticMarkup(
      createElement(AgentRecordedPanel, {
        thread: threadWithK5,
        evidence: [
          {
            id: 'ev-1',
            label: 'Session started <script>alert(1)</script>',
            status: 'completed',
            outcome: 'ok',
            time: '2026-12-07T12:00:00Z',
            executionId: 'desktop.exec.rec1',
          },
        ],
      }),
    ),
  );

  assert.match(html, /Task context attached/);
  assert.match(html, /title="Task context capsule: cap-abcdef1234567890"/);
  assert.doesNotMatch(html, /K5 Task Capsule Active/);
  assert.doesNotMatch(html, /V1 Identity Only/);
  assert.match(html, /data-recorded-active-source="keychain"/);
  assert.match(html, /OS Keychain/);
  assert.match(html, /1111111→2222222/);
  assert.match(html, /data-continued-from="desktop\.exec\.prior99"/);
  assert.match(html, /Continue from prior session/);
  assert.match(html, new RegExp(TWO_CHANNEL_EXPLAINER.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/&/g, '&amp;')));
  assert.doesNotMatch(html, /href="\/(?:evidence|checks)"/);
  assert.match(html, /sha256:cccccccccc/);
  assert.doesNotMatch(html, /<img src=x/);
  assert.doesNotMatch(html, /<script>alert/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);

  // Continued thread with host-emitted handoffContext renders plain summary and keeps capsule id in tooltip.
  const continuedHtml = withReactGlobal(() =>
    renderToStaticMarkup(
      createElement(AgentRecordedPanel, {
        thread: {
          ...threadWithK5,
          harness: 'agy',
          handoffContext: {
            fromHarness: 'cursor-agent',
            includesTask: true,
            turnCount: 3,
            activeDecisionCount: 2,
            supersededDecisionCount: 0,
            includesOpenItems: false,
            touchedPathCount: 0,
          },
        },
        evidence: [],
      }),
    ),
  );
  assert.match(continuedHtml, /Context carried from Cursor \(task, 3 turns, 2 decisions\)/);
  assert.match(continuedHtml, /title="Context carried from Cursor · Capsule: cap-abcdef1234567890"/);
  assert.match(continuedHtml, /data-k5-status="carried"/);
  assert.match(continuedHtml, /Continue from Cursor/);

  // Stale/superseded decisions, open items, and files are reflected honestly in the chip wording.
  const richChip = describeContextCapsuleChip({
    k5Attached: true,
    k5CapsuleId: 'cap-rich-999',
    handoffContext: {
      fromHarness: 'cursor-agent',
      includesTask: true,
      turnCount: 1,
      activeDecisionCount: 1,
      supersededDecisionCount: 1,
      includesOpenItems: true,
      touchedPathCount: 2,
    },
  });
  assert.equal(
    richChip.label,
    'Context carried from Cursor (task, 1 turn, 1 decision, 1 stale, open items, 2 files)',
  );
  assert.equal(richChip.title, 'Context carried from Cursor · Capsule: cap-rich-999');
  assert.equal(richChip.carried, true);

  // Cold continuation with empty handoff sections honestly reports no prior turns carried.
  const coldNoK5 = describeContextCapsuleChip({
    k5Attached: false,
    k5CapsuleId: null,
    handoffContext: {
      fromHarness: 'cursor-agent',
      includesTask: false,
      turnCount: 0,
      activeDecisionCount: 0,
      supersededDecisionCount: 0,
      includesOpenItems: false,
      touchedPathCount: 0,
    },
  });
  assert.equal(coldNoK5.label, 'No prior context carried');
  assert.equal(coldNoK5.carried, false);

  // Thread without activeSource or K5 renders plain "No prior context carried" and NEVER fabricates activeSource.
  const bareThread: AgentThread = {
    executionId: 'desktop.exec.bare',
    title: 'Bare history',
    status: 'history',
    harness: '',
    messages: [],
    tools: [],
    plan: [],
    files: [],
    permissions: [],
    step: '',
    historical: true,
  };
  const bareHtml = withReactGlobal(() =>
    renderToStaticMarkup(createElement(AgentRecordedPanel, { thread: bareThread, evidence: [] })),
  );
  assert.match(bareHtml, /No prior context carried/);
  assert.doesNotMatch(bareHtml, /V1 Identity Only/);
  assert.doesNotMatch(bareHtml, /data-recorded-active-source/);
  assert.doesNotMatch(bareHtml, /data-recorded-sha/);
});

test('XSS and consent-toggle source guards hold across all US-08 UI components', () => {
  const root = process.cwd();
  const files = [
    'src/components/settings/SettingsDrawer.tsx',
    'src/components/settings/ProviderSettingsSection.tsx',
    'src/components/settings/PolicyAndDiagnosticsSection.tsx',
    'src/components/workspace/AgentRecordedPanel.tsx',
    'src/components/workspace/AgentDesk.tsx',
    'src/components/workspace/AgentDeskHeader.tsx',
    'src/components/workspace/AgentThreadToolbar.tsx',
    'src/components/workspace/AgentFallbackReplayBar.tsx',
    'src/components/workspace/AgentPromptComposer.tsx',
    'src/components/workspace/AgentConfigOptionsPicker.tsx',
    'src/components/workspace/AgentThreadSidebar.tsx',
    'src/components/workspace/AgentTimeline.tsx',
    'src/components/workspace/AgentMarkdown.tsx',
    'src/components/workspace/WorkspaceFolderChip.tsx',
    'src/integrations/antigravity/AgySettingsFields.tsx',
    'src/integrations/claude/ClaudeLoginNotice.tsx',
    'src/integrations/claude/ClaudeSettingsFields.tsx',
  ];
  for (const rel of files) {
    const src = readFileSync(join(root, rel), 'utf8');
    assert.equal(/dangerouslySetInnerHTML/.test(src), false, `${rel} must never use dangerouslySetInnerHTML`);
    assert.equal(/crossVendorFallbackConsent/.test(src), false, `${rel} must never reference crossVendorFallbackConsent`);
  }
});

test('US-23 I-2: acp_resume and acp_continue_thread surface harness_error errorMessage', async () => {
  const resumed = await resumeThreadViaHost({
    executionId: 'desktop.exec.r1',
    harness: 'agy',
    invokeFn: async () => ({
      ok: false,
      reason: 'harness_error',
      harness: 'agy',
      errorCode: -32603,
      errorMessage: 'Internal error: invalid MCP config',
    }),
  });
  assert.equal(resumed.ok, false);
  assert.equal(resumed.reason, 'harness_error');
  assert.equal(resumed.errorMessage, 'Agy: Internal error: invalid MCP config');

  const continued = await continueThreadViaHost({
    priorExecutionId: 'desktop.exec.p1',
    targetHarness: 'agy',
    invokeFn: async () => ({
      ok: false,
      reason: 'harness_error',
      harness: 'agy',
      errorCode: -32602,
      errorMessage: 'Invalid params: workspace config broken',
    }),
  });
  assert.equal(continued.ok, false);
  assert.equal(continued.reason, 'harness_error');
  assert.equal(continued.errorMessage, 'Agy: Invalid params: workspace config broken');
});
