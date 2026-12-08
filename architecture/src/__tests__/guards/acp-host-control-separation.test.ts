import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  createHostControlService,
  UNAVAILABLE_HOST_CONTROL_CAPABILITIES,
} from '../../lib/integrations/host-control-adapter.js';
import { CLAUDE_HOST_CONTROL_CONTROLS } from '../../lib/integrations/claude-host-control-adapter.js';

/**
 * WP-03 separation guard:
 *
 * Ensures Explicit Separation Over Shared Identity between:
 *  - `HostControlAdapter` / `createHostControlService` (unbound `connected: false` in web/dev), and
 *  - Rust `AcpRuntime` (`src-tauri/src/acp/mod.rs`), which mints identity via
 *    `LocalAdmissionAuthority::start_session` and never exposes an inbound webhook server.
 */
const REPO_ROOT = normalize(join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..'));

function sliceBetween(source: string, startMarker: string, endMarker: string, label: string): string {
  const start = source.indexOf(startMarker);
  assert.ok(start >= 0, `${label}: start marker not found`);
  const end = source.indexOf(endMarker, start);
  assert.ok(end > start, `${label}: end marker not found after start marker`);
  return source.slice(start, end);
}

test('ADR NOUS_ACP_DESK_VS_HOST_CONTROL.md exists and codifies explicit separation over shared identity', () => {
  const adrPath = join(REPO_ROOT, 'docs', 'plans', 'contracts', 'NOUS_ACP_DESK_VS_HOST_CONTROL.md');
  assert.equal(existsSync(adrPath), true, 'ADR must exist at docs/plans/contracts/NOUS_ACP_DESK_VS_HOST_CONTROL.md');

  const adr = readFileSync(adrPath, 'utf8');
  for (const required of [
    'Explicit Separation Over Shared Identity',
    'orchestration_executions',
    'composeMandatoryTaskProjection',
    'HostControlAdapter',
    'nous_local_host/v1',
    'CLAUDE_HOST_CONTROL_CONTROLS',
    'AcpRuntime',
    'grok-build',
    'cursor-agent',
    'agy',
    'routeDesktopSessionStart',
    '/api/host-control/session/start',
    'routeNativeStartContext',
    'NATIVE_START_CONTEXT_PATH',
    '/api/host-control/start-context',
    'routeAcpActivity',
    '/api/host-control/acp-activity',
    'host-control-registration.test.ts',
    'native-admission-registration.test.ts',
    'resolveWorkSurfaceMode',
    'src/lib/host-control-surface.ts',
  ]) {
    assert.ok(adr.includes(required), `ADR missing required contract element: ${required}`);
  }
});

test('server.ts keeps createHostControlService unbound (connected: false) while sharing canonical execution and K5 task composer', () => {
  const server = readFileSync(join(REPO_ROOT, 'architecture', 'src', 'server.ts'), 'utf8');
  const hostDispatch = readFileSync(
    join(REPO_ROOT, 'architecture', 'src', 'routes', 'host-control-dispatch.ts'),
    'utf8',
  );
  assert.match(
    server,
    /import \{ routeHostControlDispatch \} from '\.\/routes\/host-control-dispatch\.js';/,
    'server.ts must import routeHostControlDispatch',
  );
  const dispatchIdx = server.indexOf('routeHostControlDispatch(req, res, {');
  const governanceDataIdx = server.indexOf('createGovernanceDataHandler(');
  assert.ok(dispatchIdx >= 0 && governanceDataIdx > dispatchIdx, 'server.ts must register routeHostControlDispatch before governance-data');
  assert.doesNotMatch(server, /\badapter\s*:/, 'server.ts must not bind an outbound HostControlAdapter');

  const hostStart = hostDispatch.indexOf("if (!(req.url || '').startsWith('/api/host-control'))");
  const hostEnd = hostDispatch.lastIndexOf('return false;');
  assert.ok(hostStart >= 0 && hostEnd > hostStart, 'host-control-dispatch.ts /api/host-control block not found');
  const hostBlock = hostDispatch.slice(hostStart, hostEnd);

  assert.match(
    hostBlock,
    /createHostControlService\(\{\s*resolveCanonicalExecution,\s*composeTaskContext\s*\}\)/,
    'web/dev server must keep createHostControlService unbound with no adapter property',
  );
  assert.doesNotMatch(hostBlock, /\badapter\s*:/, 'host-control-dispatch.ts must not bind an outbound HostControlAdapter');

  const orderMarkers = [
    'routeDesktopSessionStart(',
    'routeNativeAdmission(',
    'routeNativeStartReadiness(',
    'routeNativeStartContext(',
    'routeAcpActivity(',
    'routeHostControl(',
  ];
  let prevIdx = -1;
  for (const marker of orderMarkers) {
    const idx = hostBlock.indexOf(marker);
    assert.ok(idx > prevIdx, `expected fan-in order before '${marker}' in host-control-dispatch.ts`);
    prevIdx = idx;
  }

  const unboundService = createHostControlService({
    resolveCanonicalExecution: async () => ({ found: false as const, reason: 'unknown_execution' as const }),
  });
  assert.deepEqual(unboundService.capabilities(), {
    connected: false,
    controls: { start: false, stop: false, liveInput: false, nativeResume: false },
    reason: 'host_unavailable',
  });
  assert.deepEqual(unboundService.capabilities(), UNAVAILABLE_HOST_CONTROL_CAPABILITIES);

  assert.equal(Object.isFrozen(CLAUDE_HOST_CONTROL_CONTROLS), true);
  assert.deepEqual(CLAUDE_HOST_CONTROL_CONTROLS, {
    start: true,
    stop: false,
    liveInput: false,
    nativeResume: false,
  });

  const hostAdapter = readFileSync(
    join(REPO_ROOT, 'architecture', 'src', 'lib', 'integrations', 'host-control-adapter.ts'),
    'utf8',
  );
  const claudeAdapter = readFileSync(
    join(REPO_ROOT, 'architecture', 'src', 'lib', 'integrations', 'claude-host-control-adapter.ts'),
    'utf8',
  );
  for (const src of [hostAdapter, claudeAdapter]) {
    assert.doesNotMatch(src, /acp-activity|AcpRuntime/);
  }
});

test('AcpRuntime::open delegates session admission exclusively to LocalAdmissionAuthority::start_session without an inbound HTTP server', () => {
  const acpMod = readFileSync(join(REPO_ROOT, 'src-tauri', 'src', 'acp', 'mod.rs'), 'utf8');
  const bridgeRs = readFileSync(join(REPO_ROOT, 'src-tauri', 'src', 'bridge.rs'), 'utf8');

  const openFn = sliceBetween(
    acpMod,
    'pub fn open(self: &Arc<Self>, session: &str) -> AcpReply',
    'pub fn prompt(',
    'src-tauri/src/acp/mod.rs open()',
  );
  assert.match(openFn, /LocalAdmissionAuthority::default\(\)\.start_session\(session\)/);
  assert.match(openFn, /"executionId"/);
  assert.match(openFn, /"session_started"/);

  assert.doesNotMatch(
    acpMod,
    /\bTcpListener\b|\baxum\b|\bhyper\b|\bwarp\b|\bactix\b/,
    'AcpRuntime must not run an inbound HTTP listener for Node callbacks',
  );

  assert.ok(bridgeRs.includes('"/api/host-control/session/start"'));
  assert.ok(bridgeRs.includes('"/api/host-control/acp-activity"'));
});

test('Frontend surface selector module exists and stays decoupled from backend and Tauri IPC', () => {
  const selectorPath = join(REPO_ROOT, 'src', 'lib', 'host-control-surface.ts');
  assert.equal(existsSync(selectorPath), true, 'src/lib/host-control-surface.ts must exist');

  const selector = readFileSync(selectorPath, 'utf8');
  assert.match(selector, /export function resolveWorkSurfaceMode\b/);
  assert.match(selector, /\bacp_desk\b/);
  assert.match(selector, /\bhost_control_preview\b/);
  assert.equal(selector.includes('/api/'), false, 'selector must contain no /api/ path strings');
  assert.doesNotMatch(selector, /@tauri-apps/);
});
