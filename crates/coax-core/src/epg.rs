//! Streaming XMLTV parser. Works on complete `<channel>` and `<programme>`
//! elements as they arrive and skips anything the playlist cannot use before
//! decoding it, which keeps a 400 MB guide affordable even on a TV.

use crate::guide::{Genre, Guide, GuideChannel, Programme, Strings};
use crate::inflate::Inflate;
use crate::matcher::Wanted;
use memchr::memmem;
use rustc_hash::FxHashMap;

#[derive(Debug, Clone, Copy)]
pub struct Limits {
    pub from: u32,
    pub to: u32,
    pub desc_chars: usize,
    pub shift_min: i32,
}

/// A malformed element longer than this is skipped instead of buffered.
const MAX_ELEMENT: usize = 1 << 20;

pub struct EpgParser {
    inflate: Inflate,
    buf: Vec<u8>,
    wanted: Wanted,
    limits: Limits,
    strings: Strings,
    channels: Vec<GuideChannel>,
    /// Guide ids of the current document only; ids may repeat across documents.
    ids: FxHashMap<Vec<u8>, Option<u32>>,
    items: Vec<(u32, Programme)>,
    seen: usize,
    seen_here: usize,
    head: Vec<u8>,
}

impl EpgParser {
    pub fn new(wanted: Wanted, limits: Limits) -> Self {
        Self {
            inflate: Inflate::default(),
            buf: Vec::new(),
            wanted,
            limits,
            strings: Strings::default(),
            channels: Vec::new(),
            ids: FxHashMap::default(),
            items: Vec::new(),
            seen: 0,
            seen_here: 0,
            head: Vec::new(),
        }
    }

    pub fn programmes_seen(&self) -> usize {
        self.seen
    }

    pub fn feed(&mut self, chunk: &[u8]) -> Result<(), String> {
        self.inflate.push(chunk, &mut self.buf)?;
        self.scan();
        Ok(())
    }

    /// Ends one document. Several guide links can feed the same parser.
    pub fn end_document(&mut self) -> Result<(), String> {
        let mut tail = Vec::new();
        self.inflate.finish(&mut tail);
        self.buf.append(&mut tail);
        self.scan();
        self.buf.clear();
        self.inflate = Inflate::default();
        self.ids.clear();
        let head = String::from_utf8_lossy(&std::mem::take(&mut self.head)).to_ascii_lowercase();
        if std::mem::take(&mut self.seen_here) == 0 {
            return Err(if head.contains("<!doctype html") || head.contains("<html") {
                "The guide link returned a web page instead of guide data.".into()
            } else {
                "The guide contains no programmes.".into()
            });
        }
        Ok(())
    }

    pub fn finish(self) -> Guide {
        Guide::assemble(self.strings, self.channels, self.items)
    }

    fn scan(&mut self) {
        let buf = std::mem::take(&mut self.buf);
        if self.head.len() < 256 {
            let take = (256 - self.head.len()).min(buf.len());
            self.head.extend_from_slice(&buf[..take]);
        }
        let mut pos = 0;
        while let Some(open) = memchr::memchr(b'<', &buf[pos..]).map(|i| pos + i) {
            pos = open;
            let rest = &buf[open..];
            if rest.len() < 12 {
                break;
            }
            let closing: &[u8] = if rest.starts_with(b"<programme") {
                b"</programme>"
            } else if rest.starts_with(b"<channel") {
                b"</channel>"
            } else {
                pos += 1;
                continue;
            };
            let Some(tag_end) = tag_end(rest) else {
                if rest.len() > MAX_ELEMENT {
                    pos += 1;
                    continue;
                }
                break;
            };
            let self_closed = rest[tag_end - 1] == b'/';
            let (body, length) = if self_closed {
                (&rest[..0], tag_end + 1)
            } else {
                match memmem::find(&rest[tag_end..], closing) {
                    Some(at) => (&rest[tag_end + 1..tag_end + at], tag_end + at + closing.len()),
                    None if rest.len() > MAX_ELEMENT => {
                        pos += 1;
                        continue;
                    }
                    None => break,
                }
            };
            let tag = &rest[..tag_end];
            if closing.len() == 12 {
                self.programme(tag, body);
            } else {
                self.channel(tag, body);
            }
            pos += length;
        }
        self.buf = buf[pos.min(buf.len())..].to_vec();
        if !self.buf.contains(&b'<') {
            self.buf.clear();
        }
    }

    fn channel(&mut self, tag: &[u8], body: &[u8]) {
        let Some(raw) = attr(tag, b"id") else { return };
        let id = decode(raw);
        let (mut names, mut icon) = (Vec::new(), String::new());
        children(body, |name, attrs, inner| match name {
            b"display-name" => names.push(decode(inner)),
            b"icon" if icon.is_empty() => icon = attr(attrs, b"src").map(decode).unwrap_or_default(),
            _ => {}
        });
        let wanted = self.wanted.ids.contains(&id.to_lowercase())
            || names.iter().any(|n| self.wanted.names.contains(&crate::names::match_key(n)));
        let slot = wanted.then(|| {
            self.channels.push(GuideChannel { id, names, icon, ..Default::default() });
            self.channels.len() as u32 - 1
        });
        self.ids.insert(raw.to_vec(), slot);
    }

    fn programme(&mut self, tag: &[u8], body: &[u8]) {
        self.seen += 1;
        self.seen_here += 1;
        let Some(raw) = attr(tag, b"channel") else { return };
        let slot = match self.ids.get(raw) {
            Some(slot) => *slot,
            None => {
                // Undeclared channel: usable only when the playlist names its id.
                let id = decode(raw);
                let slot = self.wanted.ids.contains(&id.to_lowercase()).then(|| {
                    self.channels.push(GuideChannel { id, ..Default::default() });
                    self.channels.len() as u32 - 1
                });
                self.ids.insert(raw.to_vec(), slot);
                slot
            }
        };
        let Some(channel) = slot else { return };
        let shift = i64::from(self.limits.shift_min) * 60;
        let time = |key: &[u8]| {
            attr(tag, key).and_then(parse_time).map(|t| (t + shift).clamp(0, i64::from(u32::MAX)) as u32)
        };
        let Some(start) = time(b"start") else { return };
        let stop = time(b"stop").unwrap_or(0);
        if start >= self.limits.to || (stop != 0 && stop <= self.limits.from) || (stop == 0 && start + 14_400 < self.limits.from) {
            return;
        }
        let mut p = Programme { start, stop, ..Default::default() };
        let limit = self.limits.desc_chars;
        let strings = &mut self.strings;
        children(body, |name, attrs, inner| match name {
            b"title" if p.title == 0 => p.title = strings.intern(&decode(inner)),
            b"sub-title" if p.subtitle == 0 => p.subtitle = strings.intern(&decode(inner)),
            b"desc" if p.desc == 0 => p.desc = strings.intern(&shorten(&decode(inner), limit)),
            b"category" => {
                let category = decode(inner);
                if p.genre == Genre::None {
                    p.genre = Genre::of(&category);
                }
                if p.category == 0 {
                    p.category = strings.intern(&category);
                }
            }
            b"icon" if p.icon == 0 => {
                p.icon = strings.intern(&attr(attrs, b"src").map(decode).filter(|s| s.starts_with("http")).unwrap_or_default());
            }
            b"episode-num" => {
                if let Some(text) = episode(attr(attrs, b"system").unwrap_or(b""), &decode(inner)) {
                    p.episode = strings.intern(&text);
                }
            }
            b"new" => p.is_new = true,
            _ => {}
        });
        self.items.push((channel, p));
    }
}

/// End of the opening tag, ignoring `>` inside quoted attributes.
fn tag_end(tag: &[u8]) -> Option<usize> {
    let mut quote = 0u8;
    for (i, &b) in tag.iter().enumerate() {
        match b {
            b'"' | b'\'' if quote == 0 => quote = b,
            _ if b == quote => quote = 0,
            b'>' if quote == 0 => return Some(i),
            _ => {}
        }
    }
    None
}

fn attr<'a>(tag: &'a [u8], key: &[u8]) -> Option<&'a [u8]> {
    let mut from = 0;
    while let Some(at) = memmem::find(&tag[from..], key).map(|i| from + i) {
        let end = at + key.len();
        let starts = at > 0 && tag[at - 1].is_ascii_whitespace();
        let rest = &tag[end..];
        let eq = rest.iter().position(|b| !b.is_ascii_whitespace()).filter(|&i| rest[i] == b'=');
        if let (true, Some(eq)) = (starts, eq) {
            let value = &rest[eq + 1..];
            let open = value.iter().position(|b| !b.is_ascii_whitespace())?;
            let quote = value[open];
            if quote != b'"' && quote != b'\'' {
                return None;
            }
            let value = &value[open + 1..];
            return memchr::memchr(quote, value).map(|close| &value[..close]);
        }
        from = end;
    }
    None
}

/// Calls `f(name, tag, inner)` for each direct child element.
fn children<'a>(body: &'a [u8], mut f: impl FnMut(&'a [u8], &'a [u8], &'a [u8])) {
    let mut rest = body;
    while let Some(open) = memchr::memchr(b'<', rest) {
        rest = &rest[open + 1..];
        let name_len = rest.iter().position(|b| b.is_ascii_whitespace() || *b == b'>' || *b == b'/').unwrap_or(rest.len());
        let name = &rest[..name_len];
        if name.is_empty() || name[0] == b'!' || name[0] == b'?' {
            continue;
        }
        let Some(end) = tag_end(rest) else { return };
        let tag = &rest[..end];
        rest = &rest[end + 1..];
        if tag.ends_with(b"/") {
            f(name, tag, b"");
            continue;
        }
        let mut close = Vec::with_capacity(name.len() + 3);
        close.extend_from_slice(b"</");
        close.extend_from_slice(name);
        close.push(b'>');
        let Some(at) = memmem::find(rest, &close) else { continue };
        f(name, tag, &rest[..at]);
        rest = &rest[at + close.len()..];
    }
}

fn decode(raw: &[u8]) -> String {
    let text = String::from_utf8_lossy(raw);
    let mut out = String::with_capacity(text.len());
    let mut rest: &str = text.trim();
    loop {
        let Some(at) = rest.find(['&', '<']) else {
            out.push_str(rest);
            break;
        };
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        if let Some(cdata) = rest.strip_prefix("<![CDATA[") {
            let end = cdata.find("]]>").unwrap_or(cdata.len());
            out.push_str(&cdata[..end]);
            rest = cdata.get(end + 3..).unwrap_or("");
        } else if rest.starts_with('<') {
            // Stray markup inside text.
            rest = rest.find('>').map_or("", |i| &rest[i + 1..]);
        } else {
            let entity = rest[1..].find(';').filter(|&i| i <= 8).map(|i| &rest[1..=i]);
            match entity.and_then(|e| Some((e.len() + 2, entity_char(e)?))) {
                Some((len, c)) => {
                    out.push(c);
                    rest = &rest[len..];
                }
                None => {
                    out.push('&');
                    rest = &rest[1..];
                }
            }
        }
    }
    let trimmed = out.trim();
    if trimmed.len() == out.len() { out } else { trimmed.to_string() }
}

fn entity_char(entity: &str) -> Option<char> {
    Some(match entity {
        "amp" => '&',
        "lt" => '<',
        "gt" => '>',
        "quot" => '"',
        "apos" => '\'',
        "nbsp" => ' ',
        _ => {
            let digits = entity.strip_prefix('#')?;
            let code = match digits.strip_prefix(['x', 'X']) {
                Some(hex) => u32::from_str_radix(hex, 16).ok()?,
                None => digits.parse().ok()?,
            };
            char::from_u32(code)?
        }
    })
}

fn shorten(text: &str, limit: usize) -> String {
    match text.char_indices().nth(limit) {
        Some((at, _)) => {
            let whole = text[at..].starts_with(' ');
            let cut = text[..at].rfind(' ').filter(|&i| !whole && i > at / 2).unwrap_or(at);
            format!("{}…", text[..cut].trim_end_matches([',', '.', ' ']))
        }
        None => text.to_string(),
    }
}

/// `xmltv_ns` "0.2." and on-screen "S01E03" both become "S1 E3".
fn episode(system: &[u8], value: &str) -> Option<String> {
    if system == b"xmltv_ns" {
        let mut parts = value.split('.').map(|p| p.split('/').next().unwrap_or("").trim().parse::<u32>().ok());
        return match (parts.next().flatten(), parts.next().flatten()) {
            (Some(s), Some(e)) => Some(format!("S{} E{}", s + 1, e + 1)),
            (None, Some(e)) => Some(format!("Ep {}", e + 1)),
            _ => None,
        };
    }
    let upper = value.trim().to_ascii_uppercase();
    let (season, ep) = upper.strip_prefix('S')?.split_once('E')?;
    Some(format!("S{} E{}", season.trim().parse::<u32>().ok()?, ep.trim().parse::<u32>().ok()?))
}

/// `20261228200000 +0100`, with missing seconds or zone tolerated.
pub fn parse_time(raw: &[u8]) -> Option<i64> {
    let digits = raw.iter().take_while(|b| b.is_ascii_digit()).count().min(14);
    if digits < 8 {
        return None;
    }
    let num = |from: usize, to: usize| -> i64 {
        if to > digits { return 0 }
        raw[from..to].iter().fold(0, |n, b| n * 10 + i64::from(b - b'0'))
    };
    let (year, month, day) = (num(0, 4), num(4, 6), num(6, 8));
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    // Days since 1970 (Howard Hinnant's civil calendar algorithm).
    let y = if month <= 2 { year - 1 } else { year };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (month + if month > 2 { -3 } else { 9 }) + 2) / 5 + day - 1;
    let days = era * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719_468;
    let local = days * 86_400 + num(8, 10) * 3600 + num(10, 12) * 60 + num(12, 14);

    let zone: Vec<u8> = raw[digits..].iter().copied().filter(|b| !b.is_ascii_whitespace() && *b != b':').collect();
    let offset = match zone.first() {
        Some(sign @ (b'+' | b'-')) if zone.len() >= 5 && zone[1..5].iter().all(u8::is_ascii_digit) => {
            let d = |i: usize| i64::from(zone[i] - b'0');
            let seconds = (d(1) * 10 + d(2)) * 3600 + (d(3) * 10 + d(4)) * 60;
            if *sign == b'-' { -seconds } else { seconds }
        }
        _ => 0,
    };
    Some(local - offset)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn wanted(ids: &[&str], names: &[&str]) -> Wanted {
        Wanted { ids: ids.iter().map(|s| s.to_string()).collect(), names: names.iter().map(|s| s.to_string()).collect() }
    }

    fn limits() -> Limits {
        Limits { from: 0, to: u32::MAX, desc_chars: 400, shift_min: 0 }
    }

    fn parse(xml: &str, wanted: Wanted, limits: Limits, chunk: usize) -> Guide {
        let mut p = EpgParser::new(wanted, limits);
        for part in xml.as_bytes().chunks(chunk) {
            p.feed(part).unwrap();
        }
        p.end_document().unwrap();
        p.finish()
    }

    const DOC: &str = r#"<?xml version="1.0"?><!DOCTYPE tv SYSTEM "xmltv.dtd"><tv>
<channel id="One&amp;Only.uk"><display-name>One &amp; Only</display-name><icon src="http://i/1.png?a=1&amp;b=2"/></channel>
<channel id="skip"><display-name>Skipped</display-name></channel>
<programme start="20261228200000 +0100" stop="20261228210000 +0100" channel="One&amp;Only.uk">
 <title lang="en">Tom &amp; Jerry &#8212; <![CDATA[<Live>]]></title><title lang="de">Nein</title><sub-title>Pilot</sub-title>
 <desc>A cat, a mouse > a dog.</desc><category>Children's</category><category>Movies</category>
 <credits><actor>Someone</actor></credits><episode-num system="xmltv_ns">0.2.0/1</episode-num>
 <icon src='http://i/p.jpg'/><new/></programme>
<programme start="20261228210000 +0100" channel="One&amp;Only.uk"><title>Next</title></programme>
<programme start="20261228200000" stop="20261228210000" channel="skip"><title>No</title></programme>
</tv>"#;

    #[test]
    fn reads_programmes_at_any_chunk_size() {
        for chunk in [1, 13, 64, 4096] {
            let g = parse(DOC, wanted(&["one&only.uk"], &[]), limits(), chunk);
            assert_eq!(g.channels.len(), 1, "chunk {chunk}");
            assert_eq!(g.channels[0].icon, "http://i/1.png?a=1&b=2");
            let list = g.of(0);
            assert_eq!(list.len(), 2);
            let (p, s) = (&list[0], &g.strings);
            assert_eq!(s.get(p.title), "Tom & Jerry — <Live>");
            assert_eq!((s.get(p.subtitle), s.get(p.episode), s.get(p.icon)), ("Pilot", "S1 E3", "http://i/p.jpg"));
            assert_eq!((s.get(p.category), p.genre, p.is_new), ("Children's", Genre::Kids, true));
            assert_eq!(p.start, 1_798_484_400);
            assert_eq!(list[1].stop, list[1].start + 3600);
        }
    }

    #[test]
    fn keeps_channels_that_match_by_name_only() {
        let g = parse(DOC, wanted(&[], &["skipped"]), limits(), 50);
        assert_eq!(g.channels[0].id, "skip");
        assert_eq!(g.of(0).len(), 1);
    }

    #[test]
    fn honours_window_shift_and_description_limit() {
        let narrow = Limits { from: 1_798_488_000, to: 1_798_488_001, desc_chars: 8, shift_min: 0 };
        let g = parse(DOC, wanted(&["one&only.uk"], &[]), narrow, 99);
        assert_eq!(g.programmes.len(), 1);
        let shifted = Limits { shift_min: 60, desc_chars: 8, ..limits() };
        let g = parse(DOC, wanted(&["one&only.uk"], &[]), shifted, 99);
        assert_eq!(g.of(0)[0].start, 1_798_488_000);
        assert_eq!(g.strings.get(g.of(0)[0].desc), "A cat, a…");
    }

    #[test]
    fn merges_several_documents() {
        let mut p = EpgParser::new(wanted(&["a"], &[]), limits());
        for _ in 0..2 {
            p.feed(br#"<tv><programme start="20260101000000 +0000" stop="20260101010000 +0000" channel="a"><title>T</title></programme></tv>"#).unwrap();
            p.end_document().unwrap();
        }
        assert_eq!(p.finish().channels.len(), 2);
    }

    #[test]
    fn explains_unusable_documents() {
        let mut p = EpgParser::new(wanted(&[], &[]), limits());
        p.feed(b"<!DOCTYPE html><html><body>Sign in</body></html>").unwrap();
        assert!(p.end_document().unwrap_err().contains("web page"));
        p.feed(b"<tv></tv>").unwrap();
        assert!(p.end_document().unwrap_err().contains("no programmes"));
    }

    #[test]
    fn parses_time_variants() {
        assert_eq!(parse_time(b"20261228200000 +0000"), Some(1_798_488_000));
        assert_eq!(parse_time(b"202612282000"), Some(1_798_488_000));
        assert_eq!(parse_time(b"20261228200000 -05:30"), Some(1_798_488_000 + 19_800));
        assert_eq!(parse_time(b"19700101000000 Z"), Some(0));
        assert_eq!(parse_time(b"20261328"), None);
        assert_eq!(parse_time(b"soon"), None);
    }

    #[test]
    fn never_panics_on_truncated_input() {
        for cut in 0..DOC.len() {
            for part in [&DOC.as_bytes()[..cut], &DOC.as_bytes()[cut..]] {
                let mut p = EpgParser::new(wanted(&["one&only.uk"], &["skipped"]), limits());
                p.feed(part).unwrap();
                let _ = p.end_document();
                p.finish();
            }
        }
    }
}
