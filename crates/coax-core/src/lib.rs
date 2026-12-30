//! Everything Coax knows about sources, playlists and guides, with no I/O.
//!
//! Hosts (the Tauri app natively, the TV apps through WebAssembly) fetch bytes
//! and feed them in; the same parsers, matcher and queries run on every target.

pub mod account;
pub mod adapter;
pub mod api;
pub mod avc;
pub mod catalog;
pub mod config;
pub mod epg;
pub mod failure;
pub mod guide;
pub mod hls;
pub mod inflate;
pub mod lock;
pub mod m3u;
pub mod matcher;
pub mod names;
pub mod pair;
pub mod redact;
pub mod snapshot;
pub mod tsprobe;
pub mod tstidy;

pub use api::Core;
