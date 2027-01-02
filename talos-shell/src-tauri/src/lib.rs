//! Talos shell — Tauri v2 (Rust) replacement for the Electron desktop.
//!
//! Architecture (Option A, decided 2026-12-31):
//! - Main window: a native webview loading the existing Hermes `web/`
//!   React dashboard served by the Python backend (default
//!   http://127.0.0.1:9119, override with `TALOS_DASHBOARD_URL`).
//! - Backend: if nothing listens on the dashboard port, spawn the Python
//!   backend (`TALOS_BACKEND_CMD`, default `hermes webapp`) as a child
//!   process, wait briefly for it to accept connections, restart it on
//!   crash (bounded, with backoff), capture its output to a log file,
//!   and kill it on exit. An externally started gateway (e.g. from the
//!   hermes CLI) is never killed and never replaced: if the port is
//!   already served, Talos just connects. Best-effort: if the command
//!   is missing the window still opens.
//! - Sidebar: NOT an iframe. The sidebar pane is a native child webview
//!   (wry) added to the main window and positioned/sized by Rust via the
//!   `open_sidebar` / `resize_sidebar` / `close_sidebar` commands below.
//!   No X-Frame-Options/CSP iframe restrictions, Rust controls navigation
//!   and can inject JS, focus/keys are dispatched natively. This is the
//!   key-risk validation for the whole revamp: the frontend must call
//!   `resize_sidebar` whenever its layout changes so the child webview
//!   tracks the sidebar box.

use std::fs::OpenOptions;
use std::net::TcpStream;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tauri::{
    AppHandle, LogicalPosition, LogicalSize, Manager, WebviewBuilder, WebviewUrl, WindowBuilder,
};

mod vault_fill;

const SIDEBAR_LABEL: &str = "sidebar";

/// Max automatic restarts of a Talos-spawned backend that crashes.
const MAX_BACKEND_RESTARTS: u32 = 3;

struct BackendState {
    child: Option<Child>,
    restarts: u32,
}

/// Shared backend handle. `owned` is false when an external gateway was
/// already listening: Talos must never kill or replace it.
struct Backend {
    state: Mutex<BackendState>,
    shutting_down: AtomicBool,
}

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

fn backend_cmdline() -> String {
    std::env::var("TALOS_BACKEND_CMD").unwrap_or_else(|_| "hermes webapp".to_string())
}

fn backend_log_path() -> std::path::PathBuf {
    std::env::var_os("TALOS_BACKEND_LOG")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| std::env::temp_dir().join("talos-backend.log"))
}

/// Spawn the backend command, appending stdout/stderr to the log file
/// (falls back to inheriting this process's stderr if the log cannot
/// be opened).
fn spawn_backend() -> Option<Child> {
    let cmdline = backend_cmdline();
    let mut parts = cmdline.split_whitespace();
    let program = parts.next()?;
    let args: Vec<&str> = parts.collect();
    let mut command = Command::new(program);
    command.args(&args).stdin(Stdio::null());
    match OpenOptions::new()
        .create(true)
        .append(true)
        .open(backend_log_path())
    {
        Ok(log) => match log.try_clone() {
            Ok(err_log) => {
                command
                    .stdout(Stdio::from(log))
                    .stderr(Stdio::from(err_log));
            }
            Err(_) => {
                command.stdout(Stdio::from(log));
            }
        },
        Err(e) => eprintln!("[talos] backend log unavailable ({e}); inheriting stderr"),
    }
    match command.spawn() {
        Ok(child) => {
            eprintln!(
                "[talos] spawned backend: {cmdline} (pid {}), log {}",
                child.id(),
                backend_log_path().display()
            );
            Some(child)
        }
        Err(e) => {
            eprintln!("[talos] could not spawn backend `{cmdline}`: {e}; start it manually");
            None
        }
    }
}

/// Poll until the dashboard port accepts connections or the timeout
/// (`TALOS_BACKEND_WAIT_SECS`, default 15) expires. Returns true when
/// the backend is reachable. Never blocks app startup beyond timeout.
fn wait_for_backend(url: &str) -> bool {
    let secs: u64 = std::env::var("TALOS_BACKEND_WAIT_SECS")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(15);
    let deadline = Instant::now() + Duration::from_secs(secs);
    loop {
        if backend_listening(url) {
            eprintln!("[talos] backend ready at {url}");
            return true;
        }
        if Instant::now() >= deadline {
            eprintln!("[talos] backend not ready after {secs}s; opening window anyway");
            return false;
        }
        std::thread::sleep(Duration::from_millis(250));
    }
}

/// Watch a Talos-spawned backend and restart it on crash, up to
/// MAX_BACKEND_RESTARTS times with 1s/2s/4s backoff. Stops when the
/// app shuts down, when the restart budget is spent, or when an
/// external gateway takes over the port (never fight the CLI).
fn monitor_backend(backend: Arc<Backend>, url: String) {
    loop {
        std::thread::sleep(Duration::from_millis(500));
        if backend.shutting_down.load(Ordering::SeqCst) {
            return;
        }
        let exited = {
            let mut guard = match backend.state.lock() {
                Ok(g) => g,
                Err(_) => return,
            };
            match guard.child.as_mut() {
                Some(child) => match child.try_wait() {
                    Ok(Some(status)) => {
                        eprintln!("[talos] backend exited: {status}");
                        guard.child = None;
                        true
                    }
                    Ok(None) => false,
                    Err(_) => false,
                },
                None => return, // external gateway or spawn failed
            }
        };
        if !exited {
            continue;
        }
        if backend_listening(&url) {
            eprintln!("[talos] external gateway now serving {url}; not restarting");
            return;
        }
        let attempt = {
            let mut guard = match backend.state.lock() {
                Ok(g) => g,
                Err(_) => return,
            };
            if guard.restarts >= MAX_BACKEND_RESTARTS {
                eprintln!("[talos] backend restart budget spent; leaving it down");
                return;
            }
            guard.restarts += 1;
            guard.restarts
        };
        let backoff = Duration::from_secs(1 << (attempt - 1));
        eprintln!("[talos] restarting backend in {backoff:?} (attempt {attempt})");
        std::thread::sleep(backoff);
        if backend.shutting_down.load(Ordering::SeqCst) || backend_listening(&url) {
            return;
        }
        let child = spawn_backend();
        let mut guard = match backend.state.lock() {
            Ok(g) => g,
            Err(_) => return,
        };
        guard.child = child;
        if guard.child.is_none() {
            return;
        }
        drop(guard);
        wait_for_backend(&url);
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

/// Fill a saved vault login into the sidebar page (key button).
///
/// The dashboard passes only the opaque vault handle, the origin the
/// login was picked for, and a one-shot gateway WS auth URL. The
/// password itself is resolved by the backend and carried by Rust
/// straight into the sidebar webview — it never enters dashboard JS.
/// See `vault_fill.rs` for the security contract.
#[tauri::command]
async fn vault_fill_sidebar(
    app: AppHandle,
    handle: String,
    origin: String,
    ws_url: String,
    profile: Option<String>,
) -> Result<serde_json::Value, String> {
    let dashboard = dashboard_url();
    tauri::async_runtime::spawn_blocking(move || {
        vault_fill::fill_sidebar_blocking(
            &app,
            &handle,
            &origin,
            &ws_url,
            &dashboard,
            profile.as_deref(),
        )
    })
    .await
    .map_err(|_| "vault fill interrupted".to_string())?
}

pub fn run() {
    let url = dashboard_url();
    // Coexist with an externally started gateway (hermes CLI): connect
    // only, never spawn over it and never kill it on exit.
    let child = if backend_listening(&url) {
        eprintln!("[talos] backend already listening for {url}; using external gateway");
        None
    } else {
        let spawned = spawn_backend();
        if spawned.is_some() {
            wait_for_backend(&url);
        }
        spawned
    };
    let backend = Arc::new(Backend {
        state: Mutex::new(BackendState { child, restarts: 0 }),
        shutting_down: AtomicBool::new(false),
    });
    {
        let monitor = Arc::clone(&backend);
        let monitor_url = url.clone();
        std::thread::spawn(move || monitor_backend(monitor, monitor_url));
    }
    let external: url::Url = url.parse().expect("TALOS_DASHBOARD_URL must be a URL");

    tauri::Builder::default()
        .manage(backend)
        .invoke_handler(tauri::generate_handler![
            open_sidebar,
            resize_sidebar,
            close_sidebar,
            sidebar_eval,
            vault_fill_sidebar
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
                if let Some(state) = app_handle.try_state::<Arc<Backend>>() {
                    state.shutting_down.store(true, Ordering::SeqCst);
                    if let Ok(mut guard) = state.state.lock() {
                        // Only a Talos-spawned child is killed; an
                        // external gateway keeps running.
                        if let Some(mut child) = guard.child.take() {
                            let _ = child.kill();
                            let _ = child.wait();
                        }
                    }
                }
            }
        });
}
