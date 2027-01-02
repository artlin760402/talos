# talos-shell

Rust + Tauri v2 desktop shell for Talos — **Electron removed**, system
webview instead of bundled Chromium. Install & run:
[../README.md](../README.md) · Packaging: [PACKAGING.md](PACKAGING.md) ·
繁體中文: [README.zh-TW.md](README.zh-TW.md)

## Run

```sh
cd talos-shell/src-tauri
cargo run                 # dev run (needs a display)
cargo build --release     # -> target/release/talos-shell
TALOS_DEMO_UI=1 cargo run # sidebar bridge demo page, no backend
```

Prerequisites: Rust via [rustup](https://rustup.rs), Tauri system
libraries (`libwebkit2gtk-4.1-dev` etc. — full list in the root
README), and the Python backend (`hermes` on `PATH`).

## How it works

- Main window loads the backend dashboard (default
  `http://127.0.0.1:9119`, override `TALOS_DASHBOARD_URL`). If nothing
  is listening, the shell spawns `TALOS_BACKEND_CMD` (default
  `hermes webapp`), waits for it (`TALOS_BACKEND_WAIT_SECS`, default
  15), restarts it on crash (max 3, backoff), logs to
  `TALOS_BACKEND_LOG` (default `$TMPDIR/talos-backend.log`), and kills
  only the backend it spawned. An externally started gateway is
  connected to, never replaced.
- Sidebar is a **native child webview**, not an iframe. Rust commands:
  `open_sidebar {url,x,y,width,height}`, `resize_sidebar {x,y,width,height}`,
  `close_sidebar`, `sidebar_eval {script}`. Set the sidebar URL in the
  settings row inside the app; log in once and the webview keeps the
  cookie. Demo: `ui/index.html` + `ui/sidebar-bridge.js`.
- Config and vault are shared with the CLI: `~/.hermes/config.yaml`,
  `~/.hermes/vault/` (profile via `HERMES_HOME`).

## Env vars

| Var | Default | Meaning |
|---|---|---|
| `TALOS_DASHBOARD_URL` | `http://127.0.0.1:9119` | Dashboard / gateway to load |
| `TALOS_BACKEND_CMD` | `hermes webapp` | Spawned if the port is free |
| `TALOS_BACKEND_WAIT_SECS` | `15` | Backend startup wait |
| `TALOS_BACKEND_LOG` | `$TMPDIR/talos-backend.log` | Backend log file |
| `TALOS_DEMO_UI` | unset | `1` = sidebar demo page |
| `HERMES_HOME` | `~/.hermes` | Config/vault profile dir |

## License

MIT — see [../LICENSE](../LICENSE). Independent project, not
affiliated with Nous Research.
