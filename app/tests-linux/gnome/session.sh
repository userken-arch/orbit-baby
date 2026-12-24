#!/usr/bin/env bash
# Inside a D-Bus session and home of its own: a GNOME without a screen, with Orbit's extension and the test.
set -u; E=$XDG_DATA_HOME/gnome-shell/extensions; mkdir -p "$E"; cp -r "$ORBIT_EXT" "$ORBIT_TEST_DIR/ext/orbit-check@test" "$E/"
gsettings set org.gnome.desktop.interface enable-hot-corners false; gsettings set org.gnome.shell enabled-extensions "['orbit-baby@userken-arch.github.io', 'orbit-check@test']"; gsettings set org.gnome.shell welcome-dialog-last-shown-version '99'
node "$ORBIT_TEST_DIR/chat.mjs" 2>"$ORBIT_TEST_DIR/chat.log" & C=$!
gnome-shell --headless --no-x11 --virtual-monitor 1280x800 --wayland-display wayland-gtest >"$ORBIT_TEST_DIR/shell.log" 2>&1 & G=$!
for _ in $(seq 180); do grep -q '^END' "$ORBIT_TEST_DIR/out.txt" 2>/dev/null && break; kill -0 $G 2>/dev/null || break; sleep .5; done
kill $G $C; for _ in 1 2 3 4 5 6; do kill -0 $G 2>/dev/null || break; sleep .5; done; kill -9 $G 2>/dev/null; true
