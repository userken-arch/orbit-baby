#!/usr/bin/env python3
"""orb.py — Orbit Baby's always-there orb, as a Wayland layer-shell surface.

Why layer-shell and not a window: Hyprland's `no_focus` also blocks clicks, and with
`follow_mouse = 1` any normal window steals the keyboard when the cursor crosses it.
A layer surface (like waybar) gets pointer input but never keyboard focus, and can be
truly round with a transparent background.

Shows the idle orb and the "working" capsule. The typing panel ("open") is the
Chromium page; this surface hides while it is up. State comes from the server's SSE.

It also stays out of your way (sentinel.py): it watches the bottom band of the screen,
slides along it to the spot that hides the least of what is happening, turns see-through
when everywhere is busy, and leaves during fullscreen. ORBIT_BABY_DODGE=0 turns that off.

Run via server.mjs (it sets LD_PRELOAD for gtk4-layer-shell).
"""
import json, math, os, sys, threading, time, urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import sentinel  # noqa: E402

import gi
gi.require_version("Gtk", "4.0")
gi.require_version("Gtk4LayerShell", "1.0")
from gi.repository import Gtk, Gdk, GLib, Gtk4LayerShell as LS  # noqa: E402
import cairo  # noqa: E402
# The preload has done its job in this process; programs we start (hyprctl, grim) mustn't inherit it: on small
# station hyprctl comes from Nix and can't load Mint's GTK that layer-shell pulls in.
os.environ.pop("LD_PRELOAD", None)

PORT = int(os.environ.get("ORBIT_BABY_PORT", "7474"))
BASE = f"http://127.0.0.1:{PORT}"
MARGIN_BOTTOM = 22
PLAIN = str.maketrans("", "", "*`#")      # one line has no room for Markdown
REDUCE_MOTION = os.environ.get("ORBIT_BABY_REDUCE_MOTION") == "1"
DODGE = os.environ.get("ORBIT_BABY_DODGE", "1") != "0"
LOOK_EVERY = 0.6      # s between looks at the screen while things change under it
LOOK_CALM = 2.0       # ... and once everything under every spot has been still for a while

HUES = {
    "ask":   [(139, 123, 255), (70, 217, 200), (255, 134, 200), (120, 160, 255)],
    "do":    [(70, 217, 200), (120, 235, 170), (139, 123, 255), (80, 190, 255)],
    "error": [(255, 143, 107), (255, 110, 150), (139, 123, 255), (255, 190, 120)],
}
ENERGY = {"idle": 0.2, "hover": 0.35, "working": 0.7, "done": 0.3, "error": 0.25}

CSS = b"""
window, window.background { background: transparent; }
.capsule { background: rgba(14, 16, 32, 0.95); border-radius: 28px; padding: 0 22px 0 8px; }
.now  { color: #eeeaff; font-family: "Adwaita Sans", sans-serif; font-size: 13.5px; }
.goal { color: #9a9cc0; font-family: "Adwaita Sans", sans-serif; font-size: 12px; }
.capsule.bad .now { color: #ff8f6b; }
.act { background: rgba(255, 255, 255, 0.08); color: #eeeaff; border-radius: 14px; padding: 2px 12px; min-height: 26px;
       font-family: "Adwaita Sans", sans-serif; font-size: 12.5px; border: none; box-shadow: none; }
.act:hover { background: rgba(255, 255, 255, 0.16); }
.act.yes { background: rgba(124, 108, 255, 0.55); }
.act.yes:hover { background: rgba(124, 108, 255, 0.75); }
"""


def post(path, body=None):
    def go():
        try:
            req = urllib.request.Request(BASE + path, method="POST", data=json.dumps(body).encode() if body else b"",
                                         headers={"Content-Type": "application/json"})
            urllib.request.urlopen(req, timeout=10).read()
        except Exception as e:  # server down: nothing to do from here
            print("orb: post failed", path, e, flush=True)
    threading.Thread(target=go, daemon=True).start()


class Orb:
    """The drawing: four soft lights drifting inside a sphere. Mood = state."""

    def __init__(self):
        self.t = 0.0
        self.last = time.monotonic()
        self.energy, self.energy_target = 0.2, 0.2
        self.swell, self.swell_target = 1.0, 1.0
        self.sat, self.sat_target = 0.0, 0.0
        self.palette = "ask"
        self.mix = [list(c) for c in HUES["ask"]]

    def mood(self, m):
        self.energy_target = ENERGY.get(m, 0.3)
        self.sat_target = 1.0 if m == "working" else 0.0
        self.palette = "error" if m == "error" else ("do" if m in ("working", "done") else "ask")

    def pulse(self, k=0.2):
        self.energy = min(1.4, self.energy + k)

    def step(self):
        now = time.monotonic()
        dt = min(0.05, now - self.last); self.last = now
        k = lambda rate: 1 - math.exp(-dt * rate)  # noqa: E731
        self.energy += (self.energy_target - self.energy) * k(3)
        self.swell += (self.swell_target - self.swell) * k(10)
        self.sat += (self.sat_target - self.sat) * k(4)
        self.t += dt * (0.35 + self.energy * 1.6) * (0.15 if REDUCE_MOTION else 1)
        for i, tgt in enumerate(HUES[self.palette]):
            for j in range(3):
                self.mix[i][j] += (tgt[j] - self.mix[i][j]) * k(2.5)

    def draw(self, cr, size):
        t, c = self.t, size / 2
        breathe = 1 if REDUCE_MOTION else 1 + math.sin(t * 1.3) * 0.018 * (1 + self.energy)
        r = c * 0.9 * self.swell * breathe

        # soft outer glow (the surface is transparent, so the orb can bloom a little)
        g = cairo.RadialGradient(c, c, r * 0.8, c, c, c)
        R, G, B = self.mix[0]
        g.add_color_stop_rgba(0, R / 255, G / 255, B / 255, 0.28)
        g.add_color_stop_rgba(1, R / 255, G / 255, B / 255, 0)
        cr.set_source(g); cr.paint()

        cr.save()
        cr.arc(c, c, r, 0, 2 * math.pi); cr.clip()
        g = cairo.RadialGradient(c, c * 1.1, 0, c, c, r)
        g.add_color_stop_rgb(0, 0x3a / 255, 0x2f / 255, 0x8f / 255)
        g.add_color_stop_rgb(1, 0x12 / 255, 0x0f / 255, 0x33 / 255)
        cr.set_source(g); cr.paint()

        cr.set_operator(cairo.OPERATOR_SCREEN)
        amp = r * (0.32 + self.energy * 0.22)
        for i, (fx, fy, p) in enumerate([(1.0, 1.3, 0.0), (1.4, 0.9, 2.1), (0.8, 1.7, 4.2), (1.9, 1.1, 1.3)]):
            x = c + math.sin(t * fx + p) * amp
            y = c + math.cos(t * fy + p * 1.3) * amp
            rr = r * (0.75 + 0.12 * math.sin(t * 0.7 + i))
            R, G, B = (v / 255 for v in self.mix[i])
            g = cairo.RadialGradient(x, y, 0, x, y, rr)
            g.add_color_stop_rgba(0, R, G, B, 1 - i * 0.06)
            g.add_color_stop_rgba(0.5, R, G, B, 0.38)
            g.add_color_stop_rgba(1, R, G, B, 0)
            cr.set_source(g); cr.paint()

        cr.set_operator(cairo.OPERATOR_OVER)
        g = cairo.RadialGradient(c, c, r * 0.55, c, c, r)        # rim shade
        g.add_color_stop_rgba(0, 8 / 255, 9 / 255, 22 / 255, 0)
        g.add_color_stop_rgba(1, 8 / 255, 9 / 255, 22 / 255, 0.32)
        cr.set_source(g); cr.paint()
        hx, hy = c - r * 0.38, c - r * 0.45                       # specular highlight
        g = cairo.RadialGradient(hx, hy, 0, hx, hy, r * 0.55)
        g.add_color_stop_rgba(0, 1, 1, 1, 0.5); g.add_color_stop_rgba(1, 1, 1, 1, 0)
        cr.set_source(g); cr.paint()
        R, G, B = (v / 255 for v in self.mix[1])                  # fresnel edge
        g = cairo.RadialGradient(c + r * 0.25, c + r * 0.3, r * 0.6, c, c, r)
        g.add_color_stop_rgba(0, 0.7, 0.67, 1, 0); g.add_color_stop_rgba(1, R, G, B, 0.45)
        cr.set_source(g); cr.paint()

        if self.sat > 0.01:                                        # working: a small moon
            a, sr = t * 2.4, r * 0.72
            cr.set_source_rgba(1, 1, 1, self.sat)
            cr.arc(c + math.cos(a) * sr, c + math.sin(a) * sr, max(1.5, r * 0.09), 0, 2 * math.pi)
            cr.fill()
        cr.restore()


class OrbWindow(Gtk.ApplicationWindow):
    IDLE = 64      # surface size in idle (orb + bloom)
    WORK_ORB = 44

    def __init__(self, app):
        super().__init__(application=app, title="orbit-baby-orb")
        LS.init_for_window(self)
        LS.set_namespace(self, "orbit-baby")
        LS.set_layer(self, LS.Layer.OVERLAY)
        LS.set_anchor(self, LS.Edge.BOTTOM, True)
        self.bottom = MARGIN_BOTTOM - (self.IDLE - 56) // 2
        LS.set_margin(self, LS.Edge.BOTTOM, self.bottom)
        # Placement along the bottom edge: anchored left, the left margin is our x.
        # Until the sentinel has looked once we stay centred by the compositor (no left anchor).
        self.spot, self.mon_w, self.x, self.ghost, self.away = "center", None, None, False, False
        self.alpha = 1.0
        self.hovered = False
        self.last_wh = (self.IDLE, self.IDLE)
        LS.set_keyboard_mode(self, LS.KeyboardMode.NONE)   # never takes keyboard focus
        LS.set_exclusive_zone(self, -1)

        prov = Gtk.CssProvider(); prov.load_from_data(CSS)
        Gtk.StyleContext.add_provider_for_display(Gdk.Display.get_default(), prov, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)

        self.orb = Orb()
        self.area = Gtk.DrawingArea()
        self.area.set_draw_func(self._draw)
        self.now = Gtk.Label(xalign=0, ellipsize=3); self.now.add_css_class("now")
        self.goal = Gtk.Label(xalign=0, ellipsize=3); self.goal.add_css_class("goal")
        self.text = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, valign=Gtk.Align.CENTER)
        self.text.append(self.now); self.text.append(self.goal); self.text.set_hexpand(True)
        # Claude mode's buttons (Stop / Allow, Don't / Next): this is the one bar while Orbit is the face.
        self.acts = Gtk.Box(spacing=6, valign=Gtk.Align.CENTER)
        self.box = Gtk.Box(spacing=12)
        self.box.append(self.area); self.box.append(self.text); self.box.append(self.acts)
        self.set_child(self.box)

        click = Gtk.GestureClick()
        click.connect("pressed", lambda *_: (setattr(self.orb, "swell", 0.92), post("/api/open")))
        self.add_controller(click)
        motion = Gtk.EventControllerMotion()
        motion.connect("enter", lambda *_: self._hover(True))
        motion.connect("leave", lambda *_: self._hover(False))
        self.add_controller(motion)

        self.mode = self.note = None
        self.show_idle()
        self.add_tick_callback(self._tick)

    def _draw(self, _area, cr, w, h):
        # the orb is drawn in a square: centre that square in the area, which is not always square
        size = min(w, h)
        cr.translate((w - size) / 2, (h - size) / 2)
        self.orb.draw(cr, size)

    def _hover(self, on):
        self.hovered = on
        self.orb.swell_target = 1.05 if on else 1.0
        if self.mode == "idle" and not self.note:
            self.orb.mood("hover" if on else "idle")

    def _tick(self, *_):
        self.orb.step(); self.area.queue_draw()
        self._glide()
        return GLib.SOURCE_CONTINUE

    # ---------------------------------------------------------------- staying out of the way
    def snapshot(self):
        """Geometry for the sentinel thread (logical px, relative to the monitor)."""
        if self.mode == "open":
            return None
        w, h = self.get_width() or self.last_wh[0], self.get_height() or self.last_wh[1]
        if not w or not (self.get_visible() or self.away):
            return None
        self.last_wh = (w, h)
        x = self.x if self.x is not None else ((self.mon_w or 0) - w) / 2
        return {"x": x, "w": w, "h": h, "bottom": self.bottom, "hovered": self.hovered}

    def place(self, r):
        """Sentinel verdict → targets; _glide moves there a little each frame."""
        self.mon_w = r.get("mon_w") or self.mon_w
        was_away = self.away
        self.spot, self.ghost, self.away = r["spot"], r["ghost"] and not self.hovered, r["hidden"]
        if was_away and not self.away and self.mode != "open":
            self.set_visible(True)                # fade back in from wherever it was
        return GLib.SOURCE_REMOVE

    def _glide(self):
        if not self.mon_w:
            return
        w = self.get_width() or self.IDLE
        target = sentinel.spot_x(self.spot, self.mon_w, w)
        if self.x is None:                         # first placement: take over from centring
            self.x = (self.mon_w - w) / 2
            LS.set_margin(self, LS.Edge.LEFT, int(self.x))   # before anchoring, or it jumps to x=0
            LS.set_anchor(self, LS.Edge.LEFT, True)
        if abs(target - self.x) > 0.5:
            self.x = target if REDUCE_MOTION else self.x + (target - self.x) * 0.14
            LS.set_margin(self, LS.Edge.LEFT, int(self.x))
        want = 0.0 if self.away else 0.28 if self.ghost else 1.0
        if abs(want - self.alpha) > 0.01:
            self.alpha += (want - self.alpha) * (1 if REDUCE_MOTION else 0.18)
            self.set_opacity(self.alpha)
        # gone means gone: a see-through orb still takes clicks, an "away" one must not
        if self.away and self.alpha < 0.05 and self.get_visible():
            self.set_visible(False)

    def show_idle(self):
        self.set_acts([])
        self.box.remove_css_class("capsule"); self.box.remove_css_class("bad")
        self.text.set_visible(False)
        self.area.set_size_request(self.IDLE, self.IDLE)
        self.set_default_size(self.IDLE, self.IDLE)
        self.set_tooltip_text("Open Orbit (Super+O)")
        self.orb.mood("idle")

    def show_capsule(self):
        self.set_acts([])
        self.box.add_css_class("capsule")
        self.text.set_visible(True)
        self.area.set_size_request(self.WORK_ORB, 56)
        self.box.set_size_request(420, 56)
        self.set_default_size(1, 1)        # shrink to the capsule, not the idle surface

    def set_acts(self, buttons):
        """buttons: [(label, css, path, body)] posted to the server when pressed."""
        while (c := self.acts.get_first_child()) is not None:
            self.acts.remove(c)
        for label, css, path, body in buttons:
            b = Gtk.Button(label=label); b.add_css_class("act")
            if css: b.add_css_class(css)
            b.connect("clicked", lambda _b, p=path, d=body: post(p, d))
            self.acts.append(b)
        self.acts.set_visible(bool(buttons))

    def show_note(self, note):
        """Claude mode with the panel closed: what Claude said or is doing, and the buttons for it."""
        self.show_capsule()
        self.box.remove_css_class("bad")
        who = note.get("who")
        reply = who == "claude"
        self.now.set_text(" ".join(note.get("text", "").translate(PLAIN).split()))
        sub = {"ask": "Claude Code is asking", "wait": "Press Next when you're ready"}.get(who)
        self.goal.set_text("Claude answered. Click to read." if reply else sub or " ".join(str(note.get("said") or "Claude Code is working").translate(PLAIN).split()))
        nid = note.get("id")
        self.set_acts([("Allow", "yes", "/api/claude/answer", {"id": nid, "allow": True}), ("Don't", None, "/api/claude/answer", {"id": nid, "allow": False})] if who == "ask"
                      else [("Next", "yes", "/api/claude/next", {"id": nid}), ("Stop", None, "/api/claude/stop", None)] if who == "wait"
                      else [] if reply else [("Stop", None, "/api/claude/stop", None)])
        self.set_tooltip_text("Open the chat (Super+O)")
        self.orb.mood("done" if reply else "working")
        self.orb.pulse(0.3)

    def show_work(self, task):
        self.show_capsule()
        status = task.get("status")
        steps = task.get("steps") or []
        last = steps[-1]["label"] if steps else None
        now = {
            "planning": "Working out the steps…",
            "running": (last[:1].upper() + last[1:] + "…") if last else "Starting…",
            "done": task.get("summary") or f"Done in {task.get('total_s', '?')} s",
            "failed": task.get("error") or "Couldn't finish.",
            "stopped": "Stopped.",
        }.get(status, status or "")
        sub = task.get("goal", "")
        if status == "done":
            sub = f"Done in {task.get('total_s', '?')} s · {sub}"
        elif status in ("failed", "stopped"):
            sub = "Click to see what happened"
        if task.get("waiting") and status in ("planning", "running"):
            now = f"Waiting for the model ({task['waiting']} s)…"
        elif task.get("slow") and status == "running":
            sub = "Still waiting. Is fastagent's bar asking you something?"
        self.now.set_text(now); self.goal.set_text(sub)
        bad = status in ("failed", "stopped")
        (self.box.add_css_class if bad else self.box.remove_css_class)("bad")
        self.set_tooltip_text({"done": "Dismiss", "failed": "Show what happened", "stopped": "Show what happened"}.get(status, "Click to stop"))
        self.orb.mood("done" if status == "done" else "error" if bad else "working")
        if status == "running":
            self.orb.pulse(0.2)

    def apply(self, s):
        mode = s.get("mode")
        note = (s.get("claude") or {}).get("note") if mode == "idle" else None
        if mode == "open":
            self.set_visible(False)
        else:
            if mode == "working" and s.get("task"):
                self.show_work(s["task"])
            elif note:
                if note != self.note:
                    self.show_note(note)
            elif mode == "idle" and (self.mode != "idle" or self.note):
                self.box.set_size_request(-1, -1)
                self.show_idle()
            self.set_visible(not (self.away and self.alpha < 0.05))
        self.mode, self.note = mode, note
        return GLib.SOURCE_REMOVE


def listen(win):
    while True:
        try:
            with urllib.request.urlopen(BASE + "/api/events", timeout=None) as r:
                for raw in r:
                    line = raw.decode("utf-8", "replace").strip()
                    if line.startswith("data:"):
                        GLib.idle_add(win.apply, json.loads(line[5:]))
        except Exception:
            time.sleep(1)


def watch(win):
    """Look at the screen a couple of times a second and tell the window where to be."""
    sent = sentinel.Sentinel()
    pause, last = LOOK_EVERY, "center"
    while True:
        time.sleep(pause)
        snap = {}
        done = threading.Event()

        def get():
            snap["v"] = win.snapshot(); done.set()
            return GLib.SOURCE_REMOVE
        GLib.idle_add(get)
        if not done.wait(2) or not snap.get("v"):
            continue
        try:
            r = sent.tick(snap["v"], time.monotonic())
        except Exception as e:                 # no grim, no hyprctl, odd monitor: just stay put
            print("orb: sentinel", e, flush=True)
            time.sleep(5)
            continue
        pause = LOOK_CALM if r.get("calm") or r.get("hidden") else LOOK_EVERY
        verdict = ("away" if r["hidden"] else r["spot"]) + (" (ghost)" if r["ghost"] else "")
        if verdict != last:                    # one line per decision, for the server log
            print(f"orb: {last} -> {verdict}  costs {r.get('costs')}", flush=True)
            last = verdict
        GLib.idle_add(win.place, r)


def main():
    app = Gtk.Application(application_id="local.orbitbaby.Orb")

    def activate(a):
        win = OrbWindow(a)
        win.present()
        threading.Thread(target=listen, args=(win,), daemon=True).start()
        if DODGE:
            threading.Thread(target=watch, args=(win,), daemon=True).start()

    app.connect("activate", activate)
    app.run([])


if __name__ == "__main__":
    main()
