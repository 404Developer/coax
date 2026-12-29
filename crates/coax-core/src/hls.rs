//! Rewrites HLS playlists so every nested link goes through the local proxy.

/// Resolves `reference` against `base` (enough of RFC 3986 for playlists).
pub fn resolve(base: &str, reference: &str) -> String {
    if reference.contains("://") {
        return reference.to_string();
    }
    let scheme_end = base.find("://").map_or(0, |i| i + 3);
    if let Some(rest) = reference.strip_prefix("//") {
        return format!("{}//{rest}", &base[..scheme_end.saturating_sub(2)]);
    }
    let origin_end = scheme_end + base[scheme_end..].find('/').unwrap_or(base.len() - scheme_end);
    let origin = &base[..origin_end];
    if reference.starts_with('/') {
        return format!("{origin}{reference}");
    }
    let path = base[origin_end..].split(['?', '#']).next().unwrap_or("");
    if reference.starts_with('?') {
        return format!("{origin}{path}{reference}");
    }
    let mut segments: Vec<&str> = path.split('/').skip(1).collect();
    segments.pop();
    let (ref_path, query) = reference.split_at(reference.find('?').unwrap_or(reference.len()));
    for part in ref_path.split('/') {
        match part {
            "." => {}
            ".." => {
                segments.pop();
            }
            other => segments.push(other),
        }
    }
    format!("{origin}/{}{query}", segments.join("/"))
}

pub fn rewrite(body: &str, base: &str, map: impl Fn(&str) -> String) -> String {
    let mut out = String::with_capacity(body.len() * 2);
    for line in body.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with('#') {
            match trimmed.find("URI=\"").map(|i| i + 5) {
                Some(start) => match trimmed[start..].find('"') {
                    Some(len) => {
                        out.push_str(&trimmed[..start]);
                        out.push_str(&map(&resolve(base, &trimmed[start..start + len])));
                        out.push_str(&trimmed[start + len..]);
                    }
                    None => out.push_str(trimmed),
                },
                None => out.push_str(trimmed),
            }
        } else if !trimmed.is_empty() {
            out.push_str(&map(&resolve(base, trimmed)));
        }
        out.push('\n');
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_references() {
        let base = "https://h:8/a/b/list.m3u8?t=1";
        assert_eq!(resolve(base, "seg.ts?x=1"), "https://h:8/a/b/seg.ts?x=1");
        assert_eq!(resolve(base, "../c.ts"), "https://h:8/a/c.ts");
        assert_eq!(resolve(base, "/root.ts"), "https://h:8/root.ts");
        assert_eq!(resolve(base, "//cdn/x"), "https://cdn/x");
        assert_eq!(resolve(base, "http://o/x"), "http://o/x");
        assert_eq!(resolve("http://h", "x.ts"), "http://h/x.ts");
    }

    #[test]
    fn rewrites_lines_and_uri_attributes() {
        let body = "#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"k.bin\",IV=0x1\n#EXTINF:4,\nseg1.ts\n";
        let got = rewrite(body, "http://h/a/l.m3u8", |u| format!("P({u})"));
        assert_eq!(got, "#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"P(http://h/a/k.bin)\",IV=0x1\n#EXTINF:4,\nP(http://h/a/seg1.ts)\n");
    }
}
