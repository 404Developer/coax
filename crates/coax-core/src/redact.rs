//! Private links and keys must never reach a log, an error or the screen.
//! Playlist links hide credentials in the path as often as in the query, so
//! everything after the host is treated as secret.

pub const MASK: &str = "••••••";

/// `https://user:pw@host:8080/a/key/list?x=1` → `https://host:8080/••••••`
pub fn url(input: &str) -> String {
    let Some(at) = input.find("://") else { return MASK.to_string() };
    let (scheme, rest) = (&input[..at], &input[at + 3..]);
    let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let authority = &rest[..end];
    let host = authority.rsplit('@').next().unwrap_or(authority);
    if end >= rest.len() || &rest[end..] == "/" {
        format!("{scheme}://{host}")
    } else {
        format!("{scheme}://{host}/{MASK}")
    }
}

fn url_end(s: &str) -> usize {
    s.find(|c: char| c.is_whitespace() || "\"'<>)]}`".contains(c)).unwrap_or(s.len())
}

/// Masks every URL in free text, plus any of the given secrets on their own.
pub fn text(input: &str, secrets: &[String]) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(at) = rest.find("://") {
        let start = rest[..at].rfind(|c: char| !c.is_ascii_alphanumeric()).map_or(0, |i| {
            i + rest[i..].chars().next().map_or(1, char::len_utf8)
        });
        let end = at + 3 + url_end(&rest[at + 3..]);
        out.push_str(&rest[..start]);
        out.push_str(&url(&rest[start..end]));
        rest = &rest[end..];
    }
    out.push_str(rest);
    for secret in secrets.iter().filter(|s| s.len() >= 4) {
        if out.contains(secret.as_str()) {
            out = out.replace(secret.as_str(), MASK);
        }
    }
    out
}

/// Pieces of a private URL that identify the account when seen alone.
pub fn secrets_in(input: &str) -> Vec<String> {
    let Some(at) = input.find("://") else { return Vec::new() };
    let rest = &input[at + 3..];
    let split = rest.find(['/', '?']).unwrap_or(rest.len());
    let mut found: Vec<String> = Vec::new();
    if let Some((userinfo, _)) = rest[..split].rsplit_once('@') {
        found.extend(userinfo.split(':').map(str::to_string));
    }
    for part in rest[split..].split(['/', '?', '&', '#']) {
        let value = part.rsplit('=').next().unwrap_or(part);
        let digits = value.bytes().filter(u8::is_ascii_digit).count();
        // Long or digit-bearing segments are ids and keys; plain words are routes.
        if value.len() >= 16 || (value.len() >= 6 && digits >= 2) || (part.contains('=') && value.len() >= 4) {
            found.push(value.to_string());
        }
    }
    found.sort_by_key(|s| std::cmp::Reverse(s.len()));
    found.dedup();
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hides_path_query_and_userinfo() {
        assert_eq!(url("https://tv.example/iptv/12345/KEYKEYKEY/list"), format!("https://tv.example/{MASK}"));
        assert_eq!(url("http://u:p@host:8080/get.php?username=a&password=b"), format!("http://host:8080/{MASK}"));
        assert_eq!(url("https://host/"), "https://host");
        assert_eq!(url("not a url"), MASK);
    }

    #[test]
    fn hides_urls_and_bare_keys_in_text() {
        let private = "https://tv.example/iptv/12345678/AbC123xyZ9/IPTV-App";
        let secrets = secrets_in(private);
        let log = text(&format!("GET {private} failed (key AbC123xyZ9): 403"), &secrets);
        assert!(!log.contains("AbC123xyZ9") && !log.contains("12345678"), "{log}");
        assert!(log.contains("tv.example") && log.contains("403"));
    }

    #[test]
    fn survives_odd_text() {
        assert_eq!(text("é://x", &[]), "é://x");
        assert_eq!(text("nothing here", &[]), "nothing here");
        assert!(!text("(http://a/b/c)", &[]).contains("/b/"));
    }
}
