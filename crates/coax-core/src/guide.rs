//! Compact programme store. A merged guide can hold 800k programmes, so text is
//! interned once and programmes are fixed-size records sorted by channel.

use rustc_hash::FxHashMap;
use serde::{Deserialize, Serialize};

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
pub struct Strings {
    text: String,
    ends: Vec<u32>,
    #[serde(skip)]
    seen: FxHashMap<u64, u32>,
}

impl Strings {
    /// Index 0 is always the empty string.
    pub fn intern(&mut self, value: &str) -> u32 {
        if self.ends.is_empty() {
            self.ends.push(0);
        }
        if value.is_empty() {
            return 0;
        }
        let hash = {
            use std::hash::{Hash, Hasher};
            let mut h = rustc_hash::FxHasher::default();
            value.hash(&mut h);
            h.finish()
        };
        if let Some(&at) = self.seen.get(&hash) {
            if self.get(at) == value {
                return at;
            }
        }
        self.text.push_str(value);
        self.ends.push(self.text.len() as u32);
        let at = self.ends.len() as u32 - 1;
        self.seen.insert(hash, at);
        at
    }

    pub fn get(&self, at: u32) -> &str {
        let at = at as usize;
        if at == 0 || at >= self.ends.len() {
            return "";
        }
        &self.text[self.ends[at - 1] as usize..self.ends[at] as usize]
    }

    pub fn bytes(&self) -> usize {
        self.text.len()
    }

    fn seal(&mut self) {
        self.seen = FxHashMap::default();
        self.text.shrink_to_fit();
        self.ends.shrink_to_fit();
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
pub enum Genre {
    #[default]
    None,
    Sports,
    Movie,
    News,
    Kids,
}

impl Genre {
    pub fn of(category: &str) -> Genre {
        let c = category.to_lowercase();
        let has = |words: &[&str]| words.iter().any(|w| c.contains(w));
        if has(&["sport", "football", "soccer", "basketball", "baseball", "hockey", "deportes", "fußball"]) {
            Genre::Sports
        } else if has(&["movie", "film", "cinema", "película"]) {
            Genre::Movie
        } else if has(&["news", "noticia", "nachrichten"]) {
            Genre::News
        } else if has(&["kids", "children", "cartoon", "infantil", "kinder"]) {
            Genre::Kids
        } else {
            Genre::None
        }
    }
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize)]
pub struct Programme {
    pub start: u32,
    pub stop: u32,
    pub title: u32,
    pub subtitle: u32,
    pub desc: u32,
    pub category: u32,
    pub icon: u32,
    pub episode: u32,
    pub genre: Genre,
    pub is_new: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct GuideChannel {
    pub id: String,
    pub names: Vec<String>,
    pub icon: String,
    pub(crate) first: u32,
    pub(crate) count: u32,
}

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
pub struct Guide {
    pub strings: Strings,
    pub channels: Vec<GuideChannel>,
    pub programmes: Vec<Programme>,
}

impl Guide {
    /// `items` pairs a channel index with a programme, in any order.
    pub fn assemble(mut strings: Strings, channels: Vec<GuideChannel>, mut items: Vec<(u32, Programme)>) -> Self {
        items.sort_by_key(|(channel, p)| (*channel, p.start, std::cmp::Reverse(p.stop)));
        strings.seal();
        let mut out = Guide { strings, channels, programmes: Vec::with_capacity(items.len()) };
        for channel in &mut out.channels {
            (channel.first, channel.count) = (0, 0);
        }
        let mut at = 0;
        while at < items.len() {
            let channel = items[at].0;
            let first = out.programmes.len();
            while at < items.len() && items[at].0 == channel {
                let mut p = items[at].1;
                at += 1;
                if out.programmes.len() > first {
                    let prev = out.programmes.last_mut().unwrap();
                    if prev.start == p.start {
                        continue;
                    }
                    // Unknown or overlapping ends run up to the next start.
                    if prev.stop == 0 || prev.stop > p.start {
                        prev.stop = p.start;
                    }
                }
                if p.stop != 0 && p.stop <= p.start {
                    p.stop = 0;
                }
                out.programmes.push(p);
            }
            let last = out.programmes.last_mut().unwrap();
            if last.stop == 0 {
                last.stop = last.start.saturating_add(3600);
            }
            let entry = &mut out.channels[channel as usize];
            (entry.first, entry.count) = (first as u32, (out.programmes.len() - first) as u32);
        }
        out
    }

    pub fn of(&self, channel: u32) -> &[Programme] {
        match self.channels.get(channel as usize) {
            Some(c) => &self.programmes[c.first as usize..(c.first + c.count) as usize],
            None => &[],
        }
    }

    pub fn now_next(&self, channel: u32, now: u32) -> (Option<&Programme>, Option<&Programme>) {
        let list = self.of(channel);
        let after = list.partition_point(|p| p.start <= now);
        let current = after.checked_sub(1).map(|i| &list[i]).filter(|p| p.stop > now);
        (current, list.get(after))
    }

    pub fn between(&self, channel: u32, from: u32, to: u32) -> &[Programme] {
        let list = self.of(channel);
        let start = list.partition_point(|p| p.stop <= from);
        let end = list.partition_point(|p| p.start < to);
        &list[start..end.max(start)]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(start: u32, stop: u32) -> Programme {
        Programme { start, stop, ..Default::default() }
    }

    #[test]
    fn repairs_gaps_overlaps_and_duplicates() {
        let channels = vec![GuideChannel::default(), GuideChannel::default()];
        let items = vec![(1, p(50, 80)), (0, p(100, 0)), (0, p(0, 60)), (0, p(50, 100)), (0, p(50, 90)), (0, p(200, 150))];
        let g = Guide::assemble(Strings::default(), channels, items);
        let spans: Vec<_> = g.of(0).iter().map(|p| (p.start, p.stop)).collect();
        assert_eq!(spans, [(0, 50), (50, 100), (100, 200), (200, 3800)]);
        assert_eq!(g.of(1).len(), 1);
        assert_eq!(g.of(9).len(), 0);
    }

    #[test]
    fn finds_now_and_next() {
        let g = Guide::assemble(Strings::default(), vec![GuideChannel::default()], vec![(0, p(100, 200)), (0, p(300, 400))]);
        let at = |t| {
            let (now, next) = g.now_next(0, t);
            (now.map(|p| p.start), next.map(|p| p.start))
        };
        assert_eq!(at(50), (None, Some(100)));
        assert_eq!(at(100), (Some(100), Some(300)));
        assert_eq!(at(200), (None, Some(300)));
        assert_eq!(at(399), (Some(300), None));
        assert_eq!(g.between(0, 200, 300).len(), 0);
        assert_eq!(g.between(0, 150, 301).len(), 2);
    }

    #[test]
    fn interns_text_once() {
        let mut s = Strings::default();
        let (a, b) = (s.intern("News"), s.intern("News"));
        assert_eq!((a, s.get(a), s.get(0)), (b, "News", ""));
        assert_eq!(s.bytes(), 4);
    }
}
