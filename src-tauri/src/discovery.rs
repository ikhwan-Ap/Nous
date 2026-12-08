//! Locating the installed coding CLI.
//!
//! The renderer never supplies an executable path, argv, cwd, or environment —
//! accepting one would turn the host into a general-purpose process launcher.
//! The host resolves the binary itself from a trusted local binding and
//! constructs fixed argv.
//!
//! On Windows npm puts only wrapper shims (`claude`, `claude.cmd`,
//! `claude.ps1`) on PATH. A shim is a script, not something to hand to a PTY,
//! so a PATH hit alone is not a usable executable. The package's own binary is.
//! The TypeScript diagnostic in `scripts/local-doctor.ts` resolves it the same
//! way; this is the runtime counterpart, and the two must agree.

use std::path::{Path, PathBuf};

/// Where npm places the CLI's own executable inside its package.
pub const PACKAGE_RELATIVE_BINARY: &[&str] =
    &["node_modules", "@anthropic-ai", "claude-code", "bin"];

pub fn binary_file_name() -> &'static str {
    if cfg!(windows) {
        "claude.exe"
    } else {
        "claude"
    }
}

/// Bounded so a pathological PATH cannot turn discovery into a long scan.
const MAX_PATH_ENTRIES: usize = 128;

/// ACP desk CLI binary names checked alongside the legacy PTY CLI when
/// deciding whether any coding CLI resolves on PATH.
pub const ACP_CLI_NAMES: &[&str] = &["cursor-agent", "agy", "claude-agent-acp"];

/// Whether at least one ACP desk CLI (`cursor-agent`, `agy`, or
/// `claude-agent-acp`) resolves on PATH.
///
/// Bounded to [`MAX_PATH_ENTRIES`] like [`resolve_from_path`]. `is_runnable` is
/// injected so search order and extension handling can be tested without a real
/// filesystem.
pub fn has_acp_cli_on_path(path_var: &str, is_runnable: &dyn Fn(&Path) -> bool) -> bool {
    let separator = if cfg!(windows) { ';' } else { ':' };
    let extensions: &[&str] = if cfg!(windows) {
        &[".com", ".exe", ".bat", ".cmd"]
    } else {
        &[""]
    };

    for entry in path_var.split(separator).take(MAX_PATH_ENTRIES) {
        let entry = entry.trim().trim_matches('"').trim();
        if entry.is_empty() {
            continue;
        }
        let dir = Path::new(entry);
        for name in ACP_CLI_NAMES {
            for ext in extensions {
                let candidate = if ext.is_empty() {
                    dir.join(name)
                } else {
                    dir.join(format!("{name}{ext}"))
                };
                if is_runnable(&candidate) {
                    return true;
                }
            }
        }
    }
    false
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DiscoveryError {
    /// No shim on PATH at all.
    NotOnPath,
    /// A shim exists but the package binary behind it does not. Reported
    /// separately because the fix differs: a broken install, not a missing one.
    ShimWithoutBinary,
}

/// Resolve the native executable from a PATH string.
///
/// `exists` is injected so the search order can be tested without a real
/// filesystem.
pub fn resolve_from_path(
    path_var: &str,
    exists: &dyn Fn(&Path) -> bool,
) -> Result<PathBuf, DiscoveryError> {
    let separator = if cfg!(windows) { ';' } else { ':' };
    let mut saw_shim = false;

    for entry in path_var.split(separator).take(MAX_PATH_ENTRIES) {
        let entry = entry.trim();
        if entry.is_empty() {
            continue;
        }
        let dir = Path::new(entry);

        // A shim in this directory means the package is nearby, in one of two
        // layouts: an npm-global install keeps the package under the shim's own
        // directory; a local dependency puts the shim in `node_modules/.bin`
        // with the package one level up.
        if !directory_has_shim(dir, exists) {
            continue;
        }
        saw_shim = true;

        for base in [dir.to_path_buf(), parent_of(dir)] {
            let candidate = package_binary_in(&base);
            if exists(&candidate) {
                return Ok(candidate);
            }
        }
    }

    Err(if saw_shim {
        DiscoveryError::ShimWithoutBinary
    } else {
        DiscoveryError::NotOnPath
    })
}

fn directory_has_shim(dir: &Path, exists: &dyn Fn(&Path) -> bool) -> bool {
    let shims: &[&str] = if cfg!(windows) {
        &["claude.cmd", "claude.ps1", "claude"]
    } else {
        &["claude"]
    };
    shims.iter().any(|s| exists(&dir.join(s)))
}

fn parent_of(dir: &Path) -> PathBuf {
    dir.parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| dir.to_path_buf())
}

fn package_binary_in(base: &Path) -> PathBuf {
    let mut p = base.to_path_buf();
    for segment in PACKAGE_RELATIVE_BINARY {
        p.push(segment);
    }
    p.push(binary_file_name());
    p
}

/// The environment variable a spawned CLI's SessionStart hook reads to learn
/// which admitted execution it belongs to.
///
/// It carries an IDENTIFIER, never context and never a credential. The hook
/// exchanges it for the compiled context over loopback, authenticating with the
/// endpoint handoff file it can read as the same user. Putting the context or
/// the token here instead would place both in the process environment, where
/// any sibling process listing could read them.
pub const START_EXECUTION_ENV: &str = "NOUS_START_EXECUTION_ID";
pub const START_PROJECT_ENV: &str = "NOUS_START_PROJECT_ID";
pub const START_SESSION_ENV: &str = "NOUS_START_SESSION_ID";

/// Fixed argv for one launch. There is no caller-supplied variant: a renderer
/// that could choose arguments could choose any program's arguments.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LaunchPlan {
    pub executable: PathBuf,
    pub args: Vec<String>,
    /// Bounded environment additions for the child. Only the correlation above
    /// is ever placed here, and only when its value passes `is_usable_id`.
    pub env: Vec<(String, String)>,
    /// Directory the child runs in, when a trusted authority named one.
    ///
    /// `None` means the child inherits this host's directory. That is the
    /// honest default, not a good one: a CLI that starts outside its project
    /// finds no project hook, so it never collects the compiled context the
    /// pickup endpoint is holding for it.
    pub cwd: Option<PathBuf>,
}

/// Whether a value may be handed to a child process as the start correlation.
///
/// Same grammar the lifecycle contract uses for canonical identifiers. The
/// load-bearing exclusions are control characters and `=`: this value is
/// written into a process environment, and neither belongs in one.
pub fn is_usable_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 160
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_.:-".contains(&b))
}

impl LaunchPlan {
    pub fn fresh(executable: PathBuf) -> Self {
        Self {
            executable,
            args: Vec::new(),
            env: Vec::new(),
            cwd: None,
        }
    }

    /// Run the child in a directory a trusted authority named.
    ///
    /// A path that is not an existing absolute directory is DROPPED rather
    /// than passed through. Spawning into a missing or relative path would
    /// either fail opaquely or silently resolve against this host's own
    /// directory, which is the very confusion this field exists to end.
    pub fn in_project_root(mut self, root: impl Into<PathBuf>) -> Self {
        let root = root.into();
        if root.is_absolute() && root.is_dir() {
            self.cwd = Some(root);
        }
        self
    }

    /// Tell the child which admitted execution it is running.
    ///
    /// A value that fails the grammar is DROPPED rather than passed through:
    /// the child then starts with no correlation and its hook falls back to
    /// project orientation, which is a smaller context — never a wrong one.
    pub fn with_start_execution(mut self, execution_id: &str) -> Self {
        if is_usable_id(execution_id) {
            self.env
                .push((START_EXECUTION_ENV.to_string(), execution_id.to_string()));
        }
        self
    }

    /// Continue a previously verified native session.
    ///
    /// `native_session_id` comes from the trusted resolver, never from the
    /// renderer, and never from scanning a session directory for the most
    /// recent file — that would attach to an arbitrary unrelated session.
    pub fn resume(executable: PathBuf, native_session_id: &str) -> Self {
        Self {
            executable,
            args: vec!["--resume".to_string(), native_session_id.to_string()],
            env: Vec::new(),
            cwd: None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    fn path_sep() -> &'static str {
        if cfg!(windows) {
            ";"
        } else {
            ":"
        }
    }

    fn sample_root(name: &str) -> PathBuf {
        if cfg!(windows) {
            PathBuf::from(format!("D:\\{name}"))
        } else {
            PathBuf::from(format!("/{name}"))
        }
    }

    fn fs(paths: &[PathBuf]) -> impl Fn(&Path) -> bool + use<> {
        let set: HashSet<PathBuf> = paths.iter().cloned().collect();
        move |p: &Path| set.contains(p)
    }

    #[test]
    fn a_shim_on_path_is_not_treated_as_the_executable() {
        // Only the shim exists — the package binary is missing.
        let dir = sample_root("tools");
        let shim_name = if cfg!(windows) { "claude.ps1" } else { "claude" };
        let shim = dir.join(shim_name);
        let exists = fs(&[shim]);
        assert_eq!(
            resolve_from_path(&dir.to_string_lossy(), &exists),
            Err(DiscoveryError::ShimWithoutBinary),
            "a wrapper script must never be handed to a PTY"
        );
    }

    #[test]
    fn an_npm_global_install_resolves_to_the_package_binary() {
        let dir = sample_root("node");
        let shim_name = if cfg!(windows) { "claude.ps1" } else { "claude" };
        let shim = dir.join(shim_name);
        let binary = dir
            .join("node_modules")
            .join("@anthropic-ai")
            .join("claude-code")
            .join("bin")
            .join(binary_file_name());
        let exists = fs(&[shim, binary.clone()]);

        let resolved = resolve_from_path(&dir.to_string_lossy(), &exists).unwrap();
        assert_eq!(resolved, binary);
    }

    #[test]
    fn a_local_dependency_resolves_one_level_up_from_dot_bin() {
        let proj = sample_root("proj");
        let bin_dir = proj.join("node_modules").join(".bin");
        let shim_name = if cfg!(windows) { "claude.cmd" } else { "claude" };
        let shim = bin_dir.join(shim_name);
        // Package sits beside `.bin`, i.e. under `node_modules`' parent.
        let binary = proj
            .join("node_modules")
            .join("node_modules")
            .join("@anthropic-ai")
            .join("claude-code")
            .join("bin")
            .join(binary_file_name());
        let exists = fs(&[shim, binary.clone()]);

        let resolved = resolve_from_path(&bin_dir.to_string_lossy(), &exists).unwrap();
        assert_eq!(resolved, binary);
    }

    #[test]
    fn an_absent_cli_is_reported_as_not_on_path() {
        let exists = fs(&[]);
        let path_var = format!(
            "{}{}{}",
            sample_root("a").display(),
            path_sep(),
            sample_root("b").display()
        );
        assert_eq!(
            resolve_from_path(&path_var, &exists),
            Err(DiscoveryError::NotOnPath)
        );
    }

    #[test]
    fn an_empty_or_blank_path_entry_is_skipped() {
        let exists = fs(&[]);
        let sep = path_sep();
        let blank = format!("{sep}  {sep}{sep}");
        assert_eq!(
            resolve_from_path(&blank, &exists),
            Err(DiscoveryError::NotOnPath)
        );
    }

    #[test]
    fn a_pathological_path_does_not_turn_into_an_unbounded_scan() {
        let nowhere = sample_root("nowhere").to_string_lossy().into_owned();
        let huge = vec![nowhere.as_str(); 10_000].join(path_sep());
        let probes = std::cell::Cell::new(0usize);
        let counting = |_: &Path| {
            probes.set(probes.get() + 1);
            false
        };
        let _ = resolve_from_path(&huge, &counting);

        // Three shim probes per entry on Windows, one on Unix.
        let per_entry = if cfg!(windows) { 3 } else { 1 };
        let probed = probes.get();
        assert!(probed > 0);
        assert!(
            probed <= MAX_PATH_ENTRIES * per_entry,
            "discovery probed {probed} times; the PATH scan must stay bounded"
        );
    }

    #[test]
    fn has_acp_cli_on_path_detects_cursor_agent_or_agy_and_stays_bounded() {
        let dir = sample_root("acp-bin");
        let cursor_name = if cfg!(windows) {
            "cursor-agent.exe"
        } else {
            "cursor-agent"
        };
        let agy_name = if cfg!(windows) { "agy.cmd" } else { "agy" };
        let claude_acp_name = if cfg!(windows) {
            "claude-agent-acp.cmd"
        } else {
            "claude-agent-acp"
        };

        let only_cursor = fs(&[dir.join(cursor_name)]);
        assert!(has_acp_cli_on_path(&dir.to_string_lossy(), &only_cursor));

        let only_agy = fs(&[dir.join(agy_name)]);
        assert!(has_acp_cli_on_path(&dir.to_string_lossy(), &only_agy));

        let only_claude_acp = fs(&[dir.join(claude_acp_name)]);
        assert!(has_acp_cli_on_path(
            &dir.to_string_lossy(),
            &only_claude_acp
        ));

        let empty = fs(&[]);
        assert!(!has_acp_cli_on_path(&dir.to_string_lossy(), &empty));

        let sep = path_sep();
        let blank = format!("{sep}  {sep}{sep}");
        assert!(!has_acp_cli_on_path(&blank, &only_agy));

        let nowhere = sample_root("nowhere").to_string_lossy().into_owned();
        let huge = vec![nowhere.as_str(); 10_000].join(sep);
        let probes = std::cell::Cell::new(0usize);
        let counting = |_: &Path| {
            probes.set(probes.get() + 1);
            false
        };
        assert!(!has_acp_cli_on_path(&huge, &counting));
        let per_entry = if cfg!(windows) {
            ACP_CLI_NAMES.len() * 4
        } else {
            ACP_CLI_NAMES.len()
        };
        assert!(probes.get() > 0);
        assert!(probes.get() <= MAX_PATH_ENTRIES * per_entry);
    }

    #[test]
    fn a_fresh_launch_carries_no_arguments() {
        let plan = LaunchPlan::fresh(PathBuf::from("claude.exe"));
        assert!(plan.args.is_empty(), "no caller-supplied argv, ever");
    }

    #[test]
    fn resume_argv_is_fixed_and_carries_only_the_resolved_session() {
        let plan = LaunchPlan::resume(PathBuf::from("claude.exe"), "sess-123");
        assert_eq!(
            plan.args,
            vec!["--resume".to_string(), "sess-123".to_string()]
        );
    }

    #[test]
    fn a_fresh_launch_carries_the_start_correlation_and_nothing_else() {
        let plan = LaunchPlan::fresh(PathBuf::from("claude.exe")).with_start_execution("exec-1");
        assert_eq!(
            plan.env,
            vec![(START_EXECUTION_ENV.to_string(), "exec-1".to_string())]
        );
        // The correlation is an identifier. Carrying context or a credential
        // here would put both in a process environment any sibling can list.
        assert!(plan.args.is_empty(), "a correlation is not an argument");
        assert_eq!(plan.env.len(), 1, "exactly one variable is ever added");
    }

    #[test]
    fn a_malformed_correlation_is_dropped_rather_than_passed_to_a_child() {
        // Dropping degrades the child to project orientation — a smaller
        // context. Passing these through would put control characters, an
        // extra assignment, or an unbounded value into its environment.
        for hostile in [
            "",
            "exec 1",
            "exec=1",
            "exec\nNOUS_OTHER=2",
            "exec\0null",
            "../../etc/passwd",
            &"e".repeat(161),
        ] {
            let plan = LaunchPlan::fresh(PathBuf::from("claude.exe")).with_start_execution(hostile);
            assert!(plan.env.is_empty(), "{hostile:?} must not reach a child");
        }
        // The boundary value itself is still accepted.
        let longest = "e".repeat(160);
        let plan = LaunchPlan::fresh(PathBuf::from("claude.exe")).with_start_execution(&longest);
        assert_eq!(plan.env.len(), 1);
    }

    #[test]
    fn a_resume_launch_carries_no_start_correlation() {
        // Resume continues a session the CLI already has context for. Adding
        // the correlation would invite a second injection into a live session.
        let plan = LaunchPlan::resume(PathBuf::from("claude.exe"), "sess-123");
        assert!(plan.env.is_empty());
    }

    #[test]
    fn a_hostile_session_id_cannot_inject_extra_arguments() {
        // argv is a vector, not a command line: a space or quote in the value
        // stays one argument rather than becoming a second flag.
        let hostile = "abc --dangerously-skip-permissions";
        let plan = LaunchPlan::resume(PathBuf::from("claude.exe"), hostile);
        assert_eq!(plan.args.len(), 2);
        assert_eq!(plan.args[1], hostile);
    }
}
