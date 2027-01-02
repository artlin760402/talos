# Talos

**Electron removed.** Talos is a desktop shell in **Rust + Tauri v2**
(system webview, no bundled Chromium) for the Hermes agent backend.
Linux/Ubuntu first, GUI only.

## Install & run

> **npm: not published yet.** The planned command is
> `npm i -g @artlin760402/talos` then `talos` — until it ships,
> use one of the options below.

**From source (works today):**

```sh
git clone https://github.com/artlin760402/talos.git
cd talos/talos-shell/src-tauri
cargo run
```

Needs: Rust via [rustup](https://rustup.rs), Tauri system libraries,
and the Python backend (`hermes` on your `PATH`):

```sh
sudo apt install libwebkit2gtk-4.1-dev build-essential curl wget file \
  libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
```

**Build installable bundles (AppImage + deb):**

```sh
cargo install tauri-cli --version "^2" --locked   # once
cd talos && talos-shell/scripts/package-linux.sh
# -> talos-shell/src-tauri/target/release/bundle/appimage/Talos_0.1.0_amd64.AppImage
# -> talos-shell/src-tauri/target/release/bundle/deb/Talos_0.1.0_amd64.deb

sudo apt install ./Talos_0.1.0_amd64.deb   # then launch: talos
chmod +x Talos_0.1.0_amd64.AppImage && ./Talos_0.1.0_amd64.AppImage
```

## Launch

```sh
talos                  # installed deb (or app menu "Talos")
./Talos_*.AppImage     # AppImage
cargo run              # from talos-shell/src-tauri
```

On launch Talos connects to a gateway already listening on
`http://127.0.0.1:9119`, or spawns one (`hermes webapp`). It never
kills a gateway you started yourself — Talos and the CLI coexist on
one gateway, one config, one vault.

Useful env vars: `TALOS_DASHBOARD_URL`, `TALOS_BACKEND_CMD`,
`TALOS_BACKEND_LOG`, `HERMES_HOME` (profile selection).

## Config

Shared with Hermes — same file, same keys: `~/.hermes/config.yaml`
(vault: `~/.hermes/vault/`). Nothing talos-specific to set up.

Update source can be a list, tried in order, fail-closed (only
connectivity failures move to the next URL; never contacts a source
outside the list):

```yaml
updates:
  repository_url:
    - https://git.example.com/you/talos.git
    - https://github.com/artlin760402/talos.git
```

## What changed vs upstream

- **Shell**: Electron + Chromium (~1GB) → Rust + Tauri, tens of MB.
- **Sidebar**: sandboxed iframe → native child webview driven by Rust
  (`open_sidebar` / `resize_sidebar` / `close_sidebar`); log in once
  in the sidebar and the webview keeps the cookie.
- **Backend**: Python agent unchanged; shell wraps the `web/`
  dashboard and spawns/connects the gateway.

Emblem: the hundred-pace snake, guardian of Taiwan's Paiwan and
Rukai peoples — like Talos, the bronze guardian of Crete.

Details: [`talos-shell/README.md`](talos-shell/README.md) ·
[`talos-shell/PACKAGING.md`](talos-shell/PACKAGING.md)

## Upstream

Agent backend, CLI, and full docs:
[NousResearch/hermes-agent](https://github.com/NousResearch/hermes-agent)

## License

MIT — see [LICENSE](LICENSE). Original code © 2025 Nous Research.
Talos is an independent project, not affiliated with Nous Research;
the Hermes name and trademarks belong to their respective owners.
