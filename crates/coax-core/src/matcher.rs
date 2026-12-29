//! Connects playlist channels to guide channels: exact id, id ignoring case,
//! then normalised name, never crossing countries when both are known.

use crate::catalog::{Catalog, Channel};
use crate::guide::Guide;
use crate::names;
use rustc_hash::{FxHashMap, FxHashSet};

pub const NONE: u32 = u32::MAX;

/// What a playlist could possibly use, so the parser can skip everything else.
#[derive(Debug, Default, Clone)]
pub struct Wanted {
    pub ids: FxHashSet<String>,
    pub names: FxHashSet<String>,
}

impl Wanted {
    pub fn from_catalog(catalog: &Catalog) -> Self {
        let mut out = Wanted::default();
        for c in &catalog.channels {
            if !c.tvg_id.is_empty() {
                out.ids.insert(c.tvg_id.to_lowercase());
            }
            let key = names::match_key(&c.name);
            if key.len() >= 2 {
                out.names.insert(key);
            }
        }
        out
    }
}

fn region_of(channel: &Channel) -> Option<String> {
    channel.region.as_deref().map(names::normal_region)
}

pub fn link(catalog: &Catalog, guide: &Guide) -> Vec<u32> {
    let mut by_id: FxHashMap<String, u32> = FxHashMap::default();
    let mut by_name: FxHashMap<String, Vec<(u32, Option<String>)>> = FxHashMap::default();
    for (at, channel) in guide.channels.iter().enumerate().filter(|(_, c)| c.count > 0) {
        let at = at as u32;
        // Earlier guide links win, in the order the user listed them.
        by_id.entry(channel.id.to_lowercase()).or_insert(at);
        for name in &channel.names {
            let region = names::clean(name).region.map(|r| names::normal_region(&r)).or_else(|| names::region_of_id(&channel.id));
            by_name.entry(names::match_key(name)).or_default().push((at, region));
        }
    }
    let by_channel_name = |c: &Channel| -> Option<u32> {
        let options = by_name.get(&names::match_key(&c.name))?;
        let Some(region) = region_of(c) else { return options.first().map(|(at, _)| *at) };
        let same = options.iter().find(|(_, r)| r.as_deref() == Some(region.as_str()));
        same.or_else(|| options.iter().find(|(_, r)| r.is_none())).map(|(at, _)| *at)
    };
    catalog
        .channels
        .iter()
        .map(|c| {
            let direct = (!c.tvg_id.is_empty()).then(|| by_id.get(&c.tvg_id.to_lowercase()).copied()).flatten();
            direct.or_else(|| by_channel_name(c)).unwrap_or(NONE)
        })
        .collect()
}
