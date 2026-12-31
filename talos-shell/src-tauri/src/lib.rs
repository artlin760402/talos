//! Talos shell — Tauri v2 (Rust) replacement for the Electron desktop.
//!
//! Architecture (Option A, decided 2026-12-31):
//! - Main window: a native webview loading the existing Hermes `web/`
//!   React dashboard served by the Python backend (default
//!   http://127.0.0.1:9119, override with `TALOS_DASHBOARD_URL`).
//! - Backend: if nothing listens on the dashboard port, spawn the Python
//!   backend (`TALOS_BACKEND_CMD`, default `hermes webapp`) as a child
//!   process and kill it on exit. Best-effort: if the command is missing
//!   the window still opens and shows the placeholder until the backend
//!   is started some other way.
//! - Sidebar: NOT an iframe. The sidebar pane is a native child webview
//!   (wry) added to the main window and positioned/sized by Rust via the
//!   `open_sidebar` / `resize_sidebar` / `close_sidebar` commands below.
//!   No X-Frame-Options/CSP iframe restrictions, Rust controls navigation
//!   and can inject JS, focus/keys are dispatched natively. This is the
//!   key-risk validation for the whole revamp: the frontend must call
//!   `resize_sidebar` whenever its layout changes so the child webview
//!   tracks the sidebar box.

use std::net::TcpStream;
use std::process::{Child, Command};
use std::sync::Mutex;
use std::time::Duration;

use tauri::{
    AppHandle, LogicalPosition, LogicalSize, Manager, WebviewBuilder, WebviewUrl, WindowBuilder,
};

const SIDEBAR_LABEL: &str = "sidebar";

struct Backend(Mutex<Option<Child>>);

fn dashboard_url() -> String {
    std::env::var("TALOS_DASHBOARD_URL").unwrap_or_else(|_| "http://127.0.0.1:9119".to_string())
}

fn backend_listening(url: &str) -> bool {
    let Ok(parsed) = url::Url::parse(url) else {
        return false;
    };
    let host = parsed.host_str().unwrap_or("127.0.0.1");
    let port = parsed.port_or_known_default().unwrap_or(9119);
    TcpStream::connect_timeout(
        &format!("{host}:{port}")
            .parse()
            .unwrap_or_else(|_| "127.0.0.1:9119".parse().expect("static addr")),
        Duration::from_millis(300),
    )
    .is_ok()
}

/// Spawn the Python backend if the dashboard port is not already served.
/// Returns the child handle (killed on app exit) or None.
fn spawn_backend_if_needed(url: &str) -> Option<Child> {
    if backend_listening(url) {
        eprintln!("[talos] backend already listening for {url}");
        return None;
    }
    let cmdline =
        std::env::var("TALOS_BACKEND_CMD").unwrap_or_else(|_| "hermes webapp".to_string());
    let mut parts = cmdline.split_whitespace();
    let program = parts.next()?;
    let args: Vec<&str> = parts.collect();
    match Command::new(program).args(&args).spawn() {
        Ok(child) => {
            eprintln!("[talos] spawned backend: {cmdline} (pid {})", child.id());
            Some(child)
        }
        Err(e) => {
            eprintln!("[talos] could not spawn backend `{cmdline}`: {e}; start it manually");
            None
        }
    }
}

/// Open (or navigate) the native sidebar child webview at the given
/// logical position/size inside the main window. Called from the
/// dashboard frontend via `invoke('open_sidebar', { url, x, y, width, height })`.
#[tauri::command]
async fn open_sidebar(
    app: AppHandle,
    url: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    let parsed: url::Url = url.parse().map_err(|e| format!("bad url: {e}"))?;
    if let Some(existing) = app.get_webview(SIDEBAR_LABEL) {
        existing.navigate(parsed).map_err(|e| e.to_string())?;
        return resize_sidebar(app, x, y, width, height).await;
    }
    let window = app
        .get_window("main")
        .ok_or_else(|| "main window not found".to_string())?;
    let builder = WebviewBuilder::new(SIDEBAR_LABEL, WebviewUrl::External(parsed)).auto_resize();
    window
        .add_child(
            builder,
            LogicalPosition::new(x, y),
            LogicalSize::new(width, height),
        )
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// Keep the sidebar child webview glued to the frontend's sidebar box.
/// The frontend calls this on every layout change (drag-resize, collapse).
#[tauri::command]
async fn resize_sidebar(
    app: AppHandle,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    let sidebar = app
        .get_webview(SIDEBAR_LABEL)
        .ok_or_else(|| "sidebar not open".to_string())?;
    sidebar
        .set_position(LogicalPosition::new(x, y))
        .map_err(|e| e.to_string())?;
    sidebar
        .set_size(LogicalSize::new(width, height))
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
async fn close_sidebar(app: AppHandle) -> Result<(), String> {
    if let Some(sidebar) = app.get_webview(SIDEBAR_LABEL) {
        sidebar.close().map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Inject JS into the sidebar page (drive_preview-style operations go
/// through here instead of iframe postMessage).
#[tauri::command]
async fn sidebar_eval(app: AppHandle, script: String) -> Result<(), String> {
    let sidebar = app
        .get_webview(SIDEBAR_LABEL)
        .ok_or_else(|| "sidebar not open".to_string())?;
    sidebar.eval(&script).map_err(|e| e.to_string())
}

pub fn run() {
    let url = dashboard_url();
    let backend = spawn_backend_if_needed(&url);
    let external: url::Url = url.parse().expect("TALOS_DASHBOARD_URL must be a URL");

    tauri::Builder::default()
        .manage(Backend(Mutex::new(backend)))
        .invoke_handler(tauri::generate_handler![
            open_sidebar,
            resize_sidebar,
            close_sidebar,
            sidebar_eval
        ])
        .setup(move |app| {
            let window = WindowBuilder::new(app, "main")
                .title("Talos")
                .inner_size(1400.0, 900.0)
                .build()?;
            // TALOS_DEMO_UI=1 loads the bundled sidebar-bridge demo page
            // (ui/index.html) instead of the dashboard, to validate native
            // child-webview layout sync on a real display.
            let main_url = if std::env::var("TALOS_DEMO_UI").is_ok_and(|v| v == "1") {
                WebviewUrl::App("index.html".into())
            } else {
                WebviewUrl::External(external.clone())
            };
            window.add_child(
                WebviewBuilder::new("main", main_url).auto_resize(),
                LogicalPosition::new(0.0, 0.0),
                LogicalSize::new(1400.0, 900.0),
            )?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Talos")
        .run(|app_handle, event| {
            if let tauri::RunEvent::Exit = event {
                if let Some(state) = app_handle.try_state::<Backend>() {
                    if let Ok(mut guard) = state.0.lock() {
                        if let Some(mut child) = guard.take() {
                            let _ = child.kill();
                        }
                    }
                }
            }
        });
}
