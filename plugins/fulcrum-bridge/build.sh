#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

resolve_developer_dir() {
  local selected
  selected="$(xcode-select -p 2>/dev/null || true)"
  if [[ -n "$selected" && "$selected" != *CommandLineTools* && -d "$selected" ]]; then
    printf '%s\n' "$selected"
    return 0
  fi
  for candidate in \
    /Applications/Xcode.app/Contents/Developer \
    /Applications/Xcode-beta.app/Contents/Developer; do
    if [[ -d "$candidate" ]]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done
  return 1
}

if DEV_DIR="$(resolve_developer_dir)"; then
  export DEVELOPER_DIR="$DEV_DIR"
else
  echo "Fulcrum Bridge requires Xcode (not Command Line Tools alone)." >&2
  echo "Install Xcode, then run:" >&2
  echo "  sudo xcode-select -s /Applications/Xcode.app/Contents/Developer" >&2
  echo "  # or: sudo xcode-select -s /Applications/Xcode-beta.app/Contents/Developer" >&2
  exit 1
fi

swift build -c release "$@"

BIN=".build/release/FulcrumBridge"
APP=".build/FulcrumBridge.app"

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS"
cp "$BIN" "$APP/Contents/MacOS/FulcrumBridge"
cp Sources/FulcrumBridge/Info.plist "$APP/Contents/Info.plist"
chmod +x "$APP/Contents/MacOS/FulcrumBridge"
# A stable local certificate, so Reminders/Calendar permission survives rebuilds (scripts/signing.sh).
"$(dirname "$0")/scripts/signing.sh" sign "$APP"

echo ""
echo "Built binary: $(pwd)/$BIN"
echo "Built app:    $(pwd)/$APP  (menu bar + HTTP server)"
echo ""
echo "First-time setup (Calendar permission):"
echo "  pkill -x FulcrumBridge 2>/dev/null || true"
echo "  open $APP"
echo ""
echo "Then verify:"
echo "  curl -s http://127.0.0.1:9247/health | python3 -m json.tool"
echo ""
echo "Run as login daemon (auto-start + restart on crash):"
echo "  ./install-daemon.sh"
