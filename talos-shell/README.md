# Talos

> **The main change: Electron is removed.** This shell replaces the
> Electron desktop app with native **Rust + Tauri v2** — no bundled
> Chromium, ~1GB install down to tens of megabytes, and a sidebar built
> on native child webviews instead of a sandboxed iframe.

> The bronze giant guarded by the hundred-pace snake.

## The Story

In Greek myth, Hermes is the messenger of the gods — winged sandals, darting between Olympus and the mortal world, carrying words, guiding travelers. Nous Research's **Hermes Agent** inherits that name: an AI agent living on your computer, running errands, carrying messages, getting things done.

But Hermes' desktop incarnation wears heavy armor — Electron. It carries an entire Chromium browser on its back: a ~1GB install, slow starts, hungry memory, and a sidebar shackled by the iframe sandbox, where cross-origin pages refuse to load and cannot be driven.

So Talos was forged.

In myth, **Talos** is the bronze giant crafted by Hephaestus, set by Zeus to guard the island of Crete, circling it three times a day, tireless. He is not a messenger. He is a guardian — solid, swift for his strength, doing one thing supremely well.

Talos is the guardian shell of Hermes:

- **Hermes thinks**: the Python backend, agent logic, and tool calls stay exactly as they are.
- **Talos is the body**: a native Rust + Tauri shell replacing Electron. No bundled Chromium — the install drops from ~1GB to tens of megabytes.
- **The sidebar uses native child webviews**, free of the iframe sandbox: Rust positions, resizes, and injects JavaScript directly. Any site can load, and any page can be driven.

The messenger still flies. He just wears bronze now.

## The Hundred-Pace Snake

Talos' emblem is the **hundred-pace snake** (Deinagkistrodon), sacred to Taiwan's Paiwan and Rukai peoples — an ancestral spirit, guardian of the tribe, said to strike down any intruder within a hundred paces. Coiled and patient, its diamond-patterned scales are living armor. Like the bronze giant, it is a guardian, not an invader.

A Greek bronze guardian, wearing the pattern of Taiwan's sacred snake. That is Talos.

## Relationship to Hermes

Talos derives from [NousResearch/hermes-agent](https://github.com/NousResearch/hermes-agent) (MIT License) — a Rust reforging of its desktop experience:

| | Hermes (upstream) | Talos |
|---|---|---|
| Agent backend | Python | Python (unchanged) |
| Desktop shell | Electron + Chromium | Rust + Tauri (system webview) |
| Sidebar | iframe (sandboxed) | Native child webview |
| Install size | ~1GB AppImage | Tens of MB (goal) |
| Platforms | Cross-platform | Linux/Ubuntu first |
| Interface | GUI + TUI | GUI only |

Talos is not a competitor to Hermes. It is another body for the same mind — Hermes' intelligence, Talos' armor.

## Talos shell (this directory)

Rust (Tauri v2) shell that replaces Electron. Option A: wrap the existing
`web/` React dashboard, spawn the Python backend, and solve the sidebar
iframe problem with a **native child webview** positioned by Rust.
Linux/Ubuntu first, GUI only (no TUI). Packaging target: npm package with
a platform binary (esbuild-style optionalDependencies), Linux x64 first.

### Architecture

- Main window: native webview loading the dashboard
  (default `http://127.0.0.1:9119`, override `TALOS_DASHBOARD_URL`).
- Backend: if nothing listens on the dashboard port, spawns
  `TALOS_BACKEND_CMD` (default `hermes webapp`), waits for it to accept
  connections (`TALOS_BACKEND_WAIT_SECS`, default 15), restarts it on
  crash (max 3, 1s/2s/4s backoff), appends its output to
  `TALOS_BACKEND_LOG` (default `$TMPDIR/talos-backend.log`), and kills
  only the child it spawned on exit. An externally started gateway
  (hermes CLI) is used as-is and never killed or replaced, so Talos
  and the CLI coexist on one gateway.
- Sidebar: commands the frontend calls via Tauri `invoke`:
  - `open_sidebar { url, x, y, width, height }` — create/navigate the
    native child webview at that logical box.
  - `resize_sidebar { x, y, width, height }` — call on every layout
    change (drag-resize, collapse) so the pane tracks the sidebar box.
  - `close_sidebar`, `sidebar_eval { script }` — close / inject JS
    (drive_preview-style ops, no iframe postMessage).
  Requires Tauri's `unstable` feature for multi-webview (`add_child`).
- Sidebar bridge demo: `ui/index.html` + `ui/sidebar-bridge.js`
  (dependency-free vanilla JS) — main area, draggable divider, sidebar
  box; syncs the child webview on drag (rAF-throttled) and window
  resize (debounced), graceful no-op in a plain browser. Run the shell
  with `TALOS_DEMO_UI=1` to load it instead of the dashboard.

### Build / run (Linux)

System deps (Ubuntu):

```sh
sudo apt install libwebkit2gtk-4.1-dev build-essential curl wget file \
  libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev
```

Rust via rustup, then:

```sh
cd talos-shell/src-tauri
cargo run                      # dev run (needs a display)
TALOS_DEMO_UI=1 cargo run      # sidebar bridge demo page
cargo build --release
```

CI: `.github/workflows/talos-shell.yml` (cargo check + release build
on Ubuntu) and `.github/workflows/bandit-critical.yml` (Bandit
Medium+ must stay at zero) run on push/PR to main.

### Packaging

AppImage + deb via the Tauri bundler, and an esbuild-style npm
package (platform binary in `optionalDependencies`, Linux x64 first).
The Python backend is not bundled — Talos reuses or spawns it — so
packages stay in the tens-of-megabytes range instead of Electron's
~1GB. Details, build script, and release checklist:
[PACKAGING.md](PACKAGING.md).

### Stubbed / not yet

- The real `web/` dashboard sidebar is wired to the child-webview
  commands (`web/src/lib/talos-sidebar.ts`): inside Tauri with
  `localStorage["talos-sidebar-url"]` set, the cockpit sidebar box is
  carried by the native child webview and synced on layout changes;
  in a plain browser, or without that URL, the plugin slot behaves
  exactly as upstream. A sidebar URL settings UI (Tauri-only settings row) sets/clears that URL.
- No tray, global shortcuts, auto-update, deep links (Phase 4).
- Icon: hundred-pace snake emblem (`src-tauri/icons/icon.png`).
- Windows/macOS untested; Linux first.
- Child-webview layout sync during drag-resize is the key risk to
  validate on a real display; headless CI only proves it compiles.

## License

MIT License. Original copyright © 2025 Nous Research; see [LICENSE](../LICENSE).
Talos is an independent project, not affiliated with Nous Research. The Hermes name and trademarks belong to their respective owners.
