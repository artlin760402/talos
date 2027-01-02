# Packaging (Linux/Ubuntu first)

Talos ships the Rust shell only. The Python backend is **not** bundled:
at runtime Talos reuses an already-running gateway on the dashboard
port, or spawns `TALOS_BACKEND_CMD` (default `hermes webapp`). That is
why the package stays in the tens-of-megabytes range instead of the
~1GB Electron AppImage, which bundled Chromium plus a Python runtime.

## AppImage / deb (Tauri bundler)

Prerequisites (Ubuntu):

```sh
sudo apt install libwebkit2gtk-4.1-dev build-essential curl wget file \
  libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev
# Rust via rustup, plus the Tauri CLI:
cargo install tauri-cli --version "^2" --locked
```

Build both bundles:

```sh
talos-shell/scripts/package-linux.sh
# equivalent to:
cd talos-shell/src-tauri && cargo tauri build --bundles appimage,deb
```

Outputs:

```text
talos-shell/src-tauri/target/release/bundle/appimage/Talos_0.1.0_amd64.AppImage
talos-shell/src-tauri/target/release/bundle/deb/Talos_0.1.0_amd64.deb
```

Bundle metadata lives in `src-tauri/tauri.conf.json`: AppImage + deb
targets, hundred-pace snake icon, `com.artlin760402.talos` identifier,
Utility category, and deb runtime dependencies
(`libwebkit2gtk-4.1-0`, `libgtk-3-0`, `libayatana-appindicator3-1`,
`librsvg2-2`) so `apt install ./Talos_*.deb` pulls the system webview
instead of bundling a browser.

Expected size: the shell binary plus icons/resources only — tens of MB
for the AppImage (it still embeds some libraries), single-digit to low
tens of MB for the deb. Measure the real artifacts at release time and
record them in the release notes; do not quote these estimates as
measured sizes.

## npm (esbuild-style platform packages)

Route chosen 2026-12-31: a thin npm package whose
`optionalDependencies` carry one prebuilt binary per platform, Linux
x64 first. Skeleton in `npm/`:

```text
npm/
  package.json                 @artlin760402/talos (placeholder scope)
  bin/talos.js                 shim: resolves + execs the platform binary
  platforms/linux-x64/
    package.json               @artlin760402/talos-linux-x64 (os/cpu gated)
    bin/                       release binary goes here at publish time
  README.md
```

Install UX once published:

```sh
npm i -g @artlin760402/talos
talos
```

npm installs only the optional dependency matching the user's
os/cpu; the shim `bin/talos.js` locates that package's binary and
execs it with inherited stdio, forwarding the exit code. No
postinstall download, so it works behind registries/proxies that block
install scripts.

## Release checklist (not done yet)

1. Bump `version` in `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`,
   `npm/package.json`, and each `npm/platforms/*/package.json` together.
2. Build on Ubuntu x64: `scripts/package-linux.sh`; record artifact
   sizes + SHA-256.
3. Copy the release binary into `npm/platforms/linux-x64/bin/talos`
   (chmod +x), verify `node npm/bin/talos.js` launches it.
4. Tag `vX.Y.Z`, attach AppImage + deb to the GitHub release.
5. Publish platform package first, then the main package
   (`npm publish` needs the maintainer's npm account; the
   `@artlin760402` scope is a placeholder until then).
6. Smoke-test from a clean machine: AppImage run, deb install,
   `npm i -g` run — each with and without a gateway already running.
