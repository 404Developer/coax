//! The channels of one source, compacted for memory-limited TVs.

use crate::m3u::{Entry, Playlist};
use crate::names;
use rustc_hash::FxHashMap;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Channel {
    /// Stable across refreshes, so favourites survive renamed events and new keys.
    pub key: u64,
    pub name: Box<str>,
    pub title: Box<str>,
    pub region: Option<Box<str>>,
    pub quality: Option<Box<str>>,
    pub tvg_id: Box<str>,
    pub logo: Box<str>,
    pub group: u32,
    pub number: u32,
    pub url: Box<str>,
    pub user_agent: Option<Box<str>>,
    pub referer: Option<Box<str>>,
}

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
pub struct Catalog {
    pub channels: Vec<Channel>,
    pub groups: Vec<String>,
    pub on_demand: u32,
    pub epg_urls: Vec<String>,
    #[serde(skip)]
    index: FxHashMap<u64, u32>,
}

fn fnv(parts: &[&str]) -> u64 {
    let mut hash = 0xcbf2_9ce4_8422_2325u64;
    for part in parts {
        for byte in part.bytes().chain([0xff]) {
            hash = (hash ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3);
        }
    }
    hash
}

/// Numeric stream id at the end of account style links (`/user/pass/1234.ts`).
fn stream_id(url: &str) -> Option<&str> {
    let path = url.split(['?', '#']).next()?;
    let last = path.rsplit('/').next()?;
    let id = last.split('.').next()?;
    (id.len() >= 2 && path.matches('/').count() >= 5 && id.bytes().all(|b| b.is_ascii_digit())).then_some(id)
}

impl Catalog {
    pub fn build(provider: &str, playlist: Playlist) -> Self {
        let mut out = Catalog {
            on_demand: playlist.on_demand as u32,
            epg_urls: playlist.epg_urls,
            channels: Vec::with_capacity(playlist.entries.len()),
            ..Default::default()
        };
        let mut groups: FxHashMap<String, u32> = FxHashMap::default();
        for (at, entry) in playlist.entries.into_iter().enumerate() {
            let Entry { name, tvg_id, logo, group, number, url, user_agent, referer, .. } = entry;
            let group = if group.is_empty() { "Other channels".to_string() } else { group };
            let group_id = *groups.entry(group).or_insert_with_key(|g| {
                out.groups.push(g.clone());
                out.groups.len() as u32 - 1
            });
            let mut key = match stream_id(&url) {
                Some(id) => fnv(&[provider, "id", id]),
                None => fnv(&[provider, &tvg_id, &name, &out.groups[group_id as usize]]),
            };
            while out.index.contains_key(&key) {
                key = key.wrapping_add(1);
            }
            out.index.insert(key, at as u32);
            let clean = names::clean(&name);
            out.channels.push(Channel {
                key,
                title: clean.title.into(),
                region: clean.region.map(Into::into),
                quality: clean.quality.map(Into::into),
                name: name.into(),
                tvg_id: tvg_id.into(),
                logo: logo.into(),
                group: group_id,
                number: number.unwrap_or(at as u32 + 1),
                url: url.into(),
                user_agent: user_agent.map(Into::into),
                referer: referer.map(Into::into),
            });
        }
        out
    }

    pub fn reindex(&mut self) {
        self.index = self.channels.iter().enumerate().map(|(i, c)| (c.key, i as u32)).collect();
    }

    pub fn find(&self, key: u64) -> Option<usize> {
        self.index.get(&key).map(|i| *i as usize)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::m3u::PlaylistParser;

    fn catalog(text: &str) -> Catalog {
        let mut p = PlaylistParser::default();
        p.feed(text.as_bytes()).unwrap();
        Catalog::build("p", p.finish().unwrap())
    }

    #[test]
    fn keys_survive_renames_and_new_credentials() {
        let a = catalog("#EXTINF:-1,NBA 01: A @ B\nhttp://h/user/oldpass/555\n");
        let b = catalog("#EXTINF:-1,NBA 01: C @ D\nhttp://other/user/newpass/555\n");
        assert_eq!(a.channels[0].key, b.channels[0].key);
    }

    #[test]
    fn keys_stay_unique_for_duplicates() {
        let c = catalog("#EXTINF:-1,Same\nhttp://h/a.m3u8\n#EXTINF:-1,Same\nhttp://h/b.m3u8\n");
        assert_ne!(c.channels[0].key, c.channels[1].key);
        assert_eq!(c.find(c.channels[1].key), Some(1));
        assert_eq!(c.groups, ["Other channels"]);
    }
}
