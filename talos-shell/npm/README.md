# Talos (npm)

Rust (Tauri v2) desktop shell that replaces Electron — no bundled
Chromium, and a sidebar built on native child webviews instead of an
iframe. Linux/Ubuntu first, GUI only.

> **Not published yet.** This is the packaging skeleton; the
> `@artlin760402` scope is a placeholder until the maintainer publishes
> with their npm account. See `../PACKAGING.md` for the release
> checklist.

Once published:

```sh
npm i -g @artlin760402/talos
talos
```

How it works (esbuild-style): this package is a thin shim.
`optionalDependencies` carry one prebuilt binary per platform
(`@artlin760402/talos-linux-x64` first); npm installs only the one
matching your os/cpu, and `bin/talos.js` execs it. No postinstall
download.

Talos wraps the existing web dashboard and reuses or spawns the
Python backend (default `hermes webapp`) — the backend is not bundled
in this package, and an already-running gateway is used as-is.

MIT License. Talos is an independent project, not affiliated with
Nous Research. The Hermes name and trademarks belong to their
respective owners.
