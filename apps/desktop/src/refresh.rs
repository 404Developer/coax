//! Downloads playlists and guides, feeding the parsers as data arrives.

use crate::host::{channels_file, explain, guide_file, headers, lock, Host};
use bytes::Bytes;
use coax_core::catalog::Catalog;
use coax_core::epg::{EpgParser, Limits};
use coax_core::failure;
use coax_core::m3u::PlaylistParser;
use coax_core::snapshot;
use reqwest::header::{ACCEPT_ENCODING, HeaderMap};
use serde::Serialize;
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};
use tokio::sync::mpsc;

#[derive(Clone, Serialize)]
struct Progress<'a> {
    id: &'a str,
    stage: &'static str,
    count: usize,
    bytes: usize,
    done: bool,
}

/// Hours of guide kept before and after now, and characters per description.
const BEFORE: u32 = 3 * 3600;
const AFTER: u32 = 72 * 3600;
const DESCRIPTION: usize = 400;

fn now() -> u32 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs() as u32)
}

/// Streams one download into `rx` on the other side of the channel.
async fn download(host: &Host, url: &str, head: HeaderMap, tx: mpsc::Sender<Result<Bytes, ()>>) -> Result<(), String> {
    let mut response = host.downloads.get(url).headers(head).header(ACCEPT_ENCODING, "gzip").send().await.map_err(|error| {
        host.log(&format!("download failed: {}", explain(error)));
        failure::explain(failure::Kind::Offline).to_string()
    })?;
    let status = response.status();
    if !status.is_success() {
        host.log(&format!("download refused with status {status}"));
        return Err(failure::explain_download(failure::classify(status.as_u16(), "", false)).into());
    }
    loop {
        match response.chunk().await {
            // The parser stopped listening; it reports its own error.
            Ok(Some(chunk)) => {
                if tx.send(Ok(chunk)).await.is_err() {
                    return Ok(());
                }
            }
            Ok(None) => return Ok(()),
            Err(error) => {
                host.log(&format!("download interrupted: {}", explain(error)));
                return Err("The download was interrupted.".into());
            }
        }
    }
}

struct Reporter {
    app: AppHandle,
    id: String,
    stage: &'static str,
    bytes: usize,
    last: Instant,
}

impl Reporter {
    fn new(app: &AppHandle, id: &str, stage: &'static str) -> Self {
        Self { app: app.clone(), id: id.into(), stage, bytes: 0, last: Instant::now() }
    }

    fn step(&mut self, count: usize, bytes: usize) {
        self.bytes += bytes;
        if self.last.elapsed() > Duration::from_millis(150) {
            self.last = Instant::now();
            self.send(count, false);
        }
    }

    fn send(&self, count: usize, done: bool) {
        let _ = self.app.emit("progress", Progress { id: &self.id, stage: self.stage, count, bytes: self.bytes, done });
    }
}

pub async fn run(app: AppHandle, host: Arc<Host>, id: String, playlist: bool, guide: bool) -> Result<(), String> {
    if !lock(&host.refreshing).insert(id.clone()) {
        return Err("This source is already refreshing.".into());
    }
    let result = async {
        if playlist {
            if let Err(error) = channels(&app, &host, &id).await {
                lock(&host.core).refresh_failed(&id, false, &error);
                host.persist();
                return Err(error);
            }
        }
        if guide {
            listings(&app, &host, &id).await?;
        }
        Ok(())
    }
    .await;
    lock(&host.refreshing).remove(&id);
    host.persist();
    result
}

async fn channels(app: &AppHandle, host: &Arc<Host>, id: &str) -> Result<(), String> {
    let plan = lock(&host.core).refresh_plan(id)?;
    let (tx, mut rx) = mpsc::channel::<Result<Bytes, ()>>(64);
    let mut report = Reporter::new(app, id, "playlist");
    let parse = tokio::task::spawn_blocking(move || {
        let mut parser = PlaylistParser::default();
        while let Some(Ok(chunk)) = rx.blocking_recv() {
            parser.feed(&chunk)?;
            report.step(parser.entries_so_far(), chunk.len());
        }
        let list = parser.finish()?;
        Ok::<_, String>((list, report))
    });
    let head = headers(Some(&plan.user_agent), None);
    let mut failed = None;
    for url in &plan.playlists {
        if let Err(error) = download(host, url, head.clone(), tx.clone()).await {
            failed = Some(error);
            break;
        }
    }
    drop(tx);
    let parsed = parse.await.map_err(|_| "The playlist couldn't be read.".to_string())?;
    if let Some(error) = failed {
        return Err(error);
    }
    let (list, report) = parsed?;
    let (shared, source) = (host.clone(), id.to_string());
    tokio::task::spawn_blocking(move || {
        let catalog = Catalog::build(&source, list);
        let saved = snapshot::save_catalog(&catalog);
        {
            let mut core = lock(&shared.core);
            // Removed while it was loading.
            if !core.provider_ids().contains(&source) {
                return;
            }
            core.install_catalog(&source, catalog, now());
        }
        if let Err(error) = shared.vault.write(&channels_file(&source), saved) {
            shared.log(&format!("channels not saved: {error}"));
        }
        shared.persist();
    })
    .await
    .map_err(|_| "The playlist couldn't be read.".to_string())?;
    report.send(0, true);
    Ok(())
}

async fn listings(app: &AppHandle, host: &Arc<Host>, id: &str) -> Result<(), String> {
    // A playlist can name its own guide, so this runs after loading it.
    let (plan, wanted) = {
        let core = lock(&host.core);
        (core.refresh_plan(id)?, core.wanted(id))
    };
    if plan.guides.is_empty() {
        return Ok(());
    }
    let limits = Limits { from: now().saturating_sub(BEFORE), to: now() + AFTER, desc_chars: DESCRIPTION, shift_min: plan.shift_min };
    // `Err(())` marks the end of one document.
    let (tx, mut rx) = mpsc::channel::<Result<Bytes, ()>>(64);
    let mut report = Reporter::new(app, id, "guide");
    let parse = tokio::task::spawn_blocking(move || {
        let mut parser = EpgParser::new(wanted, limits);
        let (mut good, mut problem, mut broken) = (0, None, false);
        while let Some(message) = rx.blocking_recv() {
            match message {
                Ok(_) if broken => {}
                Ok(chunk) => match parser.feed(&chunk) {
                    Ok(()) => report.step(parser.programmes_seen(), chunk.len()),
                    Err(error) => (problem, broken) = (Some(error), true),
                },
                Err(()) => {
                    match parser.end_document() {
                        Ok(()) if !broken => good += 1,
                        Ok(()) => {}
                        Err(error) => problem = Some(error),
                    }
                    broken = false;
                }
            }
        }
        (parser.finish(), good, problem, report)
    });
    let head = headers(Some(&plan.user_agent), None);
    let mut failed = None;
    for url in &plan.guides {
        if let Err(error) = download(host, url, head.clone(), tx.clone()).await {
            failed = Some(error);
        }
        let _ = tx.send(Err(())).await;
    }
    drop(tx);
    let (guide, good, problem, report) = parse.await.map_err(|_| "The guide couldn't be read.".to_string())?;
    let (shared, source) = (host.clone(), id.to_string());
    tokio::task::spawn_blocking(move || {
        let error = failed.or(problem);
        // Keep the old guide when nothing useful arrived.
        if good > 0 {
            let saved = snapshot::save_guide(&guide);
            {
                let mut core = lock(&shared.core);
                if !core.provider_ids().contains(&source) {
                    return;
                }
                core.install_guide(&source, guide, now());
            }
            if let Err(error) = shared.vault.write(&guide_file(&source), saved) {
                shared.log(&format!("guide not saved: {error}"));
            }
        }
        if let Some(error) = error {
            lock(&shared.core).refresh_failed(&source, true, &error);
        }
    })
    .await
    .map_err(|_| "The guide couldn't be read.".to_string())?;
    report.send(0, true);
    Ok(())
}
