#!/usr/bin/env bash
T=$(cd "$(dirname "$0")" && pwd); X=$XDG_RUNTIME_DIR/orbit-gtest; mkdir -m 700 "$X" || exit 1; rm -rf "$T/home"; mkdir -p "$T/home"; rm -f "$T"/heard.json "$T"/chat-send.json "$T"/*.png "$T/out.txt" "$T/fa.log" "$T"/asked*.json
sed 's/7476/7486/' ../stub.mjs > stub.mjs; node stub.mjs "$T" & N=$!
env -u WAYLAND_DISPLAY -u DISPLAY -u HYPRLAND_INSTANCE_SIGNATURE -u ORBIT_BABY_API_KEY HOME="$T/home" XDG_CONFIG_HOME="$T/home/.config" XDG_DATA_HOME="$T/home/.local/share" XDG_CACHE_HOME="$T/home/.cache" XDG_STATE_HOME="$T/home/.state" XDG_RUNTIME_DIR="$X" \
  XDG_CURRENT_DESKTOP=GNOME XDG_SESSION_TYPE=wayland GSK_RENDERER=cairo ORBIT_CHAT=1 ORBIT_PORT=7485 ORBIT_BABY_BASE_URL=http://127.0.0.1:7486 ORBIT_BABY_API_KEY=test ORBIT_BABY_MODEL=stub NODE_NO_WARNINGS=1 PATH="$(dirname "$(command -v node)"):$PATH" \
  FAKE_FA_LOG="$T/fa.log" ORBIT_TEST_DIR="$T" ORBIT_TEST_APP="$1" ORBIT_EXT="$2" timeout -k 5 100 dbus-run-session -- bash "$T/session.sh" 2>"$T/bus.log"
kill $N; cat "$T/out.txt" 2>/dev/null || { echo "no result"; tail -15 "$T/shell.log"; }
for p in $(pgrep -f "^$1"); do tr "\0" "\n" < /proc/$p/environ 2>/dev/null | grep -qx "XDG_RUNTIME_DIR=$X" && kill $p; done; rm -rf "$X"; grep -iE "orbit|JS ERROR" "$T/shell.log" | head -12
