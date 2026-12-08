//! Tauri codegen.
//!
//! `tauri::generate_context!` reads the config and asset manifest this
//! produces. Without it the macro fails with "OUT_DIR env var is not set",
//! which reads like a Cargo problem but only means the build script is absent.

use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};

const BASE_COMMANDS: &[&str] = &[
    "host_control",
    "host_epoch",
    "host_terminal_reply",
    "host_api_read",
    "host_session_bootstrap",
    // Registering a command in `invoke_handler!` is NOT enough to make it
    // callable. Tauri v2 derives an ACL permission per command from THIS
    // manifest; a command absent here is denied with "Command not found"
    // even though the handler exists. Measured on the live window: the
    // New Session button reached Rust and got exactly that refusal.
    "host_session_start",
    "acp_status",
    "acp_open",
    "acp_prompt",
    "acp_interrupt",
    "acp_resume",
    "acp_catalog",
    "acp_select",
    "acp_models",
    "acp_model",
    "acp_threads",
];

#[derive(Clone, Debug)]
struct ExtraModule {
    stem: String,
    path: PathBuf,
    commands: Vec<String>,
}

fn strip_comments(src: &str) -> String {
    let bytes = src.as_bytes();
    let mut out = String::with_capacity(src.len());
    let mut i = 0;
    let mut in_string = false;
    let mut line_comment = false;
    let mut block_depth = 0usize;

    while i < bytes.len() {
        let b = bytes[i];
        if line_comment {
            if b == b'\n' {
                line_comment = false;
                out.push('\n');
            }
            i += 1;
            continue;
        }
        if block_depth > 0 {
            if b == b'/' && i + 1 < bytes.len() && bytes[i + 1] == b'*' {
                block_depth += 1;
                i += 2;
                continue;
            }
            if b == b'*' && i + 1 < bytes.len() && bytes[i + 1] == b'/' {
                block_depth -= 1;
                i += 2;
                continue;
            }
            if b == b'\n' {
                out.push('\n');
            }
            i += 1;
            continue;
        }
        if in_string {
            out.push(b as char);
            if b == b'\\' && i + 1 < bytes.len() {
                out.push(bytes[i + 1] as char);
                i += 2;
                continue;
            }
            if b == b'"' {
                in_string = false;
            }
            i += 1;
            continue;
        }
        if b == b'/' && i + 1 < bytes.len() && bytes[i + 1] == b'/' {
            line_comment = true;
            i += 2;
            continue;
        }
        if b == b'/' && i + 1 < bytes.len() && bytes[i + 1] == b'*' {
            block_depth = 1;
            i += 2;
            continue;
        }
        if b == b'"' {
            in_string = true;
        }
        out.push(b as char);
        i += 1;
    }
    out
}

fn extract_tauri_commands(src: &str) -> Vec<String> {
    let cleaned = strip_comments(src);
    let mut commands = Vec::new();
    let mut search_from = 0usize;

    while let Some(rel_idx) = cleaned[search_from..].find("#[") {
        let attr_start = search_from + rel_idx;
        let Some(rel_end) = cleaned[attr_start..].find(']') else {
            break;
        };
        let attr_inner = cleaned[attr_start + 2..attr_start + rel_end]
            .split_whitespace()
            .collect::<String>();
        let is_tauri_command = attr_inner == "tauri::command"
            || attr_inner.starts_with("tauri::command(")
            || attr_inner == "tauri_macros::command"
            || attr_inner.starts_with("tauri_macros::command(");
        search_from = attr_start + rel_end + 1;
        if !is_tauri_command {
            continue;
        }

        // Skip any subsequent attributes before the `fn` item.
        let mut cursor = search_from;
        loop {
            let trimmed = cleaned[cursor..].trim_start();
            cursor = cleaned.len() - trimmed.len();
            if trimmed.starts_with("#[") {
                if let Some(end) = trimmed.find(']') {
                    cursor += end + 1;
                    continue;
                }
            }
            break;
        }

        // Find `fn <ident>(` in the signature tokens.
        let tail = &cleaned[cursor..];
        if let Some(fn_offset) = find_fn_ident(tail) {
            commands.push(fn_offset);
        }
    }
    commands
}

fn find_fn_ident(tail: &str) -> Option<String> {
    let mut tokens = tail.split(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
        .filter(|s| !s.is_empty());
    while let Some(tok) = tokens.next() {
        if tok == "fn" {
            return tokens.next().map(str::to_string);
        }
        if matches!(tok, "struct" | "enum" | "trait" | "impl" | "mod" | "type") {
            return None;
        }
    }
    None
}

fn is_valid_ident(s: &str) -> bool {
    !s.is_empty()
        && (s.as_bytes()[0].is_ascii_alphabetic() || s.as_bytes()[0] == b'_')
        && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

fn discover_acp_command_modules(dir: &Path) -> Vec<ExtraModule> {
    if !dir.is_dir() {
        return Vec::new();
    }
    let mut entries: Vec<PathBuf> = fs::read_dir(dir)
        .expect("read src/acp/commands")
        .filter_map(|entry| entry.ok().map(|e| e.path()))
        .filter(|path| {
            path.is_file()
                && path.extension().and_then(|s| s.to_str()) == Some("rs")
                && path.file_name().and_then(|s| s.to_str()) != Some("mod.rs")
        })
        .collect();
    entries.sort();

    let mut seen: BTreeSet<String> = BASE_COMMANDS.iter().map(|s| s.to_string()).collect();
    let mut modules = Vec::new();
    for path in entries {
        println!("cargo:rerun-if-changed={}", path.display());
        let stem = path
            .file_stem()
            .and_then(|s| s.to_str())
            .expect("valid Rust file stem")
            .to_string();
        assert!(
            is_valid_ident(&stem),
            "invalid ACP command module filename: {stem}"
        );
        let src = fs::read_to_string(&path).expect("read ACP command module");
        let commands = extract_tauri_commands(&src);
        for cmd in &commands {
            assert!(
                cmd.starts_with("acp_"),
                "drop-in ACP command `{cmd}` in {} must start with `acp_`",
                path.display()
            );
            assert!(
                is_valid_ident(cmd),
                "invalid command identifier `{cmd}` in {}",
                path.display()
            );
            assert!(
                seen.insert(cmd.clone()),
                "duplicate Tauri command `{cmd}` in {}",
                path.display()
            );
        }
        if !commands.is_empty() {
            modules.push(ExtraModule {
                stem,
                path,
                commands,
            });
        }
    }
    modules
}

fn write_generated_commands(out_dir: &Path, modules: &[ExtraModule]) {
    let manifest_dir = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"));
    let mut code = String::from("// Automatically generated by build.rs - DO NOT EDIT.\n\n");
    let mut all_extra = Vec::new();
    let mut arms = Vec::new();

    for module in modules {
        let abs = manifest_dir.join(&module.path);
        let path_lit = abs.to_string_lossy().replace('\\', "/");
        code.push_str(&format!("#[path = {:?}]\npub mod {};\n\n", path_lit, module.stem));
        for cmd in &module.commands {
            all_extra.push(cmd.clone());
            arms.push(format!("{}::{}", module.stem, cmd));
        }
    }

    code.push_str("pub const EXTRA_ACP_COMMANDS: &[&str] = &[\n");
    for cmd in &all_extra {
        code.push_str(&format!("    {:?},\n", cmd));
    }
    code.push_str("];\n\n");
    code.push_str(
        "pub fn is_registered(command: &str) -> bool {\n    EXTRA_ACP_COMMANDS.contains(&command)\n}\n\n",
    );

    if arms.is_empty() {
        code.push_str(
            "pub fn dispatch_invoke<R: tauri::Runtime>(_invoke: tauri::ipc::Invoke<R>) -> bool {\n    false\n}\n",
        );
    } else {
        code.push_str("pub fn dispatch_invoke(invoke: tauri::ipc::Invoke) -> bool {\n");
        code.push_str("    if !is_registered(invoke.message.command()) {\n");
        code.push_str("        return false;\n");
        code.push_str("    }\n");
        code.push_str("    let handler: fn(tauri::ipc::Invoke) -> bool = tauri::generate_handler![\n");
        for arm in &arms {
            code.push_str(&format!("        {arm},\n"));
        }
        code.push_str("    ];\n");
        code.push_str("    handler(invoke)\n");
        code.push_str("}\n");
    }

    fs::write(out_dir.join("acp_commands_gen.rs"), code).expect("write acp_commands_gen.rs");
}

fn inject_capability_permissions(raw: &str, extra_commands: &[String]) -> String {
    if extra_commands.is_empty() {
        return raw.to_string();
    }
    let key_idx = raw
        .find("\"permissions\"")
        .expect("capabilities/operator.json must contain \"permissions\"");
    let bracket_rel = raw[key_idx..]
        .find('[')
        .expect("permissions must be a JSON array");
    let insert_at = key_idx + bracket_rel + 1;
    let has_items = !raw[insert_at..].trim_start().starts_with(']');
    let mut extra_json = String::new();
    for (idx, cmd) in extra_commands.iter().enumerate() {
        let perm = format!("allow-{}", cmd.replace('_', "-"));
        extra_json.push_str("\n    \"");
        extra_json.push_str(&perm);
        extra_json.push('"');
        if idx + 1 < extra_commands.len() || has_items {
            extra_json.push(',');
        }
    }
    let mut merged = String::with_capacity(raw.len() + extra_json.len());
    merged.push_str(&raw[..insert_at]);
    merged.push_str(&extra_json);
    merged.push_str(&raw[insert_at..]);
    merged
}

fn write_merged_capabilities(out_dir: &Path, extra_commands: &[String]) -> &'static str {
    let cap_out_dir = out_dir.join("capabilities");
    fs::create_dir_all(&cap_out_dir).expect("create OUT_DIR/capabilities");
    for entry in fs::read_dir("capabilities").expect("read capabilities directory") {
        let path = entry.expect("capability dir entry").path();
        if !path.is_file() {
            continue;
        }
        println!("cargo:rerun-if-changed={}", path.display());
        let name = path.file_name().expect("capability file name");
        let raw = fs::read_to_string(&path).expect("read capability file");
        let rendered = if name == "operator.json" {
            inject_capability_permissions(&raw, extra_commands)
        } else {
            raw
        };
        fs::write(cap_out_dir.join(name), rendered).expect("write OUT_DIR capability file");
    }
    let raw_pattern = cap_out_dir.join("*").to_string_lossy().replace('\\', "/");
    let mut escaped = String::with_capacity(raw_pattern.len());
    for ch in raw_pattern.chars() {
        match ch {
            '[' => escaped.push_str("[[]"),
            ']' => escaped.push_str("[]]"),
            '?' => escaped.push_str("[?]"),
            other => escaped.push(other),
        }
    }
    Box::leak(escaped.into_boxed_str())
}

fn main() {
    println!("cargo:rerun-if-changed=src/acp/commands");
    println!("cargo:rerun-if-changed=capabilities");

    let out_dir = PathBuf::from(std::env::var("OUT_DIR").expect("OUT_DIR"));
    let modules = discover_acp_command_modules(Path::new("src/acp/commands"));
    write_generated_commands(&out_dir, &modules);

    let extra_commands: Vec<String> = modules
        .iter()
        .flat_map(|module| module.commands.iter().cloned())
        .collect();

    let mut all_commands: Vec<&'static str> = BASE_COMMANDS.to_vec();
    for cmd in &extra_commands {
        all_commands.push(Box::leak(cmd.clone().into_boxed_str()));
    }
    let commands_slice: &'static [&'static str] = Box::leak(all_commands.into_boxed_slice());

    let cap_pattern = write_merged_capabilities(&out_dir, &extra_commands);
    let manifest = tauri_build::AppManifest::new().commands(commands_slice);
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(manifest)
            .capabilities_path_pattern(cap_pattern),
    )
    .expect("Tauri build and command permissions must be valid");
}
