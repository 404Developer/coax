//! Compact on-disk form of a parsed source, for instant cold starts. The bytes
//! contain private stream links; hosts encrypt them before writing.

use crate::catalog::Catalog;
use crate::guide::Guide;
use serde::{de::DeserializeOwned, Serialize};

/// Bump when [`Catalog`] or [`Guide`] change shape; old snapshots are refetched.
const VERSION: u8 = 1;

fn save<T: Serialize>(value: &T) -> Vec<u8> {
    postcard::to_extend(value, vec![VERSION]).unwrap_or_default()
}

fn load<T: DeserializeOwned>(bytes: &[u8]) -> Option<T> {
    let (version, body) = bytes.split_first()?;
    (*version == VERSION).then(|| postcard::from_bytes(body).ok()).flatten()
}

pub fn save_catalog(catalog: &Catalog) -> Vec<u8> {
    save(catalog)
}

pub fn load_catalog(bytes: &[u8]) -> Option<Catalog> {
    let mut catalog: Catalog = load(bytes)?;
    catalog.reindex();
    Some(catalog)
}

pub fn save_guide(guide: &Guide) -> Vec<u8> {
    save(guide)
}

pub fn load_guide(bytes: &[u8]) -> Option<Guide> {
    load(bytes)
}
