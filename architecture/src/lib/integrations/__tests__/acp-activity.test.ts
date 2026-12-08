import test from 'node:test';
import assert from 'node:assert/strict';
import { mapAcpActivity } from '../acp-activity.js';

const scope = {
  projectId: 'nous',
  sessionId: 'session-1',
  receivedAt: '2026-12-06T00:00:00.000Z',
};

const base = {
  executionId: 'desktop.exec.1',
  observationId: 'obs-1',
  harness: 'grok-build',
  label: 'Grok session',
};

test('a session start becomes a bounded lifecycle event with no message text', () => {
  const mapped = mapAcpActivity({ ...base, activity: 'session_started', status: 'running' }, scope);
  assert.equal(mapped.ok, true);
  if (!mapped.ok) return;
  assert.equal(mapped.envelope.source, 'acp-host');
  assert.equal(mapped.envelope.type, 'host:session:started');
  assert.equal(mapped.envelope.subject.type, 'host_execution');
  assert.equal(mapped.envelope.subject.id, 'desktop.exec.1');
  assert.equal(mapped.envelope.projectId, 'nous');
  assert.equal(mapped.envelope.payload.label, 'Grok session');
  assert.equal(mapped.envelope.payload.harness, 'grok-build');
  assert.equal(typeof mapped.envelope.payload.digest, 'string');
  assert.equal('text' in mapped.envelope.payload, false);
  assert.equal('prompt' in mapped.envelope.payload, false);
});

test('a tool observation keeps the tool name and drops any extra field', () => {
  const refused = mapAcpActivity({
    ...base,
    activity: 'tool_completed',
    toolName: 'read',
    label: 'Read adapter',
    outcome: 'succeeded',
    transcript: 'secret',
  }, scope);
  assert.deepEqual(refused, { ok: false, reason: 'invalid_activity' });

  const mapped = mapAcpActivity({
    ...base,
    activity: 'tool_completed',
    toolName: 'read',
    label: 'Read adapter',
    outcome: 'succeeded',
  }, scope);
  assert.equal(mapped.ok, true);
  if (!mapped.ok) return;
  assert.equal(mapped.envelope.type, 'host:tool:completed');
  assert.equal(mapped.envelope.payload.toolName, 'read');
});

test('a file observation rejects an absolute path', () => {
  const refused = mapAcpActivity({
    ...base,
    activity: 'file_changed',
    label: 'Edited file',
    path: '/home/user/secret.ts',
  }, scope);
  assert.deepEqual(refused, { ok: false, reason: 'invalid_activity' });

  const mapped = mapAcpActivity({
    ...base,
    activity: 'file_changed',
    label: 'Edited file',
    path: 'src/lib/api.ts',
  }, scope);
  assert.equal(mapped.ok, true);
  if (!mapped.ok) return;
  assert.equal(mapped.envelope.payload.path, 'src/lib/api.ts');
});

test('the same observation maps to the same idempotency key', () => {
  const first = mapAcpActivity({ ...base, activity: 'turn_completed', status: 'completed', byteCount: 12 }, scope);
  const second = mapAcpActivity({ ...base, activity: 'turn_completed', status: 'completed', byteCount: 12 }, scope);
  assert.equal(first.ok && second.ok, true);
  if (!first.ok || !second.ok) return;
  assert.equal(first.envelope.idempotencyKey, second.envelope.idempotencyKey);
});

test('agy and claude-code harnesses are accepted on session events while unallowed harnesses fail closed', () => {
  const agy = mapAcpActivity(
    { ...base, harness: 'agy', activity: 'session_started', status: 'running', activeSource: 'cli_login' },
    scope,
  );
  assert.equal(agy.ok, true);
  if (!agy.ok) return;
  assert.equal(agy.envelope.payload.harness, 'agy');
  assert.equal(agy.envelope.payload.activeSource, 'cli_login');

  const claude = mapAcpActivity(
    { ...base, harness: 'claude-code', activity: 'session_started', status: 'running', activeSource: 'cli_login' },
    scope,
  );
  assert.equal(claude.ok, true);
  if (!claude.ok) return;
  assert.equal(claude.envelope.payload.harness, 'claude-code');
  assert.equal(claude.envelope.payload.activeSource, 'cli_login');

  const refused = mapAcpActivity(
    { ...base, harness: 'unknown-harness', activity: 'session_started', status: 'running' },
    scope,
  );
  assert.deepEqual(refused, { ok: false, reason: 'invalid_activity' });
});

test('G6: permission_decided emits bounded facts only and refuses raw request material', () => {
  const ok = mapAcpActivity({
    ...base,
    activity: 'permission_decided',
    decision: 'denied',
    reasonCode: 'outside_workspace',
    toolKind: 'edit',
  }, scope);
  assert.equal(ok.ok, true);
  if (!ok.ok) return;
  assert.equal(ok.envelope.type, 'host:permission:decided');
  assert.equal(ok.envelope.payload.decision, 'denied');
  assert.equal(ok.envelope.payload.reasonCode, 'outside_workspace');
  assert.equal(ok.envelope.payload.toolKind, 'edit');
  assert.deepEqual(
    Object.keys(ok.envelope.payload).sort().filter((k) => /path|command|title|raw|option|text/i.test(k)),
    [],
  );

  for (const threadReason of ['thread_allow_granted', 'thread_allow_used', 'thread_allow_expired']) {
    const allowed = mapAcpActivity({
      ...base,
      activity: 'permission_decided',
      decision: 'allowed',
      reasonCode: threadReason,
      toolKind: 'read',
    }, scope);
    assert.equal(allowed.ok, true, `expected ${threadReason} to succeed`);
  }

  for (const extra of [
    { path: 'src/a.rs' },
    { command: 'rm -rf' },
    { title: 'x' },
    { rawInput: {} },
    { optionId: 'allow_once' },
    { toolCall: {} },
    { label: 'src/secret.ts' },
  ]) {
    const res = mapAcpActivity({
      ...base,
      activity: 'permission_decided',
      decision: 'allowed',
      reasonCode: 'inside_workspace',
      toolKind: 'read',
      ...extra,
    }, scope);
    assert.deepEqual(res, { ok: false, reason: 'invalid_activity' });
  }

  assert.deepEqual(
    mapAcpActivity({
      ...base,
      activity: 'permission_decided',
      decision: 'maybe',
      reasonCode: 'inside_workspace',
      toolKind: 'read',
    }, scope),
    { ok: false, reason: 'invalid_activity' },
  );
  assert.deepEqual(
    mapAcpActivity({
      ...base,
      activity: 'permission_decided',
      decision: 'allowed',
      reasonCode: 'invented_reason',
      toolKind: 'read',
    }, scope),
    { ok: false, reason: 'invalid_activity' },
  );
  assert.deepEqual(
    mapAcpActivity({
      ...base,
      activity: 'permission_decided',
      decision: 'allowed',
      reasonCode: 'inside_workspace',
      toolKind: 'arbitrary_kind',
    }, scope),
    { ok: false, reason: 'invalid_activity' },
  );
});

test('permission_policy_changed emits bounded policy update facts and refuses paths', () => {
  const ok = mapAcpActivity({
    ...base,
    activity: 'permission_policy_changed',
    label: 'Workspace auto allow toggled',
    decision: 'allowed',
    reasonCode: 'workspace_auto_allow_changed',
  }, scope);
  assert.equal(ok.ok, true);
  if (!ok.ok) return;
  assert.equal(ok.envelope.type, 'host:permission:policy_changed');
  assert.equal(ok.envelope.payload.decision, 'allowed');
  assert.equal(ok.envelope.payload.reasonCode, 'workspace_auto_allow_changed');

  const refused = mapAcpActivity({
    ...base,
    activity: 'permission_policy_changed',
    reasonCode: 'workspace_auto_allow_changed',
    path: '.env',
  }, scope);
  assert.deepEqual(refused, { ok: false, reason: 'invalid_activity' });
});

test('provider_fallback and activeSource preserve source kinds only and reject secrets or self-hops', () => {
  const ok = mapAcpActivity({
    ...base,
    harness: 'cursor-agent',
    activity: 'provider_fallback',
    fromHarness: 'grok-build',
    toHarness: 'cursor-agent',
    reasonCode: 'rate_limit',
    activeSource: 'keychain',
  }, scope);
  assert.equal(ok.ok, true);
  if (!ok.ok) return;
  assert.equal(ok.envelope.type, 'host:provider:fallback');
  assert.equal(ok.envelope.payload.fromHarness, 'grok-build');
  assert.equal(ok.envelope.payload.toHarness, 'cursor-agent');
  assert.equal(ok.envelope.payload.reasonCode, 'rate_limit');
  assert.equal(ok.envelope.payload.activeSource, 'keychain');

  const selfHop = mapAcpActivity({
    ...base,
    activity: 'provider_fallback',
    fromHarness: 'grok-build',
    toHarness: 'grok-build',
    reasonCode: 'rate_limit',
    activeSource: 'env',
  }, scope);
  assert.deepEqual(selfHop, { ok: false, reason: 'invalid_activity' });

  for (const badSource of ['XAI_API_KEY', 'sk-ant-fake-example-placeholder-12345', 'file']) {
    const res = mapAcpActivity({
      ...base,
      activity: 'session_started',
      activeSource: badSource,
    }, scope);
    assert.deepEqual(res, { ok: false, reason: 'invalid_activity' });
  }

  const wrongActivity = mapAcpActivity({
    ...base,
    activity: 'tool_completed',
    toolName: 'read',
    activeSource: 'env',
  }, scope);
  assert.deepEqual(wrongActivity, { ok: false, reason: 'invalid_activity' });
});

test('git SHAs, changed file counts, toolCategory, and grok watchdog turn_cancelled validate boundedly', () => {
  const sha = '0123456789abcdef0123456789abcdef01234567';
  const baseSha = 'fedcba9876543210fedcba9876543210fedcba98';
  const mapped = mapAcpActivity({
    ...base,
    activity: 'turn_completed',
    status: 'completed',
    outcome: 'succeeded',
    toolCategory: 'write',
    baseSha,
    headSha: sha.toUpperCase(),
    filesChangedCount: 3,
  }, scope);
  assert.equal(mapped.ok, true);
  if (!mapped.ok) return;
  assert.equal(mapped.envelope.payload.baseSha, baseSha);
  assert.equal(mapped.envelope.payload.headSha, sha);
  assert.equal(mapped.envelope.payload.filesChangedCount, 3);
  assert.equal(mapped.envelope.payload.toolCategory, 'write');

  const cancelled = mapAcpActivity({
    ...base,
    activity: 'turn_cancelled',
    outcome: 'blocked',
    reasonCode: 'grok_not_honoring_permissions',
  }, scope);
  assert.equal(cancelled.ok, true);
  if (!cancelled.ok) return;
  assert.equal(cancelled.envelope.payload.reasonCode, 'grok_not_honoring_permissions');

  assert.deepEqual(
    mapAcpActivity({ ...base, activity: 'turn_completed', headSha: 'not-a-sha' }, scope),
    { ok: false, reason: 'invalid_activity' },
  );
  assert.deepEqual(
    mapAcpActivity({ ...base, activity: 'turn_completed', filesChangedCount: -1 }, scope),
    { ok: false, reason: 'invalid_activity' },
  );
});

test('WP-04: Rust permission_decided and permission_policy_changed shapes pass fail-closed mapping and reject raw fields', () => {
  const decidedCases: Array<{
    decision: 'allowed' | 'denied';
    reasonCode: string;
    toolKind: 'read' | 'write' | 'command' | 'edit' | 'execute' | 'other';
    status: 'completed' | 'cancelled';
    label: string;
  }> = [
    { decision: 'allowed', reasonCode: 'inside_workspace', toolKind: 'read', status: 'completed', label: 'Permission decided' },
    { decision: 'denied', reasonCode: 'outside_workspace', toolKind: 'write', status: 'cancelled', label: 'Permission decided' },
    { decision: 'denied', reasonCode: 'path_escape', toolKind: 'edit', status: 'cancelled', label: 'Permission decided' },
    { decision: 'denied', reasonCode: 'unresolved_target', toolKind: 'command', status: 'cancelled', label: 'Permission decided' },
    { decision: 'denied', reasonCode: 'sensitive_file', toolKind: 'read', status: 'cancelled', label: 'Permission decided' },
    { decision: 'allowed', reasonCode: 'user_allowed', toolKind: 'execute', status: 'completed', label: 'Permission decided' },
    { decision: 'denied', reasonCode: 'user_denied', toolKind: 'command', status: 'cancelled', label: 'Permission decided' },
    { decision: 'denied', reasonCode: 'permission_timeout', toolKind: 'other', status: 'cancelled', label: 'Permission decided' },
    { decision: 'allowed', reasonCode: 'thread_allow_granted', toolKind: 'command', status: 'completed', label: 'Permission decided' },
    { decision: 'allowed', reasonCode: 'thread_allow_used', toolKind: 'command', status: 'completed', label: 'Permission decided' },
    { decision: 'denied', reasonCode: 'thread_allow_expired', toolKind: 'command', status: 'cancelled', label: 'Permission decided' },
  ];

  for (const item of decidedCases) {
    const mapped = mapAcpActivity({
      executionId: 'desktop.exec.1',
      activity: 'permission_decided',
      observationId: 'obs_wp04_1',
      harness: 'agy',
      label: item.label,
      decision: item.decision,
      reasonCode: item.reasonCode,
      toolKind: item.toolKind,
      status: item.status,
    }, scope);
    assert.equal(mapped.ok, true, `expected ${item.reasonCode} (${item.toolKind}) to map`);
    if (!mapped.ok) continue;
    assert.equal(mapped.envelope.type, 'host:permission:decided');
    assert.equal(mapped.envelope.payload.decision, item.decision);
    assert.equal(mapped.envelope.payload.reasonCode, item.reasonCode);
    assert.equal(mapped.envelope.payload.toolKind, item.toolKind);
    assert.equal(mapped.envelope.payload.status, item.status);
  }

  const policyCases: Array<{
    executionId: string;
    decision: 'allowed' | 'denied';
    reasonCode: string;
    label: string;
  }> = [
    { executionId: 'acp.policy', decision: 'allowed', reasonCode: 'policy_updated', label: 'Permission policy updated' },
    { executionId: 'desktop.exec.1', decision: 'denied', reasonCode: 'workspace_auto_allow_changed', label: 'Workspace auto allow changed' },
    { executionId: 'desktop.exec.1', decision: 'allowed', reasonCode: 'ask_pathless_changed', label: 'Ask pathless commands changed' },
    { executionId: 'acp.policy', decision: 'allowed', reasonCode: 'ask_all_writes_changed', label: 'Ask all writes changed' },
  ];

  for (const item of policyCases) {
    const mapped = mapAcpActivity({
      executionId: item.executionId,
      activity: 'permission_policy_changed',
      observationId: 'obs_wp04_policy',
      harness: 'cursor-agent',
      label: item.label,
      decision: item.decision,
      reasonCode: item.reasonCode,
      status: 'active',
    }, scope);
    assert.equal(mapped.ok, true, `expected ${item.reasonCode} to map`);
    if (!mapped.ok) continue;
    assert.equal(mapped.envelope.type, 'host:permission:policy_changed');
    assert.equal(mapped.envelope.payload.reasonCode, item.reasonCode);
    assert.equal(mapped.envelope.payload.status, 'active');
  }

  for (const forbiddenExtra of [
    { requestId: 'req-1' },
    { allowInThread: true },
    { target: 'src/lib/api.ts' },
    { options: [] },
    { optionId: 'allow_once' },
    { rawInput: { cmd: 'ls' } },
    { path: '.env' },
    { command: 'cat .env' },
    { title: 'Run shell command' },
    { toolName: 'bash' },
    { label: 'Permission decided src/lib/api.ts' },
    { label: 'Permission decided C:\\work\\a.rs' },
  ]) {
    assert.deepEqual(
      mapAcpActivity({
        executionId: 'desktop.exec.1',
        activity: 'permission_decided',
        observationId: 'obs_wp04_bad',
        harness: 'grok-build',
        label: 'Permission decided',
        decision: 'denied',
        reasonCode: 'unresolved_target',
        toolKind: 'command',
        status: 'cancelled',
        ...forbiddenExtra,
      }, scope),
      { ok: false, reason: 'invalid_activity' },
    );
  }
});
