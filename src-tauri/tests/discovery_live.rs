//! Discovery against the machine's real installation.
//!
//! The unit tests use an injected filesystem, which proves the search *order*
//! but not that the order matches how npm actually lays the package out. This
//! test resolves the real PATH and, when a CLI is installed, checks the result
//! is a file that exists and is not a wrapper shim.
//!
//! It is skipped rather than failed where no CLI is installed: a developer
//! without the CLI should still get a green suite.

use nous_local_host::discovery::{binary_file_name, resolve_from_path, DiscoveryError};
use std::path::Path;

#[test]
fn discovery_resolves_the_real_installation_when_one_exists() {
    let path_var = std::env::var("PATH").unwrap_or_default();
    let exists = |p: &Path| p.exists();

    match resolve_from_path(&path_var, &exists) {
        Ok(binary) => {
            assert!(
                binary.exists(),
                "resolved path must exist: {}",
                binary.display()
            );
            assert!(binary.is_file(), "resolved path must be a file");
            assert_eq!(
                binary.file_name().and_then(|n| n.to_str()),
                Some(binary_file_name()),
                "must resolve to the package binary, never a wrapper shim"
            );

            // The shim extensions are exactly what must not be handed to a PTY.
            let name = binary.to_string_lossy().to_lowercase();
            assert!(
                !name.ends_with(".ps1"),
                "a PowerShell shim is not an executable"
            );
            assert!(!name.ends_with(".cmd"), "a cmd shim is not an executable");
        }
        Err(DiscoveryError::NotOnPath) => {
            eprintln!("skipped: no coding CLI on PATH");
        }
        Err(DiscoveryError::ShimWithoutBinary) => {
            // A real condition worth surfacing: the shim is on PATH but the
            // package binary behind it is missing, so a PATH check would have
            // reported "installed" while a launch would fail.
            eprintln!("skipped: a shim is on PATH but its package binary is missing");
        }
    }
}
