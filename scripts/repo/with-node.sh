#!/usr/bin/env sh
# Runs a command with node on PATH. Git GUIs (VS Code and others) may start git hooks without the
# shell init that puts nvm's node on PATH; without node the design gate skips its checks.
# Usage: scripts/repo/with-node.sh <command> [args...]
if ! command -v node >/dev/null 2>&1; then
  NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
  # shellcheck disable=SC1091
  [ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh" >/dev/null 2>&1
fi
exec "$@"
