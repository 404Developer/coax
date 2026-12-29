//! Lets another computer hand its sources to this one, as `Pairing.kt` and
//! `pair.js` do on TVs. Knows nothing of what is said: `PairDesk` in
//! `ui/src/pair.ts` and the core do the pairing. The messages are in `pair.rs`.

use crate::host::lock;
use crate::near::{self, Device, GIVING, PATIENCE, WANTING};
use futures_util::{SinkExt, StreamExt};
use serde::Serialize;
use serde_json::json;
use std::collections::{HashMap, HashSet};
use std::net::SocketAddr;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tokio::net::TcpStream;
use tokio::sync::mpsc;
use tokio::time::{sleep, timeout};
use tokio_util::codec::{Framed, LinesCodec};
use tokio_util::sync::{CancellationToken, DropGuard};

const LONGEST_LINE: usize = 1024 * 1024;
const MOST_CALLERS: usize = 8;

#[derive(Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
enum Event {
    Line { id: u32, line: String },
    Close { id: u32 },
}

/// What the viewer needs to know while waiting.
#[derive(Serialize)]
pub struct Waiting {
    /// What this computer is called on the other one.
    name: &'static str,
    /// Another Windows PC can only find this one after the viewer allows it.
    must_ask: bool,
}

#[derive(Default)]
pub struct Receiving {
    stop: Mutex<Option<DropGuard>>,
    /// Dropping a sender hangs up, after anything already sent.
    callers: Mutex<HashMap<u32, mpsc::UnboundedSender<String>>>,
    next: AtomicU32,
}

/// One stretch of listening.
struct Session {
    app: AppHandle,
    stop: CancellationToken,
    /// Computers this one is connected to. A second connection to the same one
    /// would push the first out.
    reached: Mutex<HashSet<String>>,
}

impl Receiving {
    pub fn rest(&self) {
        *lock(&self.stop) = None;
        lock(&self.callers).clear();
    }

    /// Listens until told to rest. `ask` also waits for calls where the system
    /// asks the viewer about that.
    pub async fn listen(self: &Arc<Self>, app: AppHandle, ask: bool) -> Result<Waiting, String> {
        self.rest();
        let waits = ask || !near::must_ask();
        // Merely opening the port is what makes Windows ask.
        let open = if waits { near::open().await.ok() } else { None };
        if ask && open.is_none() {
            return Err("Another program on this computer is in the way. Close other copies of Coax and try again.".into());
        }
        let session = Arc::new(Session { app, stop: CancellationToken::new(), reached: Mutex::default() });
        *lock(&self.stop) = Some(session.stop.clone().drop_guard());
        let desk = self.clone();
        tauri::async_runtime::spawn(async move {
            let calling = async {
                let found = near::call_out(WANTING, |device, at| desk.reach(&session, device, at)).await;
                if let Err(problem) = found {
                    let _ = session.app.emit("pair-problem", problem);
                }
                std::future::pending::<()>().await;
            };
            let waiting = async {
                let Some((udp, tcp)) = &open else { return std::future::pending().await };
                let accepting = async {
                    loop {
                        match tcp.accept().await {
                            Ok((stream, _)) => desk.carry(&session, stream, None),
                            Err(_) => sleep(Duration::from_millis(100)).await,
                        }
                    }
                };
                tokio::select! {
                    () = near::answer_calls(GIVING, udp, tcp) => {}
                    () = accepting => {}
                }
            };
            tokio::select! {
                () = session.stop.cancelled() => {}
                () = calling => {}
                () = waiting => {}
            }
        });
        Ok(Waiting { name: near::name(), must_ask: !waits })
    }

    /// Connects to a computer with sources to give, so that it can choose this one.
    fn reach(self: &Arc<Self>, session: &Arc<Session>, device: Device, at: SocketAddr) {
        let mut reached = lock(&session.reached);
        if reached.len() >= MOST_CALLERS || !reached.insert(device.id.clone()) {
            return;
        }
        let (desk, session) = (self.clone(), session.clone());
        tauri::async_runtime::spawn(async move {
            match timeout(PATIENCE, TcpStream::connect(at)).await {
                Ok(Ok(stream)) if !session.stop.is_cancelled() => desk.carry(&session, stream, Some(device.id)),
                _ => {
                    lock(&session.reached).remove(&device.id);
                }
            }
        });
    }

    /// Passes lines between a computer and the page until either hangs up.
    fn carry(self: &Arc<Self>, session: &Arc<Session>, stream: TcpStream, reached: Option<String>) {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let (tell, mut told) = mpsc::unbounded_channel::<String>();
        {
            let mut callers = lock(&self.callers);
            if callers.len() >= 2 * MOST_CALLERS {
                return;
            }
            if reached.is_some() {
                let _ = tell.send(Device::this(json!({ "take": 1 })).to_string());
            }
            callers.insert(id, tell);
        }
        let (desk, session) = (self.clone(), session.clone());
        tauri::async_runtime::spawn(async move {
            let mut line = Framed::new(stream, LinesCodec::new_with_max_length(LONGEST_LINE));
            loop {
                tokio::select! {
                    // In this order, so the last words still go out when the page rests.
                    biased;
                    say = told.recv() => match say {
                        Some(text) => if line.send(text).await.is_err() { break },
                        None => break,
                    },
                    () = session.stop.cancelled() => break,
                    heard = line.next() => match heard {
                        Some(Ok(text)) => { let _ = session.app.emit("pair-line", Event::Line { id, line: text }); }
                        _ => break,
                    },
                }
            }
            let _ = SinkExt::<String>::close(&mut line).await;
            lock(&desk.callers).remove(&id);
            if let Some(device) = reached {
                lock(&session.reached).remove(&device);
            }
            let _ = session.app.emit("pair-line", Event::Close { id });
        });
    }

    pub fn say(&self, id: u32, line: String) {
        if let Some(caller) = lock(&self.callers).get(&id) {
            let _ = caller.send(line);
        }
    }

    pub fn hang_up(&self, id: u32) {
        lock(&self.callers).remove(&id);
    }
}
