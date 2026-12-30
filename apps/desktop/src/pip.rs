//! Picture in picture: Coax's own window made small and kept above the others.
//! The web engine has a small window too, but it closes at every change of
//! channel or lost connection, shows one channel, and can't be muted.

use crate::host::lock;
use std::sync::Mutex;
use tauri::{LogicalSize, Manager, PhysicalPosition, PhysicalSize, WebviewWindow};
use tokio::sync::oneshot;

/// All of these are 16:9, as is the window while it's small.
const SIZE: LogicalSize<f64> = LogicalSize::new(480.0, 270.0);
const LEAST: LogicalSize<f64> = LogicalSize::new(240.0, 135.0);
const MARGIN: f64 = 20.0;

#[derive(Default)]
pub struct Pip(Mutex<Kept>);

#[derive(Default)]
struct Kept {
    /// How the window was; set while it's small.
    before: Option<Before>,
    /// Where the viewer last had the small one.
    last: Option<(PhysicalPosition<i32>, PhysicalSize<u32>)>,
}

#[derive(Clone, Copy)]
struct Before {
    full: bool,
    place: system::Place,
}

/// Runs in one go on the window's own thread, so nobody sees the steps.
async fn at_once<T: Send + 'static>(window: &WebviewWindow, act: impl FnOnce(&WebviewWindow) -> tauri::Result<T> + Send + 'static) -> tauri::Result<T> {
    let (tell, told) = oneshot::channel();
    let own = window.clone();
    window.run_on_main_thread(move || {
        let _ = tell.send(act(&own));
    })?;
    told.await.map_err(|_| tauri::Error::FailedToReceiveMessage)?
}

impl Pip {
    pub async fn enter(&self, window: &WebviewWindow) -> tauri::Result<()> {
        if lock(&self.0).before.is_some() {
            return Ok(());
        }
        let full = window.is_fullscreen()?;
        if full {
            window.set_fullscreen(false)?;
            // A Mac slides out of it, and takes no other size meanwhile.
            #[cfg(target_os = "macos")]
            tokio::time::sleep(std::time::Duration::from_millis(1200)).await;
        }
        let last = lock(&self.0).last;
        let place = at_once(window, move |window| shrink(window, last)).await?;
        lock(&self.0).before = Some(Before { full, place });
        Ok(())
    }

    /// `away` puts the full window out of sight, for when there is nothing left to watch.
    pub async fn leave(&self, window: &WebviewWindow, away: bool) -> tauri::Result<()> {
        let Some(before) = lock(&self.0).before.take() else { return Ok(()) };
        let last = at_once(window, move |window| {
            let last = (window.outer_position()?, window.inner_size()?);
            system::hold_shape(window, false)?;
            system::stay_on_top(window, false)?;
            window.set_visible_on_all_workspaces(false)?;
            window.set_maximizable(true)?;
            window.set_min_size(least(window))?;
            system::put_back(window, before.place, away)?;
            if before.full && !away && cfg!(windows) {
                window.set_fullscreen(true)?;
            }
            Ok(last)
        })
        .await?;
        lock(&self.0).last = Some(last);
        Ok(())
    }
}

fn shrink(window: &WebviewWindow, last: Option<(PhysicalPosition<i32>, PhysicalSize<u32>)>) -> tauri::Result<system::Place> {
    let place = system::place(window)?;
    // The screen Coax is on, before the window gets smaller and may count for another.
    let screen = window.current_monitor()?;
    window.set_min_size(Some(LEAST))?;
    window.set_maximizable(false)?;
    window.set_visible_on_all_workspaces(true)?;
    if let Some((at, size)) = last.filter(|(at, size)| on_a_screen(window, *at, *size)) {
        window.set_size(size)?;
        window.set_position(at)?;
    } else {
        window.set_size(SIZE)?;
        if let Some(screen) = screen {
            let (area, outer) = (screen.work_area(), window.outer_size()?);
            let margin = (MARGIN * screen.scale_factor()) as i32;
            window.set_position(PhysicalPosition::new(
                area.position.x + area.size.width as i32 - outer.width as i32 - margin,
                area.position.y + area.size.height as i32 - outer.height as i32 - margin,
            ))?;
        }
    }
    system::hold_shape(window, true)?;
    system::stay_on_top(window, true)?;
    Ok(place)
}

/// Screens can be unplugged.
fn on_a_screen(window: &WebviewWindow, at: PhysicalPosition<i32>, size: PhysicalSize<u32>) -> bool {
    let middle = (at.x + size.width as i32 / 2, at.y + size.height as i32 / 2);
    window.available_monitors().unwrap_or_default().iter().any(|screen| {
        let area = screen.work_area();
        (area.position.x..area.position.x + area.size.width as i32).contains(&middle.0) && (area.position.y..area.position.y + area.size.height as i32).contains(&middle.1)
    })
}

/// The full window's own smallest size.
fn least(window: &WebviewWindow) -> Option<LogicalSize<f64>> {
    let config = window.app_handle().config().app.windows.first()?;
    Some(LogicalSize::new(config.min_width?, config.min_height?))
}

#[cfg(windows)]
mod system {
    use tauri::WebviewWindow;
    use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM};
    use windows_sys::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetClientRect, GetWindowLongW, GetWindowPlacement, GetWindowRect, SetWindowPlacement, SetWindowPos, GWL_EXSTYLE, HWND_NOTOPMOST, HWND_TOPMOST, SWP_NOACTIVATE,
        SWP_NOMOVE, SWP_NOOWNERZORDER, SWP_NOSIZE, SW_MINIMIZE, SW_SHOWMAXIMIZED, WINDOWPLACEMENT, WMSZ_BOTTOM, WMSZ_TOP, WMSZ_TOPLEFT, WMSZ_TOPRIGHT, WM_SIZING,
        WPF_RESTORETOMAXIMIZED, WS_EX_TOPMOST,
    };

    /// Position, size and whether it was maximised, in one.
    pub type Place = WINDOWPLACEMENT;

    fn handle(window: &WebviewWindow) -> tauri::Result<HWND> {
        Ok(window.hwnd()?.0.cast())
    }

    fn read(window: HWND) -> Place {
        let mut place = Place { length: size_of::<Place>() as u32, ..Default::default() };
        // SAFETY: a live window and a struct of the length it states.
        unsafe { GetWindowPlacement(window, &mut place) };
        place
    }

    pub fn place(window: &WebviewWindow) -> tauri::Result<Place> {
        let place = read(handle(window)?);
        if place.showCmd == SW_SHOWMAXIMIZED as u32 {
            window.unmaximize()?;
        }
        Ok(place)
    }

    pub fn put_back(window: &WebviewWindow, mut place: Place, away: bool) -> tauri::Result<()> {
        if away {
            place.flags = if place.showCmd == SW_SHOWMAXIMIZED as u32 { WPF_RESTORETOMAXIMIZED } else { 0 };
            place.showCmd = SW_MINIMIZE as u32;
        }
        let window = handle(window)?;
        let wanted = place.rcNormalPosition;
        for _ in 0..2 {
            // SAFETY: as above.
            unsafe { SetWindowPlacement(window, &place) };
            // Coming from a screen with another scale changes the size once more.
            let now = read(window).rcNormalPosition;
            if (now.left, now.top, now.right, now.bottom) == (wanted.left, wanted.top, wanted.right, wanted.bottom) {
                break;
            }
        }
        Ok(())
    }

    /// Windows sometimes reports success and leaves the window where it was, so this looks.
    pub fn stay_on_top(window: &WebviewWindow, on: bool) -> tauri::Result<()> {
        window.set_always_on_top(on)?;
        let window = handle(window)?;
        // SAFETY: a live window; none of these calls keeps anything.
        unsafe {
            for _ in 0..10 {
                if (GetWindowLongW(window, GWL_EXSTYLE) as u32 & WS_EX_TOPMOST != 0) == on {
                    break;
                }
                let place = if on { HWND_TOPMOST } else { HWND_NOTOPMOST };
                SetWindowPos(window, place, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER);
            }
        }
        Ok(())
    }

    const ID: usize = 1;

    pub fn hold_shape(window: &WebviewWindow, on: bool) -> tauri::Result<()> {
        let window = handle(window)?;
        // SAFETY: on the window's own thread, with a procedure that lives as long as the program.
        unsafe {
            if on {
                SetWindowSubclass(window, Some(sizing), ID, 0);
            } else {
                RemoveWindowSubclass(window, Some(sizing), ID);
            }
        }
        Ok(())
    }

    /// Dragging one edge moves another along.
    unsafe extern "system" fn sizing(window: HWND, message: u32, edge: WPARAM, at: LPARAM, _: usize, _: usize) -> LRESULT {
        // SAFETY: Windows calls this with a live window, and with a rectangle for this message.
        unsafe {
            let done = DefSubclassProc(window, message, edge, at);
            if message != WM_SIZING {
                return done;
            }
            let (mut outer, mut inner) = (RECT::default(), RECT::default());
            GetWindowRect(window, &mut outer);
            GetClientRect(window, &mut inner);
            let frame = (outer.right - outer.left - inner.right, outer.bottom - outer.top - inner.bottom);
            let rect = &mut *(at as *mut RECT);
            match edge as u32 {
                WMSZ_TOP | WMSZ_BOTTOM => rect.right = rect.left + (rect.bottom - rect.top - frame.1) * 16 / 9 + frame.0,
                side => {
                    let height = (rect.right - rect.left - frame.0) * 9 / 16 + frame.1;
                    if matches!(side, WMSZ_TOPLEFT | WMSZ_TOPRIGHT) {
                        rect.top = rect.bottom - height;
                    } else {
                        rect.bottom = rect.top + height;
                    }
                }
            }
            1
        }
    }
}

#[cfg(target_os = "macos")]
mod system {
    use objc2::msg_send;
    use objc2::runtime::AnyObject;
    use objc2_foundation::NSSize;
    use tauri::{Manager, PhysicalPosition, PhysicalSize, WebviewWindow};

    pub type Place = (PhysicalPosition<i32>, PhysicalSize<u32>);

    pub fn place(window: &WebviewWindow) -> tauri::Result<Place> {
        Ok((window.outer_position()?, window.inner_size()?))
    }

    pub fn put_back(window: &WebviewWindow, (at, size): Place, away: bool) -> tauri::Result<()> {
        // Its icon in the Dock brings it back.
        if away {
            window.app_handle().hide()?;
        }
        window.set_size(size)?;
        window.set_position(at)
    }

    pub fn stay_on_top(window: &WebviewWindow, on: bool) -> tauri::Result<()> {
        window.set_always_on_top(on)
    }

    /// The system's three buttons would lie over the picture.
    pub fn hold_shape(window: &WebviewWindow, on: bool) -> tauri::Result<()> {
        let window = window.ns_window()?.cast::<AnyObject>();
        // SAFETY: a live NSWindow, on the main thread. One of the two settings cancels the other.
        unsafe {
            if on {
                let _: () = msg_send![window, setContentAspectRatio: NSSize::new(16.0, 9.0)];
            } else {
                let _: () = msg_send![window, setContentResizeIncrements: NSSize::new(1.0, 1.0)];
            }
            for kind in 0..3_usize {
                let button: *mut AnyObject = msg_send![window, standardWindowButton: kind];
                if !button.is_null() {
                    let _: () = msg_send![button, setHidden: on];
                }
            }
        }
        Ok(())
    }
}
