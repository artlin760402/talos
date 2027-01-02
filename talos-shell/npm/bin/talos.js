#!/usr/bin/env node
// Talos npm shim: resolve the platform binary from the matching
// optionalDependency (esbuild-style) and exec it. No postinstall
// download; npm already fetched only the package for this os/cpu.
"use strict";

const { spawnSync } = require("node:child_process");
const path = require("node:path");

const PLATFORMS = {
  "linux-x64": "@artlin760402/talos-linux-x64",
};

function resolveBinary() {
  const key = `${process.platform}-${process.arch}`;
  const pkg = PLATFORMS[key];
  if (!pkg) {
    console.error(
      `talos: unsupported platform ${key}. ` +
        `Supported: ${Object.keys(PLATFORMS).join(", ")} (Linux/Ubuntu first).`
    );
    process.exit(1);
  }
  try {
    const pkgJson = require.resolve(`${pkg}/package.json`);
    return path.join(path.dirname(pkgJson), "bin", "talos");
  } catch {
    console.error(
      `talos: platform package ${pkg} is not installed. ` +
        "Reinstall without --no-optional / --ignore-optional."
    );
    process.exit(1);
  }
}

const result = spawnSync(resolveBinary(), process.argv.slice(2), {
  stdio: "inherit",
});

if (result.error) {
  console.error(`talos: failed to launch binary: ${result.error.message}`);
  process.exit(1);
}
if (result.signal) {
  process.kill(process.pid, result.signal);
}
process.exit(result.status === null ? 1 : result.status);
