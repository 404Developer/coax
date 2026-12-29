//! Updates from the project's releases on GitHub. Nothing is installed unless
//! the viewer asks, and only what was signed with the project's own key.

use crate::host::{lock, Host};
use crate::proxy;
use serde::Serialize;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter};
use tauri_plugin_updater::{Update, UpdaterExt};

/// The newer version that the last check found.
#[derive(Default)]
pub struct Updates(Mutex<Option<Update>>);

#[derive(Clone, Serialize)]
struct Part {
    done: u64,
    size: Option<u64>,
}

impl Updates {
    pub async fn check(&self, app: &AppHandle) -> Result<Option<String>, String> {
        let unreachable = |_| "Coax couldn't look for updates. Check the internet connection.".to_string();
        let found = app.updater().map_err(unreachable)?.check().await.map_err(unreachable)?;
        let version = found.as_ref().map(|update| update.version.clone());
        *lock(&self.0) = found;
        Ok(version)
    }

    /// Windows' installer closes this program and opens the new one; a Mac's
    /// app is swapped in place and started again here.
    pub async fn install(&self, app: &AppHandle, host: &Arc<Host>) -> Result<(), String> {
        let update = lock(&self.0).clone().ok_or("There is no update to install.")?;
        let mut done = 0;
        let data = update
            .download(
                |piece, size| {
                    done += piece as u64;
                    let _ = app.emit("update", Part { done, size });
                },
                || {},
            )
            .await
            .map_err(|error| {
                host.log(&format!("update not downloaded: {error}"));
                "The update didn't download. Try again later.".to_string()
            })?;
        proxy::close_all(host).await;
        update.install(data).map_err(|error| {
            host.log(&format!("update not installed: {error}"));
            "The update couldn't be installed. Coax is unchanged.".to_string()
        })?;
        app.restart();
    }
}
