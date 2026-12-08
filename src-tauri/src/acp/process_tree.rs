// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

//! Process-group child isolation and tree termination for ACP harness and probe
//! subprocesses (`process_tree.rs`).
//!
//! Safety invariants:
//! - Unix: children are spawned in their own process group via
//!   `CommandExt::process_group(0)`. Reaping signals only a verified owned
//!   process group (`getpgid(child_pid) == child_pid && child_pid != getpgrp()`)
//!   with `SIGTERM`, waits up to the grace window, and escalates to `SIGKILL`
//!   if the child or any grandchild remains alive.
//! - Windows: children are spawned with `CREATE_NEW_PROCESS_GROUP`. Reaping
//!   terminates the process tree via an absolute `%SystemRoot%\System32\taskkill.exe`
//!   path (`/PID <pid> /T /F`) while the owned `Child` handle still pins the PID,
//!   with `Child::kill` fallback.
//! - Never signals PID `<= 1`, our own process group, or any PID not owned by a
//!   `std::process::Child` spawned by the runtime.

use crate::acp::types::ReapOutcome;
#[cfg(any(windows, test))]
use std::path::PathBuf;
use std::process::{Child, Command};
use std::time::{Duration, Instant};

#[cfg(unix)]
const MAX_SIGTERM_GRACE: Duration = Duration::from_secs(1);

#[cfg(windows)]
const MIN_WINDOWS_TASKKILL_WAIT: Duration = Duration::from_millis(250);

/// Configure `cmd` to launch in its own OS process group.
pub(crate) fn configure_process_group(cmd: &mut Command) {
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        cmd.creation_flags(CREATE_NEW_PROCESS_GROUP);
    }
}

#[cfg(unix)]
mod unix_pg {
    use std::io;

    pub(super) const SIGTERM: i32 = 15;
    pub(super) const SIGKILL: i32 = 9;
    const ESRCH: i32 = 3;

    unsafe extern "C" {
        fn kill(pid: i32, sig: i32) -> i32;
        fn getpgid(pid: i32) -> i32;
        fn getpgrp() -> i32;
    }

    pub(super) fn own_pgid() -> i32 {
        // SAFETY: `getpgrp` takes no arguments and has no Rust aliasing invariants.
        unsafe { getpgrp() }
    }

    /// Returns `Some(pgid)` iff `raw_pid` is a valid positive PID that leads its
    /// own process group distinct from this process's process group.
    ///
    /// Must be called strictly before `child.try_wait()` while the unreaped
    /// `std::process::Child` keeps `raw_pid` pinned in the kernel process table.
    /// On Darwin/macOS, `getpgid(pid)` returns `ESRCH` once a group leader
    /// enters `SZOMB` even while grandchildren remain alive in `pgid == pid`;
    /// checking `group_alive(pid)` while `pid` is still pinned covers that case.
    pub(super) fn verified_owned_pgid(raw_pid: u32) -> Option<i32> {
        let pid = i32::try_from(raw_pid).ok()?;
        if pid <= 1 {
            return None;
        }
        let own = own_pgid();
        // SAFETY: `getpgid` takes a scalar PID and has no Rust aliasing invariants.
        let child_pgid = unsafe { getpgid(pid) };
        if child_pgid == pid && child_pgid > 1 && child_pgid != own {
            return Some(child_pgid);
        }
        if child_pgid < 0
            && io::Error::last_os_error().raw_os_error() == Some(ESRCH)
            && pid != own
            && group_alive(pid)
        {
            return Some(pid);
        }
        None
    }

    /// Send `sig` to the verified process group `-pgid`.
    /// Returns `Ok(true)` if the signal was delivered, `Ok(false)` on `ESRCH`.
    pub(super) fn signal_group(pgid: i32, sig: i32) -> io::Result<bool> {
        if pgid <= 1 {
            return Ok(false);
        }
        let target = pgid
            .checked_neg()
            .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "invalid_pgid"))?;
        // SAFETY: `target < -1` targets only the verified owned child process group.
        let rc = unsafe { kill(target, sig) };
        if rc == 0 {
            return Ok(true);
        }
        let err = io::Error::last_os_error();
        if err.raw_os_error() == Some(ESRCH) {
            Ok(false)
        } else {
            Err(err)
        }
    }

    /// Check whether any process still exists in process group `pgid`.
    pub(super) fn group_alive(pgid: i32) -> bool {
        signal_group(pgid, 0).unwrap_or(false)
    }

    /// Send `sig` to a single owned child PID (fallback when the child was not
    /// spawned as a process group leader).
    pub(super) fn signal_single_pid(raw_pid: u32, sig: i32) -> io::Result<bool> {
        let pid = i32::try_from(raw_pid)
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "invalid_pid"))?;
        if pid <= 1 {
            return Ok(false);
        }
        // SAFETY: `pid > 1` is owned by an unreaped `std::process::Child`.
        let rc = unsafe { kill(pid, sig) };
        if rc == 0 {
            return Ok(true);
        }
        let err = io::Error::last_os_error();
        if err.raw_os_error() == Some(ESRCH) {
            Ok(false)
        } else {
            Err(err)
        }
    }
}

#[cfg(any(windows, test))]
fn is_valid_windows_system_root(raw: &str) -> bool {
    let bytes = raw.as_bytes();
    if bytes.len() < 3 || bytes.len() > 260 {
        return false;
    }
    if !(bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && (bytes[2] == b'\\' || bytes[2] == b'/'))
    {
        return false;
    }
    if raw.contains(['\0', '\r', '\n', '"', '%', ';', '&', '|', '<', '>']) {
        return false;
    }
    !raw.split(['\\', '/']).any(|seg| seg == "..")
}

/// Resolve an absolute `System32\taskkill.exe` path from `%SystemRoot%`,
/// falling back to `C:\Windows\System32\taskkill.exe`. Never relies on `PATH`.
#[cfg(any(windows, test))]
pub(crate) fn windows_taskkill_path_from_env<F>(mut env_lookup: F) -> PathBuf
where
    F: FnMut(&str) -> Option<String>,
{
    if let Some(raw) = env_lookup("SystemRoot").or_else(|| env_lookup("SYSTEMROOT")) {
        let trimmed = raw.trim();
        if is_valid_windows_system_root(trimmed) {
            let clean = trimmed.trim_end_matches(['\\', '/']);
            return PathBuf::from(format!(r"{clean}\System32\taskkill.exe"));
        }
    }
    PathBuf::from(r"C:\Windows\System32\taskkill.exe")
}

#[cfg(windows)]
fn terminate_windows_tree(pid: u32, deadline: Instant) {
    use std::os::windows::process::CommandExt;
    use std::process::Stdio;
    if pid == 0 {
        return;
    }
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let taskkill = windows_taskkill_path_from_env(|k| std::env::var(k).ok());
    let Ok(mut killer) = Command::new(taskkill)
        .args(["/PID", &pid.to_string(), "/T", "/F"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
    else {
        return;
    };
    let effective_deadline = deadline.max(Instant::now() + MIN_WINDOWS_TASKKILL_WAIT);
    loop {
        match killer.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if Instant::now() >= effective_deadline => {
                let _ = killer.kill();
                let _ = killer.wait();
                break;
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(10)),
            Err(_) => break,
        }
    }
}

/// Clean up any lingering descendants of a child that was spawned with
/// [`configure_process_group`] and has already been reaped by `try_wait`.
/// Never signals PID `<= 1` or this process's own process group.
pub(in crate::acp) fn cleanup_detached_descendants(raw_pid: u32, deadline: Duration) {
    #[cfg(unix)]
    {
        let Ok(pgid) = i32::try_from(raw_pid) else {
            return;
        };
        if pgid <= 1 || pgid == unix_pg::own_pgid() {
            return;
        }
        if !unix_pg::group_alive(pgid) {
            return;
        }
        let now = Instant::now();
        let total_deadline = now + deadline;
        let term_deadline = now + (deadline / 2).min(MAX_SIGTERM_GRACE);
        let _ = unix_pg::signal_group(pgid, unix_pg::SIGTERM);
        while Instant::now() < term_deadline {
            if !unix_pg::group_alive(pgid) {
                return;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        if unix_pg::group_alive(pgid) {
            let _ = unix_pg::signal_group(pgid, unix_pg::SIGKILL);
            while Instant::now() < total_deadline {
                if !unix_pg::group_alive(pgid) {
                    return;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
        }
    }
    #[cfg(windows)]
    {
        terminate_windows_tree(raw_pid, Instant::now() + deadline);
    }
}

/// Terminate and reap an owned child process (and its process group / tree when
/// spawned via [`configure_process_group`]) within `deadline`.
#[cfg(unix)]
pub(in crate::acp) fn reap_child(child: &mut Option<Child>, deadline: Duration) -> ReapOutcome {
    let Some(mut child) = child.take() else {
        return ReapOutcome::NoChild;
    };

    // Inspect process-group ownership BEFORE reaping `child` so the kernel
    // keeps `child.id()` pinned while we decide whether it leads its own group.
    let child_pid = child.id();
    let owned_pgid = unix_pg::verified_owned_pgid(child_pid);

    let now = Instant::now();
    let total_deadline = now + deadline;
    let term_grace = (deadline / 2).min(MAX_SIGTERM_GRACE);
    let term_deadline = now + term_grace;

    let mut reaped_status = match child.try_wait() {
        Ok(Some(status)) => Some(status),
        Ok(None) => None,
        Err(_) => {
            if let Some(pgid) = owned_pgid {
                let _ = unix_pg::signal_group(pgid, unix_pg::SIGKILL);
            }
            return ReapOutcome::TimedOut;
        }
    };

    // Fast path: child already exited and either has no dedicated process group
    // or no surviving members in its process group.
    if let Some(status) = reaped_status {
        let Some(pgid) = owned_pgid else {
            return ReapOutcome::Reaped(status);
        };
        if !unix_pg::group_alive(pgid) {
            return ReapOutcome::Reaped(status);
        }
        // Child exited early but left grandchild(ren) in its owned process group.
        if deadline.is_zero() {
            let _ = unix_pg::signal_group(pgid, unix_pg::SIGKILL);
            return ReapOutcome::Reaped(status);
        }
        let _ = unix_pg::signal_group(pgid, unix_pg::SIGTERM);
        while Instant::now() < term_deadline {
            if !unix_pg::group_alive(pgid) {
                return ReapOutcome::Reaped(status);
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        if unix_pg::group_alive(pgid) {
            let _ = unix_pg::signal_group(pgid, unix_pg::SIGKILL);
            while Instant::now() < total_deadline {
                if !unix_pg::group_alive(pgid) {
                    break;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
        }
        return ReapOutcome::Reaped(status);
    }

    // Child is still running.
    if deadline.is_zero() {
        if let Some(pgid) = owned_pgid {
            let _ = unix_pg::signal_group(pgid, unix_pg::SIGKILL);
        }
        let _ = child.kill();
        return match child.try_wait() {
            Ok(Some(status)) => ReapOutcome::Reaped(status),
            _ => ReapOutcome::TimedOut,
        };
    }

    // Phase 1: Graceful SIGTERM to the owned process group (or single PID fallback).
    if let Some(pgid) = owned_pgid {
        let _ = unix_pg::signal_group(pgid, unix_pg::SIGTERM);
    } else {
        let _ = unix_pg::signal_single_pid(child_pid, unix_pg::SIGTERM);
    }

    while Instant::now() < term_deadline {
        if reaped_status.is_none() {
            match child.try_wait() {
                Ok(Some(status)) => reaped_status = Some(status),
                Ok(None) => {}
                Err(_) => break,
            }
        }
        if let Some(status) = reaped_status
            && owned_pgid.is_none_or(|pgid| !unix_pg::group_alive(pgid)) {
                return ReapOutcome::Reaped(status);
            }
        std::thread::sleep(Duration::from_millis(10));
    }

    // Phase 2: Grace elapsed — escalate to SIGKILL.
    if let Some(pgid) = owned_pgid {
        let _ = unix_pg::signal_group(pgid, unix_pg::SIGKILL);
    }
    if reaped_status.is_none() {
        let _ = child.kill();
    }

    loop {
        if reaped_status.is_none() {
            match child.try_wait() {
                Ok(Some(status)) => reaped_status = Some(status),
                Ok(None) => {}
                Err(_) => return ReapOutcome::TimedOut,
            }
        }
        if let Some(status) = reaped_status
            && owned_pgid.is_none_or(|pgid| !unix_pg::group_alive(pgid)) {
                return ReapOutcome::Reaped(status);
            }
        if Instant::now() >= total_deadline {
            return match reaped_status {
                Some(status) => ReapOutcome::Reaped(status),
                None => ReapOutcome::TimedOut,
            };
        }
        std::thread::sleep(Duration::from_millis(10));
    }
}

/// Terminate and reap an owned child process tree on Windows via `taskkill /T /F`
/// using an absolute System32 path (while the `Child` handle still pins the PID).
#[cfg(windows)]
pub(in crate::acp) fn reap_child(child: &mut Option<Child>, deadline: Duration) -> ReapOutcome {
    let Some(mut child) = child.take() else {
        return ReapOutcome::NoChild;
    };
    let pid = child.id();
    let expires = Instant::now() + deadline;

    match child.try_wait() {
        Ok(Some(status)) => {
            // Child already exited; its HANDLE is still open until `drop(child)`,
            // so `pid` cannot have been recycled. Still clean up any lingering
            // descendants in the tree before releasing the handle.
            terminate_windows_tree(pid, expires);
            return ReapOutcome::Reaped(status);
        }
        Ok(None) => {}
        Err(_) => return ReapOutcome::TimedOut,
    }

    terminate_windows_tree(pid, expires);
    let _ = child.kill();

    loop {
        match child.try_wait() {
            Ok(Some(status)) => return ReapOutcome::Reaped(status),
            Ok(None) => {
                if Instant::now() >= expires {
                    return ReapOutcome::TimedOut;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            Err(_) => return ReapOutcome::TimedOut,
        }
    }
}
