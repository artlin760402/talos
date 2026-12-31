# Talos shell (Phase 2 skeleton)

Rust (Tauri v2) shell that replaces Electron. Option A: wrap the existing
`web/` React dashboard, spawn the Python backend, and solve the sidebar
iframe problem with a **native child webview** positioned by Rust.

## Architecture

- Main window: native webview loading the dashboard
  (default `http://127.0.0.1:9119`, override `TALOS_DASHBOARD_URL`).
- Backend: if nothing listens on the dashboard port, spawns
  `TALOS_BACKEND_CMD` (default `hermes webapp`) and kills it on exit.
  Best-effort — start the backend yourself if the command differs.
- Sidebar: commands the frontend calls via Tauri `invoke`:
  - `open_sidebar { url, x, y, width, height }` — create/navigate the
    native child webview at that logical box.
  - `resize_sidebar { x, y, width, height }` — call on every layout
    change (drag-resize, collapse) so the pane tracks the sidebar box.
  - `close_sidebar`, `sidebar_eval { script }` — close / inject JS
    (drive_preview-style ops, no iframe postMessage).
  Requires Tauri's `unstable` feature for multi-webview (`add_child`).

## Build / run (Linux)

System deps (Ubuntu):

```sh
sudo apt install libwebkit2gtk-4.1-dev build-essential curl wget file \
  libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev
```

Rust via rustup, then:

```sh
cd talos-shell/src-tauri
cargo run            # dev run (needs a display)
cargo build --release
```

CI build definition is kept at `ci/talos-shell.yml` in this directory —
move it to `.github/workflows/` to enable (workflow files need a
credential with workflows permission to push).

## Stubbed / not yet

- Frontend does not call the sidebar commands yet (next slice: wire
  `web/` sidebar layout to `open_sidebar`/`resize_sidebar`).
- No tray, global shortcuts, auto-update, deep links (Phase 4).
- Icon is a placeholder solid-color PNG.
- Windows/macOS untested; Linux first.
- Child-webview layout sync during drag-resize is the key risk to
  validate on a real display; headless CI only proves it compiles.
