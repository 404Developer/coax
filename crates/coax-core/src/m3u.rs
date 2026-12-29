//! Streaming M3U/M3U8 channel-list parser. Real playlists reach 100k+ entries
//! and are rarely well formed, so it takes chunks and never fails on one line.

use crate::inflate::Inflate;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Live,
    OnDemand,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Entry {
    pub name: String,
    pub tvg_id: String,
    pub logo: String,
    pub group: String,
    pub number: Option<u32>,
    pub url: String,
    pub user_agent: Option<String>,
    pub referer: Option<String>,
    pub kind: Kind,
}

#[derive(Debug, Default)]
pub struct Playlist {
    pub entries: Vec<Entry>,
    pub on_demand: usize,
    pub epg_urls: Vec<String>,
}

#[derive(Default)]
struct Pending {
    name: String,
    attrs: Vec<(String, String)>,
    group: Option<String>,
    user_agent: Option<String>,
    referer: Option<String>,
    has_info: bool,
}

#[derive(Default)]
pub struct PlaylistParser {
    inflate: Inflate,
    buf: Vec<u8>,
    pending: Pending,
    out: Playlist,
    head: String,
}

impl PlaylistParser {
    pub fn feed(&mut self, chunk: &[u8]) -> Result<(), String> {
        self.inflate.push(chunk, &mut self.buf)?;
        self.drain_lines(false);
        Ok(())
    }

    pub fn entries_so_far(&self) -> usize {
        self.out.entries.len()
    }

    pub fn finish(mut self) -> Result<Playlist, String> {
        let mut tail = Vec::new();
        self.inflate.finish(&mut tail);
        self.buf.append(&mut tail);
        self.drain_lines(true);
        if self.out.entries.is_empty() {
            let head = self.head.trim_start().to_ascii_lowercase();
            return Err(if self.out.on_demand > 0 {
                "This playlist only contains on-demand titles, and Coax plays live channels.".into()
            } else if head.starts_with('<') {
                "The link returned a web page instead of a playlist. Check that it is still valid.".into()
            } else if head.is_empty() {
                "The playlist is empty.".into()
            } else {
                "No channels were found. The link may not be an M3U playlist.".into()
            });
        }
        Ok(self.out)
    }

    fn drain_lines(&mut self, last: bool) {
        let buf = std::mem::take(&mut self.buf);
        let mut start = 0;
        for end in memchr::memchr_iter(b'\n', &buf) {
            self.line(&decode(&buf[start..end]));
            start = end + 1;
        }
        if last {
            if start < buf.len() {
                self.line(&decode(&buf[start..]));
            }
        } else {
            self.buf = buf[start..].to_vec();
        }
    }

    fn line(&mut self, raw: &str) {
        let line = raw.trim_start_matches('\u{feff}').trim();
        if line.is_empty() {
            return;
        }
        if self.head.is_empty() {
            self.head = line.chars().take(64).collect();
        }
        if let Some(rest) = strip_tag(line, "#EXTINF:") {
            let (attrs, name) = parse_info(rest);
            // Options may precede the EXTINF line they belong to.
            let old = std::mem::take(&mut self.pending);
            let keep = !old.has_info;
            self.pending = Pending {
                name,
                attrs,
                has_info: true,
                group: if keep { old.group } else { None },
                user_agent: if keep { old.user_agent } else { None },
                referer: if keep { old.referer } else { None },
            };
        } else if let Some(rest) = strip_tag(line, "#EXTGRP:") {
            self.pending.group = Some(rest.trim().to_string());
        } else if let Some(rest) = strip_tag(line, "#EXTVLCOPT:") {
            if let Some((key, value)) = rest.split_once('=') {
                let value = value.trim().trim_matches('"').to_string();
                match key.trim().to_ascii_lowercase().as_str() {
                    "http-user-agent" => self.pending.user_agent = Some(value),
                    "http-referrer" | "http-referer" => self.pending.referer = Some(value),
                    _ => {}
                }
            }
        } else if let Some(rest) = strip_tag(line, "#EXTM3U") {
            for (key, value) in parse_attrs(rest).0 {
                if matches!(key.as_str(), "x-tvg-url" | "url-tvg" | "tvg-url") {
                    let urls = value.split(',').map(str::trim).filter(|u| u.starts_with("http"));
                    self.out.epg_urls.extend(urls.map(str::to_string));
                }
            }
        } else if !line.starts_with('#') {
            self.stream(line);
        }
    }

    fn stream(&mut self, line: &str) {
        let info = std::mem::take(&mut self.pending);
        if !line.contains("://") {
            return;
        }
        // Kodi style options: http://host/x.ts|User-Agent=Foo&Referer=http://bar
        let (url, options) = line.split_once('|').unwrap_or((line, ""));
        let (mut user_agent, mut referer) = (info.user_agent, info.referer);
        for pair in options.split('&') {
            if let Some((key, value)) = pair.split_once('=') {
                match key.to_ascii_lowercase().as_str() {
                    "user-agent" => user_agent = Some(percent_decode(value)),
                    "referer" | "referrer" => referer = Some(percent_decode(value)),
                    _ => {}
                }
            }
        }
        let attr = |key: &str| {
            info.attrs.iter().find(|(k, _)| k == key).map(|(_, v)| v.trim()).filter(|v| !v.is_empty())
        };
        let name = [Some(info.name.trim()), attr("tvg-name"), attr("tvg-id")]
            .into_iter()
            .flatten()
            .find(|n| !n.is_empty())
            .unwrap_or("Unnamed channel")
            .to_string();
        // "##### US SPORTS #####" rows are visual separators, not channels.
        if ["###", "===", "---", "***", "•••"].iter().any(|mark| name.starts_with(mark)) {
            return;
        }
        let kind = kind_of(attr("tvg-type").unwrap_or(""), url);
        if kind == Kind::OnDemand {
            self.out.on_demand += 1;
            return;
        }
        let group = attr("group-title").map(str::to_string).or(info.group).unwrap_or_default();
        self.out.entries.push(Entry {
            tvg_id: attr("tvg-id").unwrap_or("").to_string(),
            logo: attr("tvg-logo").filter(|l| l.starts_with("http")).unwrap_or("").to_string(),
            group: group.split(';').next().unwrap_or("").trim().to_string(),
            number: attr("tvg-chno").and_then(|n| n.parse().ok()),
            name,
            url: url.trim().to_string(),
            user_agent,
            referer,
            kind,
        });
    }
}

fn decode(bytes: &[u8]) -> String {
    match std::str::from_utf8(bytes) {
        Ok(s) => s.to_string(),
        // Older exporters write Latin-1.
        Err(_) => bytes.iter().map(|&b| b as char).collect(),
    }
}

fn strip_tag<'a>(line: &'a str, tag: &str) -> Option<&'a str> {
    let head = line.get(..tag.len())?;
    head.eq_ignore_ascii_case(tag).then(|| &line[tag.len()..])
}

fn kind_of(tvg_type: &str, url: &str) -> Kind {
    match tvg_type.to_ascii_lowercase().as_str() {
        "movie" | "movies" | "series" | "vod" | "tvshow" | "tvshows" => return Kind::OnDemand,
        "live" => return Kind::Live,
        _ => {}
    }
    let path = url.split(['?', '#']).next().unwrap_or(url).to_ascii_lowercase();
    let on_demand = path.contains("/movie/")
        || path.contains("/series/")
        || [".mp4", ".mkv", ".avi", ".mov", ".m4v", ".wmv"].iter().any(|ext| path.ends_with(ext));
    if on_demand { Kind::OnDemand } else { Kind::Live }
}

/// Splits `-1 key="value" key2=value,Display, name` into attributes and name.
fn parse_info(rest: &str) -> (Vec<(String, String)>, String) {
    let (attrs, tail) = parse_attrs(rest);
    let name = tail.trim_start().strip_prefix(',').unwrap_or(tail).trim().to_string();
    (attrs, name)
}

/// Reads attributes until the comma that starts the display name.
fn parse_attrs(input: &str) -> (Vec<(String, String)>, &str) {
    let mut attrs = Vec::new();
    let mut rest = input;
    loop {
        let trimmed = rest.trim_start();
        if trimmed.is_empty() || trimmed.starts_with(',') {
            return (attrs, trimmed);
        }
        let stop = trimmed.find(|c: char| c == '=' || c == ',' || c.is_whitespace()).unwrap_or(trimmed.len());
        if !trimmed[stop..].starts_with('=') {
            // Duration ("-1") or junk before the comma.
            rest = &trimmed[stop..];
            continue;
        }
        let key = trimmed[..stop].to_ascii_lowercase();
        let value = &trimmed[stop + 1..];
        let quote = value.chars().next().filter(|c| *c == '"' || *c == '\'');
        let (text, after) = match quote {
            Some(q) => {
                let body = &value[1..];
                let end = closing_quote(body, q);
                (&body[..end], body.get(end + 1..).unwrap_or(""))
            }
            None => {
                let end = value.find(|c: char| c == ',' || c.is_whitespace()).unwrap_or(value.len());
                (&value[..end], &value[end..])
            }
        };
        attrs.push((key, text.to_string()));
        rest = after;
    }
}

/// Values may contain stray quotes (`tvg-name="The "Late" Show"`). The real end
/// is the first quote followed by another attribute, the comma, or nothing.
fn closing_quote(body: &str, quote: char) -> usize {
    let mut first = None;
    for (at, _) in body.match_indices(quote) {
        first.get_or_insert(at);
        let after = body[at + 1..].trim_start();
        let word = after.find(|c: char| !(c.is_ascii_alphanumeric() || c == '-' || c == '_')).unwrap_or(after.len());
        if after.is_empty() || after.starts_with(',') || (word > 0 && after[word..].starts_with('=')) {
            return at;
        }
    }
    first.unwrap_or(body.len())
}

pub(crate) fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let hex = (bytes[i] == b'%')
            .then(|| bytes.get(i + 1..i + 3))
            .flatten()
            .and_then(|h| std::str::from_utf8(h).ok())
            .and_then(|h| u8::from_str_radix(h, 16).ok());
        match hex {
            Some(byte) => {
                out.push(byte);
                i += 3;
            }
            None => {
                out.push(bytes[i]);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(text: &str) -> Playlist {
        let mut p = PlaylistParser::default();
        // Tiny chunks prove line reassembly.
        for chunk in text.as_bytes().chunks(7) {
            p.feed(chunk).unwrap();
        }
        p.finish().unwrap()
    }

    #[test]
    fn reads_a_typical_entry() {
        let p = parse("#EXTM3U x-tvg-url=\"http://a/e.xml,http://b/e.xml\"\r\n#EXTINF:-1 tvg-id=\"one.uk\" tvg-logo=\"http://l/1.png\" tvg-chno=\"101\" group-title=\"News, World\",Channel, One\r\nhttp://host/u/p/1\r\n");
        assert_eq!(p.epg_urls, ["http://a/e.xml", "http://b/e.xml"]);
        let e = &p.entries[0];
        assert_eq!((e.name.as_str(), e.group.as_str(), e.number), ("Channel, One", "News, World", Some(101)));
        assert_eq!((e.tvg_id.as_str(), e.logo.as_str()), ("one.uk", "http://l/1.png"));
    }

    #[test]
    fn tolerates_stray_quotes_and_missing_pieces() {
        let p = parse("#EXTINF:-1 tvg-name=\"The \"Late\" Show\" group-title='Talk',\nhttp://h/1\n#EXTINF:0,Plain\nhttp://h/2\nhttp://h/3\n");
        assert_eq!(p.entries[0].name, "The \"Late\" Show");
        assert_eq!(p.entries[0].group, "Talk");
        assert_eq!(p.entries[1].name, "Plain");
        assert_eq!(p.entries[2].name, "Unnamed channel");
    }

    #[test]
    fn reads_player_options() {
        let p = parse("#EXTVLCOPT:http-user-agent=Early\n#EXTINF:-1,A\n#EXTVLCOPT:http-referrer=http://r/\nhttp://h/1\n#EXTINF:-1,B\n#EXTGRP:Kids\nhttp://h/2|User-Agent=My%20App&Referer=http://z/\n#EXTINF:-1,C\nhttp://h/3\n");
        assert_eq!(p.entries[0].user_agent.as_deref(), Some("Early"));
        assert_eq!(p.entries[0].referer.as_deref(), Some("http://r/"));
        assert_eq!(p.entries[1].user_agent.as_deref(), Some("My App"));
        assert_eq!((p.entries[1].url.as_str(), p.entries[1].group.as_str()), ("http://h/2", "Kids"));
        assert_eq!(p.entries[2].user_agent, None);
        assert_eq!(p.entries[2].group, "");
    }

    #[test]
    fn separates_on_demand_and_decorations() {
        let p = parse("#EXTINF:-1 tvg-type=\"movie\",Film\nhttp://h/9\n#EXTINF:-1,Ep\nhttp://h/series/u/p/1.mkv\n#EXTINF:-1,##### SPORTS #####\nhttp://h/0\n#EXTINF:-1,Live\nhttp://h/1.ts\n");
        assert_eq!((p.entries.len(), p.on_demand), (1, 2));
    }

    #[test]
    fn explains_unusable_input() {
        let fail = |text: &str| {
            let mut p = PlaylistParser::default();
            p.feed(text.as_bytes()).unwrap();
            p.finish().unwrap_err()
        };
        assert!(fail("<!doctype html><html>").contains("web page"));
        assert!(fail("").contains("empty"));
        assert!(fail("hello").contains("No channels"));
        assert!(fail("#EXTINF:-1,F\nhttp://h/a.mp4").contains("on-demand"));
    }

    #[test]
    fn accepts_gzip_and_latin1() {
        use std::io::Write;
        let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        gz.write_all(b"#EXTINF:-1,T\xe9l\xe9\nhttp://h/1\n").unwrap();
        let mut p = PlaylistParser::default();
        for chunk in gz.finish().unwrap().chunks(5) {
            p.feed(chunk).unwrap();
        }
        assert_eq!(p.finish().unwrap().entries[0].name, "Télé");
    }

    #[test]
    fn never_panics_on_garbage() {
        let base = "#EXTINF:-1 tvg-id=\"é\" x='y\" group-title=\"Ω\",Näme|\"\nhttp://h/%zz|User-Agent=%E9%\n";
        for cut in 0..base.len() {
            let mut p = PlaylistParser::default();
            p.feed(&base.as_bytes()[cut..]).unwrap();
            let _ = p.finish();
            let mut p = PlaylistParser::default();
            p.feed(&base.as_bytes()[..cut]).unwrap();
            let _ = p.finish();
        }
    }
}
