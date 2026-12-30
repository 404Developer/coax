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
use tokio::time::timeout;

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
/// An account page is a few hundred bytes. More than this is something else.
const ACCOUNT_PAGE: usize = 256 * 1024;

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
        let kind = failure::classify(status.as_u16(), "", false);
        let said = timeout(Duration::from_secs(2), response.chunk()).await.ok().and_then(Result::ok).flatten().unwrap_or_default();
        return Err(failure::upkeep(kind, &String::from_utf8_lossy(&said)).unwrap_or(failure::explain_download(kind)).into());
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
                // A plan that has ended is a common reason.
                account(&app, &host, &id).await;
                host.persist();
                return Err(error);
            }
        }
        // The channel links can hold the login, so this runs after loading them.
        // A provider that takes its time over it doesn't hold up the guide.
        let listings = async {
            match guide {
                true => listings(&app, &host, &id).await,
                false => Ok(()),
            }
        };
        tokio::join!(account(&app, &host, &id), listings).1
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

/// Asks when the plan ends and how many streams it allows. Not every provider
/// says, and nothing depends on it, so problems only reach the log.
async fn account(app: &AppHandle, host: &Arc<Host>, id: &str) {
    let Ok(plan) = lock(&host.core).refresh_plan(id) else { return };
    let mut body = None;
    if let Some(url) = &plan.account {
        let ask = async {
            let mut response = host.downloads.get(url).headers(headers(Some(&plan.user_agent), None)).send().await?;
            let mut page = Vec::new();
            while let Some(chunk) = response.chunk().await? {
                page.extend_from_slice(&chunk);
                if page.len() > ACCOUNT_PAGE {
                    break;
                }
            }
            Ok::<_, reqwest::Error>(page)
        };
        match tokio::time::timeout(Duration::from_secs(15), ask).await {
            Ok(Ok(page)) => body = Some(String::from_utf8_lossy(&page).into_owned()),
            Ok(Err(error)) => return host.log(&format!("account not checked: {}", explain(error))),
            Err(_) => return host.log("account not checked: no answer in time"),
        }
    }
    lock(&host.core).install_account(id, body.as_deref(), now());
    Reporter::new(app, id, "account").send(0, true);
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
