#!/bin/bash
# Bouwt MeshTool.app (Apple Silicon) en installeert hem in /Programma's.
set -euo pipefail
cd "$(dirname "$0")"

echo "== 1/5 Xcode Command Line Tools"
if ! xcode-select -p >/dev/null 2>&1; then
  echo "Xcode Command Line Tools ontbreken. Er verschijnt nu een venster om ze te installeren."
  echo "Start dit script opnieuw als de installatie klaar is."
  xcode-select --install || true
  exit 1
fi

echo "== 2/5 Rust"
if ! command -v cargo >/dev/null 2>&1 && [ ! -x "$HOME/.cargo/bin/cargo" ]; then
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal
fi
# shellcheck disable=SC1091
source "$HOME/.cargo/env"
rustup target add aarch64-apple-darwin >/dev/null 2>&1 || true

echo "== 3/5 Tauri-bouwgereedschap"
if ! cargo tauri --version >/dev/null 2>&1; then
  cargo install tauri-cli --version '^2' --locked
fi

if command -v node >/dev/null 2>&1; then
  [ -d node_modules ] || npm ci
  node build.mjs
fi
[ -f app-dist/index.html ] || { echo "app-dist/index.html ontbreekt: installeer Node.js (nodejs.org) en probeer opnieuw"; exit 1; }

echo "== 4/5 MeshTool bouwen (duurt de eerste keer 5 tot 10 minuten)"
cargo tauri build --target aarch64-apple-darwin --bundles app

APP="src-tauri/target/aarch64-apple-darwin/release/bundle/macos/MeshTool.app"
[ -d "$APP" ] || { echo "Bouwen mislukt: $APP niet gevonden"; exit 1; }

echo "== 5/5 Installeren in /Applications"
if [ -d /Applications/MeshTool.app ]; then
  mv /Applications/MeshTool.app "/tmp/MeshTool-oud-$(date +%s).app"
fi
ditto "$APP" /Applications/MeshTool.app
LSREG=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister
"$LSREG" -f /Applications/MeshTool.app || true

# MeshTool als standaard-app voor .stl
cat > /tmp/meshtool-default.swift <<'SWIFT'
import Foundation
import CoreServices
import UniformTypeIdentifiers
for ext in ["stl"] {
  if let t = UTType(filenameExtension: ext) {
    let r = LSSetDefaultRoleHandlerForContentType(t.identifier as CFString, .all, "nl.mrtee.meshtool" as CFString)
    print("standaard-app voor .\(ext) (\(t.identifier)): \(r == 0 ? "ingesteld" : "fout \(r)")")
  }
}
SWIFT
swift /tmp/meshtool-default.swift || echo "Standaard-app instellen lukte niet; doe het via Finder > Toon info > Open met > Wijzig alle."

echo "Klaar: /Applications/MeshTool.app"
