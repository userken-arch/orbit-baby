#!/usr/bin/env bash
# A KWin of its own, with no screen, its own bus, home and run folder: nothing of the person's desktop is seen or touched.
set -eu; D=$(cd "$(dirname "$0")" && pwd); ORBIT=$1; mkdir -p "$D/home" "$D/run" "$D/config"; chmod 700 "$D/run"
printf 'python3 %q %q > %q 2>&1\n' "$D/check.py" "$ORBIT" "$D/check.log" > "$D/session.sh"
env -i PATH="$PATH" HOME="$D/home" XDG_RUNTIME_DIR="$D/run" XDG_CONFIG_HOME="$D/config" XDG_CURRENT_DESKTOP=KDE PYTHONDONTWRITEBYTECODE=1 ORBIT_BABY_FASTAGENT="${ORBIT_BABY_FASTAGENT:-}" FAKE_FA_MS="${FAKE_FA_MS:-}" \
  KWIN_SCREENSHOT_NO_PERMISSION_CHECKS=1 KWIN_WAYLAND_NO_PERMISSION_CHECKS=1 dbus-run-session -- kwin_wayland --virtual --width 1280 --height 800 --no-lockscreen --socket orbit-check --exit-with-session "bash $D/session.sh" > "$D/kwin.log" 2>&1 || true
cat "$D/check.log"
