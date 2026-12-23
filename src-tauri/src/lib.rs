use std::borrow::Cow;
use std::io::Cursor;
use std::sync::{Mutex, OnceLock};

use tauri::ipc::{InvokeBody, Request, Response};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Manager, PhysicalPosition, PhysicalSize, RunEvent, State, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};
use windows::Win32::Foundation::{LPARAM, LRESULT, WPARAM};
use windows::Win32::UI::Input::KeyboardAndMouse::VK_SNAPSHOT;
use windows::Win32::UI::WindowsAndMessaging::{
    CallNextHookEx, SetWindowsHookExW, KBDLLHOOKSTRUCT, WH_KEYBOARD_LL, WM_KEYDOWN, WM_SYSKEYDOWN,
};

static APP: OnceLock<tauri::AppHandle> = OnceLock::new();

// Low-level hook instead of RegisterHotKey: it sees PrtSc before any hotkey
// owner (Snipping Tool, OneDrive, other screenshoters) and swallows the key,
// so the capture trigger cannot be stolen by another app.
unsafe extern "system" fn keyboard_hook(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code >= 0 {
        let kb = &*(lparam.0 as *const KBDLLHOOKSTRUCT);
        if kb.vkCode == VK_SNAPSHOT.0 as u32 {
            let msg = wparam.0 as u32;
            if msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN {
                if let Some(app) = APP.get() {
                    let handle = app.clone();
                    let _ = app.run_on_main_thread(move || {
                        if let Err(e) = take_screenshot(&handle) {
                            eprintln!("capture failed: {e}");
                        }
                    });
                }
            }
            return LRESULT(1);
        }
    }
    CallNextHookEx(None, code, wparam, lparam)
}

#[derive(Default)]
struct CaptureState(Mutex<Option<Vec<u8>>>);

fn take_screenshot(app: &tauri::AppHandle) -> Result<(), String> {
    let (cx, cy) = app
        .cursor_position()
        .map(|p| (p.x as i32, p.y as i32))
        .unwrap_or((0, 0));

    let monitor = xcap::Monitor::from_point(cx, cy)
        .or_else(|_| {
            for m in xcap::Monitor::all()? {
                if m.is_primary().unwrap_or(false) {
                    return Ok(m);
                }
            }
            Err(xcap::XCapError::new("Монитор не найден"))
        })
        .map_err(|e| e.to_string())?;

    let img = monitor.capture_image().map_err(|e| e.to_string())?;
    let mut png = Vec::new();
    img.write_to(&mut Cursor::new(&mut png), image::ImageFormat::Png)
        .map_err(|e| e.to_string())?;

    *app.state::<CaptureState>().0.lock().unwrap() = Some(png);

    if let Some(w) = app.get_webview_window("overlay") {
        let _ = w.destroy();
    }

    let mut builder = WebviewWindowBuilder::new(app, "overlay", WebviewUrl::App("index.html".into()))
        .title("PrtSc+")
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .shadow(false)
        .visible(false);
    if let Ok(args) = std::env::var("PRTSCPL_BROWSER_ARGS") {
        builder = builder.additional_browser_args(&args);
    }
    let win = builder.build().map_err(|e| e.to_string())?;

    let mx = monitor.x().map_err(|e| e.to_string())?;
    let my = monitor.y().map_err(|e| e.to_string())?;
    let mw = monitor.width().map_err(|e| e.to_string())?;
    let mh = monitor.height().map_err(|e| e.to_string())?;
    win.set_position(PhysicalPosition::new(mx, my))
        .map_err(|e| e.to_string())?;
    win.set_size(PhysicalSize::new(mw, mh))
        .map_err(|e| e.to_string())?;
    win.show().map_err(|e| e.to_string())?;
    win.set_focus().map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn get_capture(state: State<'_, CaptureState>) -> Result<Response, String> {
    let guard = state.0.lock().unwrap();
    match guard.as_ref() {
        Some(png) => Ok(Response::new(png.clone())),
        None => Err("Скриншот ещё не сделан".into()),
    }
}

fn raw_bytes(request: &Request) -> Result<Vec<u8>, String> {
    match request.body() {
        InvokeBody::Raw(bytes) => Ok(bytes.clone()),
        InvokeBody::Json(value) => {
            serde_json::from_value(value.clone()).map_err(|e| e.to_string())
        }
    }
}

#[tauri::command]
fn save_png(request: Request) -> Result<String, String> {
    let bytes = raw_bytes(&request)?;
    let dir = dirs::picture_dir()
        .ok_or("Не найдена папка «Изображения»")?
        .join("PrtScPl");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;

    let stamp = chrono::Local::now().format("%Y-%m-%d_%H-%M-%S");
    let mut path = dir.join(format!("Screenshot_{stamp}.png"));
    let mut n = 1;
    while path.exists() {
        path = dir.join(format!("Screenshot_{stamp}_{n}.png"));
        n += 1;
    }

    std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
    Ok(path.display().to_string())
}

#[tauri::command]
fn copy_png(request: Request) -> Result<(), String> {
    let bytes = raw_bytes(&request)?;
    let img = image::load_from_memory(&bytes)
        .map_err(|e| e.to_string())?
        .to_rgba8();
    let (width, height) = img.dimensions();
    arboard::Clipboard::new()
        .map_err(|e| e.to_string())?
        .set_image(arboard::ImageData {
            width: width as usize,
            height: height as usize,
            bytes: Cow::Owned(img.into_raw()),
        })
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn close_overlay(app: tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("overlay") {
        let _ = w.destroy();
    }
    *app.state::<CaptureState>().0.lock().unwrap() = None;
}

fn build_tray_menu(app: &tauri::AppHandle) -> tauri::Result<tauri::WebviewWindow> {
    let mut builder = WebviewWindowBuilder::new(app, "traymenu", WebviewUrl::App("tray.html".into()))
        .title("PrtSc+")
        .decorations(false)
        .transparent(true)
        // tao's DwmEnableBlurBehindWindow transparency is broken on Win10/11;
        // WS_EX_NOREDIRECTIONBITMAP composites only the WebView2 alpha content.
        .no_redirection_bitmap(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .shadow(false)
        .visible(false)
        .inner_size(200.0, 110.0);
    if let Ok(args) = std::env::var("PRTSCPL_BROWSER_ARGS") {
        builder = builder.additional_browser_args(&args);
    }
    builder.build()
}

fn open_tray_menu(app: &tauri::AppHandle) {
    let win = match app.get_webview_window("traymenu") {
        Some(w) => w,
        None => match build_tray_menu(app) {
            Ok(w) => w,
            Err(e) => {
                eprintln!("tray menu failed: {e}");
                return;
            }
        },
    };
    if let Ok(cur) = app.cursor_position() {
        if let Ok(size) = win.outer_size() {
            let x = (cur.x as i32 - size.width as i32).max(0);
            let y = (cur.y as i32 - size.height as i32).max(0);
            let _ = win.set_position(PhysicalPosition::new(x, y));
        }
    }
    let _ = win.show();
    let _ = win.set_focus();
}

#[tauri::command]
fn close_tray_menu(app: tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("traymenu") {
        let _ = w.hide();
    }
}

#[tauri::command]
async fn tray_menu_open(app: tauri::AppHandle) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || open_tray_menu(&handle));
}

#[tauri::command]
async fn tray_capture(app: tauri::AppHandle) {
    close_tray_menu(app.clone());
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Err(e) = take_screenshot(&handle) {
            eprintln!("capture failed: {e}");
        }
    });
}

#[tauri::command]
fn autostart_enabled(app: tauri::AppHandle) -> bool {
    app.autolaunch().is_enabled().unwrap_or(false)
}

#[tauri::command]
fn autostart_toggle(app: tauri::AppHandle) -> Result<bool, String> {
    let autolaunch = app.autolaunch();
    let enabled = autolaunch.is_enabled().unwrap_or(false);
    if enabled {
        autolaunch.disable().map_err(|e| e.to_string())?;
    } else {
        autolaunch.enable().map_err(|e| e.to_string())?;
    }
    Ok(!enabled)
}

#[tauri::command]
fn quit_app(app: tauri::AppHandle) {
    app.exit(0);
}

pub fn run() {
    tauri::Builder::default()
        .manage(CaptureState::default())
        .setup(|app| {
            app.handle()
                .plugin(tauri_plugin_autostart::init(MacosLauncher::AppleScript, None))?;

            TrayIconBuilder::new()
                .icon(app.default_window_icon().unwrap().clone())
                .tooltip("PrtSc+")
                .show_menu_on_left_click(false)
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        match button {
                            MouseButton::Left => {
                                if let Err(e) = take_screenshot(tray.app_handle()) {
                                    eprintln!("capture failed: {e}");
                                }
                            }
                            MouseButton::Right => open_tray_menu(tray.app_handle()),
                            _ => {}
                        }
                    }
                })
                .build(app)?;

            let _ = APP.set(app.handle().clone());
            // The hook lives until process exit; Windows unhooks it automatically.
            unsafe { SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard_hook), None, 0) }
                .map_err(|e| format!("keyboard hook failed: {e}"))?;

            if std::env::var("PRTSCPL_TEST_CAPTURE").is_ok() {
                if let Err(e) = take_screenshot(app.handle()) {
                    eprintln!("test capture failed: {e}");
                }
            }
            if std::env::var("PRTSCPL_TEST_TRAY").is_ok() {
                let handle = app.handle().clone();
                let _ = app.run_on_main_thread(move || open_tray_menu(&handle));
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_capture,
            save_png,
            copy_png,
            close_overlay,
            close_tray_menu,
            tray_menu_open,
            tray_capture,
            autostart_enabled,
            autostart_toggle,
            quit_app
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|_app, event| {
            if let RunEvent::ExitRequested { code, api, .. } = event {
                if code.is_none() {
                    api.prevent_exit();
                }
            }
        });
}