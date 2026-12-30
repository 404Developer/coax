//! Converts what the system's web engine can't decode. FFmpeg only ever sees data on stdin or
//! a localhost address, so private links never appear on a command line.

use std::path::PathBuf;
use std::process::Stdio;
use std::time::Duration;
use tokio::process::{Child, Command};
use tokio::sync::OnceCell;

pub struct Ffmpeg {
    exe: PathBuf,
    encoder: OnceCell<&'static str>,
}

/// What has to change on the way through.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Recipe {
    pub video: bool,
    pub audio: bool,
}

impl Recipe {
    pub fn describe(self) -> &'static str {
        match self {
            Recipe { video: true, .. } => if cfg!(target_os = "macos") { "Converted for this Mac" } else { "Converted for this PC" },
            _ => if cfg!(target_os = "macos") { "Sound converted for this Mac" } else { "Sound converted for this PC" },
        }
    }
}

pub enum Input<'a> {
    /// Piped in; a transport stream unless the format is unknown.
    Pipe { transport: bool },
    /// This app's own localhost address for an HLS playlist.
    Local(&'a str),
}

impl Ffmpeg {
    pub fn new(exe: PathBuf) -> Self {
        Self { exe, encoder: OnceCell::new() }
    }

    pub fn available(&self) -> bool {
        self.exe.exists()
    }

    fn command(&self) -> Command {
        let mut command = Command::new(&self.exe);
        command.args(["-hide_banner", "-nostats", "-loglevel", "error"]).kill_on_drop(true);
        #[cfg(windows)]
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        command
    }

    /// The system's own H.264 encoder. Some editions of Windows lack it, so
    /// check once and fall back to OpenH264.
    pub async fn encoder(&self) -> &'static str {
        if cfg!(target_os = "macos") {
            return "h264_videotoolbox";
        }
        self.encoder
            .get_or_init(|| async {
                let mut test = self.command();
                test.args(["-f", "lavfi", "-i", "color=size=640x360:rate=25", "-frames:v", "5", "-pix_fmt", "nv12", "-c:v", "h264_mf", "-f", "null", "-"]);
                test.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
                let works = tokio::time::timeout(Duration::from_secs(8), test.status()).await;
                if works.is_ok_and(|s| s.is_ok_and(|s| s.success())) { "h264_mf" } else { "libopenh264" }
            })
            .await
    }

    pub async fn spawn(&self, input: Input<'_>, recipe: Recipe) -> std::io::Result<Child> {
        let mut command = self.command();
        // No `discardcorrupt`: one lost packet would cost the whole picture, and
        // the large ones that the rest build on nearly always lose one.
        command.args(["-fflags", "+genpts", "-analyzeduration", "1500000", "-probesize", "3000000"]);
        if recipe.video {
            // The graphics card decodes, as it does for the player. FFmpeg's own decoder
            // paints damaged parts magenta. `auto` falls back to it without a card.
            command.args(["-hwaccel", "auto"]);
        }
        match input {
            Input::Pipe { transport } => {
                if transport {
                    command.args(["-f", "mpegts"]);
                }
                command.args(["-i", "pipe:0"]).stdin(Stdio::piped());
            }
            Input::Local(url) => {
                command.args(["-allowed_extensions", "ALL", "-extension_picky", "0", "-i", url]).stdin(Stdio::null());
            }
        }
        command.args(["-map", "0:v:0?", "-map", "0:a:0?"]);
        if recipe.video {
            let encoder = self.encoder().await;
            command.args(["-vf", "bwdif=mode=send_frame:deint=interlaced,scale=w='min(1920,iw)':h=-2,format=nv12", "-c:v", encoder]);
            if cfg!(target_os = "macos") {
                command.args(["-realtime", "1", "-allow_sw", "1"]);
            }
            // Joined between two whole pictures, FFmpeg takes a stream for one with
            // 90,000 pictures a second, and Windows' encoder refuses to start.
            command.args(["-fpsmax", "60", "-b:v", "6M", "-maxrate", "8M", "-bufsize", "8M", "-g", "50"]);
        } else {
            command.args(["-c:v", "copy"]);
        }
        if recipe.audio {
            // Stereo: the browser engine's surround output is unreliable.
            command.args(["-c:a", "aac", "-ac", "2", "-b:a", "192k", "-af", "aresample=async=1000"]);
        } else {
            command.args(["-c:a", "copy"]);
        }
        command.args(["-max_muxing_queue_size", "1024", "-f", "mpegts", "-flush_packets", "1", "pipe:1"]);
        command.stdout(Stdio::piped()).stderr(Stdio::piped()).spawn()
    }
}
