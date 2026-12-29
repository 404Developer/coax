//! Finds other devices with Coax on the same network.
//!
//! One device calls out to everyone and the others answer with a port to
//! connect to. Which of the two a device does depends on what it may do:
//! Windows asks the viewer before a program may wait for calls, but always lets
//! the answers to its own calls in. So a computer calls out whichever way the
//! sources go, and waits as well where nobody has to be asked. That is enough
//! for any two computers but a pair of Windows PCs, where one has to ask.

use serde_json::{json, Value};
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::OnceLock;
use std::time::Duration;
use tokio::net::{TcpListener, UdpSocket};
use tokio::time::{interval, sleep};

/// Where devices wait for calls. The same number is in
/// `apps/webos/service/pair.js` and `Pairing.kt`.
const PORT: u16 = 26290;

/// What a computer with sources to give calls out. TVs answer it, too.
/// Changes with the messages, so versions that can't talk don't find each other.
pub const GIVING: &str = "coax-pair-1";
/// What a computer that wants sources calls out.
pub const WANTING: &str = "coax-take-1";

pub const PATIENCE: Duration = Duration::from_secs(10);

/// Set by tests, as `port`, `port,here` to stay inside this computer, and
/// `port,here,waits` or `port,here,asks` to behave like a Mac or a Windows PC.
fn test() -> Option<&'static str> {
    static SET: OnceLock<Option<String>> = OnceLock::new();
    SET.get_or_init(|| std::env::var("COAX_PAIR_TEST").ok()).as_deref()
}

fn told(word: &str) -> bool {
    test().is_some_and(|set| set.split(',').skip(1).any(|part| part == word))
}

fn port() -> u16 {
    test().and_then(|set| set.split(',').next()?.parse().ok()).unwrap_or(PORT)
}

/// Whether waiting for calls takes the viewer's permission here.
pub fn must_ask() -> bool {
    told("asks") || (cfg!(windows) && !told("waits"))
}

/// What other devices call this one.
pub fn name() -> &'static str {
    static NAME: OnceLock<String> = OnceLock::new();
    NAME.get_or_init(|| system_name().unwrap_or_else(|| "A computer".into()))
}

fn system_name() -> Option<String> {
    if let Ok(name) = std::env::var("COMPUTERNAME") {
        return Some(name);
    }
    let told = std::process::Command::new("/usr/sbin/scutil").args(["--get", "ComputerName"]).output().ok()?;
    let name = String::from_utf8(told.stdout).ok()?.trim().to_string();
    (!name.is_empty()).then_some(name)
}

/// Tells this device from others, until it is closed.
pub fn id() -> &'static str {
    static ID: OnceLock<String> = OnceLock::new();
    ID.get_or_init(crate::vault::token)
}

#[derive(Clone, Debug, PartialEq)]
pub struct Device {
    pub id: String,
    pub name: String,
    pub computer: bool,
}

impl Device {
    /// Reads how a device introduces itself. Anyone on the network can write this.
    pub fn read(said: &Value) -> Option<Self> {
        let short = |key: &str| said[key].as_str().map(|s| s.chars().filter(|c| !c.is_control()).take(40).collect::<String>());
        let computer = said["computer"] == true;
        let name = short("name").filter(|n| !n.trim().is_empty());
        Some(Self { id: short("id").filter(|id| !id.is_empty())?, name: name.unwrap_or_else(|| if computer { "Computer" } else { "TV" }.into()), computer })
    }

    /// How this computer introduces itself, with whatever else there is to say.
    pub fn this(mut more: Value) -> Value {
        more["id"] = id().into();
        more["name"] = name().into();
        more["computer"] = true.into();
        more
    }
}

/// Calls out on every network once a second, and passes on who answers and
/// where to connect. Fails when there is no network, and never ends otherwise.
pub async fn call_out(call: &'static str, answered: impl Fn(Device, SocketAddr)) -> Result<(), String> {
    let mut sockets = Vec::new();
    for (own, broadcast) in networks() {
        // One per network: Windows sends a broadcast out of only one of them.
        if let Ok(socket) = UdpSocket::bind((own, 0)).await {
            if socket.set_broadcast(true).is_ok() {
                sockets.push((socket, SocketAddr::from((broadcast, port()))));
            }
        }
    }
    if sockets.is_empty() {
        return Err("This computer isn’t connected to a network.".into());
    }
    let answered = &answered;
    futures_util::future::join_all(sockets.iter().map(|(socket, everyone)| async move {
        let mut every = interval(Duration::from_secs(1));
        let mut buffer = [0; 1024];
        loop {
            tokio::select! {
                _ = every.tick() => {
                    let _ = socket.send_to(call.as_bytes(), everyone).await;
                }
                heard = socket.recv_from(&mut buffer) => match heard {
                    Ok((length, from)) => {
                        if let Some((device, port)) = answer(call, &buffer[..length]) {
                            answered(device, SocketAddr::new(from.ip(), port));
                        }
                    }
                    // Windows reports earlier sends that went nowhere here.
                    Err(_) => sleep(Duration::from_millis(100)).await,
                },
            }
        }
    }))
    .await;
    Ok(())
}

fn answer(call: &str, data: &[u8]) -> Option<(Device, u16)> {
    let said: Value = serde_json::from_slice(data).ok()?;
    if said["coax"] != call {
        return None;
    }
    let port = u16::try_from(said["port"].as_u64()?).ok().filter(|p| *p > 0)?;
    Some((Device::read(&said)?, port))
}

/// Opens this computer to calls. On Windows this is what makes the system ask.
pub async fn open() -> std::io::Result<(UdpSocket, TcpListener)> {
    let everywhere = if told("here") { Ipv4Addr::LOCALHOST } else { Ipv4Addr::UNSPECIFIED };
    Ok((UdpSocket::bind((everywhere, port())).await?, TcpListener::bind((everywhere, 0)).await?))
}

/// Answers a call for as long as it runs.
pub async fn answer_calls(call: &str, udp: &UdpSocket, tcp: &TcpListener) {
    let Ok(at) = tcp.local_addr() else { return };
    let answer = Device::this(json!({ "coax": call, "port": at.port() })).to_string();
    let mut buffer = [0; 64];
    loop {
        match udp.recv_from(&mut buffer).await {
            Ok((length, from)) if &buffer[..length] == call.as_bytes() => {
                let _ = udp.send_to(answer.as_bytes(), from).await;
            }
            Ok(_) => {}
            Err(_) => sleep(Duration::from_millis(100)).await,
        }
    }
}

/// Each network this computer is on: its own address there and everyone's.
fn networks() -> Vec<(Ipv4Addr, Ipv4Addr)> {
    if told("here") {
        return vec![(Ipv4Addr::LOCALHOST, Ipv4Addr::LOCALHOST)];
    }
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

/// An address for the viewer to recognise a device by.
pub fn shown(ip: IpAddr) -> String {
    ip.to_canonical().to_string()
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
    fn listens_only_to_coax() {
        let heard = |text: &str| answer(GIVING, text.as_bytes());
        let (tv, port) = heard(r#"{"coax":"coax-pair-1","id":"a1","name":"Den","port":4000}"#).unwrap();
        assert_eq!((tv, port), (Device { id: "a1".into(), name: "Den".into(), computer: false }, 4000));
        assert_eq!(heard(r#"{"coax":"coax-pair-1","id":"a1","name":" ","port":4000}"#).unwrap().0.name, "TV");
        assert_eq!(heard(r#"{"coax":"coax-pair-1","id":"a1","computer":true,"port":4000}"#).unwrap().0.name, "Computer");
        for other in ["", GIVING, "{}", r#"{"coax":"coax-take-1","id":"a1","port":4000}"#, r#"{"coax":"coax-pair-1","id":"a1","port":0}"#, r#"{"coax":"coax-pair-1","id":"","port":70000}"#] {
            assert_eq!(heard(other), None, "{other}");
        }
    }

    #[test]
    fn computers_know_each_others_introductions() {
        let said = Device::this(json!({ "coax": WANTING, "port": 4000 })).to_string();
        let (device, port) = answer(WANTING, said.as_bytes()).unwrap();
        assert!(device.computer && port == 4000 && device.id == id());
    }
}
