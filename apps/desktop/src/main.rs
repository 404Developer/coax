#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(all(feature = "drive", target_os = "macos"))]
mod drive;
mod ffmpeg;
mod host;
mod near;
mod pair;
mod pip;
mod proxy;
mod receive;
mod refresh;
mod update;
mod vault;

use coax_core::failure::Kind;
use host::{channels_file, guide_file, lock, Failure, Host};
use pair::Pairing;
use pip::Pip;
use receive::{Receiving, Waiting};
use serde_json::Value;
use std::path::PathBuf;
use std::sync::Arc;
use tauri::path::BaseDirectory;
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};
use update::Updates;

type Shared<'a> = State<'a, Arc<Host>>;

/// The interface has (re)loaded: nothing from before is still being watched.
#[tauri::command]
async fn ready(host: Shared<'_>, pairing: State<'_, Arc<Pairing>>, receiving: State<'_, Arc<Receiving>>) -> Result<(), ()> {
    proxy::close_all(&host).await;
    pairing.stop();
    receiving.rest();
    Ok(())
}

#[tauri::command]
async fn call(host: Shared<'_>, method: String, params: Value, now: u32) -> Result<Value, String> {
    let host = host.inner().clone();
    let work = move || {
        let before = (method == "source.remove").then(|| lock(&host.core).provider_ids());
        let result = lock(&host.core).call(&method, &params, now);
        host.persist();
        if let Some(before) = before {
            let after = lock(&host.core).provider_ids();
            for id in before.iter().filter(|id| !after.contains(id)) {
                host.vault.remove(&channels_file(id));
                host.vault.remove(&guide_file(id));
            }
        }
        result
    };
    tauri::async_runtime::spawn_blocking(work).await.map_err(|_| "Something went wrong inside Coax.".to_string())?
}

#[tauri::command]
async fn refresh(app: AppHandle, host: Shared<'_>, id: String, playlist: bool, guide: bool) -> Result<(), String> {
    refresh::run(app, host.inner().clone(), id, playlist, guide).await
}

#[tauri::command]
async fn open_stream(host: Shared<'_>, channel: String, request: u64, options: proxy::Options) -> Result<proxy::Opened, Failure> {
    // A cancel can overtake the request it belongs to.
    let cancel = lock(&host.opening).entry(request).or_default().clone();
    let result = tokio::select! {
        () = cancel.cancelled() => Err(Failure { kind: Kind::Server, message: "Cancelled.".into() }),
        result = proxy::open(&host, &channel, options) => result,
    };
    lock(&host.opening).retain(|id, _| *id + 64 > request && *id != request);
    result
}

#[tauri::command]
fn stream_facts(host: Shared<'_>, token: String) -> Option<proxy::Facts> {
    proxy::facts(&host, &token)
}

#[tauri::command]
fn cancel_open(host: Shared<'_>, request: u64) {
    lock(&host.opening).entry(request).or_default().cancel();
}

#[tauri::command]
async fn close_stream(host: Shared<'_>, token: String) -> Result<(), ()> {
    proxy::close(&host, &token).await;
    Ok(())
}

#[tauri::command]
fn pair_search(app: AppHandle, pairing: State<'_, Arc<Pairing>>) {
    pairing.search(app);
}

#[tauri::command]
async fn pair_connect(app: AppHandle, host: Shared<'_>, pairing: State<'_, Arc<Pairing>>, id: String) -> Result<(), String> {
    pairing.connect(app, host.inner().clone(), id).await
}

#[tauri::command]
async fn pair_send(pairing: State<'_, Arc<Pairing>>, code: String, sources: Vec<String>) -> Result<Vec<String>, pair::Problem> {
    pairing.send(code, sources).await
}

#[tauri::command]
fn pair_stop(pairing: State<'_, Arc<Pairing>>) {
    pairing.stop();
}

#[tauri::command]
async fn receive_listen(app: AppHandle, receiving: State<'_, Arc<Receiving>>, ask: bool) -> Result<Waiting, String> {
    receiving.listen(app, ask).await
}

#[tauri::command]
fn receive_rest(receiving: State<'_, Arc<Receiving>>) {
    receiving.rest();
}

#[tauri::command]
fn receive_say(receiving: State<'_, Arc<Receiving>>, id: u32, line: String) {
    receiving.say(id, line);
}

#[tauri::command]
fn receive_hang_up(receiving: State<'_, Arc<Receiving>>, id: u32) {
    receiving.hang_up(id);
}

#[tauri::command]
async fn pip_enter(window: WebviewWindow, pip: State<'_, Pip>) -> Result<(), String> {
    pip.enter(&window).await.map_err(|error| error.to_string())
}

#[tauri::command]
async fn pip_leave(window: WebviewWindow, pip: State<'_, Pip>, away: bool) -> Result<(), String> {
    pip.leave(&window, away).await.map_err(|error| error.to_string())
}

#[tauri::command]
async fn update_check(app: AppHandle, updates: State<'_, Updates>) -> Result<Option<String>, String> {
    updates.check(&app).await
}

#[tauri::command]
async fn update_install(app: AppHandle, host: Shared<'_>, updates: State<'_, Updates>) -> Result<(), String> {
    updates.install(&app, host.inner()).await
}

fn main() {
    // Tests point this at a throwaway folder, beside a running Coax.
    let data = std::env::var_os("COAX_DATA_DIR").map(PathBuf::from);
    let mut builder = tauri::Builder::default();
    #[allow(unused_mut)]
    let mut context = tauri::generate_context!();
    #[cfg(all(feature = "drive", target_os = "macos"))]
    {
        // Leaves nothing of a finished test in the keychain.
        if let (Some(_), Some(dir)) = (std::env::var_os("COAX_DRIVE_FORGET"), &data) {
            return vault::forget(dir);
        }
        builder = drive::prepare(builder, &mut context);
    }
    if data.is_none() {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
                // Whoever opens Coax again wants all of it, not the small window.
                let _ = app.emit("again", ());
            }
        }));
    }
    builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(Updates::default())
        .manage(Pip::default())
        .setup(move |app| {
            let dir = data.map_or_else(|| app.path().app_local_data_dir(), Ok)?;
            let ffmpeg = app.path().resolve(format!("ffmpeg/ffmpeg{}", std::env::consts::EXE_SUFFIX), BaseDirectory::Resource)?;
            let (mut listeners, mut ports) = (Vec::new(), Vec::new());
            for _ in 0..3 {
                let listener = tauri::async_runtime::block_on(tokio::net::TcpListener::bind(("127.0.0.1", 0)))?;
                ports.push(listener.local_addr()?.port());
                listeners.push(listener);
            }
            let host = Arc::new(Host::new(&dir, ffmpeg, ports)?);
            app.manage(host.clone());
            app.manage(Arc::new(Pairing::default()));
            app.manage(Arc::new(Receiving::default()));
            for listener in listeners {
                let router = proxy::router(host.clone());
                tauri::async_runtime::spawn(async move { axum::serve(listener, router).await });
            }
            #[cfg(all(feature = "drive", target_os = "macos"))]
            drive::open(app)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            ready, call, refresh, open_stream, stream_facts, cancel_open, close_stream, pair_search, pair_connect, pair_send, pair_stop,
            receive_listen, receive_rest, receive_say, receive_hang_up, pip_enter, pip_leave, update_check, update_install
        ])
        .run(context)
        .expect("Coax could not start");
}
