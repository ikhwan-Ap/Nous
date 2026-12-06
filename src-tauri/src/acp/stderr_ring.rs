//! Bounded, UTF-8-safe, secret-redacted ACP stderr ring buffer (16 KiB cap).

use std::collections::VecDeque;
use std::io::Read;
use std::sync::{Arc, Mutex};

pub const MAX_STDERR_BYTES: usize = 16 * 1024;

#[derive(Default)]
pub struct StderrRing {
    bytes: VecDeque<u8>,
}

impl StderrRing {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn push_bytes(&mut self, chunk: &[u8]) {
        if chunk.is_empty() {
            return;
        }
        if !chunk.contains(&0) {
            if chunk.len() >= MAX_STDERR_BYTES {
                self.bytes.clear();
                self.bytes
                    .extend(&chunk[chunk.len() - MAX_STDERR_BYTES..]);
                return;
            }
            let total = self.bytes.len() + chunk.len();
            if total > MAX_STDERR_BYTES {
                self.bytes.drain(..total - MAX_STDERR_BYTES);
            }
            self.bytes.extend(chunk);
            return;
        }
        for &byte in chunk {
            if byte == 0 {
                continue;
            }
            if self.bytes.len() >= MAX_STDERR_BYTES {
                self.bytes.pop_front();
            }
            self.bytes.push_back(byte);
        }
    }

    pub fn clear(&mut self) {
        self.bytes.clear();
    }

    pub fn len(&self) -> usize {
        self.bytes.len()
    }

    pub fn is_empty(&self) -> bool {
        self.bytes.is_empty()
    }

    pub fn to_sanitized_string(&self) -> String {
        let home = std::env::var("HOME").ok();
        let userprofile = std::env::var("USERPROFILE").ok();
        let mut dirs = Vec::new();
        if let Some(ref value) = home {
            if value.len() > 1 {
                dirs.push(value.as_str());
            }
        }
        if let Some(ref value) = userprofile {
            if value.len() > 1 && !dirs.contains(&value.as_str()) {
                dirs.push(value.as_str());
            }
        }
        self.as_sanitized_string(&dirs)
    }

    pub fn as_sanitized_string(&self, home_dirs: &[&str]) -> String {
        let mut raw: Vec<u8> = self.bytes.iter().copied().collect();
        // Drop orphaned UTF-8 continuation bytes left if the 16 KiB window
        // sliced inside a multi-byte codepoint.
        while raw
            .first()
            .is_some_and(|byte| (byte & 0b1100_0000) == 0b1000_0000)
        {
            raw.remove(0);
        }
        let text = String::from_utf8_lossy(&raw).into_owned();
        let sanitized = sanitize_stderr_excerpt(&text, home_dirs);
        utf8_tail(&sanitized, MAX_STDERR_BYTES)
    }
}

fn utf8_tail(text: &str, max_bytes: usize) -> String {
    if text.len() <= max_bytes {
        return text.to_string();
    }
    let mut start = text.len() - max_bytes;
    while start < text.len() && !text.is_char_boundary(start) {
        start += 1;
    }
    text[start..].to_string()
}

fn is_ident_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_' || b == b'-'
}

fn is_bearer_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-' | b'+' | b'=' | b'/')
}

fn boundary_before(out: &str) -> bool {
    out.as_bytes()
        .last()
        .is_none_or(|&byte| !is_ident_byte(byte))
}

fn starts_with_ignore_ascii_case(haystack: &str, needle: &str) -> bool {
    haystack
        .as_bytes()
        .get(..needle.len())
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case(needle.as_bytes()))
}

fn scan_non_ws_len(s: &str) -> usize {
    s.bytes().take_while(|b| !b.is_ascii_whitespace()).count()
}

fn scan_ws_len(s: &str) -> usize {
    s.bytes()
        .take_while(|&b| b == b' ' || b == b'\t')
        .count()
}

fn match_url_redaction(rest: &str) -> Option<(usize, &'static str)> {
    let scheme_len = if starts_with_ignore_ascii_case(rest, "https://") {
        8
    } else if starts_with_ignore_ascii_case(rest, "http://") {
        7
    } else {
        return None;
    };
    let len = scan_non_ws_len(rest);
    if len <= scheme_len {
        return None;
    }
    let url = &rest[..len];
    let lower = url.to_ascii_lowercase();
    if lower.starts_with("https://accounts.google.com") {
        return Some((len, "[sign-in-url]"));
    }
    if lower.contains("/pair#") {
        return Some((len, "[pairing-url]"));
    }
    None
}

fn match_auth_header_or_bearer(rest: &str) -> Option<(usize, &'static str)> {
    if starts_with_ignore_ascii_case(rest, "authorization:") {
        let mut idx = "authorization:".len();
        let ws1 = scan_ws_len(&rest[idx..]);
        idx += ws1;
        if starts_with_ignore_ascii_case(&rest[idx..], "basic") {
            let after_basic = idx + "basic".len();
            let ws2 = scan_ws_len(&rest[after_basic..]);
            if ws2 > 0 {
                let tok_len = scan_non_ws_len(&rest[after_basic + ws2..]);
                if tok_len > 0 {
                    return Some((after_basic + ws2 + tok_len, "Authorization: Basic [redacted]"));
                }
            }
        }
    }
    if starts_with_ignore_ascii_case(rest, "x-api-key:") {
        let mut idx = "x-api-key:".len();
        let ws = scan_ws_len(&rest[idx..]);
        idx += ws;
        let tok_len = scan_non_ws_len(&rest[idx..]);
        if tok_len > 0 {
            return Some((idx + tok_len, "x-api-key: [redacted]"));
        }
    }
    if starts_with_ignore_ascii_case(rest, "bearer") {
        let after = "bearer".len();
        let ws = scan_ws_len(&rest[after..]);
        if ws > 0 {
            let tok_len = rest[after + ws..]
                .bytes()
                .take_while(|&b| is_bearer_char(b))
                .count();
            if tok_len > 0 {
                return Some((after + ws + tok_len, "Bearer [redacted]"));
            }
        }
    }
    None
}

fn match_prefixed_token(rest: &str) -> Option<usize> {
    let prefix_len = if rest.starts_with("sk-") || rest.starts_with("xai-") || rest.starts_with("AIza") || rest.starts_with("ghp_") {
        if rest.starts_with("sk-") {
            3
        } else {
            4
        }
    } else if rest.starts_with("xox")
        && rest.as_bytes().get(3).is_some_and(u8::is_ascii_alphabetic)
        && rest.as_bytes().get(4) == Some(&b'-')
    {
        5
    } else {
        return None;
    };

    let body_len = rest[prefix_len..]
        .bytes()
        .take_while(|&b| is_ident_byte(b))
        .count();
    if body_len >= 8 {
        Some(prefix_len + body_len)
    } else {
        None
    }
}

pub fn sanitize_stderr_excerpt(text: &str, home_dirs: &[&str]) -> String {
    let mut normalized = text.replace('\0', "");
    let mut homes: Vec<&str> = home_dirs
        .iter()
        .copied()
        .filter(|value| value.len() > 1)
        .collect();
    homes.sort_by_key(|b| std::cmp::Reverse(b.len()));
    homes.dedup();
    for home in homes {
        normalized = normalized.replace(home, "~");
    }

    let mut out = String::with_capacity(normalized.len());
    let mut i = 0usize;
    while i < normalized.len() {
        let rest = &normalized[i..];
        let alpha_boundary = out
            .as_bytes()
            .last()
            .is_none_or(|&byte| !byte.is_ascii_alphanumeric());
        if alpha_boundary {
            if let Some((consumed, replacement)) = match_url_redaction(rest) {
                out.push_str(replacement);
                i += consumed;
                continue;
            }
        }
        if boundary_before(&out) {
            if let Some((consumed, replacement)) = match_auth_header_or_bearer(rest) {
                out.push_str(replacement);
                i += consumed;
                continue;
            }
            if let Some(consumed) = match_prefixed_token(rest) {
                out.push_str("[redacted]");
                i += consumed;
                continue;
            }
        }
        let ch = rest.chars().next().expect("non-empty UTF-8 slice");
        out.push(ch);
        i += ch.len_utf8();
    }
    out.trim().to_string()
}

pub(in crate::acp) fn pump_stderr<R: Read>(mut reader: R, ring: Arc<Mutex<StderrRing>>) {
    let mut buf = [0u8; 4096];
    loop {
        match reader.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => {
                if let Ok(mut guard) = ring.lock() {
                    guard.push_bytes(&buf[..n]);
                }
            }
            Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => break,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn caps_large_stderr_to_16_kib_preserving_utf8() {
        let mut ring = StderrRing::new();
        let unit = "é🚀stderr-line\n";
        let mut payload = Vec::new();
        while payload.len() < 80 * 1024 {
            payload.extend_from_slice(unit.as_bytes());
        }
        payload.extend_from_slice(b"tail-marker");
        ring.push_bytes(&payload);
        assert!(ring.len() <= MAX_STDERR_BYTES);
        let excerpt = ring.as_sanitized_string(&[]);
        assert!(excerpt.len() <= MAX_STDERR_BYTES);
        assert!(excerpt.contains("tail-marker"));
    }

    #[test]
    fn redacts_bearer_basic_api_keys_urls_and_home_dirs() {
        let sk_secret = format!("sk-{}", "a".repeat(20));
        let xai_secret = format!("xai-{}", "b".repeat(20));
        let aiza_secret = format!("AIza{}", "c".repeat(20));
        let bearer_secret = format!("tok_{}", "z".repeat(16));
        let basic_secret = format!("dXNlcjpw{}", "Q".repeat(12));
        let input = format!(
            "Opening /home/tester/repo/src/lib.rs\n\
             Authorization: Bearer {bearer_secret}\n\
             Authorization: Basic {basic_secret}\n\
             x-api-key: {sk_secret}\n\
             keys {sk_secret} {xai_secret} {aiza_secret}\n\
             login https://accounts.google.com/o/oauth2/v2/auth?code=12345\n\
             pair https://host.test/pair#secret-frag\n"
        );
        let sanitized = sanitize_stderr_excerpt(&input, &["/home/tester"]);
        assert!(!sanitized.contains(&bearer_secret));
        assert!(!sanitized.contains(&basic_secret));
        assert!(!sanitized.contains(&sk_secret));
        assert!(!sanitized.contains(&xai_secret));
        assert!(!sanitized.contains(&aiza_secret));
        assert!(!sanitized.contains("/home/tester"));
        assert!(!sanitized.contains("code=12345"));
        assert!(!sanitized.contains("secret-frag"));
        assert!(sanitized.contains("~/repo/src/lib.rs"));
        assert!(sanitized.contains("Bearer [redacted]"));
        assert!(sanitized.contains("Authorization: Basic [redacted]"));
        assert!(sanitized.contains("[sign-in-url]"));
        assert!(sanitized.contains("[pairing-url]"));
    }
}
