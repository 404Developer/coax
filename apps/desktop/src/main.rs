#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod ffmpeg;
mod host;
mod proxy;
mod refresh;
mod vault;

use coax_core::failure::Kind;
use host::{channels_file, guide_file, lock, Failure, Host};
use serde_json::Value;
use std::path::PathBuf;
use std::sync::Arc;
use tauri::path::BaseDirectory;
use tauri::{AppHandle, Manager, State};

type Shared<'a> = State<'a, Arc<Host>>;

/// The interface has (re)loaded: nothing from before is still being watched.
#[tauri::command]
async fn ready(host: Shared<'_>) -> Result<(), ()> {
    proxy::close_all(&host).await;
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
fn cancel_open(host: Shared<'_>, request: u64) {
    lock(&host.opening).entry(request).or_default().cancel();
}

#[tauri::command]
async fn close_stream(host: Shared<'_>, token: String) -> Result<(), ()> {
    proxy::close(&host, &token).await;
    Ok(())
}

fn main() {
    // Tests point this at a throwaway folder, beside a running Coax.
    let data = std::env::var_os("COAX_DATA_DIR").map(PathBuf::from);
    let mut builder = tauri::Builder::default();
    if data.is_none() {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }));
    }
    builder
        .setup(move |app| {
            let dir = data.map_or_else(|| app.path().app_local_data_dir(), Ok)?;
            let ffmpeg = app.path().resolve("ffmpeg/ffmpeg.exe", BaseDirectory::Resource)?;
            let (mut listeners, mut ports) = (Vec::new(), Vec::new());
            for _ in 0..3 {
                let listener = tauri::async_runtime::block_on(tokio::net::TcpListener::bind(("127.0.0.1", 0)))?;
                ports.push(listener.local_addr()?.port());
                listeners.push(listener);
            }
            let host = Arc::new(Host::new(&dir, ffmpeg, ports)?);
            app.manage(host.clone());
            for listener in listeners {
                let router = proxy::router(host.clone());
                tauri::async_runtime::spawn(async move { axum::serve(listener, router).await });
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![ready, call, refresh, open_stream, cancel_open, close_stream])
        .run(tauri::generate_context!())
        .expect("Coax could not start");
}
