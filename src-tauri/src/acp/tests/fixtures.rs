// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

#[cfg(test)]
use super::super::*;
pub(super) use super::super::thread_index::test_support::spawn_wp12_admission_server;

pub(in crate::acp) fn push_test_thread(runtime: &Arc<AcpRuntime>, execution_id: &str, acp_session_id: &str) {
    runtime.shared.runtime.lock().expect("acp threads").threads.push(Thread {
        execution_id: execution_id.into(),
        prior_execution_id: None,
        pending_continuity_handoff: None,
        acp_session_id: acp_session_id.into(),
        harness: "grok-build".into(),
        title: "New thread".into(),
        status: "running".into(),
        messages: Vec::new(),
        tools: Vec::new(),
        plan: Vec::new(),
        files: Vec::new(),
        opened_files: Vec::new(),
        edited_files: Vec::new(),
        base_sha: None,
        head_sha: None,
        thinking_active: false,
        thinking_ms: 0,
        thinking_started_at: None,
        config_options: Vec::new(),
        selected_model: None,
        selected_options: BTreeMap::new(),
        turn_index: 0,
        uses_modes: false,
        first_prompt_dispatched: false,
        k5_attached: false,
        k5_capsule_id: None,
        usage: String::new(),
        agent_bytes: 0,
        pending_stop_reason: None,
        queued_prompts: 0,
        unconsumed_user_prompt: None,
        consumed_prompt_message_id: None,
        active_prompt_rpc_id: None,
        watchdog_tripped: false,
        loading_session: false,
    });
}

#[cfg(unix)]
pub(in crate::acp) fn attach_echo_pipe(runtime: &Arc<AcpRuntime>) -> BufReader<std::process::ChildStdout> {
    let mut child = Command::new("cat")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn cat pipe");
    let stdin = child.stdin.take().expect("cat stdin");
    let stdout = child.stdout.take().expect("cat stdout");
    *runtime.shared.stdin.lock().expect("acp stdin") = Some(stdin);
    runtime.shared.runtime.lock().expect("acp child").child = Some(child);
    BufReader::new(stdout)
}

pub(super) fn assert_closed_permission_record(entry: &Value) {
    let obj = entry.as_object().expect("recorded JSON object");
    let allowed_keys: std::collections::BTreeSet<&str> = match obj
        .get("activity")
        .and_then(|v| v.as_str())
    {
        Some("permission_decided") => [
            "executionId",
            "activity",
            "observationId",
            "label",
            "harness",
            "decision",
            "reasonCode",
            "toolKind",
            "status",
        ]
        .into_iter()
        .collect(),
        Some("permission_policy_changed") => [
            "executionId",
            "activity",
            "observationId",
            "label",
            "harness",
            "decision",
            "reasonCode",
            "status",
        ]
        .into_iter()
        .collect(),
        other => panic!("unexpected recorded activity: {other:?}"),
    };
    let actual_keys: std::collections::BTreeSet<&str> =
        obj.keys().map(String::as_str).collect();
    assert_eq!(actual_keys, allowed_keys, "closed key set violated: {entry}");
}

#[cfg(unix)]
pub(super) fn write_mock_acp_harness_script(dir: &Path, name: &str, mode: &str) -> PathBuf {
    use std::os::unix::fs::PermissionsExt;

    let script_path = dir.join(name);
    let log_path = dir.join(format!("{name}.methods.log"));
    let env_log_path = dir.join(format!("{name}.env.json"));
    let body = format!(
        r#"#!/usr/bin/env node
const fs = require('fs');
const readline = require('readline');
const mode = {mode:?};
const logPath = {log_lit:?};
const envPath = {env_lit:?};
fs.writeFileSync(envPath, JSON.stringify({{
  XAI_API_KEY: process.env.XAI_API_KEY ?? null,
  CURSOR_API_KEY: process.env.CURSOR_API_KEY ?? null,
  GEMINI_API_KEY: process.env.GEMINI_API_KEY ?? null,
  NOUS_K2_JEV_TOKEN: process.env.NOUS_K2_JEV_TOKEN ?? null,
}}));
function send(obj) {{
  fs.writeSync(1, JSON.stringify(obj) + '\n');
}}
const rl = readline.createInterface({{ input: process.stdin, crlfDelay: Infinity }});
let sessionCount = 0;
let promptCount = 0;
let activePromptId = null;
let activePromptSid = null;
const runCountPath = logPath + '.runs';
let runNumber = 1;
try {{
  runNumber = Number(fs.readFileSync(runCountPath, 'utf8') || '0') + 1;
}} catch {{}}
fs.writeFileSync(runCountPath, String(runNumber));

rl.on('line', (line) => {{
  if (!line.trim()) return;
  let msg;
  try {{ msg = JSON.parse(line); }} catch {{ return; }}
  const method = msg.method;
  if (typeof method === 'string') {{
fs.appendFileSync(logPath, method + ':' + JSON.stringify(msg.params || {{}}) + '\n');
  }} else if (msg.id !== undefined && msg.result) {{
fs.appendFileSync(logPath, 'reply:' + msg.id + ':' + JSON.stringify(msg.result) + '\n');
  }}
  if (method === 'initialize') {{
send({{ jsonrpc: '2.0', id: msg.id, result: {{ protocolVersion: 1, authMethods: [{{ id: 'cursor_login' }}, {{ id: 'oauth-personal' }}, {{ id: 'cached_token' }}] }} }});
  }} else if (method === 'authenticate') {{
send({{ jsonrpc: '2.0', id: msg.id, result: {{}} }});
  }} else if (method === 'session/new') {{
sessionCount += 1;
const sid = mode + '-sess-' + sessionCount;
const opts = mode.startsWith('agy')
  ? [{{
      id: 'model', name: 'Model', category: 'model', type: 'select',
      currentValue: mode === 'agy_claude_only' ? 'claude-sonnet-4' : 'gemini-2.5-pro',
      options: mode === 'agy_claude_only'
        ? [{{ value: 'claude-sonnet-4', name: 'Claude Sonnet 4' }}]
        : [
            {{ value: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro' }},
            {{ value: 'claude-sonnet-4', name: 'Claude Sonnet 4' }}
          ]
    }}]
  : [{{
      id: 'model', name: 'Model', category: 'model', type: 'select',
      currentValue: 'composer-1',
      options: [{{ value: 'composer-1', name: 'Composer 1' }}]
    }}];
send({{ jsonrpc: '2.0', id: msg.id, result: {{ sessionId: sid, configOptions: opts }} }});
  }} else if (method === 'session/load') {{
const sid = (msg.params && msg.params.sessionId) || 'loaded-sess';
if (mode === 'ignore_cancel_new_only') {{
  send({{ jsonrpc: '2.0', id: msg.id, error: {{ code: -32601, message: 'method_not_found' }} }});
}} else {{
  send({{ jsonrpc: '2.0', id: msg.id, result: {{ sessionId: sid }} }});
}}
  }} else if (method === 'session/set_config_option') {{
send({{ jsonrpc: '2.0', id: msg.id, result: {{}} }});
  }} else if (method === 'session/cancel') {{
if (mode === 'idle_honor_cancel' && activePromptId !== null) {{
  const pid = activePromptId;
  activePromptId = null;
  send({{ jsonrpc: '2.0', id: pid, result: {{ stopReason: 'cancelled' }} }});
}} else if (mode === 'cancel_with_late_leaks' && activePromptId !== null) {{
  const pid = activePromptId;
  const sid = activePromptSid;
  activePromptId = null;
  send({{ jsonrpc: '2.0', id: pid, result: {{ stopReason: 'cancelled' }} }});
  // Emit late updates immediately after cancelled response to test isolation.
  send({{ jsonrpc: '2.0', method: 'session/update', params: {{ sessionId: sid, update: {{ sessionUpdate: 'agent_thought_chunk', messageId: 'm1-thought', content: {{ type: 'text', text: ' LATE-THOUGHT-LEAK' }} }} }} }});
  send({{ jsonrpc: '2.0', method: 'session/update', params: {{ sessionId: sid, update: {{ sessionUpdate: 'agent_message_chunk', messageId: 'm1-msg', content: {{ type: 'text', text: 'LATE-MSG-LEAK' }} }} }} }});
  send({{ jsonrpc: '2.0', method: 'session/update', params: {{ sessionId: sid, update: {{ sessionUpdate: 'tool_call', toolCallId: 't1-late', kind: 'execute', title: 'Zombie tool', status: 'running' }} }} }});
}} else if (mode === 'permission_then_cancel' && activePromptId !== null) {{
  const pid = activePromptId;
  activePromptId = null;
  setTimeout(() => {{
    send({{ jsonrpc: '2.0', id: pid, result: {{ stopReason: 'cancelled' }} }});
  }}, 60);
}} else if (mode === 'queued_cancel_honor' && activePromptId !== null) {{
  const pid = activePromptId;
  activePromptId = null;
  send({{ jsonrpc: '2.0', id: pid, result: {{ stopReason: 'cancelled' }} }});
}} else if (mode === 'agy_long_id_leaks' && activePromptId !== null) {{
  const pid = activePromptId;
  activePromptId = null;
  send({{ jsonrpc: '2.0', id: pid, result: {{ stopReason: 'cancelled' }} }});
}} else if (mode === 'cancel_races_end_turn' && activePromptId !== null) {{
  const pid = activePromptId;
  const sid = activePromptSid;
  activePromptId = null;
  // Simulate an in-flight failed tool update + end_turn racing after Stop closed updates.
  send({{ jsonrpc: '2.0', method: 'session/update', params: {{ sessionId: sid, update: {{ sessionUpdate: 'tool_call_update', toolCallId: 'race-tool-1', status: 'failed' }} }} }});
  send({{ jsonrpc: '2.0', id: pid, result: {{ stopReason: 'end_turn' }} }});
}}
  }} else if (method === 'session/prompt') {{
promptCount += 1;
const sid = (msg.params && msg.params.sessionId) || 'sess';
activePromptId = msg.id;
activePromptSid = sid;
if (mode === 'fail_always') {{
  activePromptId = null;
  send({{ jsonrpc: '2.0', id: msg.id, error: {{ code: -32001, message: 'rate_limit' }} }});
}} else if (mode === 'progress_multi_step') {{
  const steps = [
    () => send({{ jsonrpc: '2.0', method: 'session/update', params: {{ sessionId: sid, update: {{ sessionUpdate: 'agent_thought_chunk', messageId: 'th-1', content: {{ type: 'text', text: 'Thinking step 1...' }} }} }} }}),
    () => send({{ jsonrpc: '2.0', method: 'session/update', params: {{ sessionId: sid, update: {{ sessionUpdate: 'tool_call', toolCallId: 'tool-build', kind: 'execute', title: 'Run cargo test', status: 'in_progress' }} }} }}),
    () => send({{ jsonrpc: '2.0', method: 'session/update', params: {{ sessionId: sid, update: {{ sessionUpdate: 'tool_call_update', toolCallId: 'tool-build', status: 'completed' }} }} }}),
    () => send({{ jsonrpc: '2.0', method: 'session/update', params: {{ sessionId: sid, update: {{ sessionUpdate: 'plan', entries: [{{ content: 'Verify build', status: 'in_progress' }}] }} }} }}),
    () => send({{ jsonrpc: '2.0', method: 'session/update', params: {{ sessionId: sid, update: {{ sessionUpdate: 'usage_update', used: 1200, size: 10000 }} }} }}),
    () => send({{ jsonrpc: '2.0', method: 'session/update', params: {{ sessionId: sid, update: {{ sessionUpdate: 'tool_call', toolCallId: 'tool-still-open', kind: 'read', title: 'Read src/lib.rs', status: 'running' }} }} }}),
    () => send({{ jsonrpc: '2.0', method: 'session/update', params: {{ sessionId: sid, update: {{ sessionUpdate: 'agent_message_chunk', messageId: 'm-ok', content: {{ type: 'text', text: 'Long turn succeeded' }} }} }} }}),
    () => {{ activePromptId = null; send({{ jsonrpc: '2.0', id: msg.id, result: {{ stopReason: 'end_turn' }} }}); }},
  ];
  steps.forEach((fn, idx) => setTimeout(fn, 25 * (idx + 1)));
}} else if (mode === 'idle_honor_cancel') {{
  send({{ jsonrpc: '2.0', method: 'session/update', params: {{ sessionId: sid, update: {{ sessionUpdate: 'tool_call', toolCallId: 'idle-tool-1', kind: 'execute', title: 'Stalled build', status: 'running' }} }} }});
}} else if (mode === 'ignore_cancel_once' || mode === 'ignore_cancel_new_only') {{
  if (runNumber === 1) {{
    send({{ jsonrpc: '2.0', method: 'session/update', params: {{ sessionId: sid, update: {{ sessionUpdate: 'tool_call', toolCallId: 'hung-tool-1', kind: 'execute', title: 'Wedged tool', status: 'in_progress' }} }} }});
    // Intentionally ignore session/cancel forever on run 1.
  }} else {{
    activePromptId = null;
    send({{ jsonrpc: '2.0', method: 'session/update', params: {{ sessionId: sid, update: {{ sessionUpdate: 'agent_message_chunk', messageId: 'm-recovered', content: {{ type: 'text', text: 'recovered-turn-reply' }} }} }} }});
    send({{ jsonrpc: '2.0', id: msg.id, result: {{ stopReason: 'end_turn' }} }});
  }}
}} else if (mode === 'cancel_with_late_leaks') {{
  if (promptCount === 1) {{
    send({{ jsonrpc: '2.0', method: 'session/update', params: {{ sessionId: sid, update: {{ sessionUpdate: 'agent_thought_chunk', messageId: 'm1-thought', content: {{ type: 'text', text: 'Turn 1 thought' }} }} }} }});
    send({{ jsonrpc: '2.0', method: 'session/update', params: {{ sessionId: sid, update: {{ sessionUpdate: 'tool_call', toolCallId: 't1-open', kind: 'edit', title: 'Edit app.rs', status: 'in_progress' }} }} }});
  }} else {{
    // Before sending Turn 2's real reply, attempt to inject stale updates from Turn 1.
    send({{ jsonrpc: '2.0', method: 'session/update', params: {{ sessionId: sid, update: {{ sessionUpdate: 'tool_call_update', toolCallId: 't1-open', status: 'running' }} }} }});
    send({{ jsonrpc: '2.0', method: 'session/update', params: {{ sessionId: sid, update: {{ sessionUpdate: 'agent_thought_chunk', messageId: 'm1-thought', content: {{ type: 'text', text: ' STALE-T1-THOUGHT' }} }} }} }});
    send({{ jsonrpc: '2.0', method: 'session/update', params: {{ sessionId: sid, update: {{ sessionUpdate: 'agent_message_chunk', messageId: 'm2-reply', content: {{ type: 'text', text: 'clean-turn-2' }} }} }} }});
    activePromptId = null;
    send({{ jsonrpc: '2.0', id: msg.id, result: {{ stopReason: 'end_turn' }} }});
  }}
}} else if (mode === 'permission_then_cancel') {{
  send({{ jsonrpc: '2.0', method: 'session/update', params: {{ sessionId: sid, update: {{ sessionUpdate: 'tool_call', toolCallId: 'cmd-perm-1', kind: 'command', title: 'Run cargo test', status: 'running' }} }} }});
  send({{ jsonrpc: '2.0', id: 777, method: 'session/request_permission', params: {{ sessionId: sid, toolCall: {{ kind: 'command', title: 'Run cargo test', rawInput: {{ command: 'cargo test' }} }}, options: [{{ optionId: 'allow_once', kind: 'allow_once' }}, {{ optionId: 'reject_once', kind: 'reject_once' }}] }} }});
}} else if (mode === 'queued_cancel_honor') {{
  // Wait for session/cancel which must arrive strictly after this session/prompt.
}} else if (mode === 'agy_long_id_leaks') {{
  const id1 = 'call-12345678-1234-1234-1234-1234567890ab-composer_call_abcdef01-2345-6789-abcd-ef0123456789';
  const id2 = 'call-22222222-2222-2222-2222-222222222222-composer_call_bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
  if (promptCount === 1) {{
    send({{ jsonrpc: '2.0', method: 'session/update', params: {{ sessionId: sid, update: {{ sessionUpdate: 'tool_call', toolCallId: id1, kind: 'edit', title: 'Edit src/lib.rs', status: 'in_progress', locations: [{{ path: 'src/lib.rs' }}] }} }} }});
    // Partial update omitting kind/title must merge into the same 92-char row.
    send({{ jsonrpc: '2.0', method: 'session/update', params: {{ sessionId: sid, update: {{ sessionUpdate: 'tool_call_update', toolCallId: id1, status: 'in_progress' }} }} }});
  }} else {{
    // Attempt late stale update for Turn 1's 92-char toolCallId.
    send({{ jsonrpc: '2.0', method: 'session/update', params: {{ sessionId: sid, update: {{ sessionUpdate: 'tool_call_update', toolCallId: id1, status: 'running' }} }} }});
    send({{ jsonrpc: '2.0', method: 'session/update', params: {{ sessionId: sid, update: {{ sessionUpdate: 'tool_call', toolCallId: id2, kind: 'edit', title: 'Edit src/main.rs', status: 'in_progress', locations: [{{ path: 'src/main.rs' }}] }} }} }});
    send({{ jsonrpc: '2.0', method: 'session/update', params: {{ sessionId: sid, update: {{ sessionUpdate: 'tool_call_update', toolCallId: id2, status: 'completed' }} }} }});
    send({{ jsonrpc: '2.0', method: 'session/update', params: {{ sessionId: sid, update: {{ sessionUpdate: 'agent_message_chunk', messageId: 'm2-agy', content: {{ type: 'text', text: 'agy-long-id-turn-2' }} }} }} }});
    activePromptId = null;
    send({{ jsonrpc: '2.0', id: msg.id, result: {{ stopReason: 'end_turn' }} }});
  }}
}} else if (mode === 'cancel_races_end_turn') {{
  send({{ jsonrpc: '2.0', method: 'session/update', params: {{ sessionId: sid, update: {{ sessionUpdate: 'tool_call', toolCallId: 'race-tool-1', kind: 'edit', title: 'Edit src/race.rs', status: 'in_progress', locations: [{{ path: 'src/race.rs' }}] }} }} }});
}} else if (mode === 'exit_while_idle_once') {{
  activePromptId = null;
  if (runNumber === 1) {{
    send({{ jsonrpc: '2.0', method: 'session/update', params: {{ sessionId: sid, update: {{ sessionUpdate: 'agent_message_chunk', messageId: 'm-idle-1', content: {{ type: 'text', text: 'turn-1-before-crash' }} }} }} }});
    send({{ jsonrpc: '2.0', id: msg.id, result: {{ stopReason: 'end_turn' }} }});
    setTimeout(() => process.exit(0), 25);
  }} else {{
    send({{ jsonrpc: '2.0', method: 'session/update', params: {{ sessionId: sid, update: {{ sessionUpdate: 'agent_message_chunk', messageId: 'm-idle-2', content: {{ type: 'text', text: 'recovered-after-idle-exit' }} }} }} }});
    send({{ jsonrpc: '2.0', id: msg.id, result: {{ stopReason: 'end_turn' }} }});
  }}
}} else if (mode === 'sleep_jump_then_finish') {{
  send({{ jsonrpc: '2.0', method: 'session/update', params: {{ sessionId: sid, update: {{ sessionUpdate: 'tool_call', toolCallId: 'sleep-tool-1', kind: 'read', title: 'Read src/lib.rs', status: 'running' }} }} }});
  setTimeout(() => {{
    if (activePromptId === msg.id) {{
      activePromptId = null;
      send({{ jsonrpc: '2.0', method: 'session/update', params: {{ sessionId: sid, update: {{ sessionUpdate: 'agent_message_chunk', messageId: 'm-wake', content: {{ type: 'text', text: 'survived-host-sleep' }} }} }} }});
      send({{ jsonrpc: '2.0', id: msg.id, result: {{ stopReason: 'end_turn' }} }});
    }}
  }}, 90);
}} else {{
  activePromptId = null;
  send({{
    jsonrpc: '2.0',
    method: 'session/update',
    params: {{
      sessionId: sid,
      update: {{
        sessionUpdate: 'agent_message_chunk',
        messageId: 'm-' + mode + '-' + promptCount,
        content: {{ type: 'text', text: 'reply-from-' + mode }}
      }}
    }}
  }});
  send({{ jsonrpc: '2.0', id: msg.id, result: {{ stopReason: 'end_turn' }} }});
}}
  }} else if (msg.id !== undefined) {{
send({{ jsonrpc: '2.0', id: msg.id, result: {{}} }});
  }}
}});
"#,
        mode = mode,
        log_lit = log_path.to_string_lossy(),
        env_lit = env_log_path.to_string_lossy(),
    );
    std::fs::write(&script_path, body).unwrap();
    let mut perms = std::fs::metadata(&script_path).unwrap().permissions();
    perms.set_mode(0o755);
    std::fs::set_permissions(&script_path, perms).unwrap();
    script_path
}
