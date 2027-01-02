#!/bin/sh
# Build Talos Linux bundles (AppImage + deb) with the Tauri bundler.
# Outputs: src-tauri/target/release/bundle/{appimage,deb}/
set -eu

cd "$(dirname "$0")/../src-tauri"

if ! cargo tauri --version >/dev/null 2>&1; then
  echo "Tauri CLI not found. Install it with:" >&2
  echo '  cargo install tauri-cli --version "^2" --locked' >&2
  exit 1
fi

cargo tauri build --bundles appimage,deb

echo
echo "Artifacts:"
find target/release/bundle -maxdepth 2 -type f \
  \( -name '*.AppImage' -o -name '*.deb' \) -exec ls -lh {} \;
