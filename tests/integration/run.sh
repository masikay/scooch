#!/bin/sh
# Runs the integration test in an isolated headless GNOME Shell.
# Nothing in the real session or its settings is touched.
set -eu
repo=$(cd "$(dirname "$0")/../.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

export HOME="$tmp/home" XDG_CONFIG_HOME="$tmp/config" XDG_DATA_HOME="$tmp/data"
export XDG_CACHE_HOME="$tmp/cache" XDG_RUNTIME_DIR="$tmp/run"
export GSETTINGS_BACKEND=keyfile
export SCOOCH_SHOTS="${SCOOCH_SHOTS:-$tmp}"
export SCOOCH_SCENARIO="${SCOOCH_SCENARIO:-main}"
export SCOOCH_LOG="$tmp/result.log" SCOOCH_WINDOW="$repo/tests/integration/window.js"
unset WAYLAND_DISPLAY DISPLAY
mkdir -p "$HOME" "$XDG_CONFIG_HOME/glib-2.0/settings" "$XDG_RUNTIME_DIR"
chmod 700 "$XDG_RUNTIME_DIR"
: > "$SCOOCH_LOG"

ext="$XDG_DATA_HOME/gnome-shell/extensions"
mkdir -p "$ext/scooch@astolfisullaluna.it"
cp -r "$repo/metadata.json" "$repo/extension.js" "$repo/prefs.js" "$repo/stylesheet.css" \
    "$repo/lib" "$repo/schemas" "$ext/scooch@astolfisullaluna.it/"
glib-compile-schemas "$ext/scooch@astolfisullaluna.it/schemas"
cp -r "$repo/tests/integration/driver" "$ext/driver@scooch.test"

# Stand-in default applications, they only record that they were started.
export SCOOCH_STARTED="$tmp/started"
mkdir -p "$XDG_DATA_HOME/applications" "$SCOOCH_STARTED"
for app in terminal browser files; do
    printf '[Desktop Entry]\nType=Application\nName=Test %s\nExec=touch %s\n' \
        "$app" "$SCOOCH_STARTED/$app" > "$XDG_DATA_HOME/applications/scooch-test-$app.desktop"
done
cat > "$XDG_CONFIG_HOME/mimeapps.list" <<CONF
[Default Applications]
x-scheme-handler/https=scooch-test-browser.desktop
inode/directory=scooch-test-files.desktop
CONF

cat > "$XDG_CONFIG_HOME/glib-2.0/settings/keyfile" <<CONF
[org/gnome/shell]
enabled-extensions=['driver@scooch.test']
welcome-dialog-last-shown-version='999'

[org/gnome/mutter]
workspaces-only-on-primary=true

[org/gnome/desktop/interface]
enable-animations=true
enable-hot-corners=false
CONF

# The monitors scenario needs a second screen.
export SCOOCH_SECOND_MONITOR=""
[ "$SCOOCH_SCENARIO" = monitors ] && SCOOCH_SECOND_MONITOR="--virtual-monitor 1024x768"
# As tall as the first one: without the top bar there is more room on it, so
# moving a full height window back needs a resize.
[ "$SCOOCH_SCENARIO" = crossing ] && SCOOCH_SECOND_MONITOR="--virtual-monitor 1280x800"

cat > "$tmp/session.sh" <<'SESSION'
gnome-shell --headless --wayland --no-x11 --wayland-display scooch-test \
    --virtual-monitor 1280x800 $SCOOCH_SECOND_MONITOR --force-animations > "$XDG_CACHE_HOME.shell.log" 2>&1 &
shell=$!
export WAYLAND_DISPLAY=scooch-test
i=0
while [ $i -lt 590 ] && ! grep -q '^DONE' "$SCOOCH_LOG"; do sleep 1; i=$((i+1)); done
kill $shell
wait $shell || true
SESSION
dbus-run-session -- sh "$tmp/session.sh" > /dev/null 2>&1 || true

cat "$SCOOCH_LOG"
echo "--- shell messages mentioning the extension ---"
grep -iE -A4 'scooch|JS ERROR' "$tmp/cache.shell.log" | head -60 || true
grep -q '^DONE' "$SCOOCH_LOG" && ! grep -qE '^(FAIL|ERROR)' "$SCOOCH_LOG"
