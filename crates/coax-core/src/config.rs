//! User configuration: sources, preferences, favourites. Hosts persist it as one
//! encrypted blob, because it holds private links.

use crate::account::Account;
use crate::lock::Pin;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub type Settings = BTreeMap<String, String>;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum StreamFormat {
    #[default]
    Auto,
    Ts,
    Hls,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Provider {
    pub id: String,
    pub name: String,
    /// Which [`crate::adapter::SourceAdapter`] understands `settings`.
    pub adapter: String,
    pub settings: Settings,
    pub epg_urls: Vec<String>,
    pub use_playlist_epg: bool,
    pub playlist_refresh_min: u32,
    pub epg_refresh_min: u32,
    /// Streams the account allows at once; 0 means unlimited.
    pub max_connections: u32,
    /// Take `max_connections` from the provider's account page when it says.
    pub auto_connections: bool,
    /// Connections previews must leave free for other devices.
    pub reserved_connections: u32,
    pub previews: bool,
    pub stream_format: StreamFormat,
    pub user_agent: String,
    pub epg_shift_min: i32,
    pub enabled: bool,
}

impl Default for Provider {
    fn default() -> Self {
        Self {
            id: String::new(),
            name: String::new(),
            adapter: "m3u".into(),
            settings: Settings::new(),
            epg_urls: Vec::new(),
            use_playlist_epg: true,
            playlist_refresh_min: 24 * 60,
            epg_refresh_min: 12 * 60,
            // Unknown accounts get the cautious default.
            max_connections: 1,
            // Off for sources saved before this existed: their number was chosen.
            auto_connections: false,
            reserved_connections: 0,
            previews: true,
            stream_format: StreamFormat::Auto,
            user_agent: String::new(),
            epg_shift_min: 0,
            enabled: true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Prefs {
    pub previews: bool,
    /// Previews are heard while nothing else plays.
    pub preview_sound: bool,
    pub preview_delay_ms: u32,
    pub clock: String,
    pub hidden_groups: Vec<String>,
    pub pinned_groups: Vec<String>,
    /// Play the full intro on every start, not only the first.
    pub intro: bool,
    pub volume: f32,
    /// Look for newer versions of Coax.
    pub updates: bool,
    /// Stop playing after this long without a key press. 0 is off.
    pub sleep_after_min: u32,
    /// Say why a channel had to be converted, not only that it was.
    pub explain_conversion: bool,
    /// Show how well a channel plays, on top of it.
    pub playback_info: bool,
    /// Android TV: set the screen to the channel's own rate of pictures.
    pub match_rate: bool,
}

impl Default for Prefs {
    fn default() -> Self {
        Self {
            previews: true,
            preview_sound: true,
            preview_delay_ms: 800,
            clock: "auto".into(),
            hidden_groups: Vec::new(),
            pinned_groups: Vec::new(),
            intro: false,
            volume: 1.0,
            updates: true,
            sleep_after_min: 0,
            explain_conversion: false,
            playback_info: false,
            match_rate: false,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Status {
    pub playlist_at: u32,
    pub playlist_error: Option<String>,
    pub epg_at: u32,
    pub epg_error: Option<String>,
    /// When the provider was last asked about the account.
    pub account_at: u32,
    pub account: Option<Account>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Config {
    pub providers: Vec<Provider>,
    pub prefs: Prefs,
    pub favourites: Vec<String>,
    pub recents: Vec<String>,
    pub status: BTreeMap<String, Status>,
    pub pin: Option<Pin>,
    /// What the PIN covers: source ids, and group ids as `categories` gives them.
    /// Not part of a source, so that sending or saving one can't drop its lock.
    pub locks: Vec<String>,
}
