// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

/**
 * Full Dark & Light browser acceptance matrix for the ACP Agent Desk,
 * SettingsDrawer, OQ-4 per-replay confirmation, H9 post-restart Resume &
 * "Continue in <harness>", OQ-2 picker safety, and AgentRecordedPanel.
 *
 * Launches the real Vite production bundle in `dist/` via
 * `resolveBrowserExecutable()` (`/usr/bin/google-chrome` on this host) with
 * mocked Tauri IPC (`window.__TAURI_INTERNALS__`). Missing browser or missing /
 * stale `dist/` fails closed with 0 skips.
 */

import assert from 'node:assert/strict';
import { createServer, type Server, type ServerResponse } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import test, { after, before, describe } from 'node:test';
import { chromium, type Browser } from 'playwright-core';
import { resolveBrowserExecutable } from './browser-executable';
import {
  collectBuildInputs,
  describeBuildFreshness,
  hashSources,
  isContainedPath,
} from './build-freshness';

const root = process.cwd();
const dist = join(root, 'dist');
const STAMP = join(dist, '.source-stamp');
const THEMES = ['dark', 'light'] as const;

function currentSourceHash(): string {
  const inputs = [
    ...collectBuildInputs(root, join(root, 'src')),
    ...['index.html', 'vite.config.ts', 'postcss.config.js']
      .filter((file) => existsSync(join(root, file))),
  ];
  return hashSources(inputs.map((path) => ({
    path,
    content: readFileSync(join(root, path), 'utf8'),
  })));
}

const BUILD_PRESENT = existsSync(join(dist, 'index.html'));
const SOURCE_HASH = currentSourceHash();
const freshness = describeBuildFreshness({
  buildPresent: BUILD_PRESENT,
  stampHash: existsSync(STAMP) ? readFileSync(STAMP, 'utf8').trim() : null,
  sourceHash: SOURCE_HASH,
});

function requireFreshBuild(): void {
  if (!BUILD_PRESENT || freshness.state === 'absent') {
    assert.fail('no production build in dist/ — run `npm run build` first');
  }
  if (freshness.state !== 'fresh') {
    assert.fail(
      `dist/ is ${freshness.state}: ${freshness.reason}. `
      + 'Run `npm run build` and re-run.',
    );
  }
}

const MIME: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
};

interface TestServer {
  server: Server;
  origin: string;
  shutdown: () => Promise<void>;
}

function serveDist(): Promise<TestServer> {
  const inFlight = new Set<Promise<void>>();
  const held = new Set<ServerResponse>();
  let acceptingWork = true;

  const server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;
    if (!acceptingWork) {
      res.writeHead(503).end();
      return;
    }

    if (path.startsWith('/api/')) {
      if (path.startsWith('/api/events')) {
        res.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
        });
        res.write(': connected\n\n');
        held.add(res);
        res.on('close', () => held.delete(res));
        return;
      }
      const parsedUrl = new URL(req.url ?? '/', 'http://localhost');
      const body = path === '/api/project'
        ? { activeProject: 'nous', known: [{ slug: 'nous', label: 'nous' }] }
        : path === '/api/session'
          ? { projectSlug: 'nous', sessionToken: 'browser-desk-session' }
          : path === '/api/browse-dirs'
            ? (() => {
                const sub = parsedUrl.searchParams.get('path') || '';
                if (sub === 'nous-live') {
                  return { current: 'nous-live', parent: '.', entries: ['us19r', 'us20'] };
                }
                return { current: '.', parent: null, entries: ['nous-live', 'other-repo'] };
              })()
            : path === '/api/lifecycle/recent-work'
            ? {
                state: 'ready',
                projectSlug: 'nous',
                projectId: 'nous-nous',
                entries: [
                  {
                    id: 'rec-live-1',
                    label: 'Session started <img src=x onerror=window.__xssTriggered=1>',
                    status: 'completed',
                    outcome: 'ok',
                    time: '2026-12-07T12:00:00.000Z',
                    executionId: 'desktop.exec.live1',
                  },
                ],
                count: 1,
              }
            : {};
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
      return;
    }

    const candidate = join(dist, path);
    const file = isContainedPath(dist, candidate) && path !== '/' && existsSync(candidate)
      ? candidate
      : join(dist, 'index.html');

    const pending = readFile(file)
      .then((bytes) => {
        res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
        res.end(bytes);
      })
      .catch(() => {
        if (!res.headersSent) res.writeHead(404);
        res.end();
      })
      .finally(() => {
        inFlight.delete(pending);
      });
    inFlight.add(pending);
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      resolve({
        server,
        origin: `http://127.0.0.1:${port}`,
        shutdown: async () => {
          while (inFlight.size > 0) await Promise.all([...inFlight]);
          acceptingWork = false;
          for (const response of held) response.destroy();
          held.clear();
          await new Promise<void>((done) => server.close(() => done()));
        },
      });
    });
  });
}

/**
 * Plain-JS init script injected into the browser page before boot.
 * Kept as a raw string so `tsx`/esbuild never injects Node-side `__name(...)`
 * helpers into the serialized browser function.
 */
const MOCK_TAURI_INIT_SCRIPT = String.raw`
(() => {
  window.isTauri = true;
  window.__xssTriggered = 0;

  const calls = [];
  window.__tauriCalls = calls;

  let nextCbId = 100;
  let nextEventId = 1;
  const listeners = new Map();

  const cfg = window.__acpTestConfig || {};
  const copiedTexts = [];
  window.__copiedTexts = copiedTexts;
  if (cfg.mockClipboard) {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text) => {
          copiedTexts.push(text);
        },
      },
    });
  }

  let activeHarness = cfg.initialHarness || 'cursor-agent';
  let workspaceCwd = cfg.initialWorkspaceCwd || '/workspace/nous-live/us19r';
  let workspaceCwdSource = cfg.initialWorkspaceCwdSource || 'settings';
  let hideThirdPartyAgyModels = false;
  let autoFallbackEnabled = true;
  let cursorConfigured = false;
  let jevConfigured = false;
  let jevAdapter = 'jev';
  let jevEndpoint = 'https://jev.local/v1';
  let jevModel = 'grok-3-mini';
  let agySelectedModel = '';
  let pendingPermissions = [];
  let pendingPromptResolver = null;
  let pendingInterruptResolver = null;
  let nextOpenIndex = 1;

  window.__resolvePrompt = (reply) => {
    const fn = pendingPromptResolver;
    pendingPromptResolver = null;
    if (fn) fn(reply);
  };
  window.__resolveInterrupt = (reply) => {
    const fn = pendingInterruptResolver;
    pendingInterruptResolver = null;
    if (fn) fn(reply);
  };

  const defaultLiveThreads = [
    {
      executionId: 'desktop.exec.live1',
      title: 'Inspect adapter <img src=x onerror=window.__xssTriggered=1>',
      status: 'waiting',
      harness: 'cursor-agent',
      messages: [
        { role: 'user', text: 'Inspect adapter and prepare settings.' },
        { role: 'thought', text: 'Checking settings store and wire payloads.' },
        { role: 'agent', text: 'Ready to review changes.' },
      ],
      tools: [
        {
          id: 'r-1',
          name: 'read',
          category: 'read',
          title: 'Read settings-types.ts',
          status: 'completed',
          target: 'src/lib/settings-types.ts',
          diff: '',
          sha: '',
        },
        {
          id: 'r-2',
          name: 'read',
          category: 'read',
          title: 'Read acp-desk.ts',
          status: 'completed',
          target: 'src/lib/acp-desk.ts',
          diff: '',
          sha: '',
        },
        {
          id: 'e-1',
          name: 'edit',
          category: 'write',
          title: 'Edit AgentDesk.tsx',
          status: 'completed',
          target: 'src/components/workspace/AgentDesk.tsx',
          diff: '--- a/src/components/workspace/AgentDesk.tsx\n+++ b/src/components/workspace/AgentDesk.tsx\n@@ -1,1 +1,2 @@\n-old\n+new',
          sha: '2222222222222222222222222222222222222222',
        },
      ],
      plan: [
        { title: 'Wire SettingsDrawer', status: 'completed' },
        { title: 'Verify OQ-4 replay confirmation', status: 'in_progress' },
      ],
      files: [{ path: 'src/components/workspace/AgentDesk.tsx', status: 'completed' }],
      openedFiles: [
        { path: 'src/lib/settings-types.ts', status: 'opened' },
        { path: 'src/lib/acp-desk.ts', status: 'opened' },
      ],
      editedFiles: [{ path: 'src/components/workspace/AgentDesk.tsx', status: 'completed' }],
      usage: '80000/200000',
      baseSha: '1111111111111111111111111111111111111111',
      headSha: '2222222222222222222222222222222222222222',
      thinkingActive: false,
      thinkingMs: 1400,
      configOptions: [
        {
          id: 'model',
          label: 'Model',
          category: 'model',
          type: 'select',
          currentValue: 'auto',
          options: [
            { id: 'auto', label: 'Auto' },
            { id: 'gpt-5', label: 'GPT-5' },
          ],
        },
      ],
    },
  ];
  const liveThreads = cfg.emptyInitialState
    ? []
    : Array.isArray(cfg.liveThreadsOverride)
      ? cfg.liveThreadsOverride
      : defaultLiveThreads;

  const defaultResumableRows = [
    {
      executionId: 'desktop.exec.live1',
      harness: 'cursor-agent',
      acpSessionId: 'sess-live-1',
      cwdDigest: 'a'.repeat(64),
      title: 'Cursor session',
      status: 'waiting',
      baseSha: '1111111111111111111111111111111111111111',
      headSha: '2222222222222222222222222222222222222222',
      activeSource: 'cli_login',
      updatedAt: '2026-12-07T12:00:00.000Z',
    },
    {
      executionId: 'desktop.exec.resumable1',
      harness: 'cursor-agent',
      acpSessionId: 'sess-restart-1',
      cwdDigest: 'a'.repeat(64),
      title: 'Post-restart Cursor task',
      status: 'waiting',
      baseSha: '3333333333333333333333333333333333333333',
      headSha: '4444444444444444444444444444444444444444',
      activeSource: 'cli_login',
      updatedAt: '2026-12-07T11:30:00.000Z',
    },
    {
      executionId: 'desktop.exec.resumable2',
      harness: 'agy',
      acpSessionId: 'sess-restart-2',
      cwdDigest: 'a'.repeat(64),
      title: 'Post-restart Agy task',
      status: 'waiting',
      baseSha: '5555555555555555555555555555555555555555',
      headSha: '6666666666666666666666666666666666666666',
      activeSource: 'keychain',
      updatedAt: '2026-12-07T11:00:00.000Z',
    },
  ];
  const resumableRows = cfg.emptyInitialState ? [] : defaultResumableRows;

  function buildSettingsView() {
    const providers = {
      'cursor-agent': {
        enabled: true,
        binaryPath: '',
        launchArgs: [],
        authMode: 'cli_login',
        apiKey: { kind: 'keychain', configured: cursorConfigured },
      },
      agy: {
        enabled: true,
        binaryPath: '',
        launchArgs: [],
        authMode: 'cli_login',
        apiKey: { kind: 'keychain', configured: true },
        selectedModel: agySelectedModel,
      },
      'grok-build': {
        enabled: true,
        binaryPath: '',
        launchArgs: [],
        authMode: 'cli_login',
        apiKey: { kind: 'keychain', configured: false },
      },
      jev: {
        enabled: true,
        binaryPath: '',
        launchArgs: [],
        authMode: 'api_key',
        apiKey: { kind: 'keychain', configured: jevConfigured },
        adapter: jevAdapter,
        endpoint: jevEndpoint,
        selectedModel: jevModel,
      },
    };
    const permissions = {
      workspaceAutoAllow: true,
      askPathlessCommands: true,
      askAllWrites: false,
      sensitiveFilePolicy: 'ask',
      sensitiveFileTimeoutSeconds: 60,
    };
    const fallback = {
      autoFallbackEnabled,
      fallbackOrder: ['cursor-agent', 'agy'],
      cooldownSeconds: 300,
      maxHops: 1,
      crossHarnessReplayConfirmation: 'always_confirm',
    };
    const ownerSkippedDefaults = {
      useOsKeychain: 'default, owner skipped',
      authMode: 'default, owner skipped',
    };
    return {
      global: {
        schemaVersion: 1,
        useOsKeychain: true,
        hideThirdPartyAgyModels,
        providers,
        permissions,
        fallback,
        ownerSkippedDefaults,
      },
      projectId: 'nous',
      projectOverride: null,
      effective: {
        useOsKeychain: true,
        hideThirdPartyAgyModels,
        providers,
        permissions,
        fallback,
        effectiveFallbackOrder: ['cursor-agent', 'agy'],
        provenance: {
          'fallback.autoFallbackEnabled': 'default',
          hideThirdPartyAgyModels: 'default',
        },
        envOverrides: {},
        ownerSkippedDefaults,
      },
    };
  }

  function buildProviderStatuses() {
    return [
      {
        provider: 'cursor-agent',
        label: 'Cursor',
        enabled: true,
        installed: true,
        signedIn: true,
        authMode: 'cli_login',
        authModeDecisionStatus: 'default, owner skipped',
        apiKey: { kind: 'keychain', configured: cursorConfigured },
        activeSource: cursorConfigured ? 'keychain' : 'cli_login',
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
        authModeDecisionStatus: 'default, owner skipped',
        apiKey: { kind: 'keychain', configured: true },
        activeSource: 'env',
        envShadowingKeychain: true,
        overridingEnvVar: 'GEMINI_API_KEY',
        keyringAvailable: true,
        fallbackEligible: true,
        acceptanceHeld: false,
        selectedModel: agySelectedModel,
      },
      {
        provider: 'grok-build',
        label: 'Grok Build',
        enabled: true,
        installed: false,
        signedIn: null,
        authMode: 'cli_login',
        authModeDecisionStatus: 'default, owner skipped',
        apiKey: { kind: 'keychain', configured: false },
        activeSource: 'none',
        envShadowingKeychain: false,
        keyringAvailable: true,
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
        authModeDecisionStatus: 'default, owner skipped',
        apiKey: { kind: 'keychain', configured: jevConfigured },
        activeSource: jevConfigured ? 'keychain' : 'none',
        envShadowingKeychain: false,
        keyringAvailable: true,
        fallbackEligible: false,
        acceptanceHeld: false,
        adapter: jevAdapter,
        endpoint: jevEndpoint,
        selectedModel: jevModel,
      },
    ];
  }

  function buildDiagnostics() {
    return {
      keyringAvailable: true,
      keyringBackend: 'linux-secret-service',
      useOsKeychain: true,
      useOsKeychainDecisionStatus: 'default, owner skipped',
      platformVerification: {
        linuxSecretService: 'available',
        macosKeychain: 'UNPROVEN',
        windowsCredentialManager: 'UNPROVEN',
      },
      providers: buildProviderStatuses().map((p) => ({
        provider: p.provider,
        label: p.label,
        activeSource: p.activeSource,
        configured: p.apiKey.configured,
        envShadowingKeychain: p.envShadowingKeychain,
        overridingEnvVar: p.overridingEnvVar,
        installed: p.installed,
        signedIn: p.signedIn,
        acceptanceHeld: p.acceptanceHeld,
      })),
      activeHarness,
      childRunning: false,
      effectiveFallbackOrder: ['cursor-agent', 'agy'],
      stderrExcerpt: 'sanitized log <script>window.__xssTriggered=1</script>',
    };
  }

  window.__emitNousAcp = (payload) => {
    if (payload && typeof payload === 'object' && payload.kind === 'permission_pending' && payload.requestId) {
      pendingPermissions = pendingPermissions.filter((p) => p.requestId !== payload.requestId);
      pendingPermissions.push(payload);
    }
    for (const [id, entry] of listeners.entries()) {
      if (entry.event !== 'nous://acp') continue;
      const fn = window['_' + entry.handlerId];
      if (typeof fn === 'function') {
        fn({ event: 'nous://acp', id, payload });
      }
    }
  };

  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener: (_event, eventId) => {
      listeners.delete(eventId);
    },
  };

  window.__TAURI_INTERNALS__ = {
    transformCallback: (callback, once) => {
      const id = nextCbId++;
      window['_' + id] = (payload) => {
        if (once) delete window['_' + id];
        callback(payload);
      };
      return id;
    },
    unregisterCallback: (id) => {
      delete window['_' + id];
    },
    invoke: async (command, args) => {
      calls.push({ command, args });
      if (command === 'plugin:event|listen') {
        const eventId = nextEventId++;
        const event = args && typeof args.event === 'string' ? args.event : '';
        const handlerId = args && typeof args.handler === 'number' ? args.handler : 0;
        listeners.set(eventId, { event, handlerId });
        return eventId;
      }
      if (command === 'plugin:event|unlisten') {
        const eventId = args && typeof args.eventId === 'number' ? args.eventId : -1;
        listeners.delete(eventId);
        return null;
      }
      if (command === 'host_session_bootstrap') {
        return {
          status: 200,
          body: JSON.stringify({ projectSlug: 'nous', sessionToken: 'browser-desk-session' }),
        };
      }
      if (command === 'host_api_read') {
        const p = args && typeof args.path === 'string' ? args.path : '';
        if (p.startsWith('/api/project')) {
          return {
            status: 200,
            body: JSON.stringify({ activeProject: 'nous', known: [{ slug: 'nous', label: 'nous' }] }),
          };
        }
        if (p.startsWith('/api/session')) {
          return {
            status: 200,
            body: JSON.stringify({ projectSlug: 'nous', sessionToken: 'browser-desk-session' }),
          };
        }
        if (p.startsWith('/api/lifecycle/recent-work')) {
          const entries = cfg.emptyInitialState
            ? []
            : [
                {
                  id: 'rec-live-1',
                  label: 'Session started <img src=x onerror=window.__xssTriggered=1>',
                  status: 'completed',
                  outcome: 'ok',
                  time: '2026-12-07T12:00:00.000Z',
                  executionId: 'desktop.exec.live1',
                },
              ];
          return {
            status: 200,
            body: JSON.stringify({
              state: 'ready',
              projectSlug: 'nous',
              projectId: 'nous-nous',
              entries,
              count: entries.length,
            }),
          };
        }
        return { status: 200, body: '{}' };
      }
      if (command === 'acp_status') {
        return { ok: true, reason: null, executionId: null, harness: activeHarness, status: 'ready' };
      }
      if (command === 'acp_catalog') {
        if (Array.isArray(cfg.catalogOverride)) {
          return cfg.catalogOverride;
        }
        return [
          { kind: 'cursor-agent', label: 'Cursor', installed: true, version: '1.2', signedIn: true, authHint: '' },
          { kind: 'agy', label: 'Agy', installed: true, version: '2.0', signedIn: true, authHint: '' },
          { kind: 'grok-build', label: 'Grok Build', installed: false, version: '', signedIn: null, authHint: '' },
        ];
      }
      if (command === 'acp_models') {
        if (activeHarness === 'agy') {
          return {
            current: 'claude-opus-4-6',
            options: [
              { id: 'claude-opus-4-6', label: 'Claude Opus 4.6 (third-party via agy)' },
              { id: 'gemini-4-neon', label: 'Gemini 4 Neon' },
            ],
          };
        }
        return {
          current: 'auto',
          options: [
            { id: 'auto', label: 'Auto' },
            { id: 'gpt-5', label: 'GPT-5' },
          ],
        };
      }
      if (command === 'acp_threads') {
        return liveThreads;
      }
      if (command === 'acp_list_resumable') {
        return resumableRows;
      }
      if (command === 'acp_pending_permissions') {
        const execId = args && typeof args.executionId === 'string' ? args.executionId : null;
        return execId ? pendingPermissions.filter((p) => p.executionId === execId) : pendingPermissions;
      }
      if (command === 'acp_context_status') {
        const execId = args && typeof args.executionId === 'string' ? args.executionId : '';
        if (execId === 'desktop.exec.live1') {
          return { executionId: execId, k5Attached: true, capsuleId: 'cap-us08-abcdef1234' };
        }
        return { executionId: execId, k5Attached: false };
      }
      if (command === 'acp_git_snapshot') {
        if (cfg.gitSnapshotOverride) {
          return cfg.gitSnapshotOverride;
        }
        return {
          branch: 'gemini/us-08-settings-resume',
          baseSha: '1111111111111111111111111111111111111111',
          headSha: '2222222222222222222222222222222222222222',
          aheadCommits: [
            { sha: '2222222222222222222222222222222222222222', shortSha: '2222222', subject: 'US-08 settings & resume' },
          ],
          changedFiles: [
            { path: 'src/components/workspace/AgentDesk.tsx', status: 'modified', additions: 42, deletions: 4 },
          ],
          sensitiveChangedFiles: [],
        };
      }
      if (command === 'acp_get_workspace_cwd') {
        return { cwd: workspaceCwd, source: workspaceCwdSource };
      }
      if (command === 'acp_set_workspace_cwd') {
        const nextPath = args && typeof args.path === 'string' ? args.path.trim() : '';
        if (cfg.refuseWorkspaceCwdNext) {
          const code = cfg.refuseWorkspaceCwdNext;
          cfg.refuseWorkspaceCwdNext = null;
          throw code;
        }
        if (liveThreads.some((t) => t.status === 'running')) {
          throw 'thread_running';
        }
        if (nextPath === '/etc' || nextPath.startsWith('/etc/')) {
          throw 'sensitive_directory';
        }
        if (!nextPath || !nextPath.startsWith('/')) {
          throw 'relative_path';
        }
        workspaceCwd = nextPath;
        workspaceCwdSource = 'settings';
        return { cwd: workspaceCwd, source: workspaceCwdSource };
      }
      if (command === 'acp_file_diff') {
        return {
          path: 'src/components/workspace/AgentDesk.tsx',
          diff: '--- a/src/components/workspace/AgentDesk.tsx\n+++ b/src/components/workspace/AgentDesk.tsx\n@@ -1,1 +1,2 @@\n-old\n+new',
          additions: 1,
          deletions: 1,
          truncated: false,
        };
      }
      if (command === 'acp_settings_get') {
        return buildSettingsView();
      }
      if (command === 'acp_settings_update') {
        const patch = (args && args.patch) || {};
        if (typeof patch.hideThirdPartyAgyModels === 'boolean') {
          hideThirdPartyAgyModels = patch.hideThirdPartyAgyModels;
        }
        if (patch.fallback && typeof patch.fallback.autoFallbackEnabled === 'boolean') {
          autoFallbackEnabled = patch.fallback.autoFallbackEnabled;
        }
        if (patch.providers && patch.providers.jev) {
          if (typeof patch.providers.jev.adapter === 'string') jevAdapter = patch.providers.jev.adapter;
          if (typeof patch.providers.jev.endpoint === 'string') jevEndpoint = patch.providers.jev.endpoint;
          if (typeof patch.providers.jev.selectedModel === 'string') jevModel = patch.providers.jev.selectedModel;
        }
        if (patch.providers && patch.providers.agy && typeof patch.providers.agy.selectedModel === 'string') {
          agySelectedModel = patch.providers.agy.selectedModel;
        }
        return buildSettingsView();
      }
      if (command === 'acp_provider_status') {
        return buildProviderStatuses();
      }
      if (command === 'acp_diagnostics_snapshot') {
        return buildDiagnostics();
      }
      if (command === 'acp_secret_set') {
        if (args && args.provider === 'cursor-agent') cursorConfigured = true;
        if (args && args.provider === 'jev') jevConfigured = true;
        return buildProviderStatuses().find((p) => args && p.provider === args.provider) || buildProviderStatuses()[0];
      }
      if (command === 'acp_secret_delete') {
        if (args && args.provider === 'cursor-agent') cursorConfigured = false;
        if (args && args.provider === 'jev') jevConfigured = false;
        return buildProviderStatuses().find((p) => args && p.provider === args.provider) || buildProviderStatuses()[0];
      }
      if (command === 'acp_respond_permission') {
        const reqId = args && typeof args.requestId === 'string' ? args.requestId : '';
        pendingPermissions = pendingPermissions.filter((p) => p.requestId !== reqId);
        return { ok: true, reason: null, status: 'allowed' };
      }
      if (command === 'acp_respond_fallback_replay') {
        const confirmed = Boolean(args && args.confirmed === true);
        return { ok: true, reason: null, status: confirmed ? 'confirmed' : 'cancelled' };
      }
      if (command === 'acp_select') {
        if (args && typeof args.kind === 'string') activeHarness = args.kind;
        return { ok: true, reason: null, executionId: null, harness: activeHarness, status: 'ready' };
      }
      if (command === 'acp_resume') {
        const execId = args && typeof args.executionId === 'string' ? args.executionId : '';
        if (execId === 'desktop.exec.resumable1') {
          return { ok: false, reason: 'resume_unavailable', executionId: null, harness: 'cursor-agent', status: null };
        }
        if (execId === 'desktop.exec.resumable2') {
          activeHarness = 'agy';
          if (!liveThreads.some((t) => t.executionId === execId)) {
            liveThreads.push({
              executionId: execId,
              title: 'Post-restart Agy task',
              status: 'waiting',
              harness: 'agy',
              messages: [{ role: 'agent', text: 'Rehydrated via session/load.' }],
              tools: [],
              plan: [],
              files: [],
              openedFiles: [],
              editedFiles: [],
              usage: '',
              baseSha: '5555555555555555555555555555555555555555',
              headSha: '6666666666666666666666666666666666666666',
              thinkingActive: false,
              thinkingMs: 0,
              configOptions: [
                {
                  id: 'model',
                  label: 'Model',
                  category: 'model',
                  type: 'select',
                  currentValue: 'claude-opus-4-6',
                  options: [
                    { id: 'claude-opus-4-6', label: 'Claude Opus 4.6', description: 'third-party via agy' },
                    { id: 'gemini-4-neon', label: 'Gemini 4 Neon' },
                  ],
                },
              ],
            });
          }
          return { ok: true, reason: null, executionId: execId, harness: 'agy', status: 'waiting' };
        }
        return { ok: false, reason: 'unknown_thread', executionId: null, harness: null, status: null };
      }
      if (command === 'acp_continue_thread') {
        const priorId = args && typeof args.priorExecutionId === 'string' ? args.priorExecutionId : '';
        const target = args && typeof args.targetHarness === 'string' ? args.targetHarness : 'agy';
        const newExecId = 'desktop.exec.continued1';
        activeHarness = target;
        if (!liveThreads.some((t) => t.executionId === newExecId)) {
          liveThreads.push({
            executionId: newExecId,
            priorExecutionId: priorId,
            title: 'Continued thread on Agy',
            status: 'waiting',
            harness: target,
            messages: [],
            tools: [],
            plan: [],
            files: [],
            openedFiles: [],
            editedFiles: [],
            usage: '',
            baseSha: '3333333333333333333333333333333333333333',
            headSha: '4444444444444444444444444444444444444444',
            thinkingActive: false,
            thinkingMs: 0,
            configOptions: [
              {
                id: 'model',
                label: 'Model',
                category: 'model',
                type: 'select',
                currentValue: 'claude-opus-4-6',
                options: [
                  { id: 'claude-opus-4-6', label: 'Claude Opus 4.6', description: 'third-party via agy' },
                  { id: 'gemini-4-neon', label: 'Gemini 4 Neon' },
                ],
              },
            ],
          });
        }
        return {
          ok: true,
          reason: null,
          executionId: newExecId,
          priorExecutionId: priorId,
          harness: target,
          status: 'waiting',
        };
      }
      if (command === 'acp_open') {
        if (cfg.openFailNext) {
          const failure = cfg.openFailNext;
          cfg.openFailNext = null;
          return failure;
        }
        const execId = 'desktop.exec.draft' + nextOpenIndex++;
        liveThreads.push({
          executionId: execId,
          title: 'New thread',
          status: 'waiting',
          harness: activeHarness,
          messages: [],
          tools: [],
          plan: [],
          files: [],
          openedFiles: [],
          editedFiles: [],
          usage: '',
          baseSha: null,
          headSha: null,
          thinkingActive: false,
          thinkingMs: 0,
          configOptions: [],
        });
        return { ok: true, reason: null, executionId: execId, harness: activeHarness, status: 'waiting' };
      }
      if (command === 'acp_prompt') {
        const execId = args && typeof args.executionId === 'string' ? args.executionId : '';
        const text = args && typeof args.text === 'string' ? args.text : '';
        const target = liveThreads.find((t) => t.executionId === execId);
        if (target) {
          target.status = 'running';
          target.messages.push({ role: 'user', text });
          if (target.title === 'New thread' && text) target.title = text.slice(0, 48);
        }
        window.__emitNousAcp({
          executionId: execId,
          kind: 'message',
          role: 'user',
          text,
          status: 'running',
        });
        if (cfg.holdPrompt) {
          return await new Promise((resolve) => {
            pendingPromptResolver = (reply) => {
              if (target) {
                target.status = (reply && reply.status) || 'waiting';
              }
              window.__emitNousAcp({
                executionId: execId,
                kind: 'status',
                status: (reply && reply.status) || 'waiting',
              });
              resolve(reply);
            };
          });
        }
        if (target) target.status = 'waiting';
        window.__emitNousAcp({ executionId: execId, kind: 'status', status: 'waiting' });
        return { ok: true, reason: null, executionId: execId, harness: target ? target.harness : activeHarness, status: 'waiting' };
      }
      if (command === 'acp_interrupt') {
        const execId = args && typeof args.executionId === 'string' ? args.executionId : '';
        const target = liveThreads.find((t) => t.executionId === execId);
        if (cfg.holdInterrupt) {
          return await new Promise((resolve) => {
            pendingInterruptResolver = (reply) => {
              if (target) target.status = (reply && reply.status) || 'interrupted';
              window.__emitNousAcp({
                executionId: execId,
                kind: 'status',
                status: (reply && reply.status) || 'interrupted',
              });
              resolve(reply);
            };
          });
        }
        if (target) target.status = 'interrupted';
        window.__emitNousAcp({ executionId: execId, kind: 'status', status: 'interrupted' });
        return { ok: true, reason: null, executionId: execId, harness: target ? target.harness : activeHarness, status: 'interrupted' };
      }
      return { ok: true, reason: null };
    },
  };
})();
`;

test('the built bundle and browser executable are ready for the ACP desk matrix', () => {
  const executable = resolveBrowserExecutable();
  assert.equal(executable.length > 0, true);
  requireFreshBuild();
  console.log(`  → acp-desk browser matrix using ${executable}`);
});

describe('ACP desk US-08 dark & light browser matrix', () => {
  let browser: Browser;
  let origin: string;
  let shutdown: () => Promise<void>;

  before(async () => {
    const executable = resolveBrowserExecutable();
    requireFreshBuild();
    ({ origin, shutdown } = await serveDist());
    browser = await chromium.launch({
      executablePath: executable,
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });
  });

  after(async () => {
    await browser?.close();
    await shutdown?.();
  });

  async function openDeskPage(
    theme: (typeof THEMES)[number],
    testConfig?: Record<string, unknown>,
  ) {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      colorScheme: theme,
    });
    await context.addInitScript((args) => {
      localStorage.setItem('nous-app', JSON.stringify({ state: { theme: args.theme, autoRefresh: true }, version: 0 }));
      if (args.testConfig) {
        (window as unknown as { __acpTestConfig: Record<string, unknown> }).__acpTestConfig = args.testConfig;
      }
    }, { theme, testConfig: testConfig ?? null });
    await context.addInitScript({ content: MOCK_TAURI_INIT_SCRIPT });

    const page = await context.newPage();
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => {
      pageErrors.push(String(err));
    });

    await page.goto(`${origin}/`, { waitUntil: 'domcontentloaded' });
    try {
      await page.locator('section[aria-label="Agent desk"]').waitFor({ state: 'visible', timeout: 10_000 });
      if (!testConfig?.emptyInitialState) {
        await page.locator('[data-recorded-panel="true"]').waitFor({ state: 'visible', timeout: 10_000 });
      }
    } catch (err) {
      const bodyPreview = await page.locator('body').innerText().catch(() => '');
      throw new Error(
        `Agent desk failed to mount (${theme}): ${String(err)} | pageErrors=${JSON.stringify(pageErrors)} | consoleErrors=${JSON.stringify(consoleErrors)} | body=${bodyPreview.slice(0, 300)}`,
      );
    }

    const isDark = await page.evaluate(() => document.documentElement.classList.contains('dark'));
    assert.equal(isDark, theme === 'dark', `expected ${theme} theme applied`);

    return { context, page, consoleErrors, pageErrors };
  }

  for (const theme of THEMES) {
    test(`${theme}: AgentDesk, SettingsDrawer (keychain redaction, OQ-1/OQ-2/OQ-4, jev K2), OQ-4 replay confirm, H9 Resume & Continue, and AgentRecordedPanel`, async () => {
      const { context, page, consoleErrors, pageErrors } = await openDeskPage(theme);
      try {
        // 1. Single h1 (unified desk header showing Folder / Thread title), zero horizontal overflow, timeline cards, and AgentRecordedPanel (K5 + activeSource + deep links).
        const h1Texts = await page.locator('h1').allTextContents();
        assert.deepEqual(h1Texts, ['Inspect adapter <img src=x onerror=window.__xssTriggered=1>']);
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        assert.ok(overflow <= 0, `${theme} desk overflowed horizontally by ${overflow}px`);

        await page.getByText('Thought for 1.4s').waitFor({ state: 'visible' });
        await page.getByText('Opened 2 files').waitFor({ state: 'visible' });
        await page.getByText('Proposed Plan').waitFor({ state: 'visible' });

        const recordedPanel = page.locator('[data-recorded-panel="true"]');
        const contextChip = recordedPanel.locator('[data-k5-status="attached"]');
        await contextChip.waitFor({ state: 'visible' });
        assert.equal((await contextChip.innerText()).trim(), 'Task context attached');
        assert.equal(await contextChip.getAttribute('title'), 'Task context capsule: cap-us08-abcdef1234');
        const sourcePill = recordedPanel.locator('[data-recorded-active-source="cli_login"]');
        await sourcePill.waitFor({ state: 'visible' });
        assert.equal((await sourcePill.innerText()).trim(), 'CLI sign-in');
        assert.equal(await recordedPanel.locator('a[href="/evidence"]').count(), 0);
        assert.equal(await recordedPanel.locator('a[href="/checks"]').count(), 0);

        // Diff drawer opens and closes cleanly.
        await page.getByRole('button', { name: /Changes \(1\)/ }).click();
        const diffDrawer = page.locator('aside[role="dialog"][aria-label="Workspace diff drawer"]');
        await diffDrawer.waitFor({ state: 'visible' });
        await diffDrawer.getByRole('button', { name: 'Close diff drawer' }).click();
        await diffDrawer.waitFor({ state: 'hidden' });

        // Permission bar still works (US-07 non-regression).
        await page.evaluate(() => {
          const emit = (window as unknown as { __emitNousAcp: (p: unknown) => void }).__emitNousAcp;
          emit({
            executionId: 'desktop.exec.live1',
            kind: 'permission_pending',
            requestId: 'perm-1',
            title: 'Run shell command',
            category: 'command',
            target: 'npm test',
            allowThreadOption: true,
            options: [
              { optionId: 'allow_once', label: 'Allow', kind: 'allow_once' },
              { optionId: 'reject_once', label: 'Reject', kind: 'reject_once' },
            ],
          });
        });
        const permBar = page.locator('section[aria-label="Pending permission approval"]');
        await permBar.waitFor({ state: 'visible' });
        await permBar.getByRole('button', { name: 'Approve' }).click();
        await permBar.waitFor({ state: 'hidden' });

        // 2. SettingsDrawer: compact, autoFallback=true (OQ-1), no consent toggle (OQ-4),
        //    redacted secret cleared immediately on save, jev K2 config, activeSource in Diagnostics.
        await page.getByRole('button', { name: 'Open settings' }).click();
        const drawer = page.locator('aside[role="dialog"][aria-label="Settings"]');
        await drawer.waitFor({ state: 'visible' });
        assert.equal(await page.locator('h1').count(), 1, 'SettingsDrawer must not add a second h1');

        const autoFbSwitch = drawer.locator('#fallback-auto-enabled');
        assert.equal(await autoFbSwitch.getAttribute('aria-checked'), 'true');
        const drawerText = await drawer.innerText();
        assert.doesNotMatch(drawerText, /crossVendorFallbackConsent/i);
        assert.doesNotMatch(drawerText, /always allow for project/i);
        assert.match(drawerText, /Overridden by env var \(GEMINI_API_KEY\)/);
        assert.match(drawerText, /activeSource: cli_login/);

        // Post-v0.1 provider cards (Claude, Grok Build, K2 Jev) stay hidden in SettingsDrawer.
        assert.equal(await drawer.locator('article[data-provider-card="claude-code"]').count(), 0);
        assert.equal(await drawer.locator('article[data-provider-card="grok-build"]').count(), 0);
        assert.equal(await drawer.locator('article[data-provider-card="jev"]').count(), 0);

        // Keychain secret save clears input immediately and never echoes back.
        const secretSentinel = ['sk', 'browser-test-secret-77665544'].join('-');
        const cursorCard = drawer.locator('article[data-provider-card="cursor-agent"]');
        assert.equal(await cursorCard.locator('[data-secret-status]').getAttribute('data-secret-status'), 'not set');
        const secretInput = cursorCard.locator('input[data-redacted-secret="true"]');
        await secretInput.fill(secretSentinel);
        await cursorCard.getByRole('button', { name: 'Save key' }).click();
        await cursorCard.getByText('Saved to OS keychain (redacted).').waitFor({ state: 'visible' });
        assert.equal(await secretInput.inputValue(), '', 'secret input must clear immediately after save');
        assert.equal(await cursorCard.locator('[data-secret-status]').getAttribute('data-secret-status'), 'set');

        const bodyAfterSave = await page.locator('body').innerText();
        assert.equal(bodyAfterSave.includes(secretSentinel), false, 'literal secret must never appear in DOM');
        const storageText = await page.evaluate(() => JSON.stringify(localStorage));
        assert.equal(storageText.includes(secretSentinel), false, 'literal secret must never enter localStorage');

        await drawer.getByRole('button', { name: 'Close settings' }).click();
        await drawer.waitFor({ state: 'hidden' });

        // 3. OQ-4 per-replay confirmation card: Confirm first, Decline second (proves required EVERY time).
        await page.evaluate(() => {
          const emit = (window as unknown as { __emitNousAcp: (p: unknown) => void }).__emitNousAcp;
          emit({
            executionId: 'desktop.exec.live1',
            kind: 'fallback_replay_pending',
            requestId: 'req-fb-1',
            fromHarness: 'cursor-agent',
            toHarness: 'agy',
            reasonCode: 'rate_limit',
            promptBytes: 84,
            contextScope: {
              includesPrompt: true,
              includesK5StartContext: true,
              includesRehydratedSummary: false,
            },
            expiresInMs: 60_000,
          });
        });
        const replayCard = page.locator('section[aria-label="Confirm cross-harness replay"]');
        await replayCard.waitFor({ state: 'visible' });
        assert.equal(await replayCard.getAttribute('data-fallback-replay-request-id'), 'req-fb-1');
        assert.equal(await replayCard.locator('input[type="checkbox"]').count(), 0, 'no remember checkbox allowed');
        await replayCard.getByRole('button', { name: 'Confirm replay' }).click();
        await replayCard.waitFor({ state: 'hidden' });

        await page.evaluate(() => {
          const emit = (window as unknown as { __emitNousAcp: (p: unknown) => void }).__emitNousAcp;
          emit({
            executionId: 'desktop.exec.live1',
            kind: 'provider_fallback',
            fromHarness: 'cursor-agent',
            toHarness: 'agy',
            reasonCode: 'rate_limit',
            activeSource: 'env',
          });
        });
        await page.locator('[data-fallback-banner="confirmed"]').waitFor({ state: 'visible' });

        // Second fallback event MUST ask again — never auto-confirmed.
        await page.evaluate(() => {
          const emit = (window as unknown as { __emitNousAcp: (p: unknown) => void }).__emitNousAcp;
          emit({
            executionId: 'desktop.exec.live1',
            kind: 'fallback_replay_pending',
            requestId: 'req-fb-2',
            fromHarness: 'agy',
            toHarness: 'cursor-agent',
            reasonCode: 'timeout',
            promptBytes: 50,
            contextScope: {
              includesPrompt: true,
              includesK5StartContext: false,
              includesRehydratedSummary: false,
            },
            expiresInMs: 60_000,
          });
        });
        await replayCard.waitFor({ state: 'visible' });
        assert.equal(await replayCard.getAttribute('data-fallback-replay-request-id'), 'req-fb-2');
        await replayCard.getByRole('button', { name: 'Do not replay' }).click();
        await replayCard.waitFor({ state: 'hidden' });
        await page.evaluate(() => {
          const emit = (window as unknown as { __emitNousAcp: (p: unknown) => void }).__emitNousAcp;
          emit({
            executionId: 'desktop.exec.live1',
            kind: 'fallback_replay_cancelled',
            requestId: 'req-fb-2',
            fromHarness: 'agy',
            toHarness: 'cursor-agent',
            reasonCode: 'consent_required',
          });
        });
        await page.locator('[data-fallback-banner="cancelled"]').waitFor({ state: 'visible' });

        // 4. Post-restart H9 resumable list -> Resume visible error -> Continue in Agy -> Resume success + OQ-2 safety.
        const resumableRow1 = page.locator('button[data-execution-id="desktop.exec.resumable1"]');
        await resumableRow1.waitFor({ state: 'visible' });
        assert.equal(await resumableRow1.getAttribute('data-thread-kind'), 'resumable');
        await resumableRow1.click();

        const resumableBanner = page.locator('section[aria-label="Resumable post-restart session"]');
        await resumableBanner.waitFor({ state: 'visible' });

        // Resume refusal must surface visibly (not swallowed).
        await resumableBanner.getByRole('button', { name: 'Resume' }).click();
        await page.locator('p[role="alert"]').getByText(/did not resume/i).waitFor({ state: 'visible' });

        // Continue in Agy calls acp_continue_thread and activates the new thread.
        await resumableBanner.getByRole('button', { name: 'Continue in Agy' }).click();
        await page.locator('[data-continued-from="desktop.exec.resumable1"]').waitFor({ state: 'visible' });

        // On the continued Agy thread whose wire configOptions pushed claude-opus-4-6,
        // OQ-2 picker must fall back to gemini-4-neon (never default to claude-*).
        const modelSelect = page.locator('select[aria-label="Model"]');
        await modelSelect.waitFor({ state: 'visible' });
        assert.equal(await modelSelect.inputValue(), 'gemini-4-neon');

        // Verify OQ-2 inside SettingsDrawer too: claude-* badged, never default, explicit pick allowed.
        await page.getByRole('button', { name: 'Open settings' }).click();
        await drawer.waitFor({ state: 'visible' });
        const agyCard = drawer.locator('article[data-provider-card="agy"]');
        const agySettingsSelect = agyCard.locator('select[aria-label="Agy advertised model"]');
        await agySettingsSelect.waitFor({ state: 'visible' });
        assert.equal(await agySettingsSelect.inputValue(), 'gemini-4-neon');
        const agyOptLabels = await agySettingsSelect.locator('option').allTextContents();
        assert.ok(agyOptLabels.some((lbl) => lbl.includes('third-party via agy')));
        await agySettingsSelect.selectOption('claude-opus-4-6');
        await agyCard.locator('[data-badge="third-party-via-agy"]').waitFor({ state: 'visible' });
        await drawer.getByRole('button', { name: 'Close settings' }).click();
        await drawer.waitFor({ state: 'hidden' });

        // Second resumable thread succeeds on Resume via acp_resume.
        const resumableRow2 = page.locator('button[data-execution-id="desktop.exec.resumable2"]');
        await resumableRow2.click();
        await resumableBanner.waitFor({ state: 'visible' });
        await resumableBanner.getByRole('button', { name: 'Resume' }).click();
        await page.getByText('Rehydrated via session/load.').waitFor({ state: 'visible' });

        // Verify recorded Tauri IPC calls and zero XSS execution.
        const { xssCount, tauriCalls } = await page.evaluate(() => ({
          xssCount: (window as unknown as { __xssTriggered: number }).__xssTriggered,
          tauriCalls: (window as unknown as { __tauriCalls: Array<{ command: string; args: unknown }> }).__tauriCalls,
        }));
        assert.equal(xssCount, 0, 'XSS payload must never execute');

        const secretSetCall = tauriCalls.find((c) => c.command === 'acp_secret_set');
        assert.deepEqual(secretSetCall?.args, { provider: 'cursor-agent', secret: secretSentinel });
        const replayCalls = tauriCalls.filter((c) => c.command === 'acp_respond_fallback_replay');
        assert.deepEqual(
          replayCalls.map((c) => c.args),
          [
            { requestId: 'req-fb-1', confirmed: true },
            { requestId: 'req-fb-2', confirmed: false },
          ],
        );
        assert.ok(
          tauriCalls.some(
            (c) =>
              c.command === 'acp_continue_thread'
              && (c.args as Record<string, unknown>)?.priorExecutionId === 'desktop.exec.resumable1'
              && (c.args as Record<string, unknown>)?.targetHarness === 'agy',
          ),
          'expected acp_continue_thread call for Continue in Agy',
        );
        assert.ok(
          tauriCalls.some(
            (c) =>
              c.command === 'acp_resume'
              && (c.args as Record<string, unknown>)?.executionId === 'desktop.exec.resumable2',
          ),
          'expected acp_resume call for resumable thread',
        );

        assert.deepEqual(consoleErrors, [], `${theme} console errors: ${JSON.stringify(consoleErrors)}`);
        assert.deepEqual(pageErrors, [], `${theme} page errors: ${JSON.stringify(pageErrors)}`);
      } finally {
        await context.close();
      }
    });

    test(`${theme}: US-17 Stop/Interrupt enabled during pending acp_prompt, Stopping state, optimistic draft clear/restore, and Resume gating`, async () => {
      const { context, page, consoleErrors, pageErrors } = await openDeskPage(theme, {
        holdPrompt: true,
        holdInterrupt: true,
      });
      try {
        const promptInput = page.locator('#agent-prompt');
        const sendBtn = page.locator('button[data-composer-action="send"]');
        const stopBtn = page.locator('button[data-composer-action="stop"]');
        const toolbarInterrupt = page.locator('button[data-toolbar-action="interrupt"]');

        // Active waiting thread must NOT display a Resume button.
        assert.equal(await page.getByRole('button', { name: 'Resume', exact: true }).count(), 0);

        // Submit while acp_prompt stays pending and status transitions to running.
        await promptInput.fill('Run full verification suite');
        await sendBtn.click();

        await stopBtn.waitFor({ state: 'visible' });
        assert.equal(await promptInput.inputValue(), '', 'draft must clear optimistically on submit');
        assert.equal(await stopBtn.isDisabled(), false, 'Stop button must stay enabled while acp_prompt is pending');
        assert.equal((await stopBtn.innerText()).trim(), 'Stop');
        assert.equal(await toolbarInterrupt.isDisabled(), false, 'toolbar Interrupt must stay enabled while acp_prompt is pending');

        // Clicking Stop invokes acp_interrupt and enters Stopping… state while in flight.
        await stopBtn.click();
        await page.waitForFunction(
          () => (document.querySelector('button[data-composer-action="stop"]')?.textContent ?? '').includes('Stopping'),
        );
        assert.equal(await stopBtn.isDisabled(), true, 'Stop button must disable while Stopping…');

        // Resolve acp_interrupt and acp_prompt as interrupted.
        await page.evaluate(() => {
          const w = window as unknown as {
            __resolveInterrupt: (r: unknown) => void;
            __resolvePrompt: (r: unknown) => void;
          };
          const reply = { ok: true, reason: null, executionId: 'desktop.exec.live1', harness: 'cursor-agent', status: 'interrupted' };
          w.__resolveInterrupt(reply);
          w.__resolvePrompt(reply);
        });

        await sendBtn.waitFor({ state: 'visible' });
        assert.equal(await promptInput.inputValue(), '', 'accepted interrupted turn must not restore submitted draft');
        // Interrupted live thread exposes Resume button.
        await page.getByRole('button', { name: 'Resume', exact: true }).waitFor({ state: 'visible' });

        // Refused turn restores draft when user typed nothing meanwhile and renders US-26 plain-English sentence.
        await promptInput.fill('Turn that times out idle');
        await sendBtn.click();
        await stopBtn.waitFor({ state: 'visible' });
        assert.equal(await promptInput.inputValue(), '');

        await page.evaluate(() => {
          const w = window as unknown as { __resolvePrompt: (r: unknown) => void };
          w.__resolvePrompt({
            ok: false,
            reason: 'turn_idle_timeout',
            idleTimeoutSecs: 300,
            executionId: 'desktop.exec.live1',
            harness: 'cursor-agent',
            status: 'interrupted',
          });
        });

        await page.locator('p[role="alert"]').getByText('Cursor stopped responding for 5 minutes; the turn was cancelled.').waitFor({ state: 'visible' });
        assert.equal(await promptInput.inputValue(), 'Turn that times out idle', 'refused prompt must restore draft if user typed nothing');

        // Refused turn MUST NOT clobber new text typed by the user while acp_prompt was in flight.
        await promptInput.fill('Turn killed after cancel');
        await sendBtn.click();
        await stopBtn.waitFor({ state: 'visible' });
        await promptInput.fill('User typed next prompt meanwhile');

        await page.evaluate(() => {
          const w = window as unknown as { __resolvePrompt: (r: unknown) => void };
          w.__resolvePrompt({
            ok: false,
            reason: 'harness_killed_after_cancel',
            executionId: 'desktop.exec.live1',
            harness: 'cursor-agent',
            status: 'interrupted',
          });
        });

        await page.locator('p[role="alert"]').getByText('Cursor did not finish cancelling and its process was stopped. Send another message to continue.').waitFor({ state: 'visible' });
        assert.equal(await promptInput.inputValue(), 'User typed next prompt meanwhile', 'draft restore must never clobber text typed meanwhile');

        const interruptCalls = await page.evaluate(() =>
          ((window as unknown as { __tauriCalls: Array<{ command: string; args: unknown }> }).__tauriCalls)
            .filter((c) => c.command === 'acp_interrupt'),
        );
        assert.deepEqual(interruptCalls, [{ command: 'acp_interrupt', args: { executionId: 'desktop.exec.live1' } }]);

        assert.deepEqual(consoleErrors, [], `${theme} console errors: ${JSON.stringify(consoleErrors)}`);
        assert.deepEqual(pageErrors, [], `${theme} page errors: ${JSON.stringify(pageErrors)}`);
      } finally {
        await context.close();
      }
    });

    test(`${theme}: US-17 draft-first thread creation, unverified Agy badge, hidden held harnesses, and loginHint copy/hide`, async () => {
      const { context, page, consoleErrors, pageErrors } = await openDeskPage(theme, {
        emptyInitialState: true,
        mockClipboard: true,
        openFailNext: { ok: false, reason: 'auth_required', executionId: null, harness: 'agy', status: null },
        catalogOverride: [
          { kind: 'cursor-agent', label: 'Cursor', installed: true, version: '2026.12.04', signedIn: true, authHint: 'NO_OPEN_BROWSER=1 cursor-agent login' },
          { kind: 'agy', label: 'Antigravity', installed: true, version: '1.5.26', signedIn: null, authHint: 'agy acp --login' },
          { kind: 'grok-build', label: 'Grok Build', installed: true, version: '0.9', signedIn: null, authHint: 'grok login --device-auth' },
          { kind: 'claude-code', label: 'Claude', installed: true, version: '1.0', signedIn: true, authHint: 'Run `claude` in a terminal to sign in.' },
        ],
      });
      try {
        const harnessGroup = page.locator('[role="group"][aria-label="Harness"]');
        await harnessGroup.locator('button[data-harness-kind="cursor-agent"]').waitFor({ state: 'visible' });
        await harnessGroup.locator('button[data-harness-kind="agy"]').waitFor({ state: 'visible' });

        // Held grok-build and held Claude stay hidden from the compact top bar by default.
        assert.equal(await harnessGroup.locator('button[data-harness-kind="grok-build"]').count(), 0);
        assert.equal(await harnessGroup.locator('button[data-harness-kind="claude-code"]').count(), 0);

        // Agy with signedIn: null renders "sign-in not checked" (never "installed" or masked by version).
        const agyBadge = harnessGroup.locator('button[data-harness-kind="agy"] [data-harness-status]');
        assert.equal((await agyBadge.innerText()).trim().toLowerCase(), 'sign-in not checked');
        assert.equal(await agyBadge.getAttribute('data-harness-status'), 'unverified');

        // Cursor is signed in -> loginHint stays hidden even with 0 threads.
        assert.equal(await page.locator('[data-login-hint="true"]').count(), 0);

        // Draft-first composer is enabled with selected === null.
        const promptInput = page.locator('#agent-prompt');
        assert.equal(await promptInput.isDisabled(), false);
        assert.equal(await promptInput.getAttribute('placeholder'), 'Message Cursor…');

        // Switching to Agy updates placeholder to "Message Antigravity…" and shows unverified loginHint + Copy button.
        await harnessGroup.locator('button[data-harness-kind="agy"]').click();
        await page.waitForFunction(
          () => document.querySelector('#agent-prompt')?.getAttribute('placeholder') === 'Message Antigravity…',
        );
        const loginHintBox = page.locator('[data-login-hint="true"]');
        await loginHintBox.waitFor({ state: 'visible' });
        assert.equal(await loginHintBox.locator('input[aria-label="Sign-in hint"]').inputValue(), 'agy acp --login');
        await loginHintBox.getByRole('button', { name: 'Copy sign-in command' }).click();
        await loginHintBox.getByText('Copied').waitFor({ state: 'visible' });
        const copied = await page.evaluate(() => (window as unknown as { __copiedTexts: string[] }).__copiedTexts);
        assert.deepEqual(copied, ['agy acp --login']);

        // Draft-first submit when acp_open fails preserves draft and does not call acp_prompt.
        const sendBtn = page.locator('button[data-composer-action="send"]');
        await promptInput.fill('Start a new Antigravity task');
        await sendBtn.click();
        await page.locator('p[role="alert"]').getByText(/agy acp --login/).waitFor({ state: 'visible' });
        assert.equal(await promptInput.inputValue(), 'Start a new Antigravity task', 'draft must be preserved when acp_open fails');

        const callsAfterFailedOpen = await page.evaluate(() =>
          ((window as unknown as { __tauriCalls: Array<{ command: string; args: unknown }> }).__tauriCalls)
            .filter((c) => c.command === 'acp_open' || c.command === 'acp_prompt'),
        );
        assert.equal(callsAfterFailedOpen.filter((c) => c.command === 'acp_open').length, 1);
        assert.equal(callsAfterFailedOpen.filter((c) => c.command === 'acp_prompt').length, 0);

        // Next submit succeeds: calls acp_open, selects the new executionId, then calls acp_prompt.
        await sendBtn.click();
        await page.locator('button[data-execution-id="desktop.exec.draft1"]').waitFor({ state: 'visible' });
        assert.equal(await promptInput.inputValue(), '', 'draft clears after draft-first send succeeds');

        const openAndPromptCalls = await page.evaluate(() =>
          ((window as unknown as { __tauriCalls: Array<{ command: string; args: unknown }> }).__tauriCalls)
            .filter((c) => c.command === 'acp_open' || c.command === 'acp_prompt'),
        );
        assert.deepEqual(openAndPromptCalls.slice(-2), [
          { command: 'acp_open', args: { session: 'browser-desk-session' } },
          { command: 'acp_prompt', args: { executionId: 'desktop.exec.draft1', text: 'Start a new Antigravity task' } },
        ]);

        assert.deepEqual(consoleErrors, [], `${theme} console errors: ${JSON.stringify(consoleErrors)}`);
        assert.deepEqual(pageErrors, [], `${theme} page errors: ${JSON.stringify(pageErrors)}`);
      } finally {
        await context.close();
      }
    });

    test(`${theme}: US-19 WorkspaceFolderChip, safe AgentMarkdown, per-turn tools, sensitive banner, timeout label, live branch chip & auto-grow composer`, async () => {
      const { context, page, consoleErrors, pageErrors } = await openDeskPage(theme, {
        mockClipboard: true,
        refuseWorkspaceCwdNext: 'thread_running',
        gitSnapshotOverride: {
          branch: 'gemini/us-19-recut',
          baseSha: '1111111111111111111111111111111111111111',
          headSha: '2222222222222222222222222222222222222222',
          aheadCommits: [
            { sha: '2222222222222222222222222222222222222222', shortSha: '2222222', subject: 'US-19 timeline polish' },
          ],
          changedFiles: [
            { path: 'src/components/workspace/AgentMarkdown.tsx', status: 'added', additions: 140, deletions: 0 },
          ],
          sensitiveChangedFiles: ['.env', '.git/hooks/pre-commit'],
        },
        liveThreadsOverride: [
          {
            executionId: 'desktop.exec.live1',
            priorExecutionId: 'desktop.exec.resumable2',
            title: 'Continue from desktop.exec.resumable2',
            status: 'waiting',
            harness: 'cursor-agent',
            messages: [
              { role: 'user', text: 'Turn 1: **literal user text**', turnIndex: 1 },
              {
                role: 'agent',
                text: [
                  'Turn 1 reply with **bold**, `inlineFn()`, [Safe Docs](https://example.com/docs), and [Bad JS](javascript:alert(1)).',
                  '',
                  '<script>window.__xssTriggered=1</script> <img src=x onerror=window.__xssTriggered=1>',
                  '',
                  '```ts',
                  'export const ok = true;',
                  '```',
                ].join('\n'),
                turnIndex: 1,
              },
              { role: 'user', text: 'Turn 2: follow up prompt', turnIndex: 2 },
              { role: 'agent', text: 'Turn 2 reply complete.', turnIndex: 2 },
            ],
            tools: [
              {
                id: 'tool-turn-1',
                name: 'edit',
                category: 'write',
                title: 'Edit alpha.ts',
                status: 'completed',
                target: 'src/alpha.ts',
                diff: '',
                sha: '',
                turnIndex: 1,
              },
              {
                id: 'tool-turn-2',
                name: 'edit',
                category: 'write',
                title: 'Edit beta.ts',
                status: 'completed',
                target: 'src/beta.ts',
                diff: '',
                sha: '',
                turnIndex: 2,
              },
            ],
            plan: [],
            files: [],
            openedFiles: [],
            editedFiles: [],
            usage: '',
            baseSha: '1111111111111111111111111111111111111111',
            headSha: '2222222222222222222222222222222222222222',
            thinkingActive: false,
            thinkingMs: 0,
            configOptions: [],
          },
        ],
      });
      try {
        // 1. Unified header: WorkspaceFolderChip basename + "/" + Jargon #6 mapped thread title (never desktop.exec.*).
        assert.equal(await page.locator('[aria-label="Work identity"]').count(), 0);
        const h1Texts = await page.locator('h1').allTextContents();
        assert.deepEqual(h1Texts, ['Continue from Agy']);
        const folderChip = page.locator('button[data-workspace-folder-chip="true"]');
        await folderChip.waitFor({ state: 'visible' });
        assert.equal((await folderChip.innerText()).trim(), 'us19r');
        assert.equal(await folderChip.getAttribute('title'), '/workspace/nous-live/us19r');

        // 2. Folder picker opens, lists /api/browse-dirs entries, respects Rust thread_running refusal, then switches folder.
        await folderChip.click();
        const pickerDialog = page.locator('div[role="dialog"][aria-label="Choose workspace folder"]');
        await pickerDialog.waitFor({ state: 'visible' });
        await pickerDialog.getByRole('button', { name: 'Use other-repo' }).waitFor({ state: 'visible' });

        // First apply hits mocked Rust `thread_running` refusal and shows visible alert without changing cwd.
        await pickerDialog.getByRole('button', { name: 'Use other-repo' }).click();
        await pickerDialog.locator('[data-workspace-error="true"]').getByText(/Stop the running turn/).waitFor({ state: 'visible' });
        assert.equal((await folderChip.innerText()).trim(), 'us19r');

        // Second apply succeeds and updates chip basename to other-repo.
        await pickerDialog.getByRole('button', { name: 'Use other-repo' }).click();
        await pickerDialog.waitFor({ state: 'hidden' });
        await page.waitForFunction(
          () => document.querySelector('button[data-workspace-folder-chip="true"]')?.textContent?.trim() === 'other-repo',
        );

        // Same control reachable from SettingsDrawer and switches back cleanly.
        await page.getByRole('button', { name: 'Open settings' }).click();
        const settingsDrawer = page.locator('aside[role="dialog"][aria-label="Settings"]');
        await settingsDrawer.waitFor({ state: 'visible' });
        const wsSection = settingsDrawer.locator('[data-workspace-folder-section="true"]');
        await wsSection.waitFor({ state: 'visible' });
        const wsInput = wsSection.locator('input[aria-label="Workspace folder path"]');
        await wsInput.fill('/workspace/nous-live/us19r');
        await wsSection.getByRole('button', { name: 'Apply' }).click();
        await page.waitForFunction(
          () => document.querySelector('button[data-workspace-folder-chip="true"]')?.textContent?.trim() === 'us19r',
        );
        await settingsDrawer.getByRole('button', { name: 'Close settings' }).click();
        await settingsDrawer.waitFor({ state: 'hidden' });

        // 3. Exactly one "Recorded in Nous" panel (duplicate inline timeline block removed), collapsed by default after Turn 1.
        assert.equal(await page.locator('h2', { hasText: 'Recorded in Nous' }).count(), 1);
        const recordedToggle = page.locator('[data-recorded-panel="true"] button[aria-expanded]');
        assert.equal(await recordedToggle.getAttribute('aria-expanded'), 'false');
        await recordedToggle.click();
        assert.equal(await recordedToggle.getAttribute('aria-expanded'), 'true');

        // 4. Safe AgentMarkdown (fenced code block + Copy, safe https link, hostile script/js link neutralized).
        const codeCopyBtn = page.locator('[data-markdown-code-block="true"] button[aria-label="Copy ts code"]');
        await codeCopyBtn.waitFor({ state: 'visible' });
        await codeCopyBtn.click();
        await page.locator('[data-markdown-code-block="true"]').getByText('Copied').waitFor({ state: 'visible' });
        const copied = await page.evaluate(() => (window as unknown as { __copiedTexts: string[] }).__copiedTexts);
        assert.ok(copied.includes('export const ok = true;'));
        assert.equal(await page.locator('a[href^="javascript:"]').count(), 0);
        const safeLink = page.locator('a[href="https://example.com/docs"]');
        assert.equal(await safeLink.getAttribute('rel'), 'noopener noreferrer');

        // 5. Per-turn tool grouping: Turn 1 tool stays inside Turn 1 above Turn 2 prompt.
        const turn1Block = page.locator('[data-timeline-turn="1"]');
        const turn2Block = page.locator('[data-timeline-turn="2"]');
        await turn1Block.getByText('Edit alpha.ts').waitFor({ state: 'visible' });
        assert.equal(await turn1Block.getByText('Edit beta.ts').count(), 0);
        await turn2Block.getByText('Edit beta.ts').waitFor({ state: 'visible' });
        assert.equal(await turn2Block.getByText('Edit alpha.ts').count(), 0);

        // 6. Sensitive changed files banner shows count + names (never contents).
        const sensitiveBanner = page.locator('[data-sensitive-files-banner="true"]');
        await sensitiveBanner.waitFor({ state: 'visible' });
        const bannerText = await sensitiveBanner.innerText();
        assert.match(bannerText, /Sensitive files modified \(2\)/);
        assert.match(bannerText, /\.env/);
        assert.match(bannerText, /\.git\/hooks\/pre-commit/);

        // 7. Timed-out permission row renders "Permission timed out (60s) — cancelled".
        await page.evaluate(() => {
          const emit = (window as unknown as { __emitNousAcp: (p: unknown) => void }).__emitNousAcp;
          emit({
            executionId: 'desktop.exec.live1',
            kind: 'permission_pending',
            requestId: 'perm-timeout-browser',
            title: 'Write .env',
            category: 'write',
            target: '.env',
            allowThreadOption: false,
            options: [{ optionId: 'allow_once', label: 'Allow', kind: 'allow_once' }],
          });
          emit({
            executionId: 'desktop.exec.live1',
            kind: 'permission',
            requestId: 'perm-timeout-browser',
            title: 'Write .env',
            decision: 'denied',
            status: 'cancelled',
          });
        });
        await page.locator('[data-permission-timeout="true"]').getByText('Permission timed out (60s) — cancelled').waitFor({ state: 'visible' });

        // 8. Live branch chip shows branch @ short headSha; baseSha -> headSha (+1) lives in Diff Drawer.
        const branchChip = page.locator('button[data-branch-chip="true"]');
        const branchText = (await branchChip.innerText()).replace(/\s+/g, ' ').trim();
        assert.match(branchText, /gemini\/us-19-recut @ 2222222/);
        assert.doesNotMatch(branchText, /1111111/);
        await page.getByRole('button', { name: /Changes \(1\)/ }).click();
        const diffDrawer = page.locator('aside[role="dialog"][aria-label="Workspace diff drawer"]');
        await diffDrawer.waitFor({ state: 'visible' });
        assert.match(await diffDrawer.locator('[data-diff-sha-range="true"]').innerText(), /1111111 → 2222222 \(\+1\)/);
        await diffDrawer.locator('[data-diff-ahead-commits="true"]').getByText('US-19 timeline polish').waitFor({ state: 'visible' });
        await diffDrawer.locator('[data-diff-sensitive-files="true"]').waitFor({ state: 'visible' });
        await diffDrawer.getByRole('button', { name: 'Close diff drawer' }).click();

        // 9. Composer auto-grows up to 10 rows.
        const composerInput = page.locator('#agent-prompt');
        await composerInput.fill('line1\nline2\nline3\nline4\nline5\nline6');
        assert.equal(await composerInput.getAttribute('rows'), '6');
        await composerInput.fill('x\n'.repeat(15));
        assert.equal(await composerInput.getAttribute('rows'), '10');

        const xssCount = await page.evaluate(() => (window as unknown as { __xssTriggered: number }).__xssTriggered);
        assert.equal(xssCount, 0, 'XSS payload in markdown or title must never execute');

        assert.deepEqual(consoleErrors, [], `${theme} console errors: ${JSON.stringify(consoleErrors)}`);
        assert.deepEqual(pageErrors, [], `${theme} page errors: ${JSON.stringify(pageErrors)}`);
      } finally {
        await context.close();
      }
    });
  }
});
