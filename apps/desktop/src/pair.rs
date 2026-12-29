//! Hands this computer's sources to a TV or another computer on the network.
//!
//! What is said, one JSON object per line (see `coax_core::pair`):
//!
//! ```text
//! giver     {"hello":1,"name":"OFFICE-PC"}
//! receiver  {"offer":"…"}                      its screen now shows a code
//! giver     {"answer":"…","sealed":"…"}        the code was typed here
//! receiver  {"done":"…"}                       or a new offer with "wrong":true
//! ```
//!
//! Either side can have made the connection (see `near.rs`). A receiver that
//! did says `{"take":1,"id":"…","name":"…"}` first, and then waits for its turn.

use crate::host::{lock, Host};
use crate::near::{self, Device, GIVING, PATIENCE, WANTING};
use coax_core::pair::{digits, Answer, RANDOM};
use futures_util::{SinkExt, StreamExt};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tokio::net::TcpStream;
use tokio::sync::{mpsc, oneshot};
use tokio::time::{sleep, timeout};
use tokio_util::codec::{Framed, LinesCodec};
use tokio_util::sync::{CancellationToken, DropGuard};

const LONGEST_LINE: usize = 64 * 1024;
/// More than anyone has at home, and few enough to do no harm.
const MOST_DEVICES: usize = 50;

const GONE: &str = "The other device closed the connection.";
const LOST: &str = "Coax couldn’t reach the other device. Check that Coax is still open on it.";
const NONSENSE: &str = "The other device’s answer made no sense.";

#[derive(Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
enum Event {
    Found { id: String, name: String, address: String, computer: bool },
    /// The device hung up while the code was being typed.
    Ended { id: String },
}

#[derive(Serialize)]
pub struct Problem {
    /// The code was wrong and the device shows another.
    wrong: bool,
    message: String,
}

impl From<&str> for Problem {
    fn from(message: &str) -> Self {
        Self { wrong: false, message: message.into() }
    }
}

type Outcome = Result<Vec<String>, Problem>;
type Typed = (String, oneshot::Sender<Outcome>);
type Line = Framed<TcpStream, LinesCodec>;

/// The ways to a device. There can be both.
#[derive(Default)]
struct Ways {
    at: Option<SocketAddr>,
    /// It connected to us, and waits.
    line: Option<Line>,
}

#[derive(Default)]
pub struct Pairing {
    /// Dropping a guard ends what it stands for.
    search: Mutex<Option<DropGuard>>,
    talk: Mutex<Option<(DropGuard, mpsc::Sender<Typed>)>>,
    devices: Mutex<HashMap<String, Ways>>,
}

impl Pairing {
    pub fn stop(&self) {
        *lock(&self.search) = None;
        *lock(&self.talk) = None;
        lock(&self.devices).clear();
    }

    /// Looks for devices until stopped.
    pub fn search(self: &Arc<Self>, app: AppHandle) {
        self.stop();
        let stop = CancellationToken::new();
        *lock(&self.search) = Some(stop.clone().drop_guard());
        let pairing = self.clone();
        tauri::async_runtime::spawn(async move {
            let calling = async {
                let found = near::call_out(GIVING, |device, at| pairing.found(&app, device, at, |ways| ways.at = Some(at))).await;
                if let Err(problem) = found {
                    let _ = app.emit("pair-problem", problem);
                }
                std::future::pending::<()>().await;
            };
            tokio::select! {
                () = stop.cancelled() => {}
                () = calling => {}
                () = pairing.wait(&app) => {}
            }
        });
    }

    fn found(&self, app: &AppHandle, device: Device, at: SocketAddr, learn: impl FnOnce(&mut Ways)) {
        let mut devices = lock(&self.devices);
        // Something is making them up.
        if devices.len() >= MOST_DEVICES && !devices.contains_key(&device.id) {
            return;
        }
        let new = !devices.contains_key(&device.id);
        learn(devices.entry(device.id.clone()).or_default());
        drop(devices);
        if new {
            let _ = app.emit("pair", Event::Found { id: device.id, name: device.name, address: near::shown(at.ip()), computer: device.computer });
        }
    }

    /// Lets computers that want sources connect, where that needs no permission.
    async fn wait(self: &Arc<Self>, app: &AppHandle) {
        let open = if near::must_ask() { None } else { near::open().await.ok() };
        let Some((udp, tcp)) = open else { return std::future::pending().await };
        let accepting = async {
            loop {
                let Ok((stream, from)) = tcp.accept().await else {
                    sleep(Duration::from_millis(100)).await;
                    continue;
                };
                let (pairing, app) = (self.clone(), app.clone());
                tauri::async_runtime::spawn(async move {
                    let mut line = Framed::new(stream, LinesCodec::new_with_max_length(LONGEST_LINE));
                    let Some(said) = timeout(PATIENCE, hear(&mut line)).await.ok().flatten() else { return };
                    // The panel may have been closed since.
                    if said["take"] == 1 && lock(&pairing.search).is_some() {
                        if let Some(device) = Device::read(&said) {
                            pairing.found(&app, device, from, |ways| ways.line = Some(line));
                        }
                    }
                });
            }
        };
        tokio::select! {
            () = near::answer_calls(WANTING, &udp, &tcp) => {}
            () = accepting => {}
        }
    }

    /// Asks a device for a code. Returns once it is on that device's screen.
    pub async fn connect(&self, app: AppHandle, host: Arc<Host>, id: String) -> Result<(), String> {
        *lock(&self.talk) = None;
        let (at, waiting) = {
            let mut devices = lock(&self.devices);
            let ways = devices.get_mut(&id).ok_or(LOST)?;
            (ways.at, ways.line.take())
        };
        let mut greeted = None;
        // A connection that waited may be dead by now; there may be another way.
        if let Some(line) = waiting {
            greeted = greet(line).await;
        }
        if let (None, Some(at)) = (&greeted, at) {
            let stream = timeout(PATIENCE, TcpStream::connect(at)).await.map_err(|_| LOST)?.map_err(|_| LOST)?;
            greeted = greet(Framed::new(stream, LinesCodec::new_with_max_length(LONGEST_LINE))).await;
        }
        let (line, first) = greeted.ok_or(LOST)?;
        let offer = first["offer"].as_str().ok_or_else(|| refusal(&first))?.to_string();

        let stop = CancellationToken::new();
        let (codes, typed) = mpsc::channel(1);
        *lock(&self.talk) = Some((stop.clone().drop_guard(), codes));
        tauri::async_runtime::spawn(async move {
            tokio::select! {
                () = stop.cancelled() => {}
                () = converse(line, offer, typed, &host) => {
                    let _ = app.emit("pair", Event::Ended { id });
                }
            }
        });
        Ok(())
    }

    /// Sends the sources, locked with the code from the device's screen.
    pub async fn send(&self, code: String) -> Outcome {
        let codes = lock(&self.talk).as_ref().map(|(_, codes)| codes.clone()).ok_or(GONE)?;
        let (tell, told) = oneshot::channel();
        codes.send((code, tell)).await.map_err(|_| GONE)?;
        told.await.map_err(|_| GONE)?
    }
}

async fn greet(mut line: Line) -> Option<(Line, Value)> {
    say(&mut line, json!({ "hello": 1, "name": near::name() })).await?;
    let first = timeout(PATIENCE, hear(&mut line)).await.ok().flatten()?;
    Some((line, first))
}

async fn say(line: &mut Line, what: Value) -> Option<()> {
    line.send(what.to_string()).await.ok()
}

async fn hear(line: &mut Line) -> Option<Value> {
    serde_json::from_str(&line.next().await?.ok()?).ok()
}

fn refusal(said: &Value) -> &'static str {
    match said["refused"].as_str() {
        Some("busy") => "Another computer is already sending to that device.",
        Some("locked") => "There were too many wrong codes. Try again in ten minutes.",
        _ => GONE,
    }
}

/// Runs until the sources have arrived or the other side hangs up.
async fn converse(mut line: Line, mut offer: String, mut typed: mpsc::Receiver<Typed>, host: &Host) {
    loop {
        let (code, tell) = tokio::select! {
            // Nothing is due from the other side now, so this is the end of the line.
            _ = hear(&mut line) => return,
            next = typed.recv() => match next {
                Some(next) => next,
                None => return,
            },
        };
        let outcome = attempt(&mut line, &mut offer, &code, host).await;
        let again = matches!(&outcome, Err(problem) if problem.wrong);
        let _ = tell.send(outcome);
        if !again {
            return;
        }
    }
}

async fn attempt(line: &mut Line, offer: &mut String, code: &str, host: &Host) -> Outcome {
    let mut random = [0; RANDOM];
    getrandom::fill(&mut random).map_err(|_| "The system didn’t provide random numbers.")?;
    let sources = lock(&host.core).share();
    let answer = Answer::new(&digits(code), offer, &sources, &random).ok_or(NONSENSE)?;
    say(line, json!({ "answer": answer.message, "sealed": answer.sealed })).await.ok_or(GONE)?;
    let said = timeout(PATIENCE, hear(line)).await.ok().flatten().ok_or(GONE)?;
    if let Some(next) = said["offer"].as_str() {
        *offer = next.into();
        return Err(Problem { wrong: true, message: "That isn’t the code on the other screen. It shows a new one now.".into() });
    }
    // Only a device that showed the code can have written this.
    let sealed = said["done"].as_str().ok_or_else(|| refusal(&said))?;
    let reply: Value = answer.open(sealed).and_then(|data| serde_json::from_slice(&data).ok()).ok_or(NONSENSE)?;
    if let Some(error) = reply["error"].as_str() {
        return Err(Problem { wrong: false, message: format!("The other device couldn’t use the sources: {error}") });
    }
    Ok(reply["sources"].as_array().into_iter().flatten().filter_map(|n| n.as_str().map(str::to_string)).collect())
}
