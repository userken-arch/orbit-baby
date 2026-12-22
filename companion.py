#!/usr/bin/env python3
"""companion.py — Orbit Baby as a little anime companion that lives with your pointer.

Orbi is a chibi spirit with the orb's colours in her hair and the orb itself as a brooch.
She follows the pointer around the screen on a slack leash, looks at whatever you are
pointing at, and keeps out of your way: she perches where she hides the least (eyes in
companion_eyes.py, choice in companion_brain.py), hops aside when the pointer rushes at her,
and holds still when you reach for her slowly, so she can be clicked.

  left click     open Orbit (while working: stop; when done: dismiss), as the orb did
  right click    curiosity on/off: when on, she peeks at what you point at and says something
                 about it (a small crop around the pointer goes to the answer model, only
                 after the pointer has rested on something; off by default)

How it is drawn: one transparent layer-shell surface over the whole monitor (overlay layer,
no keyboard, ignores exclusive zones). Its input region is only her body and her speech
bubble, so the rest of the screen gets every click as if she weren't there. Moving her is
moving a widget inside that surface: no surface reconfigures, smooth at the monitor's rate.

Pointer and window facts come straight from Hyprland's socket (~120 Hz). She leaves during
fullscreen, dozes off when the pointer has been still for a while, and wakes when it moves.

Env: ORBIT_BABY_COMPANION_SCALE (default 0.8), ORBIT_BABY_CURIOUS=1 (start curious),
ORBIT_BABY_REDUCE_MOTION=1. Run via server.mjs (it sets LD_PRELOAD for gtk4-layer-shell).
"""
import base64, json, math, os, random, socket, subprocess, sys, threading, time, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import companion_brain as B  # noqa: E402

import gi
gi.require_version("Gtk", "4.0")
gi.require_version("Gdk", "4.0")
gi.require_version("Gtk4LayerShell", "1.0")
from gi.repository import Gtk, Gdk, GLib, Gtk4LayerShell as LS  # noqa: E402
import capsule_ui  # noqa: E402  the question before risky actions, and the target highlight
import cairo  # noqa: E402

PORT = int(os.environ.get("ORBIT_BABY_PORT", "7474"))
BASE = f"http://127.0.0.1:{PORT}"
S = float(os.environ.get("ORBIT_BABY_COMPANION_SCALE", "0.8"))
REDUCE_MOTION = os.environ.get("ORBIT_BABY_REDUCE_MOTION") == "1"
UW, UH = 190, 214                  # drawing units (her box at scale 1)
AW, AH = int(UW * S), int(UH * S)  # widget px
FOOT_W, FOOT_H = 118 * S, 168 * S  # what she actually covers (for the brain and the input region)
SLEEPY_AFTER, ASLEEP_AFTER = 40.0, 60.0
PEEK_REST, PEEK_EVERY = 1.3, 9.0

VIOLET, LAGOON, ROSE, SKY = (139, 123, 255), (70, 217, 200), (255, 134, 200), (120, 160, 255)
EMBER = (255, 143, 107)
GLOW = {"idle": VIOLET, "working": LAGOON, "done": (120, 235, 170), "error": EMBER}

CSS = b"""
window, window.background { background: transparent; }
.bubble { background: rgba(14, 16, 32, 0.94); border-radius: 16px; padding: 8px 13px;
          border: 1px solid rgba(139, 123, 255, 0.45); }
.bubble.bad { border-color: rgba(255, 143, 107, 0.6); }
.bubble .now  { color: #eeeaff; font-family: "Adwaita Sans", sans-serif; font-size: 13px; }
.bubble .goal { color: #9a9cc0; font-family: "Adwaita Sans", sans-serif; font-size: 11.5px; }
.bubble.bad .now { color: #ff8f6b; }
"""


def rgb(c, a=1.0):
    return (c[0] / 255, c[1] / 255, c[2] / 255, a)


def post(path, body=b"", done=None):
    def go():
        try:
            req = urllib.request.Request(BASE + path, method="POST", data=body,
                                         headers={"Content-Type": "application/json"})
            out = urllib.request.urlopen(req, timeout=20).read()
            if done:
                GLib.idle_add(done, json.loads(out or b"{}"))
        except Exception as e:
            print("companion: post failed", path, e, flush=True)
    threading.Thread(target=go, daemon=True).start()


# ------------------------------------------------------------------ Hyprland
def hypr(cmd):
    p = f"{os.environ['XDG_RUNTIME_DIR']}/hypr/{os.environ['HYPRLAND_INSTANCE_SIGNATURE']}/.socket.sock"
    s = socket.socket(socket.AF_UNIX)
    s.settimeout(1)
    try:
        s.connect(p); s.sendall(b"j/" + cmd.encode())
        data = b""
        while True:
            c = s.recv(65536)
            if not c:
                break
            data += c
    finally:
        s.close()
    return json.loads(data or b"null")


class Desk:
    """What Hyprland says, refreshed in a thread: pointer ~120 Hz, the rest a few times a second."""

    def __init__(self):
        self.cursor = None            # global logical px
        self.mons = []
        self.fullscreen = False
        self.ok = True

    def run(self):
        n = 0
        while True:
            try:
                c = hypr("cursorpos")
                self.cursor = (c["x"], c["y"], time.monotonic())
                if n % 50 == 0:
                    ms = hypr("monitors")
                    self.mons = [{"name": m["name"], "x": m["x"], "y": m["y"],
                                  "w": round(m["width"] / (m.get("scale") or 1)),
                                  "h": round(m["height"] / (m.get("scale") or 1))} for m in ms]
                if n % 4 == 0:
                    w = hypr("activewindow") or {}
                    fs = w.get("fullscreen")
                    self.fullscreen = fs is True or (isinstance(fs, int) and fs >= 2)
                self.ok = True
            except Exception as e:
                if self.ok:
                    print("companion: hyprland", e, flush=True)
                self.ok = False
                time.sleep(1)
            n += 1
            time.sleep(1 / 120)

    def monitor_at(self, x, y):
        for m in self.mons:
            if m["x"] <= x < m["x"] + m["w"] and m["y"] <= y < m["y"] + m["h"]:
                return m
        return self.mons[0] if self.mons else None


# ------------------------------------------------------------------ eyes (separate process)
class Eyes:
    """Feeds companion_eyes.py with where to look; hands its replies to the main thread."""

    def __init__(self, win):
        self.win = win
        self.proc = None

    def run(self):
        while True:
            try:
                if not self.proc or self.proc.poll() is not None:
                    self.proc = subprocess.Popen([sys.executable, "-I", os.path.join(HERE, "companion_eyes.py")],
                                                 stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, bufsize=1)
                req = self.win.eyes_request
                if not req:
                    time.sleep(0.2); continue
                t0 = time.monotonic()
                self.proc.stdin.write(json.dumps(req) + "\n"); self.proc.stdin.flush()
                r = json.loads(self.proc.stdout.readline() or "{}")
                if r.get("error"):
                    print("companion: eyes", r["error"], flush=True); time.sleep(3)
                elif r:
                    GLib.idle_add(self.win.see, r, req["mon"])
                time.sleep(max(0.0, 0.12 - (time.monotonic() - t0)))
            except Exception as e:
                print("companion: eyes", e, flush=True)
                time.sleep(2)


# ------------------------------------------------------------------ springs
class Spring:
    def __init__(self, k, damp, v=0.0):
        self.k, self.d, self.x, self.v = k, damp, v, 0.0

    def step(self, target, dt):
        a = self.k * (target - self.x) - self.d * self.v
        self.v += a * dt; self.x += self.v * dt
        return self.x


# ------------------------------------------------------------------ Orbi
class Orbi:
    """The character: drawing + face. All in units of a 190×214 box, head centre (95, 84)."""

    def __init__(self):
        self.t = 0.0
        self.blink = 1.0                       # eye openness
        self.next_blink = 2.0
        self.look = (0.0, 0.0)                 # -1..1 gaze direction
        self.face = "neutral"                  # neutral happy focus oops surprised sleepy sleep talk
        self.lean = 0.0
        self.hair = Spring(70, 7)
        self.ahoge = Spring(110, 6)
        self.squash = Spring(160, 12, 1.0)
        self.swell = 1.0
        self.glow = list(VIOLET)
        self.glow_target = VIOLET
        self.wave = 0.0
        self.talk_until = 0.0
        self.working = 0.0                     # 0..1, fades the orbiting moon in

    def step(self, dt, vel):
        self.t += dt
        vx, vy = vel
        self.lean += (max(-0.32, min(0.32, vx / 2600)) - self.lean) * (1 - math.exp(-dt * 8))
        self.hair.step(max(-0.5, min(0.5, -vx / 1800)), dt)
        self.ahoge.step(max(-0.7, min(0.7, -vx / 1300 + vy / 2400)), dt)
        self.squash.step(1.0 + max(-0.12, min(0.12, -vy / 9000)), dt)
        self.swell += (1.0 - self.swell) * (1 - math.exp(-dt * 10))
        for j in range(3):
            self.glow[j] += (self.glow_target[j] - self.glow[j]) * (1 - math.exp(-dt * 3))
        # blinking: quick close/open every few seconds (not while asleep)
        if self.face in ("sleep",):
            self.blink = max(0.0, self.blink - dt * 6)
        else:
            self.next_blink -= dt
            if self.next_blink <= 0:
                ph = -self.next_blink
                self.blink = abs(1 - ph / 0.07) if ph < 0.14 else 1.0
                if ph >= 0.14:
                    self.next_blink = random.uniform(2.2, 5.5) if random.random() > 0.2 else 0.25
            if self.face == "sleepy":
                self.blink = min(self.blink, 0.42 + 0.08 * math.sin(self.t * 1.5))
        self.wave = max(0.0, self.wave - dt)

    # ------------------------------------------------------------ drawing
    def draw(self, cr, alpha):
        t = self.t
        cr.push_group()
        bob = 0 if REDUCE_MOTION else math.sin(t * 2.1) * 3.2
        if self.face == "sleep":
            bob = math.sin(t * 0.9) * 2 + 6
        cx, cy = 95, 84 + bob
        lx, ly = self.look

        # aura
        g = cairo.RadialGradient(95, 140 + bob, 6, 95, 140 + bob, 92)
        g.add_color_stop_rgba(0, *rgb(self.glow, 0.30))
        g.add_color_stop_rgba(1, *rgb(self.glow, 0.0))
        cr.set_source(g); cr.paint()

        cr.save()
        # lean and squash around her middle
        cr.translate(95, 130 + bob); cr.rotate(self.lean)
        sq = self.squash.x
        cr.scale((1 / sq) ** 0.5 * self.swell, sq * self.swell)
        cr.translate(-95, -(130 + bob))

        self._back_hair(cr, cx, cy)
        self._body(cr, cx, cy)
        tilt = lx * 0.10 + self.hair.x * 0.15
        cr.save()
        cr.translate(cx, cy + 30); cr.rotate(tilt); cr.translate(-cx, -(cy + 30))
        self._face(cr, cx, cy, lx, ly)
        self._front_hair(cr, cx, cy, lx)
        cr.restore()
        self._arms(cr, cx, cy)
        cr.restore()
        self._extras(cr, cx, cy)
        cr.pop_group_to_source()
        cr.paint_with_alpha(alpha)

    def _hair_grad(self, y0, y1):
        g = cairo.LinearGradient(0, y0, 0, y1)
        g.add_color_stop_rgb(0, 0.36, 0.30, 0.82)
        g.add_color_stop_rgb(0.55, *rgb(VIOLET)[:3])
        g.add_color_stop_rgb(1, *rgb(LAGOON)[:3])
        return g

    def _back_hair(self, cr, cx, cy):
        sw = self.hair.x * 14
        cr.new_path()
        cr.move_to(cx - 44, cy - 10)
        cr.curve_to(cx - 50, cy - 60, cx + 50, cy - 60, cx + 44, cy - 10)
        cr.curve_to(cx + 52, cy + 22, cx + 50 + sw, cy + 46, cx + 40 + sw, cy + 62)
        cr.line_to(cx + 30 + sw, cy + 50)
        cr.curve_to(cx + 22, cy + 46, cx - 22, cy + 46, cx - 30 + sw, cy + 50)
        cr.line_to(cx - 40 + sw, cy + 62)
        cr.curve_to(cx - 50 + sw, cy + 46, cx - 52, cy + 22, cx - 44, cy - 10)
        cr.close_path()
        cr.set_source(self._hair_grad(cy - 50, cy + 62)); cr.fill_preserve()
        cr.set_source_rgba(0.2, 0.16, 0.5, 0.6); cr.set_line_width(1.2); cr.stroke()

    def _body(self, cr, cx, cy):
        wob = 0 if REDUCE_MOTION else math.sin(self.t * 3.2)
        top = cy + 34
        cr.new_path()
        cr.move_to(cx - 15, top)
        cr.curve_to(cx - 26, top + 18, cx - 34, top + 40, cx - 36, top + 62)
        # wavy spirit hem
        for i in range(4):
            x0 = cx - 36 + i * 18
            cr.curve_to(x0 + 4, top + 70 + wob * (2 if i % 2 else -2), x0 + 14, top + 70 - wob * 2, x0 + 18, top + 62)
        cr.curve_to(cx + 34, top + 40, cx + 26, top + 18, cx + 15, top)
        cr.close_path()
        g = cairo.LinearGradient(0, top, 0, top + 70)
        g.add_color_stop_rgb(0, 0.13, 0.12, 0.30)
        g.add_color_stop_rgb(1, 0.08, 0.07, 0.20)
        cr.set_source(g); cr.fill_preserve()
        cr.set_source_rgba(*rgb(VIOLET, 0.75)); cr.set_line_width(1.6); cr.stroke()
        # collar
        cr.move_to(cx - 15, top + 1); cr.curve_to(cx - 6, top + 10, cx + 6, top + 10, cx + 15, top + 1)
        cr.set_source_rgba(0.93, 0.91, 1, 0.9); cr.set_line_width(2.2); cr.stroke()
        # the orb brooch: her heart, the old orb
        bx, by, br = cx, top + 24, 7.5
        pulse = 1 + 0.08 * math.sin(self.t * (6 if self.working > 0.5 else 2))
        g = cairo.RadialGradient(bx, by, 0, bx, by, br * 2.6 * pulse)
        g.add_color_stop_rgba(0, *rgb(self.glow, 0.55)); g.add_color_stop_rgba(1, *rgb(self.glow, 0))
        cr.set_source(g); cr.arc(bx, by, br * 2.6 * pulse, 0, 2 * math.pi); cr.fill()
        g = cairo.RadialGradient(bx - 2, by - 2, 0, bx, by, br)
        g.add_color_stop_rgb(0, 1, 1, 1); g.add_color_stop_rgb(0.35, *rgb(self.glow)[:3]); g.add_color_stop_rgb(1, 0.2, 0.17, 0.5)
        cr.set_source(g); cr.arc(bx, by, br, 0, 2 * math.pi); cr.fill()
        if self.working > 0.02:                    # the orb's moon, now circling her
            a = self.t * 3.2
            mx, my = cx + math.cos(a) * 46, top + 30 + math.sin(a) * 14
            cr.set_source_rgba(1, 1, 1, self.working * (0.55 + 0.45 * (math.sin(a) > 0)))
            cr.arc(mx, my, 3.4, 0, 2 * math.pi); cr.fill()

    def _arms(self, cr, cx, cy):
        """Tucked in at rest, a wave when greeted, busy little hands while working."""
        top = cy + 34
        for side in (-1, 1):
            a = 0.35                                   # swing outward from hanging straight down
            if self.wave > 0 and side == 1:
                a = 2.5 + math.sin(self.t * 16) * 0.35
            elif self.working > 0.5:
                a = 0.6 + math.sin(self.t * 7 + side * 1.7) * 0.25
            cr.save()
            cr.translate(cx + side * (24 if a < 1 else 28), top + 14)
            cr.scale(side, 1)                          # left arm = the right one, mirrored
            cr.rotate(-a)
            cr.new_path(); cr.save(); cr.translate(0, 9); cr.scale(1, 2.0); cr.arc(0, 0, 5.6, 0, 2 * math.pi); cr.restore()
            cr.set_source_rgb(0.15, 0.14, 0.34); cr.fill_preserve()
            cr.set_source_rgba(*rgb(VIOLET, 0.6)); cr.set_line_width(1.1); cr.stroke()
            cr.arc(0, 21, 4.4, 0, 2 * math.pi); cr.set_source_rgb(1, 0.9, 0.85); cr.fill()
            cr.restore()

    def _face(self, cr, cx, cy, lx, ly):
        # head
        cr.save(); cr.translate(cx, cy + 2); cr.scale(1.0, 0.93)
        cr.arc(0, 0, 40, 0, 2 * math.pi); cr.restore()
        g = cairo.RadialGradient(cx - 8, cy - 8, 8, cx, cy + 4, 46)
        g.add_color_stop_rgb(0, 1.0, 0.94, 0.90); g.add_color_stop_rgb(1, 0.98, 0.84, 0.80)
        cr.set_source(g); cr.fill()
        fx, fy = lx * 5, ly * 3.5                 # features shift: she turns towards what she looks at
        # blush
        for side in (-1, 1):
            cr.save(); cr.translate(cx + side * 23 + fx, cy + 15 + fy); cr.scale(1.6, 0.85)
            cr.arc(0, 0, 5.5, 0, 2 * math.pi); cr.restore()
            cr.set_source_rgba(1, 0.48, 0.62, 0.42 if self.face != "oops" else 0.25); cr.fill()
        # eyes
        for side in (-1, 1):
            self._eye(cr, cx + side * 15.5 + fx, cy + 4 + fy, side, lx, ly)
        # mouth
        self._mouth(cr, cx + fx * 0.8, cy + 22 + fy)

    def _eye(self, cr, ex, ey, side, lx, ly):
        f = self.face
        cr.set_line_cap(cairo.LINE_CAP_ROUND)
        dark = (0.17, 0.11, 0.30)
        if f == "happy":                          # ^ ^
            cr.move_to(ex - 8, ey + 3); cr.curve_to(ex - 4, ey - 7, ex + 4, ey - 7, ex + 8, ey + 3)
            cr.set_source_rgb(*dark); cr.set_line_width(3); cr.stroke(); return
        if f == "oops":                           # > <
            d = side * -1
            cr.move_to(ex - 7 * d, ey - 6); cr.line_to(ex + 6 * d, ey); cr.line_to(ex - 7 * d, ey + 6)
            cr.set_source_rgb(*dark); cr.set_line_width(3); cr.stroke(); return
        op = self.blink
        if f == "surprised":
            op = max(op, 1.12)
        if op < 0.16:                              # closed: a soft curve
            cr.move_to(ex - 8, ey + 1); cr.curve_to(ex - 4, ey + 5, ex + 4, ey + 5, ex + 8, ey + 1)
            cr.set_source_rgb(*dark); cr.set_line_width(2.6); cr.stroke(); return
        rx, ry = 10.2, 13.6 * op
        cy0 = ey + 13.6 * (1 - op) * 0.5
        # white
        cr.save(); cr.translate(ex, cy0); cr.scale(rx, ry); cr.arc(0, 0, 1, 0, 2 * math.pi); cr.restore()
        cr.set_source_rgb(1, 1, 1); cr.fill_preserve()
        cr.save(); cr.clip()
        # iris + pupil, following the gaze
        ix, iy = ex + lx * 3.4, cy0 + ly * 3.4 + 1
        g = cairo.LinearGradient(0, iy - 11, 0, iy + 10)
        g.add_color_stop_rgb(0, 0.22, 0.15, 0.55)
        g.add_color_stop_rgb(0.55, *rgb(VIOLET)[:3])
        g.add_color_stop_rgb(1, *rgb(ROSE if self.face != "focus" else LAGOON)[:3])
        cr.save(); cr.translate(ix, iy); cr.scale(8.2, 11.2); cr.arc(0, 0, 1, 0, 2 * math.pi); cr.restore()
        cr.set_source(g); cr.fill()
        ps = 0.75 if self.face == "surprised" else 1.0
        cr.save(); cr.translate(ix, iy + 0.5); cr.scale(3.4 * ps, 5.0 * ps); cr.arc(0, 0, 1, 0, 2 * math.pi); cr.restore()
        cr.set_source_rgb(0.08, 0.05, 0.16); cr.fill()
        cr.set_source_rgba(1, 1, 1, 0.95); cr.arc(ix - 2.6, iy - 4.2, 2.6, 0, 2 * math.pi); cr.fill()
        cr.set_source_rgba(1, 1, 1, 0.8); cr.arc(ix + 2.4, iy + 3.4, 1.3, 0, 2 * math.pi); cr.fill()
        if self.face == "sleepy":                  # heavy lids
            cr.rectangle(ex - 12, cy0 - ry - 2, 24, ry * 0.9)
            cr.set_source_rgb(0.98, 0.86, 0.82); cr.fill()
        cr.restore()
        # upper lash with a little outward flick
        top = cy0 - ry
        if self.face == "sleepy":
            top = cy0 - ry + ry * 0.9
        cr.move_to(ex - side * 10, top + 4)
        cr.curve_to(ex - side * 5, top - 1.5, ex + side * 5, top - 1.5, ex + side * 11.5, top + 3)
        cr.line_to(ex + side * 14, top + 0.5)
        cr.set_source_rgb(*dark); cr.set_line_width(2.8); cr.stroke()

    def _mouth(self, cr, mx, my):
        f = self.face
        talking = time.monotonic() < self.talk_until
        cr.set_line_cap(cairo.LINE_CAP_ROUND)
        cr.set_source_rgb(0.45, 0.18, 0.28)
        if talking or f == "talk":
            o = 1.5 + 2.2 * abs(math.sin(self.t * 13))
            cr.save(); cr.translate(mx, my + 1); cr.scale(3.4, o); cr.arc(0, 0, 1, 0, 2 * math.pi); cr.restore()
            cr.set_source_rgb(0.62, 0.22, 0.32); cr.fill(); return
        if f == "surprised":
            cr.save(); cr.translate(mx, my + 1); cr.scale(2.6, 3.4); cr.arc(0, 0, 1, 0, 2 * math.pi); cr.restore()
            cr.set_source_rgb(0.62, 0.22, 0.32); cr.fill(); return
        if f == "happy":                          # ω
            cr.move_to(mx - 5, my - 1); cr.curve_to(mx - 4, my + 3, mx - 0.5, my + 3, mx, my)
            cr.curve_to(mx + 0.5, my + 3, mx + 4, my + 3, mx + 5, my - 1)
            cr.set_line_width(1.8); cr.stroke(); return
        if f == "oops":
            cr.move_to(mx - 4, my + 1); cr.curve_to(mx - 1.5, my - 2, mx + 1.5, my + 3, mx + 4, my)
            cr.set_line_width(1.6); cr.stroke(); return
        if f == "sleep":
            cr.save(); cr.translate(mx, my + 1); cr.scale(2.0, 1.6); cr.arc(0, 0, 1, 0, 2 * math.pi); cr.restore()
            cr.fill(); return
        w = 3.2 if f == "focus" else 4.2
        cr.move_to(mx - w, my); cr.curve_to(mx - w / 2, my + 2.6, mx + w / 2, my + 2.6, mx + w, my)
        cr.set_line_width(1.7); cr.stroke()

    def _front_hair(self, cr, cx, cy, lx):
        sw = self.hair.x
        g = self._hair_grad(cy - 50, cy + 30)
        # crown + bangs: pointed strands across the forehead
        cr.new_path()
        cr.move_to(cx - 43, cy + 2)
        cr.curve_to(cx - 48, cy - 44, cx - 14, cy - 54, cx + 2, cy - 50)
        cr.curve_to(cx + 26, cy - 52, cx + 50, cy - 38, cx + 43, cy + 2)
        tips = [(-34, -6), (-24, -18), (-13, -10), (-3, -22), (8, -9), (19, -19), (30, -8)]
        prev = (cx + 43, cy + 2)
        for tx, ty in reversed(tips):
            x, y = cx + tx + lx * 2 + sw * 4, cy + ty
            mxp, myp = (prev[0] + x) / 2, min(prev[1], y) - 10
            cr.curve_to(mxp, myp, mxp, myp, x, y)
            prev = (x, y)
        cr.curve_to(cx - 40, cy - 14, cx - 40, cy - 14, cx - 43, cy + 2)
        cr.close_path()
        cr.set_source(g); cr.fill_preserve()
        cr.set_source_rgba(0.2, 0.16, 0.5, 0.55); cr.set_line_width(1.1); cr.stroke()
        # side locks framing the face, swaying with her motion
        for side in (-1, 1):
            bx = cx + side * 40
            cr.new_path()
            cr.move_to(bx - side * 4, cy - 20)
            cr.curve_to(bx + side * 6, cy + 4, bx + side * 2 + sw * 10, cy + 26, bx - side * 2 + sw * 16, cy + 42)
            cr.curve_to(bx - side * 8 + sw * 8, cy + 24, bx - side * 10, cy + 2, bx - side * 10, cy - 16)
            cr.close_path()
            cr.set_source(g); cr.fill()
        # shine on the hair
        cr.set_source_rgba(1, 1, 1, 0.28); cr.set_line_width(3); cr.set_line_cap(cairo.LINE_CAP_ROUND)
        cr.arc(cx - 6, cy - 6, 38, math.radians(205), math.radians(245)); cr.stroke()
        # ahoge with a tiny glowing orb at its tip
        a = self.ahoge.x
        x0, y0 = cx + 4, cy - 48
        tx, ty = x0 + 10 + a * 22, y0 - 26 + abs(a) * 6
        cr.move_to(x0 - 3, y0 + 2)
        cr.curve_to(x0 - 2, y0 - 14, tx - 12, ty + 4, tx, ty)
        cr.curve_to(tx - 8, ty + 8, x0 + 4, y0 - 10, x0 + 4, y0 + 2)
        cr.set_source(g); cr.fill()
        gg = cairo.RadialGradient(tx, ty, 0, tx, ty, 9)
        gg.add_color_stop_rgba(0, *rgb(self.glow, 0.9)); gg.add_color_stop_rgba(1, *rgb(self.glow, 0))
        cr.set_source(gg); cr.arc(tx, ty, 9, 0, 2 * math.pi); cr.fill()
        cr.set_source_rgba(1, 1, 1, 0.95); cr.arc(tx, ty, 2.4, 0, 2 * math.pi); cr.fill()

    def _extras(self, cr, cx, cy):
        t = self.t
        if self.face == "oops":                    # sweat drop
            x, y = cx + 38, cy - 18 + (t * 14) % 6
            cr.move_to(x, y - 7); cr.curve_to(x + 5, y, x + 4, y + 5, x, y + 5); cr.curve_to(x - 4, y + 5, x - 5, y, x, y - 7)
            cr.set_source_rgba(0.6, 0.85, 1, 0.9); cr.fill()
        if self.face == "sleep":                   # z z z
            cr.select_font_face("Adwaita Sans", cairo.FONT_SLANT_NORMAL, cairo.FONT_WEIGHT_BOLD)
            for i in range(3):
                ph = (t * 0.45 + i / 3) % 1
                cr.set_font_size(9 + ph * 9)
                cr.move_to(cx + 34 + ph * 22, cy - 34 - ph * 36)
                cr.set_source_rgba(0.93, 0.91, 1, 0.85 * math.sin(ph * math.pi)); cr.show_text("z")
        if self.face == "surprised":               # !
            cr.select_font_face("Adwaita Sans", cairo.FONT_SLANT_NORMAL, cairo.FONT_WEIGHT_BOLD)
            cr.set_font_size(20); cr.move_to(cx + 40, cy - 40)
            cr.set_source_rgba(1, 0.86, 0.4, 0.95); cr.show_text("!")
        if self.face == "talk" or time.monotonic() < self.talk_until:   # sparkle of curiosity
            for i in range(2):
                ph = (t * 0.8 + i * 0.5) % 1
                s = 4 * math.sin(ph * math.pi)
                x, y = cx - 44 + i * 6, cy - 40 + i * 14
                cr.move_to(x, y - s); cr.line_to(x + s * 0.3, y - s * 0.3); cr.line_to(x + s, y); cr.line_to(x + s * 0.3, y + s * 0.3)
                cr.line_to(x, y + s); cr.line_to(x - s * 0.3, y + s * 0.3); cr.line_to(x - s, y); cr.line_to(x - s * 0.3, y - s * 0.3)
                cr.close_path(); cr.set_source_rgba(1, 0.95, 0.6, 0.9); cr.fill()


# ------------------------------------------------------------------ the window
class CompanionWindow(Gtk.ApplicationWindow):
    def __init__(self, app, desk):
        super().__init__(application=app, title="orbit-baby-companion")
        self.desk = desk
        LS.init_for_window(self)
        LS.set_namespace(self, "orbit-baby")
        LS.set_layer(self, LS.Layer.OVERLAY)
        for e in (LS.Edge.TOP, LS.Edge.BOTTOM, LS.Edge.LEFT, LS.Edge.RIGHT):
            LS.set_anchor(self, e, True)
        LS.set_keyboard_mode(self, LS.KeyboardMode.NONE)
        LS.set_exclusive_zone(self, -1)

        prov = Gtk.CssProvider(); prov.load_from_data(CSS)
        Gtk.StyleContext.add_provider_for_display(Gdk.Display.get_default(), prov, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)

        self.fixed = Gtk.Fixed()
        self.set_child(self.fixed)
        self.area = Gtk.DrawingArea()
        self.area.set_size_request(AW, AH)
        self.area.set_draw_func(self._draw)
        self.fixed.put(self.area, 0, 0)

        self.now = Gtk.Label(xalign=0, wrap=True, max_width_chars=34); self.now.add_css_class("now")
        self.goal = Gtk.Label(xalign=0, ellipsize=3, max_width_chars=40); self.goal.add_css_class("goal")
        self.bubble = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=2)
        self.bubble.add_css_class("bubble")
        self.ask = capsule_ui.ask_row()
        self.bubble.append(self.now); self.bubble.append(self.goal); self.bubble.append(self.ask)
        self.hl = None                        # capsule_ui.Highlight, set by main()
        self.bubble.set_visible(False)
        self.fixed.put(self.bubble, 0, 0)
        self.bubble_until = 0.0
        self.bubble_xy = None

        self.orbi = Orbi()
        self.ptr = B.Pointer()
        self.brain = B.Brain(FOOT_W, FOOT_H)
        self.busy = B.BusyMap()
        self.mon = None                       # Hyprland monitor she is on
        self.pos = None                       # her centre, monitor px
        self.vel = [0.0, 0.0]
        self.target = None
        self.mood = "follow"
        self.ghost = False
        self.alpha = 0.0
        self.hovered = False
        self.mode, self.task = "idle", None
        self.last_decide = 0.0
        self.last = time.monotonic()
        self.prev_rect = None
        self.region_key = None
        self.eyes_request = None
        self.curious = os.environ.get("ORBIT_BABY_CURIOUS") == "1"
        self.peeked_at, self.peek_xy, self.peeking = -1e9, None, False
        self.glance, self.glance_until, self.next_glance = None, 0.0, 6.0
        self.surprised_until = 0.0
        self.awake_face = "neutral"

        click = Gtk.GestureClick(button=0)
        click.connect("pressed", self._click)
        self.area.add_controller(click)
        bclick = Gtk.GestureClick()
        bclick.connect("pressed", lambda *_: post("/api/open"))
        self.bubble.add_controller(bclick)
        motion = Gtk.EventControllerMotion()
        motion.connect("enter", lambda *_: self._hover(True))
        motion.connect("leave", lambda *_: self._hover(False))
        self.area.add_controller(motion)

        self.connect("realize", lambda *_: self._set_region())
        self.add_tick_callback(self._tick)

    # ------------------------------------------------------------ input
    def _hover(self, on):
        self.hovered = on
        if on and self.orbi.face not in ("sleep",):
            self.orbi.wave = 0.9

    def _click(self, g, n, x, y):
        b = g.get_current_button()
        if b == 3:
            self.curious = not self.curious
            self.say("Okay! I'll peek at what you point at." if self.curious else "Okay, no more peeking.", secs=3)
            return
        self.orbi.swell = 0.9
        post("/api/open")

    # ------------------------------------------------------------ server state
    def apply(self, s):
        if self.hl:
            self.hl.update(s.get("task") if s.get("mode") == "working" else None)
        self.mode, self.task = s.get("mode"), s.get("task")
        if self.mode == "working" and self.task:
            self._show_task(self.task)
        elif self.bubble_until == math.inf:
            self.bubble_until = 0.0
            self.ask.set_visible(False)
        return GLib.SOURCE_REMOVE

    def _show_task(self, task):
        status = task.get("status")
        steps = task.get("steps") or []
        last = steps[-1]["label"] if steps else None
        now = {
            "planning": "Let me think how to do that…",
            "running": (last[:1].upper() + last[1:] + "…") if last else "On it!",
            "failing": "Oops, undoing that…",
            "done": task.get("summary") or f"Done in {task.get('total_s', '?')} s!",
            "failed": task.get("error") or "I couldn't finish that.",
            "stopped": "Stopped.",
        }.get(status, status or "")
        if task.get("waiting") and status in ("planning", "running"):
            now = f"Waiting for the model ({task['waiting']} s)…"
        if capsule_ui.asking(task):
            now, sub = capsule_ui.ask_text(task)
        sub = task.get("goal", "")
        if status == "done":
            sub = f"Done in {task.get('total_s', '?')} s · {sub}"
        elif status in ("failed", "stopped"):
            sub = "Click me to see what happened"
        bad = status in ("failed", "stopped")
        (self.bubble.add_css_class if bad else self.bubble.remove_css_class)("bad")
        self.ask.set_visible(bool(capsule_ui.asking(task)))
        self.say(now, sub, secs=math.inf)
        self.orbi.glow_target = GLOW["done" if status == "done" else "error" if bad else "working"]
        self.awake_face = "happy" if status == "done" else "oops" if bad else "focus"
        if status == "running":
            self.orbi.swell = 1.06

    def say(self, text, sub="", secs=4.0):
        self.now.set_text(text); self.goal.set_text(sub); self.goal.set_visible(bool(sub))
        self.bubble.set_visible(True)
        self.bubble_until = time.monotonic() + secs
        if secs != math.inf:
            self.orbi.talk_until = time.monotonic() + min(1.6, 0.05 * len(text))
        return GLib.SOURCE_REMOVE

    # ------------------------------------------------------------ eyes
    def see(self, r, mon):
        if self.mon and list(mon) == [self.mon["x"], self.mon["y"], self.mon["w"], self.mon["h"]]:
            self.busy.paste(r)
        return GLib.SOURCE_REMOVE

    def _own_rects(self):
        out = []
        if self.pos:
            out.append([int(self.pos[0] - AW / 2), int(self.pos[1] - AH / 2), AW, AH])
        if self.bubble.get_visible() and self.bubble_xy:
            out.append([*map(int, self.bubble_xy), self.bubble.get_width() + 2, self.bubble.get_height() + 2])
        return out

    # ------------------------------------------------------------ the frame
    def _tick(self, *_):
        now = time.monotonic()
        dt = max(1 / 240, min(1 / 20, now - self.last)); self.last = now
        c = self.desk.cursor
        if c is None or not self.desk.mons:
            return GLib.SOURCE_CONTINUE
        gx, gy, ct = c
        mon = self.desk.monitor_at(gx, gy)
        if mon and (not self.mon or mon["name"] != self.mon["name"]):
            self._move_to_monitor(mon, gx, gy)
            return GLib.SOURCE_CONTINUE
        mon = self.mon
        px, py = gx - mon["x"], gy - mon["y"]
        self.ptr.feed(px, py, ct)

        # ---- moods that come from the pointer's rhythm
        still = self.ptr.still_for(now)
        o = self.orbi
        asleep_before = o.face == "sleep"
        idle = self.mode != "working" and self.bubble_until < now
        if idle and still > ASLEEP_AFTER:
            face = "sleep"
        elif idle and still > SLEEPY_AFTER:
            face = "sleepy"
        else:
            face = self.awake_face if self.mode == "working" or self.bubble_until == math.inf else "neutral"
        if asleep_before and face != "sleep":
            self.surprised_until = now + 0.7
        if now < self.surprised_until or self.mood == "dodge":
            face = "surprised"
        if self.mood == "reach" or self.hovered:
            face = "happy"
        if self.mode != "working" and self.bubble_until != math.inf:
            o.glow_target = GLOW["idle"]
        o.face = face
        o.working += ((1.0 if self.mode == "working" and self.task and self.task.get("status") in ("planning", "running") else 0.0) - o.working) * (1 - math.exp(-dt * 4))

        # ---- where to be
        if now - self.last_decide > 1 / 30:
            self.last_decide = now
            # (also while dozing: a still pointer often means typing, and she must not nap on it)
            self.target, self.mood, self.ghost = self.brain.decide(
                now, self.ptr, tuple(self.pos), mon["w"], mon["h"], self.busy, self.hovered)
        self._physics(dt)

        # ---- where to look
        self._gaze(now, px, py, still, dt)
        o.step(dt, self.vel)

        # ---- fade: gone in fullscreen, see-through over busy spots
        want = 0.0 if self.desk.fullscreen else 0.5 if (self.ghost and not self.hovered) else 1.0
        self.alpha += (want - self.alpha) * (1 - math.exp(-dt * (12 if REDUCE_MOTION else 6)))

        # ---- place widgets
        x, y = self.pos
        self.fixed.move(self.area, int(x - AW / 2), int(y - AH / 2))
        self._place_bubble(now, px)
        self._set_region()
        self.area.queue_draw()

        # ---- tell the eyes where to look next (around the pointer and her)
        self.eyes_request = None if self.desk.fullscreen else {
            "mon": [mon["x"], mon["y"], mon["w"], mon["h"]], "crop": eyes_crop(px, py, x, y), "mask": self._own_rects()}

        self._maybe_peek(now, px, py, still, face)
        return GLib.SOURCE_CONTINUE

    def _move_to_monitor(self, mon, gx, gy):
        gm = None
        for m in Gdk.Display.get_default().get_monitors():
            if m.get_connector() == mon["name"]:
                gm = m
        first = self.mon is None
        self.mon = mon
        self.busy = B.BusyMap()
        self.brain = B.Brain(FOOT_W, FOOT_H)
        px, py = gx - mon["x"], gy - mon["y"]
        # arrive just beside the pointer, on the side with room
        self.pos = [px + (150 if px < mon["w"] - 200 else -150), py + (60 if py < mon["h"] - 200 else -120)]
        self.vel = [0.0, 0.0]
        if gm:
            if not first:
                self.set_visible(False)
            LS.set_monitor(self, gm)
            if not first:
                self.set_visible(True)
        self.region_key = None

    def _physics(self, dt):
        tx, ty = self.target or self.pos
        k = 95.0 if self.mood == "dodge" else 34.0
        d = 2 * math.sqrt(k) * 0.82
        if REDUCE_MOTION:
            k, d = 60.0, 2 * math.sqrt(60.0)
        for i, tgt in ((0, tx), (1, ty)):
            a = k * (tgt - self.pos[i]) - d * self.vel[i]
            self.vel[i] += a * dt
        sp = math.hypot(*self.vel)
        if sp > 2600:
            self.vel = [v * 2600 / sp for v in self.vel]
        self.pos[0] += self.vel[0] * dt
        self.pos[1] += self.vel[1] * dt
        # never leave the monitor
        self.pos[0] = max(AW / 2 - 20, min(self.mon["w"] - AW / 2 + 20, self.pos[0]))
        self.pos[1] = max(AH / 2 - 20, min(self.mon["h"] - AH / 2 + 20, self.pos[1]))

    def _gaze(self, now, px, py, still, dt):
        hx, hy = self.pos[0], self.pos[1] - AH / 2 + 84 * S      # her head, monitor px
        tx, ty = px, py
        if still > 4 and self.orbi.face not in ("sleep", "sleepy") and self.bubble_until < now:
            # the pointer rests: she glances around now and then, then back at it
            if self.glance is None and now > self.next_glance:
                a = random.uniform(0, 2 * math.pi)
                self.glance = (hx + math.cos(a) * 300, hy + math.sin(a) * 200)
                self.glance_until = now + random.uniform(0.6, 1.3)
            if self.glance and now > self.glance_until:
                self.glance, self.next_glance = None, now + random.uniform(3, 7)
            if self.glance:
                tx, ty = self.glance
        else:
            self.glance, self.next_glance = None, now + random.uniform(3, 7)
        dx, dy = tx - hx, ty - hy
        d = math.hypot(dx, dy) or 1
        m = min(1.0, d / 90)                    # close to her face: look less far sideways
        want = (dx / d * m, dy / d * m)
        k = 1 - math.exp(-dt * 22)               # quick, like eyes
        lx, ly = self.orbi.look
        self.orbi.look = (lx + (want[0] - lx) * k, ly + (want[1] - ly) * k)

    def _place_bubble(self, now, px):
        if self.bubble.get_visible() and now > self.bubble_until:
            self.bubble.set_visible(False)
        if not self.bubble.get_visible():
            self.bubble_xy = None
            return
        bw, bh = self.bubble.get_width() or 220, self.bubble.get_height() or 40
        x, y = self.pos
        top = y - AH / 2 + 4 * S
        # on her far side from the pointer, at head height, else above her
        if px <= x:
            bx = x + FOOT_W / 2 + 4
        else:
            bx = x - FOOT_W / 2 - 4 - bw
        by = top + 10
        if bx < 6 or bx + bw > self.mon["w"] - 6:
            bx, by = x - bw / 2, top - bh - 4
        bx = max(6, min(self.mon["w"] - bw - 6, bx))
        by = max(6, min(self.mon["h"] - bh - 6, by))
        if self.bubble_xy:   # glide rather than jump
            bx = self.bubble_xy[0] + (bx - self.bubble_xy[0]) * 0.35
            by = self.bubble_xy[1] + (by - self.bubble_xy[1]) * 0.35
        self.bubble_xy = (bx, by)
        self.fixed.move(self.bubble, int(bx), int(by))

    def _set_region(self):
        surf = self.get_surface()
        if not surf:
            return
        rects = []
        if self.pos and self.alpha > 0.3:
            x, y = self.pos
            rects.append((int(x - FOOT_W / 2), int(y - AH / 2 + 22 * S), int(FOOT_W), int(AH - 30 * S)))
        if self.bubble_xy and self.bubble.get_visible() and self.alpha > 0.3:
            rects.append((int(self.bubble_xy[0]), int(self.bubble_xy[1]), self.bubble.get_width(), self.bubble.get_height()))
        key = tuple(rects)
        if key == self.region_key:
            return
        self.region_key = key
        reg = cairo.Region()
        for r in rects:
            reg.union(cairo.RectangleInt(*r))
        surf.set_input_region(reg)

    def _draw(self, _area, cr, w, h):
        cr.scale(w / UW, h / UH)
        self.orbi.draw(cr, self.alpha)

    # ------------------------------------------------------------ curiosity
    def _maybe_peek(self, now, px, py, still, face):
        if not self.curious or self.peeking or self.mode == "working" or face in ("sleep", "sleepy"):
            return
        if still < PEEK_REST or now - self.peeked_at < PEEK_EVERY or self.bubble_until > now or self.desk.fullscreen:
            return
        if self.peek_xy and math.hypot(px - self.peek_xy[0], py - self.peek_xy[1]) < 120 and now - self.peeked_at < 40:
            return
        self.peeking, self.peeked_at, self.peek_xy = True, now, (px, py)
        mon = self.mon
        W, H = 520, 320
        x = int(max(0, min(mon["w"] - W, px - W / 2))) + mon["x"]
        y = int(max(0, min(mon["h"] - H, py - H / 2))) + mon["y"]
        self.orbi.wave = 0.0

        def go():
            try:
                jpg = subprocess.run(["grim", "-g", f"{x},{y} {W}x{H}", "-t", "jpeg", "-q", "75", "-"],
                                     capture_output=True, timeout=3).stdout
                body = json.dumps({"image": base64.b64encode(jpg).decode(),
                                   "pointer": [px + mon["x"] - x, py + mon["y"] - y]}).encode()
                req = urllib.request.Request(BASE + "/api/peek", method="POST", data=body,
                                             headers={"Content-Type": "application/json"})
                r = json.loads(urllib.request.urlopen(req, timeout=20).read() or b"{}")
                text = (r.get("text") or "").strip()
                if text:
                    GLib.idle_add(self.say, text, "", 5.5)
            except Exception as e:
                print("companion: peek", e, flush=True)
            finally:
                self.peeking = False
        threading.Thread(target=go, daemon=True).start()


def eyes_crop(px, py, x, y, reach=400, most=900):
    """Where the eyes look: every perch she could pick around the pointer, and where she is.
    Far apart (she is catching up): just around the pointer, that is where she is going."""
    x0, y0, x1, y1 = min(px, x) - reach, min(py, y) - reach, max(px, x) + reach, max(py, y) + reach
    if x1 - x0 > most or y1 - y0 > most:
        return [px - most / 2, py - most / 2, most, most]
    return [x0, y0, x1 - x0, y1 - y0]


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


def main():
    app = Gtk.Application(application_id="local.orbitbaby.Companion")
    desk = Desk()
    threading.Thread(target=desk.run, daemon=True).start()

    def activate(a):
        win = CompanionWindow(a, desk)
        win.hl = capsule_ui.Highlight(a)
        win.present()
        threading.Thread(target=listen, args=(win,), daemon=True).start()
        threading.Thread(target=Eyes(win).run, daemon=True).start()

    app.connect("activate", activate)
    app.run([])


if __name__ == "__main__":
    main()
