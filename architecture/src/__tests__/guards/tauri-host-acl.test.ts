// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/**
 * Tauri host command ACL & CUT-3 V1 PTY command tombstone guard.
 *
 * Registration (`nous-host.rs`), permission manifest (`build.rs`), and webview
 * capability grant (`capabilities/operator.json`) are three separate facts in
 * Tauri v2. This guard asserts all three stay aligned for every kept host
 * command invoked by `src/lib/desktop-api-transport.ts`, and ensures removed
 * V1 PTY commands stay absent across all three surfaces.
 */
const REPO_ROOT = normalize(join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..'));
const read = (...parts: string[]) => readFileSync(join(REPO_ROOT, ...parts), 'utf8');

const REMOVED_V1_PTY_COMMANDS = [
  'host_control',
  'host_epoch',
  'host_terminal_reply',
  'host_session_start',
] as const;

test('every active kept host command the renderer invokes is declared to the host ACL, and removed V1 PTY commands stay absent', () => {
  const transport = read('src', 'lib', 'desktop-api-transport.ts');
  const invoked = new Set(Array.from(transport.matchAll(/invoke\(['"]([a-z_]+)['"]/g), (m) => m[1]));
  assert.ok(invoked.has('host_session_bootstrap'), 'desktop bootstrap must still call host_session_bootstrap');
  assert.ok(invoked.has('host_api_read'), 'desktop reads must still call host_api_read');

  const manifest = read('src-tauri', 'build.rs');
  const capability = read('src-tauri', 'capabilities', 'operator.json');
  const bin = read('src-tauri', 'src', 'bin', 'nous-host.rs');

  const handlerStart = bin.indexOf('tauri::generate_handler![');
  const handlerEnd = bin.indexOf('];', handlerStart);
  assert.ok(handlerStart >= 0 && handlerEnd > handlerStart, 'nous-host.rs must declare tauri::generate_handler![]');
  const handlerBlock = bin.slice(handlerStart, handlerEnd);

  for (const command of invoked) {
    assert.match(bin, new RegExp(`fn ${command}\\b`),
      `${command} has no handler in src-tauri/src/bin/nous-host.rs`);
    assert.match(handlerBlock, new RegExp(`\\b${command}\\b`),
      `${command} is not registered in tauri::generate_handler![]`);
    assert.ok(manifest.includes(`"${command}"`),
      `${command} is not in src-tauri/build.rs, so its Tauri permission is never generated`);
    assert.ok(capability.includes(`"allow-${command.replace(/_/g, '-')}"`),
      `${command} is not granted in src-tauri/capabilities/operator.json, so every call is refused`);
  }

  for (const removed of REMOVED_V1_PTY_COMMANDS) {
    assert.doesNotMatch(bin, new RegExp(`fn ${removed}\\b`),
      `removed V1 PTY command ${removed} must not have a handler`);
    assert.doesNotMatch(handlerBlock, new RegExp(`\\b${removed}\\b`),
      `removed V1 PTY command ${removed} must not stay registered in generate_handler![]`);
    assert.equal(manifest.includes(`"${removed}"`), false,
      `removed V1 PTY command ${removed} must not stay in src-tauri/build.rs`);
    assert.equal(capability.includes(`"allow-${removed.replace(/_/g, '-')}"`), false,
      `removed V1 PTY command ${removed} must not stay granted in src-tauri/capabilities/operator.json`);
  }
});
