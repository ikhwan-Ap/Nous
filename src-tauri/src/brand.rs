//! Centralized Nous brand identity constants and bounded non-breaking
//! environment/pointer helpers.
//!
//! OS keychain custody and credential persistence belong in `keychain.rs` (`WP-12`);
//! this module exports only immutable identity constants and pure helpers.

pub const KEYCHAIN_SERVICE: &str = "nous";
pub const SESSION_HEADER: &str = "X-Nous-Session";
pub const SESSION_HEADER_ALIASES: &[&str] = &["X-Lifecycle-Session"];
pub const ENV_PREFIX: &str = "NOUS_";
pub const ENV_PREFIX_ALIASES: &[&str] = &["LIFECYCLE_"];
pub const IPC_SCHEME: &str = "nous://";
pub const ACP_EVENT_CHANNEL: &str = "nous://acp";
pub const EVENTS_TABLE: &str = "nous_events";
pub const EVENTS_ALIAS_VIEW: &str = "lifecycle_events";

const MAX_ENV_VALUE_BYTES: usize = 4096;
const MAX_POINTER_URI_BYTES: usize = 2048;

fn is_valid_env_suffix(suffix: &str) -> bool {
    !suffix.is_empty()
        && suffix.len() <= 64
        && (suffix.as_bytes()[0].is_ascii_alphabetic() || suffix.as_bytes()[0] == b'_')
        && suffix
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

fn clean_env_value(raw: &str) -> Option<String> {
    if raw.contains('\0') {
        return None;
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_ENV_VALUE_BYTES {
        return None;
    }
    Some(trimmed.to_string())
}

fn candidate_env_keys(suffix: &str, fallback_aliases: &[&str]) -> Option<Vec<String>> {
    if !is_valid_env_suffix(suffix) {
        return None;
    }
    let mut keys = Vec::with_capacity(1 + fallback_aliases.len() + ENV_PREFIX_ALIASES.len());
    keys.push(format!("{ENV_PREFIX}{suffix}"));
    for alias in fallback_aliases {
        if alias.is_empty() {
            continue;
        }
        let key = if alias.ends_with('_') {
            format!("{alias}{suffix}")
        } else {
            (*alias).to_string()
        };
        if !keys.contains(&key) {
            keys.push(key);
        }
    }
    for prefix in ENV_PREFIX_ALIASES {
        let key = format!("{prefix}{suffix}");
        if !keys.contains(&key) {
            keys.push(key);
        }
    }
    Some(keys)
}

/// Resolve `NOUS_<suffix>` from a provided lookup map/closure without letting empty
/// or whitespace-only values shadow subsequent fallback aliases.
pub fn read_brand_env_from<'a, F>(
    suffix: &str,
    fallback_aliases: &[&str],
    mut get: F,
) -> Option<String>
where
    F: FnMut(&str) -> Option<&'a str>,
{
    for key in candidate_env_keys(suffix, fallback_aliases)? {
        if let Some(val) = get(&key).and_then(clean_env_value) {
            return Some(val);
        }
    }
    None
}

/// Resolve `NOUS_<suffix>` from the current process environment, ignoring empty or
/// whitespace-only variables so aliases are never shadowed.
pub fn read_brand_env(suffix: &str, fallback_aliases: &[&str]) -> Option<String> {
    for key in candidate_env_keys(suffix, fallback_aliases)? {
        if let Ok(raw) = std::env::var(&key) {
            if let Some(val) = clean_env_value(&raw) {
                return Some(val);
            }
        }
    }
    None
}

/// Normalize `nous://...` and documented `lifecycle://...` alias pointers to
/// `nous://...`. Returns `None` for other schemes, empty payloads, control
/// characters, or oversized URIs.
pub fn normalize_brand_pointer(uri: &str) -> Option<String> {
    if uri.is_empty() || uri.len() > MAX_POINTER_URI_BYTES {
        return None;
    }
    if uri.bytes().any(|b| b < 0x20 || b == 0x7f) {
        return None;
    }
    let (scheme, rest) = uri.split_once("://")?;
    if rest.trim().is_empty() {
        return None;
    }
    match scheme.to_ascii_lowercase().as_str() {
        "nous" | "lifecycle" => Some(format!("{IPC_SCHEME}{rest}")),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    #[test]
    fn constants_match_canonical_nous_identity() {
        assert_eq!(KEYCHAIN_SERVICE, "nous");
        assert_eq!(SESSION_HEADER, "X-Nous-Session");
        assert_eq!(ENV_PREFIX, "NOUS_");
        assert_eq!(IPC_SCHEME, "nous://");
        assert_eq!(ACP_EVENT_CHANNEL, "nous://acp");
        assert_eq!(EVENTS_TABLE, "nous_events");
        assert_eq!(EVENTS_ALIAS_VIEW, "lifecycle_events");
    }

    #[test]
    fn read_brand_env_from_trims_and_ignores_blank_shadowing_values() {
        let map: HashMap<&str, &str> = HashMap::from([
            ("NOUS_PORT", "   \t "),
            ("LIFECYCLE_PORT", " 4501 "),
            ("FALLBACK_PORT", "4599"),
        ]);
        assert_eq!(
            read_brand_env_from("PORT", &["FALLBACK_PORT"], |k| map.get(k).copied()).as_deref(),
            Some("4599")
        );

        let alias_only: HashMap<&str, &str> =
            HashMap::from([("NOUS_PORT", ""), ("LIFECYCLE_PORT", " 4502 ")]);
        assert_eq!(
            read_brand_env_from("PORT", &[], |k| alias_only.get(k).copied()).as_deref(),
            Some("4502")
        );

        let canonical: HashMap<&str, &str> =
            HashMap::from([("NOUS_PORT", " 4500 "), ("LIFECYCLE_PORT", "4502")]);
        assert_eq!(
            read_brand_env_from("PORT", &[], |k| canonical.get(k).copied()).as_deref(),
            Some("4500")
        );

        assert_eq!(read_brand_env_from("bad;suffix", &[], |_| Some("ok")), None);
    }

    #[test]
    fn normalize_brand_pointer_accepts_nous_and_lifecycle_schemes_only() {
        assert_eq!(
            normalize_brand_pointer("nous://project/demo/runtime/a.txt").as_deref(),
            Some("nous://project/demo/runtime/a.txt")
        );
        assert_eq!(
            normalize_brand_pointer("lifecycle://project/demo/runtime/a.txt").as_deref(),
            Some("nous://project/demo/runtime/a.txt")
        );
        assert_eq!(
            normalize_brand_pointer("NOUS://acp").as_deref(),
            Some("nous://acp")
        );
        assert_eq!(normalize_brand_pointer("nous://"), None);
        assert_eq!(normalize_brand_pointer("git://abc123"), None);
        assert_eq!(normalize_brand_pointer("nous://a\nb"), None);
    }
}
