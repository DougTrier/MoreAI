// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! text_utils.rs — Shared output-safety helpers
//!
//! AUD-HIGH-014: Many paths in the codebase slice or truncate UTF-8 strings at
//! arbitrary byte indexes. Non-ASCII prompts, source files, model output, and
//! filenames can trigger panics when the byte index falls inside a multi-byte
//! character (e.g. emoji, CJK, Arabic, accented letters).
//!
//! All truncation of user-controlled text must go through these helpers.

/// Truncate `s` to at most `max_chars` Unicode scalar values.
/// Returns a `&str` slice — zero allocation when no truncation is needed.
pub fn truncate_chars(s: &str, max_chars: usize) -> &str {
    match s.char_indices().nth(max_chars) {
        Some((byte_pos, _)) => &s[..byte_pos],
        None => s,
    }
}

/// Truncate `s` to at most `max_bytes` bytes, backing up to the nearest valid
/// UTF-8 character boundary so the result is always valid UTF-8.
/// Returns a `&str` slice — zero allocation when no truncation is needed.
pub fn truncate_bytes(s: &str, max_bytes: usize) -> &str {
    if s.len() <= max_bytes {
        return s;
    }
    // Floor to a char boundary at or before max_bytes.
    let mut end = max_bytes;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    &s[..end]
}

/// Collect at most `max_chars` Unicode scalar values from `s` into an owned String.
/// Use this when you need an owned value rather than a borrow.
pub fn truncate_chars_owned(s: &str, max_chars: usize) -> String {
    truncate_chars(s, max_chars).to_string()
}

/// Collect at most `max_bytes` bytes from `s` (aligned to char boundary) into an owned String.
pub fn truncate_bytes_owned(s: &str, max_bytes: usize) -> String {
    truncate_bytes(s, max_bytes).to_string()
}

/// Escape `s` for safe insertion into an HTML text node.
/// Replaces `&`, `<`, `>`, `"`, and `'`.
pub fn html_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 16);
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

/// Escape `s` for safe insertion into an HTML attribute value (quoted with `"`).
pub fn html_escape_attr(s: &str) -> String {
    html_escape(s)
}

#[cfg(test)]
mod tests {
    use super::*;

    // ── truncate_chars ────────────────────────────────────────────────────────

    #[test]
    fn truncate_chars_ascii_exact() {
        assert_eq!(truncate_chars("hello", 5), "hello");
    }

    #[test]
    fn truncate_chars_ascii_shorter() {
        assert_eq!(truncate_chars("hello", 3), "hel");
    }

    #[test]
    fn truncate_chars_ascii_longer_limit() {
        assert_eq!(truncate_chars("hi", 10), "hi");
    }

    #[test]
    fn truncate_chars_emoji() {
        // 🎵 is U+1F3B5, 4 bytes; the string has 3 emoji = 12 bytes
        let s = "🎵🎶🎸";
        assert_eq!(truncate_chars(s, 2), "🎵🎶");
        assert_eq!(truncate_chars(s, 0), "");
    }

    #[test]
    fn truncate_chars_cjk() {
        let s = "日本語テスト";
        assert_eq!(truncate_chars(s, 3), "日本語");
    }

    #[test]
    fn truncate_chars_arabic() {
        let s = "مرحبا بالعالم";
        let got = truncate_chars(s, 5);
        // Verify result is valid UTF-8 and length ≤ 5 chars
        assert!(std::str::from_utf8(got.as_bytes()).is_ok());
        assert!(got.chars().count() <= 5);
    }

    #[test]
    fn truncate_chars_accented() {
        let s = "café résumé";
        assert_eq!(truncate_chars(s, 4), "café");
    }

    #[test]
    fn truncate_chars_boundary_zero() {
        assert_eq!(truncate_chars("abc", 0), "");
    }

    // ── truncate_bytes ────────────────────────────────────────────────────────

    #[test]
    fn truncate_bytes_ascii() {
        assert_eq!(truncate_bytes("hello world", 5), "hello");
    }

    #[test]
    fn truncate_bytes_within_limit() {
        assert_eq!(truncate_bytes("hi", 100), "hi");
    }

    #[test]
    fn truncate_bytes_mid_multibyte_backs_up() {
        // "é" is 2 bytes (0xC3 0xA9). Cut at 1 byte → back up to 0.
        let s = "é";
        assert_eq!(s.len(), 2);
        let got = truncate_bytes(s, 1);
        assert_eq!(got, "");
        assert!(std::str::from_utf8(got.as_bytes()).is_ok());
    }

    #[test]
    fn truncate_bytes_emoji_boundary() {
        // "🎵" is 4 bytes. Cut at 3 → backs up to 0.
        let s = "🎵abc";
        let got = truncate_bytes(s, 3);
        assert_eq!(got, "");
        // Cut at 4 → exactly the emoji.
        let got2 = truncate_bytes(s, 4);
        assert_eq!(got2, "🎵");
    }

    #[test]
    fn truncate_bytes_valid_utf8_always() {
        let inputs = ["hello", "café", "日本語", "🎵🎶🎸", "مرحبا"];
        for s in inputs {
            for max in 0..=s.len() {
                let got = truncate_bytes(s, max);
                assert!(
                    std::str::from_utf8(got.as_bytes()).is_ok(),
                    "invalid UTF-8 at max={max} for '{s}'"
                );
            }
        }
    }

    // ── html_escape ───────────────────────────────────────────────────────────

    #[test]
    fn html_escape_script_injection() {
        let got = html_escape("<script>alert('xss')</script>");
        assert!(!got.contains('<'));
        assert!(!got.contains('>'));
        assert!(got.contains("&lt;script&gt;"));
    }

    #[test]
    fn html_escape_quotes() {
        assert_eq!(html_escape("\"hello\""), "&quot;hello&quot;");
    }

    #[test]
    fn html_escape_ampersand() {
        assert_eq!(html_escape("a & b"), "a &amp; b");
    }

    #[test]
    fn html_escape_single_quote() {
        assert_eq!(html_escape("it's"), "it&#39;s");
    }

    #[test]
    fn html_escape_unicode_passthrough() {
        let s = "日本語 🎵 café";
        let got = html_escape(s);
        assert!(got.contains("日本語"));
        assert!(got.contains("🎵"));
        assert!(got.contains("café"));
    }

    #[test]
    fn html_escape_multiline() {
        let s = "line1\nline2\nline3";
        let got = html_escape(s);
        assert_eq!(got, "line1\nline2\nline3");
    }

    #[test]
    fn html_escape_empty() {
        assert_eq!(html_escape(""), "");
    }
}
