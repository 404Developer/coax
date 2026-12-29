//! Shared state: the core, storage, network clients and open streams.

use crate::ffmpeg::Ffmpeg;
use crate::proxy::Stream;
use crate::vault::{token, Vault};
use coax_core::api::Core;
use coax_core::{failure, snapshot};
use reqwest::header::{HeaderMap, HeaderValue, REFERER, USER_AGENT};
use reqwest::Client;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;
use tokio_util::sync::CancellationToken;

/// Sent when neither the source nor the playlist names one.
const AGENT: &str = concat!("Coax/", env!("CARGO_PKG_VERSION"));

pub struct Host {
    pub core: Mutex<Core>,
    pub vault: Vault,
    /// For playlists and guides.
    pub downloads: Client,
    /// For streams: every connection is its own, and closes when dropped.
    pub live: Client,
    pub ffmpeg: Ffmpeg,
    pub ports: Vec<u16>,
    pub key: String,
    pub streams: Mutex<HashMap<String, Stream>>,
    /// Connections open per source: the last line of defence for its limit.
    slots: Mutex<HashMap<String, u32>>,
    pub opening: Mutex<HashMap<u64, CancellationToken>>,
    pub refreshing: Mutex<HashSet<String>>,
    log: PathBuf,
}

pub fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[derive(Debug, Clone, Serialize)]
pub struct Failure {
    pub kind: failure::Kind,
    pub message: String,
}

impl From<failure::Kind> for Failure {
    fn from(kind: failure::Kind) -> Self {
        Self { kind, message: failure::explain(kind).into() }
    }
}

/// Holds one of a source's connections until dropped.
pub struct Slot {
    host: Arc<Host>,
    provider: String,
}

impl Drop for Slot {
    fn drop(&mut self) {
        if let Some(open) = lock(&self.host.slots).get_mut(&self.provider) {
            *open = open.saturating_sub(1);
        }
    }
}

impl Host {
    pub fn new(dir: &Path, ffmpeg: PathBuf, ports: Vec<u16>) -> std::io::Result<Self> {
        let client = || Client::builder().connect_timeout(Duration::from_secs(12)).read_timeout(Duration::from_secs(30));
        let vault = Vault::open(dir.to_path_buf())?;
        let log = dir.join("coax.log");
        if std::fs::metadata(&log).is_ok_and(|m| m.len() > 512 * 1024) {
            let _ = std::fs::remove_file(&log);
        }
        let host = Self {
            core: Mutex::default(),
            vault,
            downloads: client().build().map_err(std::io::Error::other)?,
            live: client().http1_only().pool_max_idle_per_host(0).build().map_err(std::io::Error::other)?,
            ffmpeg: Ffmpeg::new(ffmpeg),
            ports,
            key: token(),
            streams: Mutex::default(),
            slots: Mutex::default(),
            opening: Mutex::default(),
            refreshing: Mutex::default(),
            log,
        };
        host.restore();
        Ok(host)
    }

    /// Loads settings and the last good channels and guide.
    fn restore(&self) {
        let Some(config) = self.vault.read("config").and_then(|data| String::from_utf8(data).ok()) else { return };
        let ids = {
            let mut core = lock(&self.core);
            if let Err(error) = core.load_config(&config) {
                drop(core);
                return self.log(&error);
            }
            core.provider_ids()
        };
        std::thread::scope(|scope| {
            for id in &ids {
                scope.spawn(move || {
                    if let Some(catalog) = self.vault.read(&channels_file(id)).and_then(|d| snapshot::load_catalog(&d)) {
                        lock(&self.core).install_catalog(id, catalog, 0);
                    }
                });
                scope.spawn(move || {
                    if let Some(guide) = self.vault.read(&guide_file(id)).and_then(|d| snapshot::load_guide(&d)) {
                        lock(&self.core).install_guide(id, guide, 0);
                    }
                });
            }
        });
    }

    /// Saves settings if anything changed.
    pub fn persist(&self) {
        let config = {
            let mut core = lock(&self.core);
            core.take_dirty().then(|| core.save_config())
        };
        if let Some(config) = config {
            if let Err(error) = self.vault.write("config", config.into_bytes()) {
                self.log(&format!("settings not saved: {error}"));
            }
        }
    }

    /// Appends a line to coax.log with every private link masked.
    pub fn log(&self, line: &str) {
        let line = lock(&self.core).redact(line);
        let at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs());
        if let Ok(mut file) = std::fs::OpenOptions::new().create(true).append(true).open(&self.log) {
            let _ = writeln!(file, "{at} {line}");
        }
    }

    /// Reserves a connection, or `None` when the source has none left.
    pub fn slot(self: &Arc<Self>, provider: &str, max: u32) -> Option<Slot> {
        let mut slots = lock(&self.slots);
        let open = slots.entry(provider.to_string()).or_default();
        if max > 0 && *open >= max {
            return None;
        }
        *open += 1;
        Some(Slot { host: self.clone(), provider: provider.to_string() })
    }
}

pub fn channels_file(id: &str) -> String {
    format!("{id}.channels")
}

pub fn guide_file(id: &str) -> String {
    format!("{id}.guide")
}

pub fn headers(user_agent: Option<&str>, referer: Option<&str>) -> HeaderMap {
    let mut out = HeaderMap::new();
    let agent = user_agent.filter(|a| !a.is_empty()).and_then(|a| HeaderValue::from_str(a).ok());
    out.insert(USER_AGENT, agent.unwrap_or_else(|| HeaderValue::from_static(AGENT)));
    if let Some(referer) = referer.and_then(|r| HeaderValue::from_str(r).ok()) {
        out.insert(REFERER, referer);
    }
    out
}

/// Describes a network error without its address.
pub fn explain(error: reqwest::Error) -> String {
    let error = error.without_url();
    let mut out = error.to_string();
    let mut cause = std::error::Error::source(&error);
    while let Some(next) = cause {
        out = format!("{out}: {next}");
        cause = next.source();
    }
    out
}
