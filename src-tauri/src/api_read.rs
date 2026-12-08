//! The bounded set of service reads the operator window may ask this host for.
//!
//! # Why this exists
//!
//! The packaged webview is served from `tauri.localhost` with no development
//! proxy, so it holds no `NOUS_V2_API_TOKEN`. Every protected read answers 401
//! and workspace bootstrap fails, which is why the packaged app stops at its
//! service-unavailable screen instead of showing the operator their work.
//!
//! The local endpoint handoff credential is the one secret this host legitimately
//! holds. It stays here: the renderer asks for a *path*, never for the token, so
//! a compromised webview gains the ability to make these reads and nothing more.
//!
//! # Why an allow-list rather than a proxy
//!
//! A general proxy would make this host a confused deputy — it would spend a
//! privileged credential on whatever URL the renderer named, including
//! mutations. So the renderer's request is matched against exact paths, and
//! anything else is refused. The same list is enforced independently by the
//! service; neither side trusts the other to have checked.

/// Reads the desktop UI needs to render itself.
///
/// Exact paths, deliberately. A prefix match on `/api/project` would also admit
/// `/api/project/switch`, turning a read into the power to re-scope the
/// operator's active project. Every entry here must be a GET that only reads.
const DESKTOP_READ_PATHS: [&str; 15] = [
    "/api/project",
    "/api/session",
    "/api/lifecycle/recent-work",
    // The canonical acceptance projection. Without it the packaged desktop
    // cannot read what the lifecycle model records as accepted, so the Checks
    // page is left with smoke diagnostics and hand-edited operator claims.
    //
    // It earns its place by carrying the same guards as recent-work, not by
    // being useful: GET only, a validated project slug, a known-project check,
    // and a 403 unless the slug matches the active project. One exact bounded
    // read — never a family, never a prefix, never a proxy.
    "/api/lifecycle/workspace-projection",
    "/api/host-control/admission-status",
    "/api/artifacts",
    "/api/knowledge/overview",
    "/api/projects",
    "/api/graphify/status",
    "/api/graphify/view",
    "/api/health",
    "/api/governance/gates",
    "/api/alerts",
    "/api/smoke/summary",
    "/api/smoke/checklist/v2",
];

/// Maximum length of a renderer-supplied path, query included.
///
/// The path is interpolated into a request line, so it is bounded before it is
/// ever formatted rather than after.
const MAX_PATH_BYTES: usize = 512;

/// Whether this host will spend its credential on the given path.
///
/// The query string is permitted because callers append `?projectSlug=` and
/// `?executionId=`, but it is validated: only unreserved characters and the
/// few separators a query needs. That is what keeps a crafted path from
/// carrying CR/LF into the request head, or a `#` fragment that would make the
/// service see a different path than this check approved.
pub fn is_desktop_read_path(path: &str) -> bool {
    if path.len() > MAX_PATH_BYTES {
        return false;
    }
    let (route, query) = match path.split_once('?') {
        Some((route, query)) => (route, Some(query)),
        None => (path, None),
    };
    if !DESKTOP_READ_PATHS.contains(&route) {
        return false;
    }
    query.is_none_or(|query| {
        query
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.~=&%".contains(&b))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_allow_listed_read_is_admitted_with_and_without_a_query() {
        for path in DESKTOP_READ_PATHS {
            assert!(is_desktop_read_path(path), "{path}");
            assert!(
                is_desktop_read_path(&format!("{path}?projectSlug=nous")),
                "{path} with a query"
            );
        }
    }

    #[test]
    fn a_mutation_that_shares_a_read_prefix_is_refused() {
        // The reason the list is exact rather than prefix-matched: these would
        // let a renderer re-scope the operator's work through a read credential.
        for path in [
            "/api/project/switch",
            "/api/session/switch",
            "/api/host-control",
            "/api/host-control/admission/start",
        ] {
            assert!(!is_desktop_read_path(path), "{path}");
        }
    }

    #[test]
    fn path_trickery_around_the_exact_match_is_refused() {
        for path in [
            "/api/projectile",
            "/api/project/",
            "//api/project",
            "/API/PROJECT",
            "/api/project/../project/switch",
            "/api/lifecycle",
            "",
            "/",
            // The canonical acceptance read is exact too. A prefix match on
            // `/api/lifecycle` would admit every route beneath it.
            "/api/lifecycle/workspace-projections",
            "/api/lifecycle/workspace-projection/",
            "/api/lifecycle/workspace",
            // Decisions are read directly by the Rust host for handoff capsules,
            // not exposed to the renderer webview proxy until a UI surface uses it.
            "/api/lifecycle/decisions",
            "/api/lifecycle/decisions/",
            "/api/lifecycle/decision",
            // Knowledge overview is exact too; sibling/write paths stay refused.
            "/api/knowledge",
            "/api/knowledge/overview/",
            "/api/knowledge/publish",
        ] {
            assert!(!is_desktop_read_path(path), "{path}");
        }
    }

    #[test]
    fn the_canonical_acceptance_read_is_admitted() {
        // Without it the packaged desktop cannot read what the lifecycle model
        // records as accepted: the Checks page falls back to smoke diagnostics
        // and hand-edited operator claims. It carries the same guards as
        // recent-work — GET, validated slug, active-project match.
        assert!(is_desktop_read_path("/api/lifecycle/workspace-projection"));
        assert!(is_desktop_read_path(
            "/api/lifecycle/workspace-projection?projectSlug=nous"
        ));
    }

    #[test]
    fn a_query_cannot_smuggle_header_bytes_or_a_fragment() {
        // The path is interpolated into the request line, so CR/LF in a query
        // would inject headers. A fragment would make the service resolve a
        // path this check never approved.
        for hostile in [
            "/api/project?slug=a\r\nX-Injected: yes",
            "/api/project?slug=a\nX: y",
            "/api/project?slug=a b",
            "/api/project?slug=a#/api/project/switch",
            "/api/project?slug=a/../switch",
        ] {
            assert!(!is_desktop_read_path(hostile), "{hostile}");
        }
    }

    #[test]
    fn an_over_long_path_is_refused_before_it_is_formatted() {
        let long = format!("/api/project?slug={}", "a".repeat(MAX_PATH_BYTES));
        assert!(!is_desktop_read_path(&long));
    }
}
