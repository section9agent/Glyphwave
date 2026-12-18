#!/usr/bin/env bash
# Builds the Glyphwave AppImage on Linux (works on a Steam Deck in Desktop Mode).
# Needs Node.js 20 or newer. The AppImage ends up in the "dist" folder.
set -e
cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js isn't installed. Get it from https://nodejs.org (or a package manager), then run this again."
  exit 1
fi
echo "Using Node.js $(node -v)"
if [ -f package-lock.json ]; then npm ci; else npm install; fi
CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --linux --publish never
echo
echo "Done. Your AppImage is in $(pwd)/dist"
