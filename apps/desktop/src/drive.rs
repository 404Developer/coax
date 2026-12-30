//! A door for the end-to-end tests. The Mac's web engine has no debugging port,
//! so this takes its place: it runs script, presses keys and takes pictures.
//! Only in builds made with `--features drive`, which are never released;
//! `tools/build-mac.mjs` refuses to finish one that has it.

use crate::host::lock;
use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::Router;
use block2::RcBlock;
use objc2::encode::{Encode, Encoding};
use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject, Bool, Imp, Sel};
use objc2::{ffi, msg_send, sel, AnyThread};
use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSEvent, NSEventModifierFlags, NSEventType, NSImage, NSWindow};
use objc2_foundation::{NSDictionary, NSError, NSPoint, NSProcessInfo, NSRect, NSString};
use objc2_web_kit::WKWebView;
use serde_json::Value;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{App, Builder, Context, Manager, WebviewWindow, Wry};
use tokio::sync::oneshot;

struct Door {
    window: WebviewWindow,
    port: u16,
    next: AtomicU64,
    waiting: Mutex<HashMap<u64, oneshot::Sender<String>>>,
}
type Shared = State<Arc<Door>>;

/// Keeps the window out of sight and the app from taking the screen over.
pub fn prepare(builder: Builder<Wry>, context: &mut Context<Wry>) -> Builder<Wry> {
    for window in &mut context.config_mut().app.windows {
        window.visible = false;
        window.focus = false;
        (window.width, window.height) = (1920.0, 1080.0);
    }
    builder.activate_ignoring_other_apps(false)
}

pub fn open(app: &mut App) -> Result<(), Box<dyn std::error::Error>> {
    app.set_activation_policy(tauri::ActivationPolicy::Accessory);
    let port = std::env::var("COAX_DRIVE_PORT")?.parse()?;
    let window = app.get_webview_window("main").ok_or("no window")?;
    window.with_webview(|view| {
        // SAFETY: Tauri runs this on the main thread with live objects.
        unsafe { settle(&*view.ns_window().cast::<NSWindow>(), &*view.inner().cast::<WKWebView>()) }
    })?;
    let door = Arc::new(Door { window, port, next: AtomicU64::new(1), waiting: Mutex::default() });
    let router = Router::new()
        .route("/pid", get(|| async { std::process::id().to_string() }))
        .route("/eval", post(eval))
        .route("/answer/{id}", post(answer))
        .route("/key", post(key))
        .route("/mouse", post(mouse))
        .route("/shot", get(shot))
        .route("/buttons", get(buttons))
        .route("/window", get(place))
        .with_state(door);
    tauri::async_runtime::spawn(async move {
        // After an update the old app still holds the port for a moment.
        for _ in 0..50 {
            if let Ok(listener) = tokio::net::TcpListener::bind(("127.0.0.1", port)).await {
                return axum::serve(listener, router).await;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        Ok(())
    });
    Ok(())
}

extern "C-unwind" fn yes(_: &AnyObject, _: Sel) -> Bool {
    Bool::YES
}

extern "C-unwind" fn anywhere(_: &AnyObject, _: Sel, frame: NSRect, _: *mut AnyObject) -> NSRect {
    frame
}

/// Shows the window without anyone seeing it: fully transparent, behind the
/// rest and deaf to the real mouse. WebKit's own tests answer "is this the
/// active window" the same way.
unsafe fn settle(window: &NSWindow, web: &WKWebView) {
    unsafe {
        let class = (window.class() as *const AnyClass).cast_mut();
        let id = Encoding::Object;
        let rect = NSRect::ENCODING;
        let types = std::ffi::CString::new(format!("{}@:", Bool::ENCODING)).unwrap();
        ffi::class_addMethod(class, sel!(isKeyWindow), std::mem::transmute::<extern "C-unwind" fn(&AnyObject, Sel) -> Bool, Imp>(yes), types.as_ptr());
        let types = std::ffi::CString::new(format!("{rect}@:{rect}{id}")).unwrap();
        // The tests' page is larger than many screens.
        ffi::class_addMethod(class, sel!(constrainFrameRect:toScreen:), std::mem::transmute::<extern "C-unwind" fn(&AnyObject, Sel, NSRect, *mut AnyObject) -> NSRect, Imp>(anywhere), types.as_ptr());
        let _: () = msg_send![window, setAlphaValue: 0.0_f64];
        let _: () = msg_send![window, setIgnoresMouseEvents: true];
        // A covered window counts as hidden, and a hidden app shows no previews.
        let _: () = msg_send![web, _setWindowOcclusionDetectionEnabled: false];
        let _: () = msg_send![web, _setPageMuted: 1_usize];
        let _: () = msg_send![window, setContentSize: objc2_foundation::NSSize::new(1920.0, 1080.0)];
        let _: () = msg_send![window, orderBack: std::ptr::null::<AnyObject>()];
        let _: bool = msg_send![window, makeFirstResponder: web];
        let center: Retained<AnyObject> = msg_send![objc2::class!(NSNotificationCenter), defaultCenter];
        let name = NSString::from_str("NSWindowDidBecomeKeyNotification");
        let _: () = msg_send![&center, postNotificationName: &*name, object: window];
    }
}

/// The body is an expression. Its value comes back over the local network, as
/// the page has no other way out that a release has too.
async fn eval(State(door): Shared, body: String) -> (StatusCode, String) {
    let id = door.next.fetch_add(1, Ordering::Relaxed);
    let (tell, told) = oneshot::channel();
    lock(&door.waiting).insert(id, tell);
    let script = format!(
        "(async () => {{
            if (!window.__heard) {{
                window.__heard = []
                addEventListener('error', (e) => __heard.push('exception: ' + (e.error && e.error.stack || e.message)))
                addEventListener('unhandledrejection', (e) => __heard.push('exception: ' + (e.reason && e.reason.stack || e.reason)))
            }}
            const out = {{}}
            try {{ out.value = await (\n{body}\n) }} catch (e) {{ out.error = e + '\\n' + (e && e.stack || '') }}
            out.logs = window.__heard.splice(0)
            await fetch('http://127.0.0.1:{}/answer/{id}', {{ method: 'POST', mode: 'no-cors', body: JSON.stringify(out) }})
        }})()",
        door.port
    );
    if let Err(error) = door.window.eval(script) {
        return (StatusCode::INTERNAL_SERVER_ERROR, error.to_string());
    }
    let heard = tokio::time::timeout(Duration::from_secs(20), told).await;
    lock(&door.waiting).remove(&id);
    match heard {
        Ok(Ok(answer)) => (StatusCode::OK, answer),
        _ => (StatusCode::GATEWAY_TIMEOUT, "the page didn't answer".into()),
    }
}

async fn answer(State(door): Shared, Path(id): Path<u64>, body: String) {
    if let Some(tell) = lock(&door.waiting).remove(&id) {
        let _ = tell.send(body);
    }
}

/// `{ down, text, code, repeat }`: what the key types and its number on a Mac.
async fn key(State(door): Shared, body: String) -> StatusCode {
    let Ok(ask) = serde_json::from_str::<Value>(&body) else { return StatusCode::BAD_REQUEST };
    let (down, repeat) = (ask["down"] == true, ask["repeat"] == true);
    let text = ask["text"].as_str().unwrap_or_default().to_string();
    let code = ask["code"].as_u64().unwrap_or(0) as u16;
    on_screen(&door, move |window, web| {
        let text = NSString::from_str(&text);
        let kind = if down { NSEventType::KeyDown } else { NSEventType::KeyUp };
        let event = NSEvent::keyEventWithType_location_modifierFlags_timestamp_windowNumber_context_characters_charactersIgnoringModifiers_isARepeat_keyCode(
            kind, NSPoint::ZERO, NSEventModifierFlags::empty(), NSProcessInfo::processInfo().systemUptime(), window.windowNumber(), None, &text, &text, repeat, code,
        );
        if let Some(event) = event {
            if down { web.keyDown(&event) } else { web.keyUp(&event) }
        }
    })
    .await
}

/// `{ type, x, y }`, in the page's own coordinates.
async fn mouse(State(door): Shared, body: String) -> StatusCode {
    let Ok(ask) = serde_json::from_str::<Value>(&body) else { return StatusCode::BAD_REQUEST };
    let (x, y) = (ask["x"].as_f64().unwrap_or(0.0), ask["y"].as_f64().unwrap_or(0.0));
    let kind = match ask["type"].as_str() {
        Some("mousePressed") => NSEventType::LeftMouseDown,
        Some("mouseReleased") => NSEventType::LeftMouseUp,
        _ => NSEventType::MouseMoved,
    };
    on_screen(&door, move |window, web| {
        let at = NSPoint::new(x, web.frame().size.height - y);
        let event = NSEvent::mouseEventWithType_location_modifierFlags_timestamp_windowNumber_context_eventNumber_clickCount_pressure(
            kind, at, NSEventModifierFlags::empty(), NSProcessInfo::processInfo().systemUptime(), window.windowNumber(), None, 0, 1, 1.0,
        );
        if let Some(event) = event {
            match kind {
                NSEventType::LeftMouseDown => web.mouseDown(&event),
                NSEventType::LeftMouseUp => web.mouseUp(&event),
                // WebKit follows the real mouse, not this window's events; its own tests call this.
                _ => unsafe { msg_send![web, _simulateMouseMove: &*event] },
            }
        }
    })
    .await
}

async fn on_screen(door: &Door, act: impl FnOnce(&NSWindow, &WKWebView) + Send + 'static) -> StatusCode {
    let (tell, told) = oneshot::channel();
    let asked = door.window.with_webview(move |view| {
        // SAFETY: as above.
        unsafe { act(&*view.ns_window().cast::<NSWindow>(), &*view.inner().cast::<WKWebView>()) };
        let _ = tell.send(());
    });
    if asked.is_ok() && told.await.is_ok() { StatusCode::NO_CONTENT } else { StatusCode::INTERNAL_SERVER_ERROR }
}

/// Where the system put the window's own buttons, which pictures don't show:
/// `[left, right, middle]` of each, measured from the window's top left.
async fn buttons(State(door): Shared) -> String {
    let (tell, told) = oneshot::channel();
    let _ = door.window.with_webview(move |view| {
        // SAFETY: as above; the three kinds are close, minimise and zoom.
        let found: Vec<[f64; 3]> = unsafe {
            let window = &*view.ns_window().cast::<NSWindow>();
            (0..3_usize)
                .filter_map(|kind| {
                    let button: Option<Retained<objc2_app_kit::NSButton>> = msg_send![window, standardWindowButton: kind];
                    let button = button?;
                    let at = button.convertRect_toView(button.bounds(), None);
                    Some([at.origin.x, at.origin.x + at.size.width, window.frame().size.height - at.origin.y - at.size.height / 2.0])
                })
                .collect()
        };
        let _ = tell.send(serde_json::json!(found).to_string());
    });
    told.await.unwrap_or_default()
}

/// What the system says about the window, measured in points.
async fn place(State(door): Shared) -> String {
    let (tell, told) = oneshot::channel();
    let own = door.window.clone();
    let _ = door.window.with_webview(move |view| {
        // SAFETY: as above; the three kinds are close, minimise and zoom.
        let (level, away, bare): (isize, bool, bool) = unsafe {
            let window = &*view.ns_window().cast::<NSWindow>();
            let app: Retained<AnyObject> = msg_send![objc2::class!(NSApplication), sharedApplication];
            let hidden = (0..3_usize).all(|kind| {
                let button: Option<Retained<objc2_app_kit::NSButton>> = msg_send![window, standardWindowButton: kind];
                button.is_none_or(|button| button.isHidden())
            });
            (msg_send![window, level], msg_send![&app, isHidden], hidden)
        };
        let scale = own.scale_factor().unwrap_or(1.0);
        let (at, size) = (own.outer_position().unwrap_or_default().to_logical::<f64>(scale), own.outer_size().unwrap_or_default().to_logical::<f64>(scale));
        let _ = tell.send(serde_json::json!({ "onTop": level > 0, "away": away, "bare": bare, "left": at.x, "top": at.y, "width": size.width, "height": size.height }).to_string());
    });
    told.await.unwrap_or_default()
}

async fn shot(State(door): Shared) -> (StatusCode, Bytes) {
    let (tell, told) = oneshot::channel::<Vec<u8>>();
    let tell = Mutex::new(Some(tell));
    let _ = door.window.with_webview(move |view| {
        let done = RcBlock::new(move |image: *mut NSImage, _: *mut NSError| {
            // SAFETY: WebKit passes an image or null.
            let png = unsafe { image.as_ref() }.and_then(|image| {
                let bitmap = NSBitmapImageRep::initWithData(NSBitmapImageRep::alloc(), &*image.TIFFRepresentation()?)?;
                unsafe { bitmap.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new()) }
            });
            if let (Some(png), Some(tell)) = (png, lock(&tell).take()) {
                let _ = tell.send(png.to_vec());
            }
        });
        // SAFETY: as above.
        unsafe { (*view.inner().cast::<WKWebView>()).takeSnapshotWithConfiguration_completionHandler(None, &done) };
    });
    match tokio::time::timeout(Duration::from_secs(10), told).await {
        Ok(Ok(png)) => (StatusCode::OK, png.into()),
        _ => (StatusCode::INTERNAL_SERVER_ERROR, Bytes::new()),
    }
}
