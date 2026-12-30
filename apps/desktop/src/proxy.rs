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
use coax_core::avc::{Look, Picture};
use coax_core::failure::{self, Kind};
use coax_core::hls;
use coax_core::tsprobe::{self, Codec};
use coax_core::tstidy::{Repairs, Tidy};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::convert::Infallible;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::sync::{mpsc, watch};
use tokio::time::timeout;
use tokio_stream::wrappers::ReceiverStream;
use tokio_util::sync::CancellationToken;

const FIRST_BYTES: Duration = Duration::from_secs(12);
/// Enough to find the programme table in any sane stream.
const SNIFF_LIMIT: usize = 1 << 20;
/// Silence from the source that counts as a dead stream. Some send a piece
/// every few seconds.
const STALLED: Duration = Duration::from_secs(10);
/// Pauses before joining a source again that broke off, while the player lives
/// on what it has. The first gives the source time to notice that we left.
const REJOIN: [Duration; 3] = [Duration::from_secs(1), Duration::from_secs(2), Duration::from_secs(4)];
/// Good data for this long makes the next break a new one.
const SETTLED: Duration = Duration::from_secs(15);

pub struct Stream {
    stop: CancellationToken,
    /// Turns true once the source's connection is closed.
    closed: watch::Receiver<bool>,
    body: Source,
    /// The HLS stream a converted one reads from.
    parent: Option<String>,
    /// Set when registered.
    port: u16,
    facts: Shared,
}

/// What is known about an open stream, for whoever wants to look.
#[derive(Debug, Default, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Facts {
    formats: String,
    picture: Option<Picture>,
    joins: u32,
    repairs: u32,
}

type Shared = Arc<Mutex<Facts>>;

enum Source {
    /// Handed to the first request that asks for it.
    Bytes(Mutex<Option<mpsc::Receiver<Bytes>>>),
    Hls(Arc<Hls>),
}

struct Hls {
    links: Mutex<Links>,
    head: HeaderMap,
    look: Mutex<Look>,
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
    /// What the player said about it.
    reason: Option<String>,
    attempt: usize,
    /// Reconnecting to the usual link failed: try another form of it.
    spare: bool,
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
    /// Why it was converted, for viewers who want to know.
    #[serde(skip_serializing_if = "Option::is_none")]
    why: Option<String>,
    /// The stream names its formats and the player can decode them all, so a
    /// slow start says nothing about them.
    known: bool,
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
    let urls = if options.spare && !info.spares.is_empty() { &info.spares } else { &info.urls };
    for url in urls.iter().skip(options.attempt) {
        match connect(host, url, head.clone(), options.others_open).await {
            Ok(found) => {
                connected = Some((found, url.clone()));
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
    let Some((Connected { response, head: first, playlist }, url)) = connected else {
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
    let known = recipe.is_none() && probe.video.is_some();
    let why = match recipe {
        Some(recipe) => Some(explain_recipe(recipe, start.is_some(), &probe, &options, host.ffmpeg.encoder().await)),
        None => None,
    };
    let (tx, rx) = mpsc::channel(64);
    let (done, closed) = watch::channel(false);
    let stop = CancellationToken::new();
    let first = Bytes::from(first).slice(start.unwrap_or(0)..);
    let facts = Shared::default();
    lock(&facts).formats = formats(&probe);
    let link = Link { url, head, others_open: options.others_open, name: info.name.clone(), transport: start.is_some() };
    let mut mend = Mend { tidy: start.map(|_| Tidy::default()), look: (probe.video == Some(Codec::H264) && !recipe.is_some_and(|r| r.video)).then(Look::default), facts: facts.clone() };
    match recipe {
        None => {
            let (host, stop, name) = (host.clone(), stop.clone(), info.name.clone());
            tokio::spawn(async move {
                let _slot = slot;
                let pass = async {
                    if tx.send(mend.take(Piece::Data(first))).await.is_err() {
                        return;
                    }
                    follow(&host, &link, response, |piece| tx.send(mend.take(piece))).await;
                };
                tokio::select! { () = stop.cancelled() => {}, () = pass => {} }
                // The response is dropped by now, which closes the connection.
                drop(_slot);
                report(&host, &name, &mend);
                let _ = done.send(true);
            });
        }
        Some(recipe) => {
            if !host.ffmpeg.available() {
                return Err(Kind::Format.into());
            }
            host.log(&format!("{} is converted. {}", info.name, why.as_deref().unwrap_or_default()));
            let transport = start.is_some();
            let mut child = host.ffmpeg.spawn(Input::Pipe { transport }, recipe).await.map_err(|error| {
                host.log(&format!("converter did not start: {error}"));
                Failure::from(Kind::Format)
            })?;
            let mut stdin = child.stdin.take().expect("stdin is piped");
            let (host, stop, name) = (host.clone(), stop.clone(), info.name.clone());
            tokio::spawn(async move {
                let feed = async {
                    let _slot = slot;
                    if stdin.write_all(&mend.take(Piece::Data(first))).await.is_ok() {
                        let (relay, mut chunks) = mpsc::channel::<Bytes>(256);
                        tokio::join!(
                            async {
                                follow(&host, &link, response, |piece| relay.send(mend.take(piece))).await;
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
                report(&host, &name, &mend);
                let _ = done.send(true);
            });
        }
    }
    let opened = register(host, Stream { stop, closed, body: Source::Bytes(Mutex::new(Some(rx))), parent: None, port: 0, facts }, recipe);
    Ok(Opened { why, known, ..opened })
}

/// The source's formats by name, as in "H.264 video, AAC sound".
fn formats(probe: &tsprobe::Probe) -> String {
    let video = probe.video.map(|c| format!("{} video", c.name()));
    let audio = probe.audio.first().map(|c| format!("{} sound", c.name()));
    [video, audio].into_iter().flatten().collect::<Vec<_>>().join(", ")
}

/// What arrives from a source.
enum Piece {
    Data(Bytes),
    /// It had broken off, and what follows is from a new connection.
    Joined,
}

/// Puts a stream right on its way to the player, and notes what it sees.
struct Mend {
    /// Only a transport stream has packets to put right.
    tidy: Option<Tidy>,
    look: Option<Look>,
    facts: Shared,
}

impl Mend {
    fn take(&mut self, piece: Piece) -> Bytes {
        let Some(tidy) = &mut self.tidy else {
            return if let Piece::Data(data) = piece { data } else { Bytes::new() };
        };
        let out = match piece {
            Piece::Data(data) => tidy.feed(&data),
            Piece::Joined => {
                tidy.rejoin();
                Vec::new()
            }
        };
        let Repairs { edges, jumps, drifts, joins } = tidy.repairs();
        let mut facts = lock(&self.facts);
        (facts.joins, facts.repairs) = (joins, edges + jumps + drifts);
        if let Some(look) = &mut self.look {
            look.at(&out);
            facts.picture = look.picture();
        }
        out.into()
    }
}

/// Notes what was wrong with a source's stream, once it is closed.
fn report(host: &Host, name: &str, mend: &Mend) {
    let repairs = mend.tidy.as_ref().map(Tidy::repairs).unwrap_or_default();
    if repairs != Repairs::default() {
        host.log(&format!("{name} was put right on the way: {repairs}"));
    }
}

pub fn facts(host: &Host, token: &str) -> Option<Facts> {
    let streams = lock(&host.streams);
    let stream = streams.get(token)?;
    // A converted HLS channel is read by way of its own playlist.
    let source = stream.parent.as_ref().and_then(|parent| streams.get(parent)).unwrap_or(stream);
    let facts = lock(&source.facts).clone();
    Some(facts)
}

/// Says why a stream is converted, and into what.
fn explain_recipe(recipe: Recipe, transport: bool, probe: &tsprobe::Probe, options: &Options, encoder: &str) -> String {
    let here = if cfg!(target_os = "macos") { "This Mac" } else { "This PC" };
    let video = probe.video.map(|c| format!("{} video", c.name()));
    let audio = probe.audio.first().map(|c| format!("{} sound", c.name()));
    let list = |video: Option<String>, audio: Option<String>, word: &str| [video, audio].into_iter().flatten().collect::<Vec<_>>().join(word);
    let cause = if options.convert {
        let given: String = options.reason.as_deref().unwrap_or("it gave no reason").chars().take(200).collect();
        let what = Some(list(video, audio, " and ")).filter(|w| !w.is_empty()).map_or_else(|| "the original".into(), |w| format!("the original {w}"));
        format!("The player couldn’t use {what}: {}.", given.trim_end_matches('.'))
    } else if !transport {
        "The source sends something other than MPEG-TS, the only raw stream the player reads.".into()
    } else {
        format!("{here} can’t play {}.", list(video.filter(|_| recipe.video), audio.filter(|_| recipe.audio), " or "))
    };
    let into = list(recipe.video.then(|| format!("H.264 video ({encoder})")), recipe.audio.then(|| "AAC sound".into()), " and ");
    format!("{cause} Converted to {into}.")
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
    Opened { url: format!("http://127.0.0.1:{port}/{}/{path}", host.key), token, kind, converted: recipe.map(Recipe::describe), why: None, known: false }
}

async fn open_hls(host: &Arc<Host>, url: String, head: HeaderMap, slot: Slot, options: &Options) -> Result<Opened, Failure> {
    let mut links = Links::default();
    links.id(&url);
    let source = Source::Hls(Arc::new(Hls { links: Mutex::new(links), head, look: Mutex::default(), _slot: slot }));
    let (_, closed) = watch::channel(true);
    let stop = CancellationToken::new();
    let playlist = register(host, Stream { stop: stop.clone(), closed, body: source, parent: None, port: 0, facts: Shared::default() }, None);
    if !options.convert {
        return Ok(playlist);
    }
    let recipe = Recipe { video: true, audio: true };
    let child = if host.ffmpeg.available() { host.ffmpeg.spawn(Input::Local(&playlist.url), recipe).await.ok() } else { None };
    let Some(child) = child else {
        close(host, &playlist.token).await;
        return Err(Kind::Format.into());
    };
    let why = explain_recipe(recipe, true, &tsprobe::Probe::default(), options, host.ffmpeg.encoder().await);
    host.log(&format!("an HLS channel is converted. {why}"));
    let (tx, rx) = mpsc::channel(64);
    let (done, closed) = watch::channel(false);
    let task = (host.clone(), stop.clone());
    tokio::spawn(async move {
        tokio::select! { () = task.1.cancelled() => {}, () = drain(&task.0, "HLS", child, tx) => {} }
        let _ = done.send(true);
    });
    let opened = register(host, Stream { stop, closed, body: Source::Bytes(Mutex::new(Some(rx))), parent: Some(playlist.token), port: 0, facts: Shared::default() }, Some(recipe));
    Ok(Opened { why: Some(why), ..opened })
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
        let said = String::from_utf8_lossy(&body);
        let kind = failure::classify(status.as_u16(), &said, others_open);
        host.log(&format!("the source answered {}", status.as_u16()));
        return Err(failure::upkeep(kind, &said).map_or_else(|| kind.into(), |message| Failure { kind, message: message.into() }));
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

/// Where a stream comes from, for joining it again.
struct Link {
    url: String,
    head: HeaderMap,
    others_open: bool,
    name: String,
    transport: bool,
}

/// Forwards the source until nobody listens. When it ends or stalls it is
/// joined again, one connection at a time, so that a short break goes unseen.
/// A source that refuses isn't asked again: the interface decides about that.
async fn follow<E, F: std::future::Future<Output = Result<(), E>>>(host: &Host, link: &Link, response: reqwest::Response, mut send: impl FnMut(Piece) -> F) {
    let mut response = Some(response);
    let mut tries = 0;
    let mut since = Instant::now();
    loop {
        if let Some(mut open) = response.take() {
            while let Ok(Ok(Some(chunk))) = timeout(STALLED, open.chunk()).await {
                if send(Piece::Data(chunk)).await.is_err() {
                    return;
                }
            }
            if since.elapsed() > SETTLED {
                tries = 0;
            }
        }
        let Some(pause) = REJOIN.get(tries).filter(|_| link.transport) else { return };
        tries += 1;
        tokio::time::sleep(*pause).await;
        match connect(host, &link.url, link.head.clone(), link.others_open).await {
            Ok(Connected { response: open, head, playlist: false }) if tsprobe::sync_offset(&head).is_some() => {
                host.log(&format!("{} broke off and was joined again", link.name));
                if send(Piece::Joined).await.is_err() || send(Piece::Data(head.into())).await.is_err() {
                    return;
                }
                since = Instant::now();
                response = Some(open);
            }
            Err(failure) if matches!(failure.kind, Kind::Server | Kind::Offline | Kind::Missing) => {}
            _ => return,
        }
    }
}

/// FFmpeg's complaints, each kind once: a damaged source repeats a few of them
/// all day, with other addresses and numbers.
#[derive(Default)]
struct Complaints {
    kinds: Vec<String>,
    total: u32,
}

impl Complaints {
    const KINDS: usize = 12;

    /// Takes one line and gives it back, tidied, if it is worth logging.
    fn hear(&mut self, line: &str) -> Option<String> {
        let line = line.trim();
        if let Some(again) = line.strip_prefix("Last message repeated ") {
            self.total = self.total.saturating_add(again.split(' ').next().and_then(|n| n.parse().ok()).unwrap_or(1));
            return None;
        }
        if line.is_empty() {
            return None;
        }
        self.total = self.total.saturating_add(1);
        // "[h264 @ 0000014a70513040] no frame!" says where in memory; nobody needs that.
        let said = line.split(' ').scan(false, |skip, word| {
            let address = std::mem::replace(skip, word == "@");
            Some(if word == "@" { None } else if address { word.find(']').map(|at| &word[at..]) } else { Some(word) })
        });
        let said = said.flatten().collect::<Vec<_>>().join(" ").replace(" ]", "]");
        let kind: String = said.chars().filter(|c| !c.is_ascii_digit()).collect();
        if self.kinds.len() >= Self::KINDS || self.kinds.contains(&kind) {
            return None;
        }
        self.kinds.push(kind);
        Some(said.chars().take(300).collect())
    }
}

/// Logs them as they come, also when pictures do come out, and how many there were.
async fn listen(host: Arc<Host>, name: String, stderr: tokio::process::ChildStderr) {
    let (mut lines, mut line, mut heard) = (BufReader::new(stderr), Vec::new(), Complaints::default());
    while let Ok(1..) = lines.read_until(b'\n', &mut line).await {
        if let Some(said) = heard.hear(&String::from_utf8_lossy(&line)) {
            host.log(&format!("{name}, converting: {said}"));
        }
        line.clear();
    }
    if heard.total as usize > heard.kinds.len() {
        host.log(&format!("{name}, converting: {} complaints in all", heard.total));
    }
}

/// Forwards FFmpeg's output.
async fn drain(host: &Arc<Host>, name: &str, mut child: tokio::process::Child, tx: mpsc::Sender<Bytes>) {
    let mut stdout = child.stdout.take().expect("stdout is piped");
    // On its own, so that it still finishes when the stream is closed.
    let complaints = tokio::spawn(listen(host.clone(), name.to_string(), child.stderr.take().expect("stderr is piped")));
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
    let (sent, _) = tokio::join!(output, complaints);
    if sent == 0 {
        host.log(&format!("{name} was not converted: nothing came out"));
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
        Some(Stream { body: Source::Hls(hls), stop, facts, .. }) => Some((hls.clone(), stop.clone(), facts.clone())),
        _ => None,
    };
    let Some((source, stop, facts)) = found else { return refuse(StatusCode::GONE) };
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
        if let Some(at) = tsprobe::sync_offset(&first) {
            let mut look = lock(&source.look);
            look.at(&first[at..]);
            lock(&facts).picture = look.picture();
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
    fn says_why_a_stream_is_converted() {
        let explain = |probe: &tsprobe::Probe, transport: bool, options: &Options| {
            let recipe = if transport { choose(probe, options).unwrap() } else { Recipe { video: true, audio: true } };
            explain_recipe(recipe, transport, probe, options, "h264_mf")
        };
        let here = if cfg!(target_os = "macos") { "This Mac" } else { "This PC" };
        let plain = Options::default();
        assert_eq!(explain(&probe(Some(Codec::Hevc), &[Codec::Aac]), true, &plain), format!("{here} can’t play HEVC video. Converted to H.264 video (h264_mf)."));
        assert_eq!(explain(&probe(Some(Codec::H264), &[Codec::Ac3]), true, &plain), format!("{here} can’t play Dolby Digital sound. Converted to AAC sound."));
        assert_eq!(explain(&probe(Some(Codec::Mpeg2), &[Codec::Mp2]), true, &plain), format!("{here} can’t play MPEG-2 video or MP2 sound. Converted to H.264 video (h264_mf) and AAC sound."));
        assert!(explain(&tsprobe::Probe::default(), false, &plain).starts_with("The source sends something other than MPEG-TS"));
        let refused = |reason: Option<&str>| Options { convert: true, reason: reason.map(Into::into), ..Default::default() };
        let vegas = probe(Some(Codec::H264), &[Codec::Aac]);
        assert_eq!(
            explain(&vegas, true, &refused(Some("no picture after 18 seconds."))),
            "The player couldn’t use the original H.264 video and AAC sound: no picture after 18 seconds. Converted to H.264 video (h264_mf) and AAC sound."
        );
        assert!(explain(&tsprobe::Probe::default(), true, &refused(None)).starts_with("The player couldn’t use the original: it gave no reason."));
        assert!(explain(&vegas, true, &refused(Some(&"x".repeat(5000)))).len() < 500);
    }

    #[test]
    fn logs_each_complaint_once() {
        let mut heard = Complaints::default();
        assert_eq!(heard.hear("[h264 @ 00000159ce50dc40] non-existing PPS 0 referenced\r\n").unwrap(), "[h264] non-existing PPS 0 referenced");
        assert_eq!(heard.hear("    Last message repeated 3 times"), None);
        assert_eq!(heard.hear("[h264 @ 00000159ce9f8480] non-existing PPS 1 referenced"), None);
        assert_eq!(heard.hear("[vist#0:0/h264 @ 00000159cc5dd040] [dec:h264 @ 00000159cea07e00] Decoding error: Invalid data").unwrap(), "[vist#0:0/h264] [dec:h264] Decoding error: Invalid data");
        assert_eq!(heard.hear(""), None);
        assert_eq!(heard.total, 6);
        // A source with something new to say every time can't fill the log.
        let logged = (0..500).filter(|n| heard.hear(&format!("trouble {}", "a".repeat(*n))).is_some()).count();
        assert_eq!(logged, Complaints::KINDS - 2);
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
