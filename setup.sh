#!/bin/sh
# SubConstructor: prepares this folder for building on macOS and Linux.
# Installs what is missing: npm packages and Rust (needed by Tauri); reports the system libraries Tauri needs.
# Arguments go to scripts/setup.mjs, e.g.  ./setup.sh --android
set -e
cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is not installed: install Node.js 22 LTS (https://nodejs.org) and run ./setup.sh again."
  exit 1
fi
exec node scripts/setup.mjs "$@"
