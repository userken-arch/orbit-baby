#!/usr/bin/env bash
# Uses the built program as a person would, on hidden desktops with a stand-in for the model: nothing shows, no key is used.
#   app/tests-linux/run.sh [hyprland|gnome|kde]  all, side by side, when none is named (about 80 s). Hyprland needs to be your desktop.
# Pictures and logs stay in the folder it names. Needs: node, foot, grim, wl-clipboard, gcc, wayland-scanner; gnome-shell for GNOME, kwin and python-gobject for KDE.
set -eu; HERE=$(cd "$(dirname "$0")" && pwd); ROOT=$(cd "$HERE/../.." && pwd); ORBIT=$ROOT/app/target/release/orbit; [ -x "$ORBIT" ] || { echo "build it first: cd app && cargo build --release"; exit 1; }
D=$(mktemp -d "${TMPDIR:-/tmp}/orbit-check.XXXXXX"); cp -r "$HERE"/. "$D"; cp "$HERE"/{stub,chat}.mjs "$D/hyprland"; cp "$HERE/chat.mjs" "$D/gnome"; export ORBIT_FAKE_CHAT=file://$ROOT/dev/fake-chat.mjs ORBIT_BABY_FASTAGENT=$ROOT/dev/fake-fa.mjs FAKE_FA_MS=1500; unset FASTAGENT_RUN; what=${1:-all}; bad=0
hypr() {
  cd "$D/tools"; for x in virtual-keyboard-unstable-v1 wlr-data-control-unstable-v1 wlr-screencopy-unstable-v1 wlr-virtual-pointer-unstable-v1; do o=$x; [ $x = wlr-virtual-pointer-unstable-v1 ] && o=wlr-vp-protocol; wayland-scanner client-header $x.xml $o.h; wayland-scanner private-code $x.xml $o.c; done
  gcc -O2 -w -o ../hyprland/fastd fastd.c virtual-keyboard-unstable-v1.c wlr-data-control-unstable-v1.c wlr-screencopy-unstable-v1.c -lwayland-client -lxkbcommon -lpng; gcc -O2 -w -o ../hyprland/vinput2 vinput2.c wlr-vp-protocol.c -lwayland-client -lm
  cp -r "$D/hyprland" "$D/brain"; (cd "$D/brain"; timeout -s INT 90 python3 brain.py "$ORBIT" "$ROOT/dev/fake-acp.mjs" > ../brain.txt 2>&1) &
  cd "$D/hyprland"; timeout -s INT 170 python3 check.py "$ORBIT" > ../hyprland.txt 2>&1; wait; }
gnome() { cd "$D/gnome"; timeout 110 ./go.sh "$ORBIT" "$ROOT/gnome/orbit-baby@userken-arch.github.io" > ../gnome.txt 2>&1; }
kde() { mkdir "$D/kde-run"; cp "$D"/kde/* "$D/stub.mjs" "$D/kde-run"; timeout 110 "$D/kde-run/go.sh" "$ORBIT" > "$D/kde.txt" 2>&1; }
case $what in both|all) hypr & gnome & kde & ;; hyprland) hypr & ;; gnome) gnome & ;; kde) kde & ;; *) echo "which: hyprland, gnome or kde"; exit 2 ;; esac; wait || true
for w in hyprland brain gnome kde; do f=$D/$w.txt; [ -f "$f" ] || continue; echo "$w: $(grep -c ^PASS "$f" || true) passed"; grep -E "^FAIL|^[A-Za-z]*Error|CPU|panel open +[0-9]" "$f" && grep -qE "^FAIL|Error" "$f" && bad=1
  grep -qE "^END|^[0-9]+ passed" "$f" || { echo "$w: didn't finish"; bad=1; }; done
echo "pictures and logs: $D"; exit $bad
