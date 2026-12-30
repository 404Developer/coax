//! A tiny hand-written ABI instead of generated bindings: the oldest supported
//! TV engine (webOS 5, Chromium 68) predates the features those rely on.
//!
//! Buffers cross as (pointer, length). Results are one buffer, `[len: u32 LE]`
//! followed by the payload, which the caller releases with [`cx_free`].

use coax_core::catalog::Catalog;
use coax_core::epg::{EpgParser, Limits};
use coax_core::m3u::PlaylistParser;
use coax_core::tstidy::Tidy;
use coax_core::{snapshot, Core};
use serde_json::{json, Value};
use std::cell::RefCell;

#[derive(Default)]
struct State {
    core: Core,
    playlist: Option<PlaylistParser>,
    guide: Option<EpgParser>,
}

thread_local!(static STATE: RefCell<State> = RefCell::default());

#[no_mangle]
pub extern "C" fn cx_alloc(len: usize) -> *mut u8 {
    Box::into_raw(vec![0u8; len].into_boxed_slice()).cast()
}

/// # Safety
/// `ptr` and `len` must come from [`cx_alloc`] or a returned result buffer.
#[no_mangle]
pub unsafe extern "C" fn cx_free(ptr: *mut u8, len: usize) {
    drop(Box::from_raw(std::ptr::slice_from_raw_parts_mut(ptr, len)));
}

fn reply(payload: &[u8]) -> *mut u8 {
    let mut out = Vec::with_capacity(payload.len() + 4);
    out.extend_from_slice(&(payload.len() as u32).to_le_bytes());
    out.extend_from_slice(payload);
    Box::into_raw(out.into_boxed_slice()).cast()
}

fn json_reply(result: Result<Value, String>) -> *mut u8 {
    let value = match result {
        Ok(ok) => json!({ "ok": ok }),
        Err(error) => json!({ "error": error }),
    };
    reply(value.to_string().as_bytes())
}

unsafe fn bytes<'a>(ptr: *const u8, len: usize) -> &'a [u8] {
    std::slice::from_raw_parts(ptr, len)
}

// The webOS service repairs streams on their way to the TV's player, each with its own `Tidy`.

#[no_mangle]
pub extern "C" fn cx_tidy_new() -> *mut Tidy {
    Box::into_raw(Box::default())
}

/// Takes data as it arrives; replies with what can go on to the player.
///
/// # Safety
/// `tidy` must come from [`cx_tidy_new`], and the range must be readable.
#[no_mangle]
pub unsafe extern "C" fn cx_tidy_feed(tidy: *mut Tidy, ptr: *const u8, len: usize) -> *mut u8 {
    reply(&(*tidy).feed(bytes(ptr, len)))
}

/// What is fed from now on comes from a new connection to the same source.
///
/// # Safety
/// `tidy` must come from [`cx_tidy_new`].
#[no_mangle]
pub unsafe extern "C" fn cx_tidy_rejoin(tidy: *mut Tidy) {
    (*tidy).rejoin();
}

/// # Safety
/// `tidy` must come from [`cx_tidy_new`] and isn't used again.
#[no_mangle]
pub unsafe extern "C" fn cx_tidy_drop(tidy: *mut Tidy) {
    drop(Box::from_raw(tidy));
}

/// `{ "method", "params", "now" }` → `{ "ok" }` or `{ "error" }`.
///
/// # Safety
/// The range must be readable; see [`cx_alloc`].
#[no_mangle]
pub unsafe extern "C" fn cx_call(ptr: *const u8, len: usize) -> *mut u8 {
    let request: Value = match serde_json::from_slice(bytes(ptr, len)) {
        Ok(request) => request,
        Err(_) => return json_reply(Err("Malformed request.".into())),
    };
    let params = &request["params"];
    let now = request["now"].as_u64().unwrap_or(0) as u32;
    let text = |key: &str| params[key].as_str().unwrap_or("").to_string();
    let count = |key: &str| params[key].as_i64().unwrap_or(0);
    STATE.with_borrow_mut(|state| {
        let State { core, playlist, guide } = state;
        json_reply(match request["method"].as_str().unwrap_or("") {
            "host.load" => core.load_config(&text("config")).map(|_| Value::Null),
            "host.save" => Ok(if core.take_dirty() { core.save_config().into() } else { Value::Null }),
            "host.plan" => core.refresh_plan(&text("id")).and_then(|p| serde_json::to_value(p).map_err(|e| e.to_string())),
            "host.stream" => core.stream(&text("id")).and_then(|s| serde_json::to_value(s).map_err(|e| e.to_string())),
            "host.failed" => {
                core.refresh_failed(&text("id"), params["guide"] == true, &text("error"));
                Ok(Value::Null)
            }
            "host.account" => {
                core.install_account(&text("id"), params["body"].as_str(), now);
                Ok(Value::Null)
            }
            "playlist.begin" => {
                *playlist = Some(PlaylistParser::default());
                Ok(Value::Null)
            }
            "playlist.end" => match playlist.take() {
                Some(parser) => parser.finish().map(|list| {
                    let id = text("id");
                    core.install_catalog(&id, Catalog::build(&id, list), now);
                    Value::Null
                }),
                None => Err("No playlist is loading.".into()),
            },
            "guide.begin" => {
                let (before, after) = (count("beforeMin") as u32 * 60, count("afterMin") as u32 * 60);
                let limits = Limits {
                    from: now.saturating_sub(before),
                    to: now.saturating_add(after),
                    desc_chars: count("descChars") as usize,
                    shift_min: count("shiftMin") as i32,
                };
                *guide = Some(EpgParser::new(core.wanted(&text("id")), limits));
                Ok(Value::Null)
            }
            "guide.next" => guide.as_mut().map_or(Err("No guide is loading.".into()), |g| g.end_document().map(|_| Value::Null)),
            "guide.end" => match guide.take() {
                Some(parser) => {
                    core.install_guide(&text("id"), parser.finish(), now);
                    Ok(Value::Null)
                }
                None => Err("No guide is loading.".into()),
            },
            method => core.call(method, params, now),
        })
    })
}

/// Feeds the open playlist (`kind` 0) or guide (`kind` 1). Returns the number of
/// entries so far, or -1 when the data cannot be decoded.
///
/// # Safety
/// The range must be readable; see [`cx_alloc`].
#[no_mangle]
pub unsafe extern "C" fn cx_feed(kind: u32, ptr: *const u8, len: usize) -> i32 {
    let chunk = bytes(ptr, len);
    STATE.with_borrow_mut(|state| match kind {
        0 => state.playlist.as_mut().map_or(-1, |p| p.feed(chunk).map_or(-1, |_| p.entries_so_far() as i32)),
        _ => state.guide.as_mut().map_or(-1, |g| g.feed(chunk).map_or(-1, |_| g.programmes_seen() as i32)),
    })
}

/// Snapshot of a source: `kind` 0 for channels, 1 for the guide.
///
/// # Safety
/// The range must be readable; see [`cx_alloc`].
#[no_mangle]
pub unsafe extern "C" fn cx_export(kind: u32, ptr: *const u8, len: usize) -> *mut u8 {
    let id = String::from_utf8_lossy(bytes(ptr, len));
    STATE.with_borrow(|state| {
        reply(&match kind {
            0 => state.core.catalog(&id).map(snapshot::save_catalog).unwrap_or_default(),
            _ => state.core.guide(&id).map(snapshot::save_guide).unwrap_or_default(),
        })
    })
}

/// Restores a snapshot. Returns 1 when it was usable.
///
/// # Safety
/// Both ranges must be readable; see [`cx_alloc`].
#[no_mangle]
pub unsafe extern "C" fn cx_import(kind: u32, id: *const u8, id_len: usize, ptr: *const u8, len: usize) -> u32 {
    let id = String::from_utf8_lossy(bytes(id, id_len));
    let data = bytes(ptr, len);
    STATE.with_borrow_mut(|state| {
        let core = &mut state.core;
        let done = match kind {
            0 => snapshot::load_catalog(data).map(|c| core.install_catalog(&id, c, 0)),
            _ => snapshot::load_guide(data).map(|g| core.install_guide(&id, g, 0)),
        };
        u32::from(done.is_some())
    })
}
