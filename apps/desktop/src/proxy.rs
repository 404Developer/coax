//! The interface plays streams from this localhost server, never from the
//! source itself. That keeps private links in Rust, sidesteps mislabelled
//! content types, and lets one connection be converted, counted and closed.

use crate::ffmpeg::{Input, Recipe};
use crate::host::{explain, headers, lock, Failure, Host, Slot};
use crate::vault::token;
use axum::body::Body;
use axum::extract::{Path, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::{routing::get, Router};
use bytes::Bytes;
use coax_core::failure::{self, Kind};
use coax_core::hls;
use coax_core::tsprobe::{self, Codec};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::convert::Infallible;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::{mpsc, watch};
use tokio::time::timeout;
use tokio_stream::wrappers::ReceiverStream;
use tokio_util::sync::CancellationToken;

const FIRST_BYTES: Duration = Duration::from_secs(12);
/// Enough to find the programme table in any sane stream.
const SNIFF_LIMIT: usize = 1 << 20;
/// Silence from the source that counts as a dead stream.
const STALLED: Duration = Duration::from_secs(20);

pub struct Stream {
    stop: CancellationToken,
    /// Turns true once the source's connection is closed.
    closed: watch::Receiver<bool>,
    body: Source,
    /// The HLS stream a converted one reads from.
    parent: Option<String>,
    /// Set when registered.
    port: u16,
}

enum Source {
    /// Handed to the first request that asks for it.
    Bytes(Mutex<Option<mpsc::Receiver<Bytes>>>),
    Hls(Arc<Hls>),
}

struct Hls {
    links: Mutex<Links>,
    head: HeaderMap,
    /// Kept while the stream is open; segments share the one connection.
    _slot: Slot,
}

/// Numbers stand in for the source's links in rewritten playlists.
#[derive(Default)]
struct Links {
    by_id: HashMap<u64, (String, u64)>,
    by_url: HashMap<String, u64>,
    next: u64,
    round: u64,
}

impl Links {
    fn id(&mut self, url: &str) -> u64 {
        let id = *self.by_url.entry(url.to_string()).or_insert_with(|| {
            self.next += 1;
            self.next - 1
        });
        self.by_id.insert(id, (url.to_string(), self.round));
        id
    }

    /// Live playlists roll forever; forget links not listed for a while.
    fn prune(&mut self) {
        self.round += 1;
        if self.by_id.len() > 4000 {
            let oldest = self.round.saturating_sub(200);
            self.by_id.retain(|id, (_, round)| *id == 0 || *round >= oldest);
            let by_id = &self.by_id;
            self.by_url.retain(|_, id| by_id.contains_key(id));
        }
    }
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Options {
    /// The player rejected the stream as it was: convert everything.
    convert: bool,
    attempt: usize,
    others_open: bool,
    hevc: bool,
    ac3: bool,
    eac3: bool,
}

#[derive(Debug, Serialize)]
pub struct Opened {
    token: String,
    url: String,
    kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    converted: Option<&'static str>,
}

struct Connected {
    response: reqwest::Response,
    head: Vec<u8>,
    playlist: bool,
}

pub async fn open(host: &Arc<Host>, channel: &str, options: Options) -> Result<Opened, Failure> {
    let info = lock(&host.core).stream(channel).map_err(|message| Failure { kind: Kind::Missing, message })?;
    let slot = host.slot(&info.provider, info.max_connections).ok_or(Kind::Limit)?;
    let head = headers(info.user_agent.as_deref(), info.referer.as_deref());

    let mut last = Failure::from(Kind::Missing);
    let mut connected = None;
    for url in info.urls.iter().skip(options.attempt) {
        match connect(host, url, head.clone(), options.others_open).await {
            Ok(found) => {
                connected = Some(found);
                break;
            }
            Err(failure) => {
                // Another form of the link won't help with a refused account.
                let stop = matches!(failure.kind, Kind::Limit | Kind::Auth | Kind::Offline);
                last = failure;
                if stop {
                    break;
                }
            }
        }
    }
    let Some(Connected { response, head: first, playlist }) = connected else {
        host.log(&format!("{} did not open: {:?}", info.name, last.kind));
        return Err(last);
    };

    if playlist {
        let url = response.url().to_string();
        drop(response);
        return open_hls(host, url, head, slot, &options).await;
    }

    let start = tsprobe::sync_offset(&first);
    let probe = tsprobe::probe(&first[start.unwrap_or(0)..]);
    let recipe = choose(&probe, &options);
    let recipe = if start.is_none() { Some(Recipe { video: true, audio: true }) } else { recipe };
    let (tx, rx) = mpsc::channel(64);
    let (done, closed) = watch::channel(false);
    let stop = CancellationToken::new();
    let first = Bytes::from(first).slice(start.unwrap_or(0)..);
    match recipe {
        None => {
            let stop = stop.clone();
            tokio::spawn(async move {
                let _slot = slot;
                let pass = async {
                    if tx.send(first).await.is_err() {
                        return;
                    }
                    pump(response, |chunk| tx.send(chunk)).await;
                };
                tokio::select! { () = stop.cancelled() => {}, () = pass => {} }
                // The response is dropped by now, which closes the connection.
                drop(_slot);
                let _ = done.send(true);
            });
        }
        Some(recipe) => {
            if !host.ffmpeg.available() {
                return Err(Kind::Format.into());
            }
            let mut child = host.ffmpeg.spawn(Input::Pipe { transport: start.is_some() }, recipe).await.map_err(|error| {
                host.log(&format!("converter did not start: {error}"));
                Failure::from(Kind::Format)
            })?;
            let mut stdin = child.stdin.take().expect("stdin is piped");
            let (host, stop, name) = (host.clone(), stop.clone(), info.name.clone());
            tokio::spawn(async move {
                let feed = async {
                    let _slot = slot;
                    if stdin.write_all(&first).await.is_ok() {
                        let (relay, mut chunks) = mpsc::channel::<Bytes>(256);
                        tokio::join!(
                            async {
                                pump(response, |chunk| relay.send(chunk)).await;
                                drop(relay);
                            },
                            async {
                                while let Some(chunk) = chunks.recv().await {
                                    if stdin.write_all(&chunk).await.is_err() {
                                        chunks.close();
                                    }
                                }
                                drop(stdin);
                            }
                        );
                    }
                };
                tokio::select! { () = stop.cancelled() => {}, _ = async { tokio::join!(feed, drain(&host, &name, child, tx)) } => {} }
                let _ = done.send(true);
            });
        }
    }
    Ok(register(host, Stream { stop, closed, body: Source::Bytes(Mutex::new(Some(rx))), parent: None, port: 0 }, recipe))
}

/// Which codecs the web player needs converted.
fn choose(probe: &tsprobe::Probe, options: &Options) -> Option<Recipe> {
    if options.convert {
        return Some(Recipe { video: true, audio: true });
    }
    let video = match probe.video {
        None | Some(Codec::H264) => false,
        Some(Codec::Hevc) => !options.hevc,
        Some(_) => true,
    };
    let audio = match probe.audio.first() {
        None | Some(Codec::Aac) => false,
        Some(Codec::Ac3) => !options.ac3,
        Some(Codec::Eac3) => !options.eac3,
        Some(_) => true,
    };
    (video || audio).then_some(Recipe { video, audio })
}

/// The web engine opens at most six connections to one address and every live
/// stream holds one, so streams are spread over a few.
fn quietest(ports: &[u16], used: impl Iterator<Item = u16>) -> u16 {
    let used: Vec<u16> = used.collect();
    ports.iter().copied().min_by_key(|port| used.iter().filter(|u| *u == port).count()).unwrap_or_default()
}

fn register(host: &Arc<Host>, mut stream: Stream, recipe: Option<Recipe>) -> Opened {
    let token = token();
    let (path, kind) = match &stream.body {
        Source::Bytes(_) => (format!("ts/{token}"), "ts"),
        Source::Hls(_) => (format!("hls/{token}/0"), "hls"),
    };
    let mut streams = lock(&host.streams);
    let port = quietest(&host.ports, streams.values().map(|s| s.port));
    stream.port = port;
    streams.insert(token.clone(), stream);
    drop(streams);
    Opened { url: format!("http://127.0.0.1:{port}/{}/{path}", host.key), token, kind, converted: recipe.map(Recipe::describe) }
}

async fn open_hls(host: &Arc<Host>, url: String, head: HeaderMap, slot: Slot, options: &Options) -> Result<Opened, Failure> {
    let mut links = Links::default();
    links.id(&url);
    let source = Source::Hls(Arc::new(Hls { links: Mutex::new(links), head, _slot: slot }));
    let (_, closed) = watch::channel(true);
    let stop = CancellationToken::new();
    let playlist = register(host, Stream { stop: stop.clone(), closed, body: source, parent: None, port: 0 }, None);
    if !options.convert {
        return Ok(playlist);
    }
    let recipe = Recipe { video: true, audio: true };
    let child = if host.ffmpeg.available() { host.ffmpeg.spawn(Input::Local(&playlist.url), recipe).await.ok() } else { None };
    let Some(child) = child else {
        close(host, &playlist.token).await;
        return Err(Kind::Format.into());
    };
    let (tx, rx) = mpsc::channel(64);
    let (done, closed) = watch::channel(false);
    let task = (host.clone(), stop.clone());
    tokio::spawn(async move {
        tokio::select! { () = task.1.cancelled() => {}, () = drain(&task.0, "HLS", child, tx) => {} }
        let _ = done.send(true);
    });
    Ok(register(host, Stream { stop, closed, body: Source::Bytes(Mutex::new(Some(rx))), parent: Some(playlist.token), port: 0 }, Some(recipe)))
}

/// Connects and reads just enough to know what the stream is.
async fn connect(host: &Host, url: &str, head: HeaderMap, others_open: bool) -> Result<Connected, Failure> {
    let request = host.live.get(url).headers(head).send();
    let mut response = match timeout(FIRST_BYTES, request).await {
        Ok(Ok(response)) => response,
        Ok(Err(error)) => {
            let kind = if error.is_connect() { Kind::Offline } else { Kind::Server };
            host.log(&format!("connection failed: {}", explain(error)));
            return Err(kind.into());
        }
        Err(_) => return Err(Kind::Server.into()),
    };
    let status = response.status();
    if !status.is_success() {
        let mut body = Vec::new();
        while let Ok(Ok(Some(chunk))) = timeout(Duration::from_secs(2), response.chunk()).await {
            body.extend_from_slice(&chunk);
            if body.len() > 2048 {
                break;
            }
        }
        return Err(failure::classify(status.as_u16(), &String::from_utf8_lossy(&body), others_open).into());
    }
    let labelled = response.headers().get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).is_some_and(|v| v.to_ascii_lowercase().contains("mpegurl"));
    let mut head = Vec::new();
    let mut wait = FIRST_BYTES;
    while head.len() < SNIFF_LIMIT {
        match timeout(wait, response.chunk()).await {
            Ok(Ok(Some(chunk))) => head.extend_from_slice(&chunk),
            Ok(Ok(None)) => break,
            Ok(Err(_)) => return Err(Kind::Server.into()),
            Err(_) if head.is_empty() => return Err(Kind::Server.into()),
            Err(_) => break,
        }
        wait = Duration::from_millis(2500);
        let text = head.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(&head);
        if labelled || text.starts_with(b"#EXTM3U") {
            return Ok(Connected { response, head, playlist: true });
        }
        if tsprobe::sync_offset(&head).is_some_and(|at| tsprobe::probe(&head[at..]).complete) {
            break;
        }
    }
    if head.is_empty() {
        return Err(Kind::Server.into());
    }
    // Error pages sometimes arrive with a success status.
    let text = head.trim_ascii_start();
    if text.starts_with(b"<") || text.starts_with(b"{") {
        return Err(failure::classify(403, &String::from_utf8_lossy(&text[..text.len().min(2048)]), others_open).into());
    }
    Ok(Connected { response, head, playlist: false })
}

/// Forwards the source until it ends, stalls or nobody listens.
async fn pump<E, F: std::future::Future<Output = Result<(), E>>>(mut response: reqwest::Response, send: impl Fn(Bytes) -> F) {
    while let Ok(Ok(Some(chunk))) = timeout(STALLED, response.chunk()).await {
        if send(chunk).await.is_err() {
            break;
        }
    }
}

/// Forwards FFmpeg's output and logs what it complained about.
async fn drain(host: &Host, name: &str, mut child: tokio::process::Child, tx: mpsc::Sender<Bytes>) {
    let mut stdout = child.stdout.take().expect("stdout is piped");
    let mut stderr = child.stderr.take().expect("stderr is piped");
    let complaints = async {
        let (mut kept, mut buffer) = (Vec::new(), [0; 1024]);
        while let Ok(n @ 1..) = stderr.read(&mut buffer).await {
            if kept.len() < 2048 {
                kept.extend_from_slice(&buffer[..n]);
            }
        }
        kept
    };
    let output = async {
        let mut sent = 0usize;
        let mut buffer = vec![0; 64 * 1024];
        while let Ok(n @ 1..) = stdout.read(&mut buffer).await {
            sent += n;
            if tx.send(Bytes::copy_from_slice(&buffer[..n])).await.is_err() {
                let _ = child.start_kill();
                break;
            }
        }
        drop(tx);
        sent
    };
    let (sent, complaints) = tokio::join!(output, complaints);
    if sent == 0 {
        host.log(&format!("{name} was not converted: {}", String::from_utf8_lossy(&complaints).trim()));
    }
}

/// Closes a stream and waits until the source has been disconnected.
pub async fn close(host: &Arc<Host>, token: &str) {
    let stream = lock(&host.streams).remove(token);
    let Some(mut stream) = stream else { return };
    stream.stop.cancel();
    if let Some(parent) = &stream.parent {
        lock(&host.streams).remove(parent);
    }
    let _ = timeout(Duration::from_secs(5), stream.closed.wait_for(|closed| *closed)).await;
}

pub async fn close_all(host: &Arc<Host>) {
    let tokens: Vec<String> = lock(&host.streams).keys().cloned().collect();
    for token in tokens {
        close(host, &token).await;
    }
}

// ---- server ------------------------------------------------------------------

pub fn router(host: Arc<Host>) -> Router {
    Router::new()
        .route("/{key}/ts/{token}", get(serve_bytes))
        .route("/{key}/hls/{token}/{id}", get(serve_hls))
        .with_state(host)
}

fn reply(status: StatusCode, kind: &str, body: Body) -> Response {
    let head = [
        (header::CONTENT_TYPE, kind),
        (header::CACHE_CONTROL, "no-store"),
        // The random key in the path is what grants access.
        (header::ACCESS_CONTROL_ALLOW_ORIGIN, "*"),
    ];
    (status, head, body).into_response()
}

fn refuse(status: StatusCode) -> Response {
    reply(status, "text/plain", Body::empty())
}

async fn serve_bytes(State(host): State<Arc<Host>>, Path((key, token)): Path<(String, String)>) -> Response {
    if key != host.key {
        return refuse(StatusCode::NOT_FOUND);
    }
    let body = match lock(&host.streams).get(&token) {
        Some(Stream { body: Source::Bytes(body), .. }) => lock(body).take(),
        _ => None,
    };
    match body {
        Some(rx) => reply(StatusCode::OK, "video/mp2t", Body::from_stream(ReceiverStream::new(rx).map(Ok::<_, Infallible>))),
        None => refuse(StatusCode::GONE),
    }
}

async fn serve_hls(State(host): State<Arc<Host>>, Path((key, token, id)): Path<(String, String, u64)>, asked: HeaderMap) -> Response {
    if key != host.key {
        return refuse(StatusCode::NOT_FOUND);
    }
    let found = match lock(&host.streams).get(&token) {
        Some(Stream { body: Source::Hls(hls), stop, .. }) => Some((hls.clone(), stop.clone())),
        _ => None,
    };
    let Some((source, stop)) = found else { return refuse(StatusCode::GONE) };
    let Some(url) = lock(&source.links).by_id.get(&id).map(|(url, _)| url.clone()) else { return refuse(StatusCode::NOT_FOUND) };
    let mut head = source.head.clone();
    if let Some(range) = asked.get(header::RANGE) {
        head.insert(header::RANGE, range.clone());
    }
    let work = async {
        // Playlists and segments are short requests, so these may reuse connections.
        let mut response = match host.downloads.get(&url).headers(head).send().await {
            Ok(response) => response,
            Err(error) => {
                host.log(&format!("segment failed: {}", explain(error)));
                return refuse(StatusCode::BAD_GATEWAY);
            }
        };
        let status = response.status();
        if !status.is_success() {
            return refuse(status);
        }
        let first = response.chunk().await.ok().flatten().unwrap_or_default();
        let kind = response.headers().get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("application/octet-stream").to_string();
        if first.trim_ascii_start().starts_with(b"#EXTM3U") {
            let mut text = first.to_vec();
            while let Ok(Some(chunk)) = response.chunk().await {
                text.extend_from_slice(&chunk);
                if text.len() > 8 << 20 {
                    return refuse(StatusCode::BAD_GATEWAY);
                }
            }
            let base = response.url().to_string();
            let mut links = lock(&source.links);
            links.prune();
            let links = Mutex::new(links);
            let body = hls::rewrite(&String::from_utf8_lossy(&text), &base, |link| lock(&links).id(link).to_string());
            return reply(StatusCode::OK, "application/vnd.apple.mpegurl", Body::from(body));
        }
        let range = response.headers().get(header::CONTENT_RANGE).cloned();
        let rest = futures_util::stream::once(async move { Ok(first) }).chain(response.bytes_stream()).take_until(stop.clone().cancelled_owned());
        let mut out = reply(status, &kind, Body::from_stream(rest));
        if let Some(range) = range {
            out.headers_mut().insert(header::CONTENT_RANGE, range);
        }
        out
    };
    tokio::select! {
        () = stop.cancelled() => refuse(StatusCode::GONE),
        response = work => response,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn probe(video: Option<Codec>, audio: &[Codec]) -> tsprobe::Probe {
        tsprobe::Probe { video, audio: audio.to_vec(), complete: true }
    }

    #[test]
    fn converts_only_what_the_player_cannot_decode() {
        let plain = Options::default();
        assert_eq!(choose(&probe(Some(Codec::H264), &[Codec::Aac]), &plain), None);
        assert_eq!(choose(&probe(Some(Codec::H264), &[Codec::Ac3]), &plain), Some(Recipe { video: false, audio: true }));
        assert_eq!(choose(&probe(Some(Codec::Hevc), &[Codec::Aac]), &plain), Some(Recipe { video: true, audio: false }));
        assert_eq!(choose(&probe(Some(Codec::Mpeg2), &[Codec::Mp2]), &plain), Some(Recipe { video: true, audio: true }));
        let able = Options { hevc: true, ac3: true, ..Default::default() };
        assert_eq!(choose(&probe(Some(Codec::Hevc), &[Codec::Ac3]), &able), None);
        let rejected = Options { convert: true, ..Default::default() };
        assert_eq!(choose(&probe(Some(Codec::H264), &[Codec::Aac]), &rejected), Some(Recipe { video: true, audio: true }));
    }

    #[test]
    fn numbers_links_and_forgets_old_ones() {
        let mut links = Links::default();
        assert_eq!(links.id("master"), 0);
        for n in 0..6000 {
            links.prune();
            links.id(&format!("segment-{n}"));
        }
        assert!(links.by_id.len() <= 4001 && links.by_id.len() == links.by_url.len());
        assert_eq!(links.id("master"), 0);
        assert_eq!(links.id("segment-5999"), 6000);
    }

    #[test]
    fn no_address_gets_more_streams_than_the_web_engine_allows() {
        let ports = [1, 2, 3];
        let mut used = Vec::new();
        for _ in 0..9 {
            used.push(super::quietest(&ports, used.iter().copied()));
        }
        assert!(ports.iter().all(|p| used.iter().filter(|u| *u == p).count() == 3));
        // Whatever closes in between, the emptiest one is next.
        used.retain(|p| *p != 2);
        assert_eq!(super::quietest(&ports, used.into_iter()), 2);
    }
}
