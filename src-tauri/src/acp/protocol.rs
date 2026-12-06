//! ACP JSON-RPC framing, path normalization, tool classification, and permission helpers.

use super::{AcpRuntime, Message};
use serde_json::{json, Value};
use std::io::Write;
use std::path::Path;
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::Arc;
use std::time::Duration;

pub(in crate::acp) const MESSAGE_LIMIT: usize = 48;
pub(in crate::acp) const TEXT_LIMIT: usize = 8_000;

impl AcpRuntime {
    pub(in crate::acp) fn request(
        self: &Arc<Self>,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> Result<Value, String> {
        let id = {
            let mut next = self.shared.next_id.lock().expect("acp id");
            let id = *next;
            *next += 1;
            id
        };
        let (sender, receiver): (Sender<Value>, Receiver<Value>) = mpsc::channel();
        self.shared
            .pending
            .lock()
            .expect("acp pending")
            .insert(id, sender);
        let line = json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params });
        if self.write_line(&line.to_string()).is_err() {
            self.shared
                .pending
                .lock()
                .expect("acp pending")
                .remove(&id);
            return Err("not_running".into());
        }
        match receiver.recv_timeout(timeout) {
            Ok(value) => {
                if value.get("error").is_some() {
                    Err("harness_refused".into())
                } else {
                    Ok(value.get("result").cloned().unwrap_or(json!({})))
                }
            }
            Err(_) => {
                self.shared
                    .pending
                    .lock()
                    .expect("acp pending")
                    .remove(&id);
                Err("harness_timeout".into())
            }
        }
    }

    pub(in crate::acp) fn notify(&self, method: &str, params: Value) -> Result<(), ()> {
        let line = json!({ "jsonrpc": "2.0", "method": method, "params": params });
        self.write_line(&line.to_string())
    }

    pub(in crate::acp) fn write_line(&self, line: &str) -> Result<(), ()> {
        let mut stdin = self.shared.stdin.lock().expect("acp stdin");
        let stdin = stdin.as_mut().ok_or(())?;
        stdin.write_all(line.as_bytes()).map_err(|_| ())?;
        stdin.write_all(b"\n").map_err(|_| ())?;
        stdin.flush().map_err(|_| ())
    }

    pub(in crate::acp) fn on_line(self: &Arc<Self>, line: &str) {
        let Ok(message) = serde_json::from_str::<Value>(line) else {
            return;
        };
        if message.get("method").is_some() && message.get("id").is_some() {
            self.answer_agent(&message);
            return;
        }
        if let Some(id) = message.get("id").and_then(|value| value.as_i64()) {
            if let Some(sender) = self
                .shared
                .pending
                .lock()
                .expect("acp pending")
                .remove(&id)
            {
                let _ = sender.send(message);
            }
            return;
        }
        if message.get("method").and_then(|value| value.as_str()) != Some("session/update") {
            return;
        }
        let Some(update) = message.pointer("/params/update") else {
            return;
        };
        let session_id = message
            .pointer("/params/sessionId")
            .and_then(|value| value.as_str())
            .unwrap_or("");
        self.apply_update(session_id, update);
    }

    fn answer_agent(&self, message: &Value) {
        let method = message
            .get("method")
            .and_then(|value| value.as_str())
            .unwrap_or("");
        let id = message.get("id").cloned().unwrap_or(Value::Null);
        let result = if method == "session/request_permission" {
            let params = message.get("params").unwrap_or(&Value::Null);
            let session_id = params
                .get("sessionId")
                .and_then(|value| value.as_str())
                .unwrap_or("");
            let title = params
                .pointer("/toolCall/title")
                .or_else(|| params.get("title"))
                .and_then(|value| value.as_str())
                .unwrap_or("Permission");
            let cwd = self.shared.meta.lock().expect("acp meta").cwd.clone();
            let (result, decision) = permission_result(params, &cwd);
            if let Some(execution_id) = self.execution_for_session(session_id) {
                self.emit(json!({
                    "executionId": execution_id,
                    "kind": "permission",
                    "title": clip(title, 80),
                    "decision": decision,
                    "status": "completed",
                }));
            }
            result
        } else {
            self.write_line(
                &json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "error": { "code": -32601, "message": "method_not_supported" }
                })
                .to_string(),
            )
            .ok();
            return;
        };
        let _ = self.write_line(&json!({ "jsonrpc": "2.0", "id": id, "result": result }).to_string());
    }
}

pub(in crate::acp) fn push_message(messages: &mut Vec<Message>, role: &str, text: &str) {
    if let Some(last) = messages.last_mut() {
        if last.role == role && last.text.len() < TEXT_LIMIT {
            last.text.push_str(text);
            if last.text.len() > TEXT_LIMIT {
                let mut end = TEXT_LIMIT;
                while !last.text.is_char_boundary(end) {
                    end -= 1;
                }
                last.text.truncate(end);
            }
            return;
        }
    }
    messages.push(Message {
        role: role.to_string(),
        text: clip(text, TEXT_LIMIT),
    });
    if messages.len() > MESSAGE_LIMIT {
        let extra = messages.len() - MESSAGE_LIMIT;
        messages.drain(0..extra);
    }
}

pub(in crate::acp) fn clip(value: &str, max: usize) -> String {
    value.chars().take(max).collect()
}

pub(in crate::acp) fn classify_tool_category(name: &str) -> &'static str {
    match name.trim().to_ascii_lowercase().as_str() {
        "read" | "view" | "grep" | "glob" | "search" | "list" => "read",
        "edit" | "write" | "delete" | "move" => "write",
        "bash" | "shell" | "terminal" | "execute" => "command",
        _ => "other",
    }
}

pub(in crate::acp) fn tool_target(update: &Value, cwd: &Path) -> String {
    if let Some(path) = relative_location(update, cwd) {
        return path;
    }
    let command = update
        .pointer("/rawInput/command")
        .or_else(|| update.pointer("/rawInput/cmd"))
        .and_then(|value| value.as_str())
        .unwrap_or("");
    let first = command.split_whitespace().next().unwrap_or("");
    if first.is_empty() || first.contains('/') || first.len() > 40 {
        return String::new();
    }
    first.to_string()
}

fn windows_drive(path: &str) -> Option<(u8, &str)> {
    let bytes = path.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        Some((bytes[0].to_ascii_lowercase(), &path[2..]))
    } else {
        None
    }
}

fn strip_slash_prefix(raw: &str, cwd: &str) -> Option<String> {
    let cwd_trimmed = cwd.trim_end_matches('/');
    let rel = if cwd_trimmed.is_empty() {
        raw.strip_prefix('/')?
    } else {
        raw.strip_prefix(cwd_trimmed)?.strip_prefix('/')?
    };
    Some(rel.to_string())
}

fn validate_relative(rel: &str) -> Option<String> {
    let rel = rel.strip_prefix("./").unwrap_or(rel);
    if rel.is_empty()
        || rel.len() > 240
        || rel.starts_with('/')
        || windows_drive(rel).is_some()
        || rel
            .split('/')
            .any(|seg| seg.is_empty() || seg == "." || seg == "..")
    {
        return None;
    }
    Some(rel.to_string())
}

/// Normalize a tool path relative to `cwd`.
///
/// Accepts workspace-relative paths as well as absolute paths contained inside
/// `cwd` (via lexical prefix or `canonicalize()` when present on disk).
/// Rejects `..`, empty segments, overlong outputs, UNC/cross-drive Windows
/// paths, and paths or symlinks escaping `cwd`.
pub(in crate::acp) fn normalize_workspace_path(raw: &str, cwd: &Path) -> Option<String> {
    if raw.is_empty() || raw.len() > 4096 || raw.contains('\0') {
        return None;
    }
    let raw_norm = raw.replace('\\', "/");
    if raw_norm.starts_with("//") || raw_norm.split('/').any(|seg| seg == "..") {
        return None;
    }
    let cwd_norm = cwd.to_string_lossy().replace('\\', "/");

    if let Some((raw_drive, raw_rest)) = windows_drive(&raw_norm) {
        if !raw_rest.starts_with('/') {
            return None;
        }
        let (cwd_drive, cwd_rest) = windows_drive(&cwd_norm)?;
        if raw_drive != cwd_drive || !cwd_rest.starts_with('/') {
            return None;
        }
        let rel = strip_slash_prefix(raw_rest, cwd_rest)?;
        return validate_relative(&rel);
    }

    if windows_drive(&cwd_norm).is_some() && raw_norm.starts_with('/') {
        return None;
    }

    if raw_norm.starts_with('/') {
        let raw_path = Path::new(raw);
        if std::fs::symlink_metadata(cwd).is_ok() && std::fs::symlink_metadata(raw_path).is_ok() {
            let canon_cwd = std::fs::canonicalize(cwd).ok()?;
            let canon_raw = std::fs::canonicalize(raw_path).ok()?;
            let stripped = canon_raw.strip_prefix(&canon_cwd).ok()?;
            let rel = stripped.to_string_lossy().replace('\\', "/");
            return validate_relative(&rel);
        }
        if !cwd_norm.starts_with('/') {
            return None;
        }
        let stripped = Path::new(&raw_norm).strip_prefix(Path::new(&cwd_norm)).ok()?;
        let rel = stripped.to_string_lossy().replace('\\', "/");
        return validate_relative(&rel);
    }

    let rel = validate_relative(&raw_norm)?;
    let joined = cwd.join(&rel);
    if std::fs::symlink_metadata(cwd).is_ok() && std::fs::symlink_metadata(&joined).is_ok() {
        let canon_cwd = std::fs::canonicalize(cwd).ok()?;
        let canon_joined = std::fs::canonicalize(&joined).ok()?;
        let stripped = canon_joined.strip_prefix(&canon_cwd).ok()?;
        let canon_rel = stripped.to_string_lossy().replace('\\', "/");
        return validate_relative(&canon_rel);
    }
    Some(rel)
}

pub(in crate::acp) fn relative_location(update: &Value, cwd: &Path) -> Option<String> {
    let raw = update
        .pointer("/locations/0/path")
        .or_else(|| update.pointer("/rawInput/path"))
        .and_then(|value| value.as_str())?;
    normalize_workspace_path(raw, cwd)
}

pub(in crate::acp) fn permission_result(params: &Value, cwd: &Path) -> (Value, &'static str) {
    let allow = permission_path(params)
        .map(|path| path_in_workspace(&path, cwd))
        .unwrap_or(true);
    let wanted = if allow { "allow" } else { "reject" };
    let option_id = params
        .get("options")
        .and_then(|value| value.as_array())
        .and_then(|options| {
            options
                .iter()
                .filter_map(|option| {
                    option
                        .get("optionId")
                        .or_else(|| option.get("id"))
                        .and_then(|value| value.as_str())
                        .map(str::to_string)
                })
                .find(|id| id.to_ascii_lowercase().contains(wanted))
                .or_else(|| {
                    if allow {
                        options.first().and_then(|option| {
                            option
                                .get("optionId")
                                .or_else(|| option.get("id"))
                                .and_then(|value| value.as_str())
                                .map(str::to_string)
                        })
                    } else {
                        None
                    }
                })
        });
    match option_id {
        Some(option_id) => (
            json!({ "outcome": { "outcome": "selected", "optionId": option_id } }),
            if allow { "allowed" } else { "denied" },
        ),
        None => (
            json!({ "outcome": { "outcome": "cancelled" } }),
            if allow { "allowed" } else { "denied" },
        ),
    }
}

/// A permission with no path is treated as workspace-scoped. An absolute path
/// must stay under the thread directory. `..` is always outside.
pub(in crate::acp) fn path_in_workspace(raw: &str, cwd: &Path) -> bool {
    if raw.split(['/', '\\']).any(|part| part == "..") {
        return false;
    }
    if raw.len() > 1 && raw.as_bytes().get(1) == Some(&b':') {
        return false;
    }
    let path = Path::new(raw);
    if path.is_absolute() {
        return path.starts_with(cwd);
    }
    true
}

pub(in crate::acp) fn tool_diff(update: &Value, cwd: &Path) -> String {
    let Some(items) = update.get("content").and_then(|value| value.as_array()) else {
        return String::new();
    };
    let mut out = String::new();
    for item in items.iter().take(4) {
        if item.get("type").and_then(|value| value.as_str()) != Some("diff") {
            continue;
        }
        let raw_path = item.get("path").and_then(|value| value.as_str()).unwrap_or("");
        let Some(path) = normalize_workspace_path(raw_path, cwd) else {
            continue;
        };
        let old = item.get("oldText").and_then(|value| value.as_str()).unwrap_or("");
        let new = item.get("newText").and_then(|value| value.as_str()).unwrap_or("");
        let piece = format!("--- {path}\n-{old}\n+{new}\n");
        if out.len() + piece.len() > 4_000 {
            break;
        }
        out.push_str(&piece);
    }
    out
}

pub(in crate::acp) fn tool_sha(update: &Value) -> String {
    for pointer in ["/rawOutput/sha", "/rawOutput/commit", "/rawOutput/oid", "/sha"] {
        if let Some(value) = update.pointer(pointer).and_then(|item| item.as_str()) {
            let trimmed = value.trim();
            if (7..=40).contains(&trimmed.len())
                && trimmed.bytes().all(|byte| byte.is_ascii_hexdigit())
            {
                return trimmed.to_string();
            }
        }
    }
    String::new()
}

pub(in crate::acp) fn permission_path(params: &Value) -> Option<String> {
    params
        .pointer("/toolCall/locations/0/path")
        .or_else(|| params.pointer("/toolCall/rawInput/path"))
        .or_else(|| params.get("path"))
        .and_then(|value| value.as_str())
        .map(str::to_string)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn relative_location_normalizes_inside_cwd_and_rejects_escapes() {
        let cwd = Path::new("/work/nous");
        let inside = json!({ "locations": [{ "path": "/work/nous/src/lib/api.ts" }] });
        assert_eq!(
            relative_location(&inside, cwd).as_deref(),
            Some("src/lib/api.ts")
        );
        let raw_input_inside = json!({ "rawInput": { "path": "/work/nous/README.md" } });
        assert_eq!(
            relative_location(&raw_input_inside, cwd).as_deref(),
            Some("README.md")
        );
        let sibling = json!({ "locations": [{ "path": "/work/nous-other/secret.ts" }] });
        assert!(relative_location(&sibling, cwd).is_none());
        let etc = json!({ "locations": [{ "path": "/etc/passwd" }] });
        assert!(relative_location(&etc, cwd).is_none());
        let dotdot = json!({ "locations": [{ "path": "../secret.env" }] });
        assert!(relative_location(&dotdot, cwd).is_none());
        let empty_seg = json!({ "locations": [{ "path": "src//api.ts" }] });
        assert!(relative_location(&empty_seg, cwd).is_none());
        let win_inside = json!({ "locations": [{ "path": "C:\\work\\nous\\src\\lib\\api.ts" }] });
        assert_eq!(
            relative_location(&win_inside, Path::new("C:\\work\\nous")).as_deref(),
            Some("src/lib/api.ts")
        );
        let win_cross = json!({ "locations": [{ "path": "D:\\secret\\keys.json" }] });
        assert!(relative_location(&win_cross, Path::new("C:\\work\\nous")).is_none());
        assert!(relative_location(&win_cross, cwd).is_none());
    }

    #[cfg(unix)]
    #[test]
    fn relative_location_canonicalizes_symlinks_and_blocks_escapes() {
        use std::os::unix::fs::symlink;
        let root = std::env::temp_dir().join(format!("nous-wp01-norm-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let real_cwd = root.join("workspace");
        let outside = root.join("outside");
        std::fs::create_dir_all(real_cwd.join("src")).expect("create workspace");
        std::fs::create_dir_all(&outside).expect("create outside");
        std::fs::write(real_cwd.join("src/ok.ts"), b"// ok").expect("write ok");
        std::fs::write(outside.join("secret.ts"), b"// secret").expect("write secret");
        let link_cwd = root.join("cwd-link");
        symlink(&real_cwd, &link_cwd).expect("symlink cwd");
        let escape_link = real_cwd.join("escape.ts");
        symlink(outside.join("secret.ts"), &escape_link).expect("symlink escape");

        let real_file_via_real_path = real_cwd.join("src/ok.ts");
        let update_ok = json!({ "locations": [{ "path": real_file_via_real_path }] });
        assert_eq!(
            relative_location(&update_ok, &link_cwd).as_deref(),
            Some("src/ok.ts")
        );

        let update_escape = json!({ "locations": [{ "path": escape_link }] });
        assert!(relative_location(&update_escape, &real_cwd).is_none());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn classify_tool_category_splits_reads_writes_and_commands() {
        for read in ["read", "view", "grep", "glob", "search", "list"] {
            assert_eq!(classify_tool_category(read), "read", "{read}");
        }
        for write in ["edit", "write", "delete", "move"] {
            assert_eq!(classify_tool_category(write), "write", "{write}");
        }
        for cmd in ["bash", "shell", "terminal", "execute"] {
            assert_eq!(classify_tool_category(cmd), "command", "{cmd}");
        }
        assert_eq!(classify_tool_category("custom"), "other");
    }

    #[test]
    fn wire_fixtures_are_valid_jsonl_and_secret_free() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../src/lib/__fixtures__/acp-wire");
        for file in ["agy-init-new.jsonl", "cursor-init-new.jsonl", "grok-init-new.jsonl"] {
            let path = dir.join(file);
            let raw = std::fs::read_to_string(&path).expect("read wire fixture");
            assert!(!raw.trim().is_empty(), "{file} must not be empty");
            assert!(!raw.contains('@'), "{file} must not contain email or @");
            assert!(!raw.contains("/home/"), "{file} must not contain /home/");
            assert!(!raw.contains("/Users/"), "{file} must not contain /Users/");
            assert!(!raw.contains("/workspace/"), "{file} must not contain /workspace/");
            assert!(!raw.contains("Bearer "), "{file} must not contain Bearer tokens");
            for (idx, line) in raw.lines().enumerate() {
                let parsed: Value = serde_json::from_str(line)
                    .unwrap_or_else(|err| panic!("{file} line {} invalid JSON: {err}", idx + 1));
                assert!(parsed.is_object(), "{file} line {} must be a JSON object", idx + 1);
            }
        }
    }
}
