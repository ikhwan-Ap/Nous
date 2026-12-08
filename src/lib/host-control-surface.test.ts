import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  resolveWorkSurfaceMode,
  type WorkPrimarySurface,
  type WorkSurfaceMode,
  type WorkSurfaceModeInput,
} from './host-control-surface';

const HERE = dirname(fileURLToPath(import.meta.url));

test('Tauri chat mode selects acp_desk, hides the legacy composer, and keeps PTY diagnostics collapsed by default', () => {
  const input: WorkSurfaceModeInput = { isTauri: true, canvas: 'chat' };
  const mode: WorkSurfaceMode = resolveWorkSurfaceMode(input);
  const expectedPrimary: WorkPrimarySurface = 'acp_desk';

  assert.deepEqual(mode, {
    primarySurface: expectedPrimary,
    mountDiagnosticsPane: false,
    hideLegacyComposer: true,
  });
  assert.equal(Object.isFrozen(mode), true);

  assert.deepEqual(
    resolveWorkSurfaceMode({ isTauri: true, canvas: 'chat', showDiagnostics: false }),
    {
      primarySurface: 'acp_desk',
      mountDiagnosticsPane: false,
      hideLegacyComposer: true,
    },
  );
});

test('Tauri chat mode mounts the PTY diagnostics pane only when showDiagnostics is true', () => {
  const mode = resolveWorkSurfaceMode({
    isTauri: true,
    canvas: 'chat',
    showDiagnostics: true,
  });
  assert.deepEqual(mode, {
    primarySurface: 'acp_desk',
    mountDiagnosticsPane: true,
    hideLegacyComposer: true,
  });
});

test('Tauri browser canvas unmounts PTY diagnostics and keeps the legacy composer hidden', () => {
  for (const canvas of ['browser', '  BROWSER  ']) {
    const mode = resolveWorkSurfaceMode({
      isTauri: true,
      canvas,
      showDiagnostics: true,
    });
    assert.deepEqual(mode, {
      primarySurface: 'acp_desk',
      mountDiagnosticsPane: false,
      hideLegacyComposer: true,
    });
  }
});

test('Web preview chat mode stays host_control_preview, preserves the legacy composer, and never mounts Tauri PTY diagnostics', () => {
  for (const showDiagnostics of [undefined, false, true] as const) {
    const mode = resolveWorkSurfaceMode({
      isTauri: false,
      canvas: 'chat',
      showDiagnostics,
    });
    assert.deepEqual(mode, {
      primarySurface: 'host_control_preview',
      mountDiagnosticsPane: false,
      hideLegacyComposer: false,
    });
  }
});

test('Web preview browser canvas stays host_control_preview and hides the legacy composer overlay', () => {
  const mode = resolveWorkSurfaceMode({ isTauri: false, canvas: 'browser' });
  assert.deepEqual(mode, {
    primarySurface: 'host_control_preview',
    mountDiagnosticsPane: false,
    hideLegacyComposer: true,
  });
});

test('Selector module remains pure, synchronous, and free of host route literals', () => {
  const source = readFileSync(join(HERE, 'host-control-surface.ts'), 'utf8');
  assert.equal(source.includes('/api/'), false, 'selector must stay route-free');
  assert.doesNotMatch(source, /\bfetch\b|@tauri-apps|\breact\b/i);
});
