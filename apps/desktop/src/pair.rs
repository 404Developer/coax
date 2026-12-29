//! Finds TVs on the network and hands them this computer's sources.
//!
//! This side only ever reaches out. Windows blocks programs that wait to be
//! contacted unless an administrator allows them, and Coax installs without
//! one. TVs answer the broadcast straight away, which Windows lets through, and
//! the conversation itself is a connection made from here.
//!
//! What is said, one JSON object per line (see `coax_core::pair`):
//!
//! ```text
//! computer  {"hello":1,"name":"OFFICE-PC"}
//! tv        {"offer":"…"}                      its screen now shows a code
//! computer  {"answer":"…","sealed":"…"}        the code was typed here
//! tv        {"done":"…"}                       or a new offer with "wrong":true
//! ```

use crate::host::{lock, Host};
use coax_core::pair::{digits, Answer, RANDOM};
use futures_util::{SinkExt, StreamExt};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::net::{Ipv4Addr, SocketAddr};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tokio::net::{TcpStream, UdpSocket};
use tokio::sync::{mpsc, oneshot};
use tokio::time::{interval, sleep, timeout};
use tokio_util::codec::{Framed, LinesCodec};
use tokio_util::sync::{CancellationToken, DropGuard};

/// Where TVs listen. The same number is in `apps/webos/service/pair.js` and
/// `Pairing.kt`.
const PORT: u16 = 26290;
/// Changes with the messages, so versions that can't talk don't find each other.
const CALL: &str = "coax-pair-1";
const LONGEST_LINE: usize = 64 * 1024;
const PATIENCE: Duration = Duration::from_secs(10);

const GONE: &str = "The TV closed the connection.";

#[derive(Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
enum Event {
    Found { id: String, name: String, address: String },
    /// The TV hung up while the code was being typed.
    Ended { id: String },
}

#[derive(Serialize)]
pub struct Problem {
    /// The code was wrong and the TV shows another.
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

/// What the TV calls this computer.
fn computer() -> Option<String> {
    if let Ok(name) = std::env::var("COMPUTERNAME") {
        return Some(name);
    }
    let told = std::process::Command::new("/usr/sbin/scutil").args(["--get", "ComputerName"]).output().ok()?;
    let name = String::from_utf8(told.stdout).ok()?.trim().to_string();
    (!name.is_empty()).then_some(name)
}

#[derive(Default)]
pub struct Pairing {
    /// Dropping a guard ends what it stands for.
    search: Mutex<Option<DropGuard>>,
    talk: Mutex<Option<(DropGuard, mpsc::Sender<Typed>)>>,
    tvs: Mutex<HashMap<String, (String, SocketAddr)>>,
}

impl Pairing {
    pub fn stop(&self) {
        *lock(&self.search) = None;
        *lock(&self.talk) = None;
        lock(&self.tvs).clear();
    }

    pub async fn search(self: &Arc<Self>, app: AppHandle) -> Result<(), String> {
        self.stop();
        // Tests use a port of their own, away from real TVs.
        let port = std::env::var("COAX_PAIR_PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(PORT);
        let mut sockets = Vec::new();
        for (own, broadcast) in networks() {
            // One per network: Windows sends a broadcast out of only one of them.
            if let Ok(socket) = UdpSocket::bind((own, 0)).await {
                if socket.set_broadcast(true).is_ok() {
                    sockets.push((socket, SocketAddr::from((broadcast, port))));
                }
            }
        }
        if sockets.is_empty() {
            return Err("This computer isn't connected to a network.".into());
        }
        let stop = CancellationToken::new();
        for (socket, everyone) in sockets {
            let (stop, app, pairing) = (stop.clone(), app.clone(), self.clone());
            tauri::async_runtime::spawn(async move {
                tokio::select! {
                    () = stop.cancelled() => {}
                    () = pairing.call_out(&app, &socket, everyone) => {}
                }
            });
        }
        *lock(&self.search) = Some(stop.drop_guard());
        Ok(())
    }

    async fn call_out(&self, app: &AppHandle, socket: &UdpSocket, everyone: SocketAddr) {
        let mut every = interval(Duration::from_secs(1));
        let mut buffer = [0; 1024];
        loop {
            tokio::select! {
                _ = every.tick() => {
                    let _ = socket.send_to(CALL.as_bytes(), everyone).await;
                }
                heard = socket.recv_from(&mut buffer) => match heard {
                    Ok((length, from)) => {
                        if let Some((id, name, port)) = introduction(&buffer[..length]) {
                            let at = SocketAddr::new(from.ip(), port);
                            if lock(&self.tvs).insert(id.clone(), (name.clone(), at)).is_none() {
                                let _ = app.emit("pair", Event::Found { id, name, address: from.ip().to_string() });
                            }
                        }
                    }
                    // Windows reports earlier sends that went nowhere here.
                    Err(_) => sleep(Duration::from_millis(100)).await,
                },
            }
        }
    }

    /// Asks a TV for a code. Returns once it is on the TV's screen.
    pub async fn connect(&self, app: AppHandle, host: Arc<Host>, id: String) -> Result<(), String> {
        *lock(&self.talk) = None;
        let (_, at) = lock(&self.tvs).get(&id).cloned().ok_or("That TV is no longer there.")?;
        let lost = || "Coax couldn't reach the TV. Check that Coax is still open on it.".to_string();
        let stream = timeout(PATIENCE, TcpStream::connect(at)).await.map_err(|_| lost())?.map_err(|_| lost())?;
        let mut line = Framed::new(stream, LinesCodec::new_with_max_length(LONGEST_LINE));
        let name = computer().unwrap_or_else(|| "A computer".into());
        say(&mut line, json!({ "hello": 1, "name": name })).await.ok_or_else(lost)?;
        let first = timeout(PATIENCE, hear(&mut line)).await.ok().flatten().ok_or_else(lost)?;
        let offer = first["offer"].as_str().ok_or_else(|| refusal(&first).to_string())?.to_string();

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

    /// Sends the sources, locked with the code from the TV's screen.
    pub async fn send(&self, code: String) -> Outcome {
        let codes = lock(&self.talk).as_ref().map(|(_, codes)| codes.clone()).ok_or(GONE)?;
        let (tell, told) = oneshot::channel();
        codes.send((code, tell)).await.map_err(|_| GONE)?;
        told.await.map_err(|_| GONE)?
    }
}

type Line = Framed<TcpStream, LinesCodec>;

async fn say(line: &mut Line, what: Value) -> Option<()> {
    line.send(what.to_string()).await.ok()
}

async fn hear(line: &mut Line) -> Option<Value> {
    serde_json::from_str(&line.next().await?.ok()?).ok()
}

fn refusal(said: &Value) -> &'static str {
    match said["refused"].as_str() {
        Some("busy") => "The TV is already pairing with another computer.",
        Some("locked") => "There were too many wrong codes. Try again in ten minutes.",
        _ => GONE,
    }
}

/// Runs until the sources have arrived or the TV hangs up.
async fn converse(mut line: Line, mut offer: String, mut typed: mpsc::Receiver<Typed>, host: &Host) {
    loop {
        let (code, tell) = tokio::select! {
            // Nothing is due from the TV now, so this is the end of the line.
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
    getrandom::fill(&mut random).map_err(|_| "The system didn't provide random numbers.")?;
    let sources = lock(&host.core).share();
    let answer = Answer::new(&digits(code), offer, &sources, &random).ok_or("The TV's answer made no sense.")?;
    say(line, json!({ "answer": answer.message, "sealed": answer.sealed })).await.ok_or(GONE)?;
    let said = timeout(PATIENCE, hear(line)).await.ok().flatten().ok_or(GONE)?;
    if let Some(next) = said["offer"].as_str() {
        *offer = next.into();
        return Err(Problem { wrong: true, message: "That isn't the code on the TV. It shows a new one now.".into() });
    }
    // Only a TV that showed the code can have written this.
    let sealed = said["done"].as_str().ok_or_else(|| refusal(&said))?;
    let reply: Value = answer.open(sealed).and_then(|data| serde_json::from_slice(&data).ok()).ok_or("The TV's answer made no sense.")?;
    if let Some(error) = reply["error"].as_str() {
        return Err(Problem { wrong: false, message: format!("The TV couldn't use the sources: {error}") });
    }
    Ok(reply["sources"].as_array().into_iter().flatten().filter_map(|n| n.as_str().map(str::to_string)).collect())
}

/// Each network this computer is on: its own address there and everyone's.
fn networks() -> Vec<(Ipv4Addr, Ipv4Addr)> {
    let all = if_addrs::get_if_addrs().unwrap_or_default();
    let usable = all.iter().filter(|i| i.is_oper_up() && !i.is_loopback() && !i.is_link_local());
    usable
        .filter_map(|i| match &i.addr {
            // Tunnels to a single peer have nobody to call out to.
            if_addrs::IfAddr::V4(v4) if v4.prefixlen <= 30 => Some((v4.ip, everyone(v4.ip, v4.prefixlen))),
            _ => None,
        })
        .collect()
}

fn everyone(ip: Ipv4Addr, prefix: u8) -> Ipv4Addr {
    Ipv4Addr::from_bits(ip.to_bits() | u32::MAX.checked_shr(prefix.into()).unwrap_or(0))
}

/// A TV's answer to the call: who it is and where to connect.
fn introduction(data: &[u8]) -> Option<(String, String, u16)> {
    let said: Value = serde_json::from_slice(data).ok()?;
    if said["coax"] != CALL {
        return None;
    }
    let short = |key: &str| said[key].as_str().map(|s| s.chars().filter(|c| !c.is_control()).take(40).collect::<String>());
    let port = u16::try_from(said["port"].as_u64()?).ok().filter(|p| *p > 0)?;
    Some((short("id").filter(|id| !id.is_empty())?, short("name").filter(|n| !n.trim().is_empty()).unwrap_or_else(|| "TV".into()), port))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn calls_everyone_on_a_network() {
        assert_eq!(everyone(Ipv4Addr::new(192, 168, 1, 110), 24), Ipv4Addr::new(192, 168, 1, 255));
        assert_eq!(everyone(Ipv4Addr::new(10, 1, 2, 3), 8), Ipv4Addr::new(10, 255, 255, 255));
        assert_eq!(everyone(Ipv4Addr::new(172, 16, 5, 9), 22), Ipv4Addr::new(172, 16, 7, 255));
    }

    #[test]
    fn listens_only_to_coax_tvs() {
        let tv = |text: &str| introduction(text.as_bytes());
        assert_eq!(tv(r#"{"coax":"coax-pair-1","id":"a1","name":"Den","port":4000}"#), Some(("a1".into(), "Den".into(), 4000)));
        assert_eq!(tv(r#"{"coax":"coax-pair-1","id":"a1","name":" ","port":4000}"#).unwrap().1, "TV");
        for other in ["", CALL, "{}", r#"{"coax":"coax-pair-2","id":"a1","port":4000}"#, r#"{"coax":"coax-pair-1","id":"a1","port":0}"#, r#"{"coax":"coax-pair-1","id":"","port":70000}"#] {
            assert_eq!(tv(other), None, "{other}");
        }
    }
}
