# Talos Phase 1 Survey — Electron surface

Date: 2026-12-31. Base: talos default branch
`hermes/sec-tier1-32130` @ 477f31eaf98242f449647c82b492f16c9b1a8d36.
There is no `main` branch; the import carried over many upstream
topic branches (including desktop ones such as
`backup/desktop-redesign-2026-11-13`, which does contain
`apps/desktop/`), but the default branch snapshot has no desktop.

## Headline finding: there is no Electron in this repo

The plan assumed `apps/desktop/electron/*` (as in newer upstream /
the hermes-agent fork). That tree does not exist in talos:

- `apps/` — path does not exist on the default branch (verified via
  GitHub contents API).
- Root `package.json` — only dependency is `agent-browser`; no
  `electron`, no `electron-builder`, no desktop scripts.
- Code search on main: no `BrowserWindow`, no `ipcMain`, no `tauri`,
  no `vite.config` at root level (search index reported incomplete
  results, so treat negatives as corroborating, not sole, evidence;
  the missing `apps/` path and `package.json` are definitive).
- No preload API, no IPC channels, no tray/shortcut/auto-update code
  to port. Phases 3–4 of the original plan (IPC shim by domain,
  native features parity) have nothing to shim against in this snapshot.

This import is an older upstream snapshot (HEAD commit dated
2026-05-29) from before the Electron desktop landed upstream.

## What does exist: a React web UI + Python backend

- `web/` — Vite + React 19 + TypeScript + Tailwind v4 dashboard
  (Status / Config / Env pages, `src/lib/api.ts` typed fetch client).
  See `web/README.md`.
- Backend: FastAPI served by `hermes dashboard` / `python -m
  hermes_cli.main web` on port 9119; serves built SPA from
  `hermes_cli/web_dist/` and `/api` endpoints. Vite dev server
  (5173) proxies `/api` to 127.0.0.1:9119.
- `gateway/` and `hermes_cli/` — Python, unchanged by this project.

## Revised mapping to Tauri v2

| Original plan item | Reality in talos | Tauri approach |
|---|---|---|
| Electron main process | Absent | New `src-tauri` Rust shell |
| Preload API / IPC channels | Absent; renderer uses HTTP `/api` | None needed initially; add Tauri commands only for native features |
| React renderer (apps/desktop) | `web/` dashboard instead | Load Vite dev URL in dev; bundle `web_dist` assets (or point webview at local dashboard server) in prod |
| Python gateway | Present, HTTP on 9119 | Shell spawns/supervises backend process, waits for health, then opens window |
| Tray / shortcuts / auto-update / dialogs | Absent | Add fresh via Tauri plugins, one per week, only if wanted |
| Packaging (AppImage/deb) | No desktop packaging | Tauri bundler; compare vs Electron build from the fork if a size baseline is wanted |

## Decision needed before Phase 2

Two routes; route A is recommended (smaller, uses what is here):

- **A. Wrap `web/`**: Tauri shell + existing dashboard + spawned
  Python backend. No Electron parity target; feature scope = web UI.
- **B. Sync talos to current upstream first** (which has
  `apps/desktop` Electron), then follow the original plan. Bigger:
  import churn plus the full IPC surface, and it duplicates what the
  hermes-agent fork already tracks.

## Next slice (Phase 2, route A)

`src-tauri` skeleton: window opens, loads Vite dev server URL,
spawns `python -m hermes_cli.main web --no-open` (or attaches to an
already-running 9119), Linux CI build only. No IPC commands yet.
