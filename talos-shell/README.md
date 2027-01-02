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

### Prerequisites (Linux/Ubuntu)

- A desktop session (Talos is GUI-only and needs a display).
- The Python backend installed, with `hermes` on your `PATH`
  (`hermes webapp` must run). The backend is not bundled with Talos.
- Rust via [rustup](https://rustup.rs) — not the distro `rustc`
  package, which is usually too old for Tauri v2.
- Tauri system libraries and the Tauri CLI:

```sh
sudo apt update
sudo apt install libwebkit2gtk-4.1-dev build-essential curl wget file \
  libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
cargo install tauri-cli --version "^2" --locked
```

### Build

```sh
git clone https://github.com/artlin760402/talos.git
cd talos/talos-shell/src-tauri

cargo run                 # dev run
TALOS_DEMO_UI=1 cargo run # sidebar bridge demo page instead of the dashboard
cargo build --release     # -> target/release/talos-shell
```

AppImage + deb bundles:

```sh
cd ../../..   # repo root
talos-shell/scripts/package-linux.sh
# equivalent to: cd talos-shell/src-tauri && cargo tauri build --bundles appimage,deb
# -> talos-shell/src-tauri/target/release/bundle/appimage/Talos_0.1.0_amd64.AppImage
# -> talos-shell/src-tauri/target/release/bundle/deb/Talos_0.1.0_amd64.deb
```

CI: `.github/workflows/talos-shell.yml` (cargo check + release build
on Ubuntu) and `.github/workflows/bandit-critical.yml` (Bandit
Medium+ must stay at zero) run on push/PR to main.

### Install

```sh
# deb — apt pulls the system webview libraries
# (libwebkit2gtk-4.1-0, libgtk-3-0, libayatana-appindicator3-1, librsvg2-2):
sudo apt install ./Talos_0.1.0_amd64.deb

# AppImage — no install, run it in place:
chmod +x Talos_0.1.0_amd64.AppImage
./Talos_0.1.0_amd64.AppImage
```

An npm package (`npm i -g @artlin760402/talos`, esbuild-style platform
binary in `optionalDependencies`, Linux x64 first) is prepared in
`npm/` but **not published yet**. Details and the release checklist:
[PACKAGING.md](PACKAGING.md). The Python backend is not bundled —
Talos reuses or spawns it — so packages stay in the
tens-of-megabytes range instead of Electron's ~1GB.

### Launch

```sh
talos                            # installed deb / npm; or pick "Talos" in the app menu
./Talos_0.1.0_amd64.AppImage     # AppImage
cd talos-shell/src-tauri && cargo run   # from a source checkout
```

What happens on launch:

1. Talos checks the dashboard port (default `http://127.0.0.1:9119`).
2. Gateway already listening (you started `hermes webapp` or the CLI
   gateway): Talos connects to it and never kills or replaces it.
   Talos and the CLI coexist on one gateway, one config
   (`~/.hermes/config.yaml`), and one vault (`~/.hermes/vault/`).
3. Nothing listening: Talos spawns `TALOS_BACKEND_CMD`
   (default `hermes webapp`), waits up to `TALOS_BACKEND_WAIT_SECS`
   (default 15), restarts it on crash (max 3, 1s/2s/4s backoff),
   appends output to `TALOS_BACKEND_LOG`
   (default `$TMPDIR/talos-backend.log`), and on quit kills only the
   child it spawned.
4. The main window opens on the dashboard. To use the sidebar, set a
   URL in the sidebar settings row (shown only inside Tauri); the
   native child webview carries that site, and signing in there once
   persists the site's cookies in Talos' own app data
   (`~/.local/share/com.artlin760402.talos`), like a browser profile.
   Clearing the URL detaches the pane; in a plain browser the plugin
   slot behaves exactly as upstream.

Environment variables:

| Variable | Default | Purpose |
|---|---|---|
| `TALOS_DASHBOARD_URL` | `http://127.0.0.1:9119` | Dashboard / gateway address to load |
| `TALOS_BACKEND_CMD` | `hermes webapp` | Backend command to spawn if the port is free |
| `TALOS_BACKEND_WAIT_SECS` | `15` | Seconds to wait for the spawned backend |
| `TALOS_BACKEND_LOG` | `$TMPDIR/talos-backend.log` | Spawned backend stdout/stderr log |
| `TALOS_DEMO_UI` | unset | `1` loads the sidebar bridge demo page instead |
| `HERMES_HOME` | `~/.hermes` | Config/vault profile directory (shared with the CLI) |

Examples:

```sh
TALOS_DASHBOARD_URL=http://127.0.0.1:9120 talos          # gateway on another port
HERMES_HOME=~/.hermes/profiles/work talos                # a specific profile
TALOS_BACKEND_CMD="hermes webapp --port 9120" talos      # custom spawn command
```

### Update

The backend updates itself from the shared config; a custom source
list in `~/.hermes/config.yaml` applies to Talos and the CLI alike:

```yaml
updates:
  repository_url:
    - https://git.example.com/you/hermes-agent.git
    - https://github.com/NousResearch/hermes-agent.git
```

URLs are tried in order; only connectivity failures (DNS, refused,
timeout, HTTP 5xx) move to the next one. Auth, TLS, SSH host-key, or
404 errors stop the update, and if every source fails it stops — it
never contacts a source outside the list. A single string instead of
a list also works; unset means the original update flow.

Update the shell itself by pulling and rebuilding, or installing a
newer deb/AppImage over the old one.

### Troubleshooting

- **`gdk-3.0` / `webkit2gtk-4.1` not found while building** — install
  the Tauri system libraries from Prerequisites.
- **Dashboard never loads** — check `hermes webapp` runs standalone,
  then read `$TMPDIR/talos-backend.log` for the spawned backend's
  output. Raise `TALOS_BACKEND_WAIT_SECS` on a slow first start.
- **Port 9119 in use** — normally your own gateway; Talos connects to
  it. If it is something else, set `TALOS_DASHBOARD_URL` to a free
  port and run the backend there.
- **Sidebar site asks to sign in again** — cookies live in Talos' app
  data, not Chrome; sign in once inside the sidebar. Vault passwords
  are shared with the CLI, site cookies are not.
- **Headless / no display** — Talos needs a desktop session; use the
  CLI or web dashboard instead.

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
