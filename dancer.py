#!/usr/bin/env python3
"""dancer.py — Orbit Baby as Moonie, a little moonwalking dancer who roams your screen.

Moonie is an original cartoon: an oversized black fedora, a black suit, white socks, black
loafers and one sparkly glove. He does not follow the pointer. He lives on the screen by
himself: strolls and moonwalks along the bottom of the monitor and along the top edges of
your windows, jumps between them, falls when a window moves out from under him, busts a move
now and then and naps in a corner when nobody is around (logic in dancer_brain.py).

  left click        a dance move and a line, out loud
  double click      open Orbit (while working: stop; when done: dismiss), as the orb did
  click 3+ times    the full show
  right click       he sings you his song
  middle click      the surprise, right now
  rush at him       he runs; reach for him slowly and he stops so you can click him

Now and then (ORBIT_BABY_RICKROLL_MINUTES, default 45 on average, 0 = never) he holds up a
sign and opens a certain music video in your browser. Only when the pointer moved in the last
few seconds (so you are there and probably not typing), nothing is fullscreen and no Orbit
task is running.

Drawn like the companion skin: one transparent layer-shell surface over the whole monitor
whose input region is only his body and his speech bubble; everything else clicks through.

Env: ORBIT_BABY_DANCER_SCALE (default 0.95), ORBIT_BABY_VOICE=1 (let him talk; silent by default),
ORBIT_BABY_RICKROLL_MINUTES, ORBIT_BABY_REDUCE_MOTION=1. Run via server.mjs.
"""
import json, math, os, random, socket, subprocess, sys, threading, time, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import dancer_brain as D  # noqa: E402
from companion_brain import Pointer  # noqa: E402

import gi
gi.require_version("Gtk", "4.0")
gi.require_version("Gdk", "4.0")
gi.require_version("Gtk4LayerShell", "1.0")
from gi.repository import Gtk, Gdk, GLib, Gtk4LayerShell as LS  # noqa: E402
import capsule_ui  # noqa: E402  the question before risky actions, and the target highlight
import cairo  # noqa: E402

PORT = int(os.environ.get("ORBIT_BABY_PORT", "7474"))
BASE = f"http://127.0.0.1:{PORT}"
S = float(os.environ.get("ORBIT_BABY_DANCER_SCALE", "0.95"))
VOICE = os.environ.get("ORBIT_BABY_VOICE", "0") == "1"     # silent unless asked: he acts it out instead
RICK_MIN = float(os.environ.get("ORBIT_BABY_RICKROLL_MINUTES", "45"))
REDUCE_MOTION = os.environ.get("ORBIT_BABY_REDUCE_MOTION") == "1"
COPY = os.environ.get("ORBIT_BABY_COPY", "1") != "0"
VENV_PY = os.path.join(HERE, ".venv", "bin", "python")
BOX_T = D.BOX_T
LISTEN = os.environ.get("ORBIT_BABY_LISTEN", "1") != "0"    # dance to the beat of what Chrome plays
THREE_D = os.environ.get("ORBIT_BABY_3D", "1") != "0"
try:                                   # 3D needs numpy + PyOpenGL (run under the project's .venv)
    import numpy as _np  # noqa: F401
    import dancer3d as R3
except ImportError:
    R3 = None

UW = UH = 440                     # drawing units: room to lie down, hold a sign up, hang upside down
FOOT_X = FOOT_Y = 220             # his feet sit in the middle; the surface turns him around them
AW, AH = int(UW * S), int(UH * S)
BODY_H = 180 * S                  # px from feet to hat top, standing

THIGH, SHIN, TORSO, HEAD_R, UPPER, FORE, FOOT = 34, 34, 46, 19, 26, 24, 15
STAND = THIGH + SHIN + 5          # hip height above the ground, standing straight

INK, INK_BACK = (0.09, 0.09, 0.12), (0.19, 0.19, 0.25)
SKIN, SKIN_DARK = (0.96, 0.80, 0.66), (0.86, 0.68, 0.55)
WHITE = (0.97, 0.97, 1.0)
VIOLET, LAGOON, ROSE = (0.545, 0.482, 1.0), (0.27, 0.85, 0.78), (1.0, 0.525, 0.78)

CSS = b"""
window, window.background { background: transparent; }
.bubble { background: rgba(14, 16, 32, 0.94); border-radius: 16px; padding: 8px 13px;
          border: 1px solid rgba(139, 123, 255, 0.45); }
.bubble.bad { border-color: rgba(255, 143, 107, 0.6); }
.bubble .now  { color: #eeeaff; font-family: "Adwaita Sans", sans-serif; font-size: 13px; }
.bubble .goal { color: #9a9cc0; font-family: "Adwaita Sans", sans-serif; font-size: 11.5px; }
.bubble.bad .now { color: #ff8f6b; }
"""


def post(path, body=b""):
    def go():
        try:
            req = urllib.request.Request(BASE + path, method="POST", data=body,
                                         headers={"Content-Type": "application/json"})
            urllib.request.urlopen(req, timeout=20).read()
        except Exception as e:
            print("dancer: post failed", path, e, flush=True)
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
    """Pointer at ~120 Hz; monitors, windows and fullscreen a few times a second."""

    def __init__(self):
        self.cursor, self.mons, self.clients, self.fullscreen, self.ok = None, [], [], False, True

    def run(self):
        n = 0
        while True:
            try:
                c = hypr("cursorpos")
                self.cursor = (c["x"], c["y"], time.monotonic())
                if n % 15 == 0:
                    self.mons = [{"name": m["name"], "x": m["x"], "y": m["y"],
                                  "w": round(m["width"] / (m.get("scale") or 1)),
                                  "h": round(m["height"] / (m.get("scale") or 1)),
                                  "ws": (m.get("activeWorkspace") or {}).get("id"),
                                  "reserved": m.get("reserved") or [0, 0, 0, 0]} for m in hypr("monitors")]
                if n % 15 == 7:
                    self.clients = hypr("clients") or []
                if n % 2 == 0:
                    w = hypr("activewindow") or {}
                    fs = w.get("fullscreen")
                    self.fullscreen = fs is True or (isinstance(fs, int) and fs >= 2)
                self.ok = True
            except Exception as e:
                if self.ok:
                    print("dancer: hyprland", e, flush=True)
                self.ok = False
                time.sleep(1)
            n += 1
            time.sleep(1 / 30)        # 30 Hz is plenty to react to you, and every ask costs Hyprland CPU too

    def monitor_at(self, x, y):
        for m in self.mons:
            if m["x"] <= x < m["x"] + m["w"] and m["y"] <= y < m["y"] + m["h"]:
                return m
        return self.mons[0] if self.mons else None


# ------------------------------------------------------------------ voice
class Voice:
    """Piper (a neural voice) in dancer_voice.py, in the project's .venv: lines are rendered to
    48 kHz files and played as an ordinary stream. Without it he stays silent (bubbles only):
    espeak straight to the sound card screeched over Bluetooth music."""

    def __init__(self):
        self.proc = None
        self.ok = VOICE and os.path.exists(VENV_PY)
        self._send({"warm": [t for lines in D.LINES.values() for t in lines]})

    def _send(self, msg):
        if not self.ok:
            return
        try:
            if not self.proc or self.proc.poll() is not None:
                self.proc = subprocess.Popen([VENV_PY, "-I", os.path.join(HERE, "dancer_voice.py")],
                                             stdin=subprocess.PIPE, text=True, bufsize=1)
            self.proc.stdin.write(json.dumps(msg) + "\n"); self.proc.stdin.flush()
        except OSError as e:
            print("dancer: voice", e, flush=True)
            self.ok = False

    def say(self, text):
        self._send({"say": text})

    def sing(self):
        self._send({"song": [w for w, _, _ in D.SONG]})


# ------------------------------------------------------------------ poses
REST = dict(tilt=0.0, lean=0.04, head=0.0, fa1=0.12, fa2=0.25, ba1=-0.12, ba2=-0.05,
            fl1=0.06, fl2=0.0, bl1=-0.06, bl2=-0.02, ff=0.0, bf=0.0,
            hat=0.0, hat_lift=0.0, squash=1.0, bob=0.0, dx=0.0, spread=0.0, spin=0.0)
SNAP = ("squash", "spin")                 # keys that must not be smoothed (a spin flips sign)


def ease(t):
    t = max(0.0, min(1.0, t))
    return t * t * (3 - 2 * t)


def mix(a, b, k):
    return {key: a[key] + (b[key] - a[key]) * k for key in a}


def pose_for(name, t, act_kw=None, talk=False):
    """The pose for act `name`, t seconds in. Angles in radians from straight down, + = forward."""
    p = dict(REST)
    kw = act_kw or {}
    breathe = math.sin(t * 2.2)
    p["fa1"] += 0.03 * breathe; p["ba1"] -= 0.03 * breathe
    if name in ("walk", "flee"):
        ph = 2 * math.pi * t * kw.get("speed", 140) / (85 if name == "walk" else 120)   # a cycle per stride
        amp = 0.42 if name == "walk" else 0.75
        s, c = math.sin(ph), math.cos(ph)
        p["fl1"], p["bl1"] = amp * s, -amp * s
        p["fl2"] = p["fl1"] - 0.8 * max(0.0, c) * amp * 1.6
        p["bl2"] = p["bl1"] - 0.8 * max(0.0, -c) * amp * 1.6
        p["ff"], p["bf"] = 0.25 * max(0.0, -s), 0.25 * max(0.0, s)
        p["fa1"], p["ba1"] = -amp * 0.9 * s, amp * 0.9 * s
        p["fa2"], p["ba2"] = p["fa1"] + (0.5 if name == "walk" else 1.4), p["ba1"] + (0.4 if name == "walk" else 1.4)
        p["lean"] = 0.08 if name == "walk" else 0.32
        p["head"] = 0.04 * math.sin(ph * 2)
    elif name == "moonwalk":
        period = 0.95
        ph = (t % period) / period
        k = ease((ph % 0.5) / 0.14)              # quick change at the start of each half
        up = dict(l1=0.28, l2=-0.32, f=1.15)    # heel up, knee forward, on the toes
        flat = dict(l1=-0.08, l2=-0.08, f=0.0)  # the sliding foot
        a, b = (up, flat) if ph < 0.5 else (flat, up)
        prev_a, prev_b = b, a
        for side, now_, was in (("f", a, prev_a), ("b", b, prev_b)):
            p[side + "l1"] = was["l1"] + (now_["l1"] - was["l1"]) * k
            p[side + "l2"] = was["l2"] + (now_["l2"] - was["l2"]) * k
            p[side + "f"] = was["f"] + (now_["f"] - was["f"]) * k
        p["lean"] = -0.02
        p["fa1"], p["fa2"] = 0.25 + 0.12 * math.sin(t * 6.6), 1.2
        p["ba1"], p["ba2"] = -0.25, 0.4
        p["head"] = 0.08 * math.sin(t * 6.6)
    elif name == "spin":
        spin_t = 1.3
        if t < spin_t:
            p["spin"] = 2 * math.pi * 3 * t / spin_t          # three whole turns (3D)
            p["squash"] = math.cos(p["spin"])                   # the same seen flat (2D)
            p["fa1"], p["fa2"], p["ba1"], p["ba2"] = 0.7, 2.6, 0.7, 2.4
            p["bl1"], p["bl2"], p["bf"] = 0.55, -0.4, 0.8
        else:
            p.update(pose_for("toe", t - spin_t))
    elif name == "toe":
        shake = 0.02 * math.sin(t * 40)
        p.update(fl1=0.42, fl2=0.05, bl1=0.3, bl2=0.0, ff=1.35, bf=1.3, lean=-0.12 + shake,
                 fa1=2.55, fa2=3.05, ba1=-1.0, ba2=-0.7, head=-0.1, hat=0.1)
    elif name == "kick":
        k = ease(t / 0.35) * (1 - ease((t - 1.3) / 0.4))
        p["fl1"] = 0.06 + k * 1.55
        p["fl2"] = 0.0 + k * 1.75
        p["ff"] = k * 0.5
        p["bl1"], p["bl2"] = -0.06 - 0.15 * k, -0.02 - 0.1 * k
        p["ba1"], p["ba2"] = -0.12 + k * 2.9, -0.05 + k * 3.0
        p["fa1"], p["fa2"] = 0.12 - 0.9 * k, 0.25 - 0.6 * k
        p["lean"] = 0.04 - 0.25 * k
    elif name == "robot":
        frames = [dict(fa1=1.57, fa2=3.14, ba1=1.57, ba2=1.57, head=0.0),
                  dict(fa1=1.57, fa2=1.57, ba1=0.0, ba2=1.57, head=0.25),
                  dict(fa1=0.0, fa2=1.57, ba1=1.57, ba2=3.14, head=-0.2),
                  dict(fa1=1.57, fa2=1.57, ba1=1.57, ba2=1.57, head=0.0)]
        p.update(frames[int(t / 0.32) % len(frames)])
        p["lean"] = 0.0
    elif name == "hat":
        k = ease(t / 0.45) * (1 - ease((t - 1.8) / 0.5))
        p["fa1"], p["fa2"] = 0.12 + k * 2.35, 0.25 + k * 2.75
        p["hat_lift"], p["hat"] = 9 * k, 0.45 * k
        p["lean"] = 0.04 + 0.38 * k
        p["head"] = 0.25 * k
        p["ba1"], p["ba2"] = -0.12 - 0.5 * k, -0.05 - 0.3 * k
    elif name == "lean":
        k = ease(t / 0.8) * (1 - ease((t - 2.2) / 0.7))
        p["tilt"] = 0.62 * k
        p["fa1"] = p["ba1"] = -0.1 * k
        p["fa2"] = p["ba2"] = -0.1 * k
        p["fl1"] = p["bl1"] = p["fl2"] = p["bl2"] = 0.0
        p["hat"] = -0.1 * k
    elif name == "sprinkler":
        step = int(t / 0.22) % 8
        ang = 1.1 + 0.12 * (step if step < 4 else 8 - step)
        p.update(fa1=ang, fa2=ang + 0.1, ba1=2.4, ba2=3.6, lean=0.0)
        bounce = abs(math.sin(t * math.pi / 0.22))
        p["fl1"], p["fl2"] = 0.18 + 0.1 * bounce, -0.15 - 0.1 * bounce
        p["bl1"], p["bl2"] = -0.1, -0.2
    elif name == "jazz":
        b = abs(math.sin(t * 7))
        p.update(fa1=2.2 + 0.1 * math.sin(t * 24), fa2=2.6, ba1=-2.2 - 0.1 * math.sin(t * 24), ba2=-2.6)
        p["fl1"], p["fl2"] = 0.3 * b, -0.3 * b
        p["bl1"], p["bl2"] = 0.25 * b, -0.3 * b
        p["head"] = 0.12 * math.sin(t * 7)
    elif name == "groove":                       # legs keep the beat when the video shows no legs
        b = abs(math.sin(t * math.pi * 2.0))
        step = math.sin(t * math.pi)
        p.update(fl1=0.25 * b + 0.12 * step, fl2=-0.25 * b + 0.12 * step, bl1=0.2 * b - 0.12 * step,
                 bl2=-0.3 * b - 0.12 * step, spread=1.0)
    elif name == "bonk":                         # face-first into the invisible wall, then reeling
        k = math.exp(-t * 3.5)
        wob = math.sin(t * 14) * k
        p.update(lean=-0.38 * k - 0.05, head=-0.35 * k + 0.1 * wob, fa1=2.3 * k + 0.3, fa2=2.8 * k + 0.4,
                 ba1=-2.1 * k - 0.2, ba2=-2.6 * k - 0.1, fl1=0.25 * k, fl2=-0.1 * k, bl1=-0.3 * k, bl2=-0.35 * k,
                 hat=-0.5 * k, hat_lift=6 * k)
    elif name == "air":
        p.update(fl1=0.9, fl2=-0.1, bl1=0.45, bl2=-0.6, ff=0.4, bf=0.6, fa1=2.5, fa2=2.9, ba1=-2.3, ba2=-2.7)
    elif name == "fall":
        w = t * 18
        p.update(fa1=2.4 + 0.6 * math.sin(w), fa2=2.6 + 0.8 * math.sin(w + 1), ba1=-2.4 + 0.6 * math.sin(w + 2),
                 ba2=-2.6 + 0.8 * math.sin(w + 3), fl1=0.3 * math.sin(w), fl2=-0.4 + 0.3 * math.sin(w), bl1=-0.3 * math.sin(w),
                 bl2=-0.4 - 0.3 * math.sin(w), lean=-0.15)
    elif name == "land":
        k = 1 - ease(t / 0.35)
        p.update(fl1=0.06 + 0.7 * k, fl2=-0.7 * k, bl1=-0.06 + 0.6 * k, bl2=-0.75 * k, lean=0.04 + 0.35 * k,
                 fa1=0.12 + 1.2 * k, ba1=-0.12 - 1.2 * k)
    elif name == "sleep":
        p.update(tilt=-math.pi / 2, dx=88, bob=-11, fa1=0.6, fa2=2.0, ba1=0.5, ba2=1.9,
                 fl1=0.0, fl2=0.0, bl1=0.25, bl2=-0.35, hat=0.35)
        p["lean"] = 0.02 * math.sin(t * 1.3)
    elif name in ("caught", "look"):
        if name == "caught":                     # a little wave
            p["fa1"], p["fa2"] = 2.6, 2.6 + 0.5 * math.sin(t * 11)
        else:                                    # tapping a foot
            tap = max(0.0, math.sin(t * 9))
            p["ff"] = -0.35 * tap
    elif name == "sing":
        sway = math.sin(t * 3.2)
        p.update(fa1=0.95, fa2=2.75, ba1=-1.6 - 0.3 * sway, ba2=-1.9, lean=0.06 * sway, head=-0.15 + 0.06 * sway)
        p["fl1"], p["bl1"] = 0.12 + 0.05 * sway, -0.12 + 0.05 * sway
    elif name == "shrug":                        # palms up, shoulders up, head to one side
        k = ease(t / 0.3) * (1 - ease((t - 1.7) / 0.4))
        p.update(fa1=0.12 + 0.7 * k, fa2=0.25 + 1.9 * k, ba1=-0.12 - 0.7 * k, ba2=-0.05 - 1.9 * k,
                 head=0.28 * k, lean=-0.04 * k, hat=0.25 * k, bob=2.5 * k)
    elif name == "box":                          # mime: trapped in an invisible box
        w = math.sin(t * 5)
        if t < 1.5:                              # palms flat on the wall in front, sliding about
            p.update(fa1=1.25 + 0.15 * w, fa2=2.35 - 0.2 * w, ba1=1.05 - 0.12 * w, ba2=2.15 + 0.2 * w, lean=-0.05)
        elif t < 2.9:                            # the wall behind
            p.update(fa1=-0.95 + 0.1 * w, fa2=-2.0, ba1=-1.25 - 0.1 * w, ba2=-2.3, lean=0.18, head=-0.2)
        elif t < 4.1:                            # the ceiling: it is low, he crouches
            c = ease((t - 2.9) / 0.4)
            p.update(fa1=2.95, fa2=3.1 + 0.08 * w, ba1=2.75, ba2=3.0 - 0.08 * w,
                     fl1=0.06 + 0.45 * c, fl2=-0.45 * c, bl1=-0.06 + 0.4 * c, bl2=-0.5 * c, head=-0.15)
        elif t < 5.2:                            # found a door handle: turn, turn
            p.update(fa1=1.35, fa2=1.55 + 0.45 * math.sin(t * 16), ba1=-0.2, head=0.12, lean=0.08)
        else:                                    # pull it open and step out, with a bow
            k = ease((t - 5.2) / 0.5)
            p.update(fa1=1.35 - 1.9 * k, fa2=1.55 - 1.7 * k, lean=0.08 + 0.25 * ease((t - 5.7) / 0.4),
                     hat=0.4 * ease((t - 5.7) / 0.4), fl1=0.3 * k, fl2=-0.1 * k)
    elif name == "sign":
        k = ease(t / 0.4)
        p.update(fa1=0.12 + k * 2.95, fa2=0.25 + k * 2.95, ba1=-0.12 + k * 3.25, ba2=-0.05 + k * 3.2)
    return p


# ------------------------------------------------------------------ the skeleton
def d(a, n):
    return (math.sin(a) * n, math.cos(a) * n)


def add(p, q):
    return (p[0] + q[0], p[1] + q[1])


def skeleton(p):
    """Joint positions with the hip at (0, 0), y down, facing +x."""
    J = {"hip": (0.0, 0.0)}
    sp = p.get("spread", 0.0)                      # 0 side view .. 1 facing you (copying a video)
    for side, sgn in (("f", 1), ("b", -1)):
        hip = (sgn * 7 * sp, 0.0)
        J[side + "hip"] = hip
        knee = add(hip, d(p[side + "l1"], THIGH))
        ankle = add(knee, d(p[side + "l2"], SHIN))
        fa = p[side + "f"]
        J[side + "knee"], J[side + "ankle"] = knee, ankle
        J[side + "toe"] = add(ankle, (math.cos(fa) * FOOT, math.sin(fa) * FOOT + 4))
        J[side + "heel"] = add(ankle, (-math.cos(fa) * 4, 5 - math.sin(fa) * 2))
    up = (math.sin(p["lean"]), -math.cos(p["lean"]))
    J["shoulder"] = (up[0] * (TORSO - 6), up[1] * (TORSO - 6))
    J["neck"] = (up[0] * TORSO, up[1] * TORSO)
    ha = p["lean"] + p["head"]
    J["head"] = add(J["neck"], (math.sin(ha) * (HEAD_R + 3), -math.cos(ha) * (HEAD_R + 3)))
    across = (math.cos(p["lean"]), math.sin(p["lean"]))
    for side, sgn in (("f", 1), ("b", -1)):
        sh = add(J["shoulder"], (across[0] * sgn * 10 * sp, across[1] * sgn * 10 * sp))
        e = add(sh, d(p[side + "a1"], UPPER))
        J[side + "sho"], J[side + "elbow"], J[side + "hand"] = sh, e, add(e, d(p[side + "a2"], FORE))
    return J


def ground_of(J):
    return max(J["ftoe"][1], J["btoe"][1], J["fheel"][1], J["bheel"][1]) + 3


class Moonie:
    def __init__(self):
        self.pose = dict(REST)
        self.facing = 1
        self.look = (0.0, 0.0)
        self.face = "open"              # open | happy | closed | wide | annoyed
        self.mouth = 0.0                # 0 shut .. 1 wide open
        self.airborne = False
        self.t = 0.0
        self.sign = None                # text on a sign held up, or None
        self.stars = 0.0                # dizzy stars round his head (0..1)
        self.emotes = []                # comic symbols over his head: [kind, born (self.t), life s, seed]
        self.pulse = None               # the beat of the music, 1 on the beat (None: no music)
        self.box = None                 # the invisible-box mime: seconds in, or None
        self.wall = None                # (x in drawing units, strength 0..1): the invisible wall shows
        self.rot = 0.0                  # the surface he stands on turns him (dancer_brain.ROT)
        self.r3d = None                 # dancer3d.Renderer when his body is drawn in 3D
        self.yaw = -0.61                # 3D: three-quarter on; turns round through facing you
        self.flat = False               # 3D: side on (copying a video: the picture's plane)
        self.sway = 0.0                 # 3D: a slow turn to and fro, so you see him in the round
        self.head_turn = self.head_nod = 0.0

    # local -> drawing units, the same maths as the cairo transform in draw()
    def frame(self):
        p, J = self.pose, skeleton(self.pose)
        g = STAND + 3 if self.airborne else ground_of(J)
        return p, J, g

    def step3d(self, dt):
        want = -0.35 if self.flat else (-0.85 if self.facing > 0 else -2.29)
        self.yaw += (want - self.yaw) * (1 - math.exp(-dt * 9))
        self.sway = 0.0 if self.flat else 0.16 * math.sin(self.t * 0.8)
        # the head follows the pointer: behind him, he looks over his shoulder at you
        behind = max(0.0, min(1.0, -self.look[0] * self.facing))
        k = 1 - math.exp(-dt * 8)
        self.head_turn += (-0.85 * behind * self.facing - self.head_turn) * k
        self.head_nod += (0.3 * max(-1.0, min(1.0, self.look[1])) - self.head_nod) * k

    def to_units(self, pt, p, g):
        if self.r3d:
            return self.r3d.project(self.r3d.body_matrix(self, g), (pt[0], -pt[1], 0.0))
        x, y = pt[0] * p["squash"] * self.facing, pt[1] - g
        r = p["tilt"] * self.facing
        x, y = x * math.cos(r) - y * math.sin(r), x * math.sin(r) + y * math.cos(r)
        x, y = x + p["dx"] * self.facing, y + p["bob"]
        r = self.rot
        x, y = x * math.cos(r) - y * math.sin(r), x * math.sin(r) + y * math.cos(r)
        return FOOT_X + x, FOOT_Y + y

    def bbox(self):
        """His body in drawing units (x0, y0, x1, y1)."""
        p, J, g = self.frame()
        pts = [self.to_units(v, p, g) for v in J.values()]
        hp = J["head"]
        pts += [self.to_units((hp[0], hp[1] - HEAD_R - 20), p, g)]
        xs, ys = [q[0] for q in pts], [q[1] for q in pts]
        return min(xs) - 14, min(ys) - 10, max(xs) + 14, max(ys) + 6

    def draw(self, cr, alpha):
        if alpha <= 0.01:
            return
        p, J, g = self.frame()
        cr.push_group()
        if self.r3d:                    # the body is in the GL area below: only the extras here
            self._extras(cr, p, J, g)
            cr.pop_group_to_source()
            cr.paint_with_alpha(alpha)
            return
        cr.save()
        cr.translate(FOOT_X, FOOT_Y)
        cr.rotate(self.rot)
        cr.translate(p["dx"] * self.facing, p["bob"])
        cr.rotate(p["tilt"] * self.facing)
        cr.scale((p["squash"] if abs(p["squash"]) > 0.04 else 0.04) * self.facing, 1)
        cr.translate(0, -g)
        cr.set_line_cap(cairo.LINE_CAP_ROUND); cr.set_line_join(cairo.LINE_JOIN_ROUND)
        back = p["squash"] < 0              # mid-spin, seen from behind
        self._arm(cr, J, "b", INK_BACK, glove=False)
        self._leg(cr, J, "b", p, INK_BACK)
        self._torso(cr, J, back)
        self._leg(cr, J, "f", p, INK)
        self._head(cr, J, p, back)
        self._arm(cr, J, "f", INK, glove=True)
        cr.restore()
        self._extras(cr, p, J, g)
        cr.pop_group_to_source()
        cr.paint_with_alpha(alpha)

    def emote(self, kind, life=1.4):
        self.emotes = [e for e in self.emotes if e[0] != kind or kind in ("note", "heart")]
        self.emotes.append([kind, self.t, life, random.random()])

    def _extras(self, cr, p, J, g):
        if self.box is not None:
            self._box(cr, p, J, g)
        if self.emotes:
            self._emotes(cr, p, J, g)
        if self.sign:
            self._sign(cr, p, J, g)
        if self.stars > 0.02:
            self._stars(cr, p, J, g)
        if self.wall and self.wall[1] > 0.02:
            self._wall(cr)
        if self.face == "closed" and self.airborne is False and p["tilt"] < -1:
            self._zzz(cr, p, J, g)

    def shadow(self, cr, alpha):
        """A soft shadow under his feet (3D only: it grounds him)."""
        if alpha <= 0.01 or self.airborne:
            return
        p = self.pose
        cr.save()
        cr.translate(FOOT_X, FOOT_Y); cr.rotate(self.rot)
        cr.translate(p["dx"] * self.facing, 0)
        cr.scale(1, 0.22)
        grad = cairo.RadialGradient(0, 0, 2, 0, 0, 34)
        grad.add_color_stop_rgba(0, 0, 0, 0, 0.35 * alpha)
        grad.add_color_stop_rgba(1, 0, 0, 0, 0)
        cr.set_source(grad); cr.arc(0, 0, 34, 0, 2 * math.pi); cr.fill()
        cr.restore()

    # ---- silent comedy: everything he would have said, shown
    def _glyph(self, cr, text, x, y, size, rgb, a, rot=0.0, sc=1.0):
        """A bold comic symbol with a dark outline, centred on x, y."""
        cr.save()
        cr.translate(x, y); cr.rotate(rot); cr.scale(sc, sc)
        cr.select_font_face("DejaVu Sans", cairo.FONT_SLANT_NORMAL, cairo.FONT_WEIGHT_BOLD)
        cr.set_font_size(size)
        ext = cr.text_extents(text)
        cr.move_to(-ext.x_bearing - ext.width / 2, -ext.y_bearing - ext.height / 2)
        cr.text_path(text)
        cr.set_source_rgba(0.06, 0.04, 0.12, a); cr.set_line_width(3.2); cr.set_line_join(cairo.LINE_JOIN_ROUND)
        cr.stroke_preserve()
        cr.set_source_rgba(*rgb, a); cr.fill()
        cr.restore()

    def _heart(self, cr, x, y, r, a):
        cr.save(); cr.translate(x, y); cr.scale(r / 10, r / 10)
        cr.move_to(0, 9)
        cr.curve_to(-14, -1, -8, -13, 0, -5)
        cr.curve_to(8, -13, 14, -1, 0, 9)
        cr.close_path()
        cr.set_source_rgba(0.06, 0.04, 0.12, a); cr.set_line_width(2.6); cr.stroke_preserve()
        cr.set_source_rgba(1.0, 0.36, 0.6, a); cr.fill()
        cr.restore()

    def _emotes(self, cr, p, J, g):
        hx, hy = self.to_units(J["head"], p, g)
        side = self.facing
        keep = []
        for e in self.emotes:
            kind, born, life, seed = e
            k = (self.t - born) / life
            if k >= 1:
                continue
            keep.append(e)
            a = min(1.0, (1 - k) * 4) * min(1.0, k * 12 + 0.2)
            pop = 1 + 0.5 * math.exp(-k * life * 9) * math.cos(k * life * 22)        # springs in
            if kind == "!":
                self._glyph(cr, "!", hx + side * 18, hy - 44, 30, (1.0, 0.28, 0.32), a, rot=0.12 * side, sc=pop)
            elif kind == "?":
                wob = 0.25 * math.sin(self.t * 7)
                self._glyph(cr, "?", hx - side * 4, hy - 48 - 4 * k, 30, (1.0, 0.85, 0.3), a, rot=wob, sc=pop)
            elif kind == "anger":                    # the four-curl vein mark, throbbing at his temple
                th = 1 + 0.18 * math.sin(self.t * 18)
                cr.save(); cr.translate(hx - side * 16, hy - 22); cr.scale(th * pop, th * pop)
                cr.set_line_cap(cairo.LINE_CAP_ROUND)
                for q in range(4):
                    cr.save(); cr.rotate(q * math.pi / 2)
                    cr.move_to(2.5, -8); cr.curve_to(2.5, -3, 3, -2.5, 8, -2.5)
                    cr.restore()
                path = cr.copy_path()
                cr.set_source_rgba(0.06, 0.04, 0.12, a); cr.set_line_width(5); cr.stroke()
                cr.append_path(path); cr.set_source_rgba(1.0, 0.22, 0.25, a); cr.set_line_width(2.6); cr.stroke()
                cr.restore()
            elif kind == "sweat":                    # a drop slides down the back of his head
                x, y = hx - side * 19, hy - 14 + 14 * k
                cr.save(); cr.translate(x, y); cr.scale(pop, pop)
                cr.move_to(0, -8); cr.curve_to(5, -1, 6, 6, 0, 7); cr.curve_to(-6, 6, -5, -1, 0, -8)
                cr.set_source_rgba(0.06, 0.04, 0.12, a); cr.set_line_width(2.4); cr.stroke_preserve()
                cr.set_source_rgba(0.55, 0.82, 1.0, a); cr.fill()
                cr.restore()
            elif kind == "heart":
                x = hx + (seed - 0.5) * 40 + 6 * math.sin(self.t * 4 + seed * 6)
                self._heart(cr, x, hy - 34 - 46 * k, 9 + 4 * seed, a)
            elif kind == "note":
                x = hx + side * (14 + 30 * k) + 7 * math.sin(self.t * 5 + seed * 6)
                self._glyph(cr, "♪" if seed < 0.5 else "♫", x, hy - 30 - 52 * k, 20 + 6 * seed,
                            (0.75, 0.62, 1.0), a * 0.95, rot=0.3 * math.sin(self.t * 3 + seed * 6))
            elif kind == "gear":
                x = hx + side * 20 + (seed - 0.5) * 16
                self._glyph(cr, "⚙", x, hy - 40 - 24 * k, 20, (0.85, 0.86, 0.95), a, rot=self.t * 3 * (1 if seed < 0.5 else -1))
        self.emotes = keep

    def _box(self, cr, p, J, g):
        """The invisible box: a pane flares wherever his gloves touch it; at the end a door swings open."""
        t = self.box
        x0, x1, top, bot = FOOT_X - 42, FOOT_X + 42, FOOT_Y - 150, FOOT_Y
        f = self.facing
        fade = min(1.0, t * 3, (BOX_T - t) * 2)
        cr.save()
        cr.set_line_width(1.6)
        cr.set_source_rgba(0.78, 0.88, 1.0, 0.16 * fade)
        cr.rectangle(x0, top, x1 - x0, bot - top); cr.stroke()
        for side in ("f", "b"):                                  # glove prints: ripples on the glass
            hx, hy = self.to_units(J[side + "hand"], p, g)
            near = []
            if abs(hx - x0) < 14: near.append((x0, hy, 0))
            if abs(hx - x1) < 14: near.append((x1, hy, 0))
            if abs(hy - top) < 16: near.append((hx, top, 1))
            for (cx, cy, horiz) in near:
                for ring in range(2):
                    rr = 5 + ((self.t * 18 + ring * 7) % 14)
                    al = (1 - (rr - 5) / 14) * 0.7 * fade
                    cr.set_source_rgba(0.8, 0.9, 1.0, al)
                    if horiz:
                        cr.save(); cr.translate(cx, cy); cr.scale(1, 0.3); cr.arc(0, 0, rr, 0, 2 * math.pi); cr.restore()
                    else:
                        cr.save(); cr.translate(cx, cy); cr.scale(0.3, 1); cr.arc(0, 0, rr, 0, 2 * math.pi); cr.restore()
                    cr.stroke()
        if t > 5.2:                                              # the door: a pane swinging open on its hinge
            k = ease((t - 5.2) / 0.6)
            hinge = x1 if f > 0 else x0
            w = (x1 - x0) * 0.55 * math.cos(k * 1.4)
            cr.set_source_rgba(0.85, 0.92, 1.0, 0.22 * fade)
            cr.rectangle(min(hinge, hinge - f * w), top + 25, abs(w), bot - top - 25); cr.fill()
            cr.set_source_rgba(1, 1, 1, 0.6 * fade)
            cr.arc(hinge - f * w * 0.85, top + 80, 2.2, 0, 2 * math.pi); cr.fill()   # the handle
        cr.restore()

    def _stars(self, cr, p, J, g):
        hx, hy = self.to_units(J["head"], p, g)
        for i in range(3):
            a = self.t * 5 + i * 2 * math.pi / 3
            x, y = hx + math.cos(a) * 24, hy - 28 + math.sin(a) * 7
            r = 4.5 if math.sin(a) > 0 else 3.5          # in front: bigger
            cr.set_source_rgba(1.0, 0.86, 0.3, self.stars)
            cr.move_to(x, y - r)
            for k in range(1, 10):
                rr = r if k % 2 == 0 else r * 0.45
                ang = -math.pi / 2 + k * math.pi / 5
                cr.line_to(x + math.cos(ang) * rr, y + math.sin(ang) * rr)
            cr.close_path(); cr.fill()

    def _wall(self, cr):
        """A pane of glass where there was nothing: it shows only when he hits it."""
        x, a = self.wall
        grad = cairo.LinearGradient(0, FOOT_Y - 230, 0, FOOT_Y)
        grad.add_color_stop_rgba(0, 0.75, 0.85, 1.0, 0)
        grad.add_color_stop_rgba(0.5, 0.75, 0.85, 1.0, 0.35 * a)
        grad.add_color_stop_rgba(1, 0.75, 0.85, 1.0, 0.1 * a)
        cr.set_source(grad)
        cr.rectangle(x - 3, FOOT_Y - 230, 6, 230); cr.fill()
        cr.set_source_rgba(1, 1, 1, 0.8 * a); cr.set_line_width(1.5)       # the crack-shine at nose height
        for dx, dy in ((-9, -6), (8, -12), (-6, 10), (10, 7)):
            cr.move_to(x, FOOT_Y - 150); cr.line_to(x + dx, FOOT_Y - 150 + dy)
        cr.stroke()

    def _leg(self, cr, J, s, p, ink):
        hip, knee, ankle, toe, heel = J[s + "hip"], J[s + "knee"], J[s + "ankle"], J[s + "toe"], J[s + "heel"]
        sock = add(ankle, ((knee[0] - ankle[0]) * 0.2, (knee[1] - ankle[1]) * 0.2))
        cr.set_source_rgb(*ink); cr.set_line_width(11)
        cr.move_to(*hip); cr.line_to(*knee); cr.line_to(*sock); cr.stroke()
        cr.set_source_rgb(*WHITE); cr.set_line_width(8)
        cr.move_to(*sock); cr.line_to(*ankle); cr.stroke()
        cr.set_source_rgb(0.05, 0.05, 0.07); cr.set_line_width(8)
        cr.move_to(*heel); cr.line_to(*toe); cr.stroke()
        cr.set_source_rgba(1, 1, 1, 0.35); cr.set_line_width(1.6)       # a shine on the loafer
        mid = ((heel[0] + toe[0] * 2) / 3, (heel[1] + toe[1] * 2) / 3 - 2.5)
        cr.move_to(*mid); cr.line_to(toe[0] - 1, toe[1] - 2.5); cr.stroke()

    def _arm(self, cr, J, s, ink, glove):
        sh, el, ha = J[s + "sho"], J[s + "elbow"], J[s + "hand"]
        cr.set_source_rgb(*ink); cr.set_line_width(9)
        cr.move_to(*sh); cr.line_to(*el); cr.line_to(*ha); cr.stroke()
        cr.set_source_rgb(*WHITE); cr.set_line_width(4)          # shirt cuff
        cuff = add(ha, ((el[0] - ha[0]) * 0.18, (el[1] - ha[1]) * 0.18))
        cr.move_to(*cuff); cr.line_to(*add(cuff, ((ha[0] - el[0]) * 0.06, (ha[1] - el[1]) * 0.06))); cr.stroke()
        if glove:
            cr.set_source_rgb(*WHITE); cr.arc(ha[0], ha[1], 5.8, 0, 2 * math.pi); cr.fill()
            for i, c in enumerate((VIOLET, LAGOON, ROSE, WHITE)):  # glitter
                tw = 0.5 + 0.5 * math.sin(self.t * 9 + i * 1.7)
                a = i * 1.6 + self.t * 0.8
                cr.set_source_rgba(*c, 0.5 + 0.5 * tw)
                cr.arc(ha[0] + math.cos(a) * 3.2, ha[1] + math.sin(a) * 3.2, 1.1 + 0.6 * tw, 0, 2 * math.pi); cr.fill()
            if math.sin(self.t * 3.1) > 0.85:                       # a star glint
                cr.set_source_rgba(1, 1, 1, 0.9); cr.set_line_width(1.2)
                cr.move_to(ha[0] + 7, ha[1] - 9); cr.line_to(ha[0] + 7, ha[1] - 3)
                cr.move_to(ha[0] + 4, ha[1] - 6); cr.line_to(ha[0] + 10, ha[1] - 6); cr.stroke()
        else:
            cr.set_source_rgb(*SKIN_DARK); cr.arc(ha[0], ha[1], 5, 0, 2 * math.pi); cr.fill()

    def _torso(self, cr, J, back):
        hip, nk = J["hip"], J["neck"]
        cr.set_source_rgb(*INK); cr.set_line_width(25)
        cr.move_to(*hip); cr.line_to(*add(nk, ((hip[0] - nk[0]) * 0.08, (hip[1] - nk[1]) * 0.08))); cr.stroke()
        # violet rim light: the orb's colours live on in him
        cr.set_source_rgba(*VIOLET, 0.55); cr.set_line_width(2)
        cr.move_to(hip[0] - 12, hip[1]); cr.line_to(nk[0] - 12, nk[1] + 4); cr.stroke()
        if not back:                                             # white shirt and the lapel
            ux, uy = (nk[0] - hip[0]) / TORSO, (nk[1] - hip[1]) / TORSO
            fx, fy = -uy, ux                                      # forward, along the body
            top = add(nk, (fx * 4, fy * 4 + 2))
            cr.set_source_rgb(*WHITE)
            cr.move_to(top[0] + fx * 6, top[1] + fy * 6)
            cr.line_to(top[0] - fx * 2, top[1] - fy * 2)
            cr.line_to(top[0] + fx * 6 - ux * 18, top[1] + fy * 6 - uy * 18)
            cr.close_path(); cr.fill()
            cr.set_source_rgb(0.03, 0.03, 0.05); cr.set_line_width(1.5)   # a button
            b = (top[0] + fx * 9 - ux * 24, top[1] + fy * 9 - uy * 24)
            cr.arc(b[0], b[1], 1.4, 0, 2 * math.pi); cr.fill()

    def _head(self, cr, J, p, back):
        hx, hy = J["head"]
        ang = p["lean"] + p["head"]
        cr.save()
        cr.translate(hx, hy); cr.rotate(ang)
        cr.set_source_rgb(*SKIN); cr.arc(0, 0, HEAD_R, 0, 2 * math.pi); cr.fill()
        cr.set_source_rgb(*SKIN_DARK); cr.arc(-6, 2, 4, 0, 2 * math.pi); cr.fill()      # ear
        if not back:
            self._face(cr)
        else:
            cr.set_source_rgb(0.07, 0.06, 0.06); cr.arc(0, -4, HEAD_R - 1, math.pi * 0.95, math.pi * 2.05); cr.fill()
        # the fedora
        cr.save()
        cr.translate(0, -HEAD_R + 6 - p["hat_lift"]); cr.rotate(p["hat"] - 0.12)
        cr.set_source_rgb(0.05, 0.05, 0.07)
        cr.save(); cr.scale(1, 0.2); cr.arc(3, 0, 28, 0, 2 * math.pi); cr.restore(); cr.fill()   # brim
        cr.move_to(-14, -1); cr.curve_to(-15, -12, -13, -22, -4, -22)
        cr.curve_to(0, -18, 4, -18, 8, -22); cr.curve_to(17, -22, 19, -12, 18, -1)
        cr.close_path(); cr.fill()                                                              # crown + dent
        cr.set_source_rgb(*WHITE); cr.rectangle(-14.5, -7, 33, 4.5); cr.fill()                 # band
        cr.set_source_rgba(*VIOLET, 0.6); cr.set_line_width(1.2)
        cr.move_to(-12, -19); cr.curve_to(-14, -12, -14, -6, -14, -3); cr.stroke()            # sheen
        cr.restore()
        if not back:                                                       # the stray curl
            cr.set_source_rgb(0.07, 0.06, 0.06); cr.set_line_width(2.4)
            cr.move_to(9, -HEAD_R + 8); cr.curve_to(14, -HEAD_R + 12, 9, -HEAD_R + 17, 6, -HEAD_R + 14); cr.stroke()
        cr.restore()

    def _face(self, cr):
        lx, ly = self.look
        lx *= self.facing
        ex, ey = 6 + lx * 2.5, 0 + ly * 2
        cr.set_source_rgb(0.08, 0.07, 0.1)
        for x in (ex, ex + 8.5):
            if self.face == "happy":
                cr.set_line_width(2); cr.arc(x, ey + 1.5, 2.6, math.pi * 1.1, math.pi * 1.9); cr.stroke()
            elif self.face == "closed":
                cr.set_line_width(1.8); cr.arc(x, ey, 2.6, math.pi * 0.1, math.pi * 0.9); cr.stroke()
            elif self.face == "annoyed":
                cr.set_line_width(2); cr.move_to(x - 2.8, ey); cr.line_to(x + 2.8, ey); cr.stroke()
            else:
                r = 3.4 if self.face == "wide" else 2.6
                cr.save(); cr.translate(x, ey); cr.scale(0.85, 1.15); cr.arc(0, 0, r, 0, 2 * math.pi); cr.restore(); cr.fill()
                cr.set_source_rgb(1, 1, 1); cr.arc(x + 0.8, ey - 1.1, 0.8, 0, 2 * math.pi); cr.fill()
                cr.set_source_rgb(0.08, 0.07, 0.1)
        cr.set_source_rgba(*ROSE, 0.35); cr.arc(14, 6, 3.2, 0, 2 * math.pi); cr.fill()   # blush
        mx, my = 12, 9.5
        cr.set_source_rgb(0.25, 0.08, 0.1)
        if self.mouth > 0.08:
            cr.save(); cr.translate(mx, my); cr.scale(1, 0.3 + self.mouth)
            cr.arc(0, 0, 3.2, 0, 2 * math.pi); cr.restore(); cr.fill()
        elif self.face == "wide":
            cr.arc(mx, my, 2.0, 0, 2 * math.pi); cr.fill()
        elif self.face == "annoyed":
            cr.set_line_width(1.6); cr.move_to(mx - 3, my + 1); cr.line_to(mx + 3, my - 0.5); cr.stroke()
        else:
            cr.set_line_width(1.6); cr.arc(mx, my - 2, 4, math.pi * 0.2, math.pi * 0.8); cr.stroke()

    def _sign(self, cr, p, J, g):
        a = self.to_units(J["fhand"], p, g)
        b = self.to_units(J["bhand"], p, g)
        cx, top = (a[0] + b[0]) / 2, min(a[1], b[1])
        w, h = 150, 44
        x, y = cx - w / 2, top - h - 34          # on a stick, clear of the hat
        cr.set_source_rgb(0.55, 0.38, 0.22); cr.set_line_width(3)
        cr.move_to(cx, top + 4); cr.line_to(cx, y + h); cr.stroke()
        cr.set_source_rgb(1, 0.98, 0.9)
        r = 6
        cr.new_sub_path()
        cr.arc(x + w - r, y + r, r, -math.pi / 2, 0); cr.arc(x + w - r, y + h - r, r, 0, math.pi / 2)
        cr.arc(x + r, y + h - r, r, math.pi / 2, math.pi); cr.arc(x + r, y + r, r, math.pi, 1.5 * math.pi)
        cr.close_path(); cr.fill_preserve()
        cr.set_source_rgb(0.15, 0.12, 0.2); cr.set_line_width(2); cr.stroke()
        cr.select_font_face("Adwaita Sans", cairo.FONT_SLANT_NORMAL, cairo.FONT_WEIGHT_BOLD)
        cr.set_font_size(19)
        ext = cr.text_extents(self.sign)
        cr.move_to(cx - ext.width / 2 - ext.x_bearing, y + h / 2 - ext.height / 2 - ext.y_bearing)
        cr.show_text(self.sign)

    def _zzz(self, cr, p, J, g):
        hx, hy = self.to_units(J["head"], p, g)
        cr.select_font_face("Adwaita Sans", cairo.FONT_SLANT_ITALIC, cairo.FONT_WEIGHT_BOLD)
        for i in range(3):
            ph = (self.t * 0.5 + i / 3) % 1
            cr.set_source_rgba(*VIOLET, 1 - ph)
            cr.set_font_size(10 + 8 * ph)
            cr.move_to(hx + 8 + 18 * ph, hy - 22 - 40 * ph)
            cr.show_text("z")


# ------------------------------------------------------------------ the window
class DancerWindow(Gtk.ApplicationWindow):
    def __init__(self, app, desk):
        super().__init__(application=app, title="orbit-baby-dancer")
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
        self.gl = None
        if THREE_D and R3:
            self.shadow = Gtk.DrawingArea(); self.shadow.set_size_request(AW, AH)
            self.shadow.set_draw_func(lambda _a, cr, w, h: (cr.scale(w / UW, h / UH), self.me.shadow(cr, self.alpha)))
            self.shadow.set_can_target(False)
            self.fixed.put(self.shadow, 0, 0)
            self.gl = Gtk.GLArea(); self.gl.set_size_request(AW, AH)
            self.gl.set_allowed_apis(Gdk.GLAPI.GL); self.gl.set_required_version(3, 3)
            self.gl.set_has_depth_buffer(False); self.gl.set_can_target(False)
            self.r3d = R3.Renderer(UW, UH, FOOT_X, FOOT_Y)
            self.gl.connect("realize", self._gl_realize)
            self.gl.connect("render", self._gl_render)
            self.fixed.put(self.gl, 0, 0)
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
        self.bubble_until, self.bubble_xy = 0.0, None

        self.me = Moonie()
        self.voice = Voice()
        self.brain = D.Brain()
        self.plan = []                        # steps of a scripted gag (dancer_brain.plan_detour)
        self.first_gag = True                 # he opens with the detour gag
        self.stars_until = 0.0
        self.wall_hit = None                  # (wall x monitor px, time) of the last bonk
        self.ptr = Pointer()
        self.mon, self.away_since = None, None
        self.ls, self.ls_at = [], 0.0
        self.x = self.y = 0.0
        self.vx = self.vy = 0.0
        self.air = False
        self.surf = "floor"                   # floor | rwall | lwall | ceil
        self.pill = None                      # Orbit's open panel (padded rect), to keep clear of
        self.note_at = 0.0                    # last musical note / gear puff
        self.beat = D.BeatClock()             # the beat of what Chrome is playing (dancer_ear.py)
        self.act_bt = 0.0                     # time into the act, run at the song's tempo while dancing
        self.dip = (0.0, 0.0)                 # (bob, head nod) added on the beat this frame
        self.body_rect = None                 # his body on screen (monitor px), for the bubble
        self.act, self.act_t0 = D.Act("look", 1.0), 0.0
        self.alpha = 0.0
        self.mode, self.task = "idle", None
        self.clicks, self.click_timer = 0, None
        self.flee_at, self.caught = -1e9, False
        self.rick = D.Rickroll(RICK_MIN, time.monotonic())
        # copying the dancer in a video you watch (dancer_watch.py)
        self.video = None                     # the video on his monitor (monitor px x, y, w, h)
        self.copy_angles, self.copy_body = {}, {}
        self.copy_seen_at, self.copy_good_since = -1e9, None
        self.copying, self.copy_said_at = False, 0.0
        self.meter = D.DanceMeter()           # is the person in the video actually dancing?
        self.music = False                    # something is playing (on screen or not)
        self.ankles = []                      # (t, ankle y in torso lengths) for jumps
        self.region_key = None
        self.last = time.monotonic()
        self.talk_until = 0.0

        click = Gtk.GestureClick(button=0)
        click.connect("pressed", self._click)
        self.area.add_controller(click)
        bclick = Gtk.GestureClick()
        bclick.connect("pressed", lambda *_: post("/api/open"))
        self.bubble.add_controller(bclick)
        self.connect("realize", lambda *_: self._set_region())
        self.add_tick_callback(self._tick)

    # ------------------------------------------------------------ 3D
    def _gl_realize(self, area):
        area.make_current()
        try:
            if area.get_error():
                raise RuntimeError(area.get_error().message)
            self.r3d.realize()
            self.me.r3d = self.r3d
            print("dancer: 3D on", flush=True)
        except Exception as e:                     # no GL 3.3: he stays 2D
            print("dancer: no 3D, drawing flat:", e, flush=True)
            self.me.r3d = None
            area.set_visible(False); self.shadow.set_visible(False)

    def _gl_render(self, area, ctx):
        if self.me.r3d:
            try:
                self.r3d.render(self.me, skeleton, ground_of, STAND, self.alpha, self.me.t)
            except Exception as e:
                print("dancer: 3D failed, drawing flat:", e, flush=True)
                self.me.r3d = None
                area.set_visible(False); self.shadow.set_visible(False)
        return True

    # ------------------------------------------------------------ talking
    def say(self, text, sub="", secs=3.5, aloud=True):
        self.now.set_text(text); self.goal.set_text(sub); self.goal.set_visible(bool(sub))
        self.now.set_width_chars(min(34, len(text)))     # in a Fixed a wrapping label shrinks to a word
        self.bubble.set_visible(True)
        self.bubble.remove_css_class("bad")
        self.bubble_until = time.monotonic() + secs
        if aloud and secs != math.inf:
            self.voice.say(text)
            self.talk_until = time.monotonic() + min(3.0, 0.07 * len(text) + 0.3)
        return GLib.SOURCE_REMOVE

    def start(self, name, dur, keep_plan=False, **kw):
        if not keep_plan:
            self.plan = []                    # anything else that happens ends a gag
        self.act, self.act_t0 = D.Act(name, dur, **kw), time.monotonic()
        self.act_bt = 0.0

    def _step(self):
        """Play the next step of a scripted gag."""
        while self.plan:
            st = self.plan.pop(0)
            do = st["do"]
            if do == "say":
                self.say(D.line(st["kind"]), secs=2.2)
                continue
            if do == "teleport":
                self.x = st["x"]
                continue
            if do == "walk":
                self._walk_on("floor", st["tx"], speed=st["speed"], keep_plan=True, offscreen=st.get("offscreen", False))
            elif do == "bonk":
                self.start("bonk", 1.1 if st["hard"] else 0.8, keep_plan=True, v=-st["dir"] * (260 if st["hard"] else 150))
                self.wall_hit = (self.x + st["dir"] * 24, time.monotonic())
                self.me.emote("anger", 1.6)
                self.stars_until = time.monotonic() + (2.6 if st["hard"] else 1.4)
            elif do == "look":
                self.start("look", st["dur"], keep_plan=True)
                self.me.emote("?", min(2.0, st["dur"] + 0.3))
            elif do == "dance":
                self.start("dance", st["dur"], keep_plan=True, move=st["move"])
            return True
        return False

    # ------------------------------------------------------------ input
    def _click(self, g, n, x, y):
        b = g.get_current_button()
        if b == 3:
            self.start("sing", 9.0)
            self.voice.sing()
            self.talk_until = time.monotonic() + 9.0
            self.say("♪ " + " ".join(w for w, _, _ in D.SONG[:2]) + " ♪", secs=4.5, aloud=False)
            return
        if b == 2:
            self._rickroll()
            return
        if self.mode == "working" or self.bubble_until == math.inf:
            post("/api/open"); return
        self.clicks = n
        if self.click_timer:
            GLib.source_remove(self.click_timer)
        self.click_timer = GLib.timeout_add(300, self._clicked)

    def _clicked(self):
        self.click_timer = None
        what = D.resolve_clicks(self.clicks)
        if self.air:
            return GLib.SOURCE_REMOVE
        if self.act.name == "copy" and what != "orbit":
            self.say(D.line("copy_busy"), secs=2)
            return GLib.SOURCE_REMOVE
        if what == "orbit":
            self.start("hat", 1.6)
            post("/api/open")
        elif what == "combo":
            self.me.face = "annoyed"
            self.say(D.line("combo"))
            self.me.emote("anger", 1.8)
            self.start("combo", 7.0, seq=random.sample(D.DANCES, 4))
        else:
            move = random.choice(D.DANCES)
            self.start("dance", 2.6, move=move)
            self.say(D.line("click"))
            for _ in range(3):
                self.me.emote("heart", 1.6 + random.random() * 0.6)
        return GLib.SOURCE_REMOVE

    def _rickroll(self):
        if self.air or self.surf != "floor":
            return
        self.say(D.line("rick_intro"), secs=2.5)
        self.start("sign", 3.4, then="rick")

    # ------------------------------------------------------------ the video you watch
    def watched(self, obj):
        now = time.monotonic()
        v = obj.get("video")
        self.music = bool(obj.get("playing", v))
        if not v or not self.mon:
            self.video, self.copy_good_since = None, None
            self.meter.feed(now, None, 1, 1)
            return GLib.SOURCE_REMOVE
        x, y, w, h = v[0] - self.mon["x"], v[1] - self.mon["y"], v[2], v[3]
        if not (0 <= x + w / 2 < self.mon["w"] and 0 <= y + h / 2 < self.mon["h"]):
            self.video = None                 # on another monitor
            return GLib.SOURCE_REMOVE
        self.video = (x, y, w, h)
        kp = obj.get("kp")
        self.meter.feed(now, kp, w, h)
        angles, body = D.copy_pose(kp, w, h) if kp else ({}, {})
        if body.get("torso") and body.get("arms"):
            self.copy_angles, self.copy_body, self.copy_seen_at = angles, body, now
            self.copy_good_since = self.copy_good_since or now
            if body.get("legs") and body.get("torso_len"):
                self.ankles = [a for a in self.ankles if now - a[0] < 2.0] + [(now, body["ankle_y"] / body["torso_len"])]
        else:
            self.copy_good_since = None
        return GLib.SOURCE_REMOVE

    def _stage(self):
        x, y, w, h = self.video
        return (float(x + 30), float(x + w - 30), float(min(y + h - 6, self.mon["h"])))

    def _copy(self, now):
        """Watching a dancer: hop onto the bottom of the video, beside them, and copy them."""
        fresh = self.video is not None and now - self.copy_seen_at < 2.5
        if not self.copying:
            # someone dancing, not just someone on screen (a singer on a couch, a close-up)
            if not (fresh and self.meter.dancing and self.copy_good_since):
                return
            if self.busy() or self.act.name in ("sign", "sing"):
                return
            self.copying, self.copy_said_at = True, now
            self.say(D.line("copy_start"))
            if self.surf != "floor" and not self.air:
                self._drop()
            return
        if not fresh or not self.meter.dancing:
            self.copying = False
            self.say(D.line("copy_stop" if not fresh else "copy_quiet"), secs=3)
            if self.act.name == "copy":
                self.start("look", 1.0)           # the stage goes away under him: he drops off
            return
        if self.air or self.surf != "floor" or self.caught:
            return
        stage = self._stage()
        on = D.ledge_under([stage], self.x, self.y, tol=8) is not None
        if not on and self.act.name != "jump":
            tx = D.copy_spot((self.copy_body.get("hip") or (0.5, 0))[0], stage[0], stage[1])
            self.start("jump", 0.35, tx=tx, ty=stage[2])
        elif on and self.act.name != "copy":
            self.start("copy", math.inf)
            self.me.facing = 1
        if on and now - self.copy_said_at > random.uniform(25, 40):
            self.copy_said_at = now
            self.say(D.line("copy_mid"), aloud=random.random() < 0.4, secs=2.5)

    def _copied_pose(self, target, now):
        """Lay the dancer's angles over the groove pose (unwrapped, so arms never spin round)."""
        cur = self.me.pose
        for k, v in self.copy_angles.items():
            target[k] = D.unwrap(cur[k], v) if k.endswith(("a1", "a2", "l1", "l2")) else v
        target["spread"] = 1.0
        if self.copy_body.get("legs") and len(self.ankles) > 3:
            base = max(a[1] for a in self.ankles)
            lift = (base - self.ankles[-1][1]) * TORSO
            target["bob"] = -min(45.0, max(0.0, lift - 4))     # they jump, he jumps
        return target

    # ------------------------------------------------------------ the music in Chrome
    def heard(self, obj):
        now = time.monotonic()
        if obj.get("drop"):
            self._the_drop(now)
        else:
            self.beat.feed(obj, now)
        return GLib.SOURCE_REMOVE

    def _the_drop(self, now):
        """The bass slams back in: his biggest move, a burst of notes, his glow flaring."""
        if self.air or self.surf != "floor" or self.busy() or self.act.name in ("copy", "sign", "box", "sleep", "flee"):
            return
        self.start("dance", 2.6, move="spin")
        self.me.emote("!", 1.0)
        for _ in range(4):
            self.me.emote("note", 1.6 + random.random())
        self.say(D.line("drop"), secs=1.6, aloud=False)

    # ------------------------------------------------------------ server state
    def busy(self):
        """Orbit is in the middle of a task (a failed one keeps mode "working" so you can see it)."""
        return self.mode == "working" and bool(self.task) and self.task.get("status") in ("planning", "running", "failing", "confirm")

    def apply(self, s):
        if self.hl:
            self.hl.update(s.get("task") if s.get("mode") == "working" else None)
        was = (self.task or {}).get("status")
        self.mode, self.task = s.get("mode"), s.get("task")
        now = (self.task or {}).get("status")
        if now in ("failed", "stopped") and was in ("planning", "running", "failing") and not self.air:
            self.start("shrug", 2.2)                     # oh well: palms up
            self.me.emote("sweat" if now == "failed" else "?", 1.8)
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
        self.ask.set_visible(bool(capsule_ui.asking(task)))
        self.say(now, sub, secs=math.inf, aloud=False)
        (self.bubble.add_css_class if status in ("failed", "stopped") else self.bubble.remove_css_class)("bad")
        if status == "done" and self.act.name != "dance" and not self.air:
            self.start("dance", 2.6, move="spin")

    # ------------------------------------------------------------ the frame
    def _tick(self, *_):
        now = time.monotonic()
        dt = max(1 / 240, min(1 / 20, now - self.last)); self.last = now
        c = self.desk.cursor
        if c is None or not self.desk.mons:
            return GLib.SOURCE_CONTINUE
        gx, gy, ct = c
        here = self.desk.monitor_at(gx, gy)
        if self.mon is None:
            self._move_to_monitor(here)
        elif here and here["name"] != self.mon["name"]:
            self.away_since = self.away_since or now
            if now - self.away_since > 6:            # you have moved over there: so does he
                self._move_to_monitor(here)
        else:
            self.away_since = None
        mon = next((m for m in self.desk.mons if m["name"] == self.mon["name"]), self.mon)
        self.mon = mon
        if now - self.ls_at > 0.25:
            self.ls, self.ls_at = D.ledges(mon, self.desk.clients, BODY_H), now
            self.pill = D.pill_zone(mon, self.desk.clients)
            if self.copying and self.video:
                self.ls.append(self._stage())
            self._step_aside()
        self.ptr.feed(gx - mon["x"], gy - mon["y"], ct)
        still = self.ptr.still_for(now)

        self._copy(now)                                          # (also in fullscreen: that is where videos play)
        hidden = self.desk.fullscreen and not self.copying     # a fullscreen video is a fine stage
        want = 0.0 if hidden else 1.0
        self.alpha += (want - self.alpha) * (1 - math.exp(-dt * 6))

        if not hidden:
            self._react(now, still)
            self._physics(now, dt)
            self._advance(now, still)
            if self.surf == "floor" and not self.air and not self.copying and self.act.name not in ("sleep", "sign") and \
                    self.rick.due(now, self.mode, self.desk.fullscreen, still):
                self._rickroll()

        # pose
        me = self.me
        me.t += dt
        b_on = self.beat.on(now)
        self.act_bt += dt * (self.beat.rate(now) if b_on and self.act.name in ("dance", "combo", "look", "sing") else 1.0)
        me.box = now - self.act_t0 if self.act.name == "box" and not self.air else None
        # silent music: notes drift up while he dances to something playing; gears while Orbit works
        music = self.music or self.beat.hearing(now)
        dancing = self.act.name in ("dance", "combo", "copy", "sing") or (self.act.name == "moonwalk" and music)
        beat_now = self.beat.crossed(now)
        if dancing and b_on:                       # a note on every other beat
            if beat_now and self.beat.beat_n % 2 == 0:
                self.note_at = now; me.emote("note", 2.2)
        elif dancing and (music or self.act.name == "sing") and now - self.note_at > 0.55:
            self.note_at = now; me.emote("note", 2.2)
        elif self.busy() and now - self.note_at > 0.9:
            self.note_at = now; me.emote("gear", 1.6)
        name, t = self._pose_name(now)
        target = pose_for("groove" if name == "copy" else name, t, self.act.kw)
        if name == "copy":
            target = self._copied_pose(target, now)
        k = 1 - math.exp(-dt * (40 if name in ("robot", "spin", "sprinkler") else 16))
        me.pose["bob"] -= self.dip[0]; me.pose["head"] -= self.dip[1]     # last frame's beat, off again
        for key, v in target.items():
            me.pose[key] = v if key in SNAP or REDUCE_MOTION else me.pose[key] + (v - me.pose[key]) * k
        # on the beat: a little dip and a nod (more when the song goes harder), his glow flashing with it
        groove = 0.0 if self.air or REDUCE_MOTION or name in ("sleep", "flee", "fall", "air") else self.beat.pulse(now)
        groove *= 0.6 + 0.8 * self.beat.energy() if groove else 1
        self.dip = (3.2 * groove, 0.14 * groove)
        me.pose["bob"] += self.dip[0]; me.pose["head"] += self.dip[1]
        me.pulse = groove if b_on else None
        me.airborne = self.air
        want_rot = D.ROT[self.surf]
        turn = (want_rot - me.rot + math.pi) % (2 * math.pi) - math.pi
        me.rot = want_rot if REDUCE_MOTION else me.rot + turn * (1 - math.exp(-dt * 9))
        me.mouth = (0.5 + 0.5 * math.sin(now * 22)) if now < self.talk_until else 0.0
        me.sign = "Never gonna…" if self.act.name == "sign" and now - self.act_t0 > 0.35 else None
        me.stars += ((1.0 if now < self.stars_until else 0.0) - me.stars) * (1 - math.exp(-dt * 8))
        if self.wall_hit and now - self.wall_hit[1] < 0.9:
            me.wall = (FOOT_X + (self.wall_hit[0] - self.x) / S, 1 - (now - self.wall_hit[1]) / 0.9)
        else:
            me.wall = None
        self._face(now, name)
        self._gaze(dt)

        if os.environ.get("ORBIT_BABY_DEBUG") and int(now * 2) != int((now - dt) * 2):
            print(f"dancer: {self.act} pose={name} air={self.air} caught={self.caught} xy=({self.x:.0f},{self.y:.0f}) "
                  f"v=({self.vx:.0f},{self.vy:.0f}) ledges={len(self.ls)} alpha={self.alpha:.2f} "
                  f"alloc={self.area.get_width()}x{self.area.get_height()} "
                  f"beat={self.beat.on(now) and round(self.beat.bpm())} energy={self.beat.energy():.2f}", flush=True)
        me.flat = self.act.name == "copy"
        me.step3d(dt)
        x0 = int(self.x - FOOT_X * S)
        y0 = int(self.y - FOOT_Y * S)
        self.fixed.move(self.area, x0, y0)
        if self.gl and self.gl.get_visible():
            self.fixed.move(self.shadow, x0, y0); self.fixed.move(self.gl, x0, y0)
            self.gl.queue_render(); self.shadow.queue_draw()
        self._place_bubble(now)
        self._set_region()
        self.area.queue_draw()
        return GLib.SOURCE_CONTINUE

    def _move_to_monitor(self, mon):
        if not mon:
            return
        first = self.mon is None
        self.mon, self.away_since = mon, None
        self.ls = D.ledges(mon, self.desk.clients, BODY_H)
        ground = self.ls[0]
        # he drops in from the top somewhere along the bottom third
        self.x = random.uniform(ground[0] + 100, max(ground[0] + 101, ground[1] - 100))
        self.y = -BODY_H if not first else ground[2]
        self.vx, self.vy, self.air, self.surf = 0.0, 0.0, not first, "floor"
        self.start("fall" if self.air else "look", 1.0)
        gm = next((m for m in Gdk.Display.get_default().get_monitors() if m.get_connector() == mon["name"]), None)
        if gm:
            if not first:
                self.set_visible(False)
            LS.set_monitor(self, gm)
            if not first:
                self.set_visible(True)
        self.region_key = None

    # ------------------------------------------------------------ behaviour
    def _react(self, now, still):
        if self.air or self.act.name in ("sign", "sing", "combo", "copy"):
            self.caught = False
            return
        u = D.up_of(self.surf)
        r = D.flee_from(self.ptr, self.x + u[0] * BODY_H / 2, self.y + u[1] * BODY_H / 2, BODY_H)
        if r == "flee" and now - self.flee_at > 1.5 and self.surf != "floor":
            self.flee_at, self.caught = now, False
            self.say(D.line("fall"), secs=2, aloud=random.random() < 0.5)
            self._drop()
        elif r == "flee" and now - self.flee_at > 1.5:
            self.flee_at = now
            self.caught = False
            if self.act.name == "sleep":
                self.say(D.line("wake"))
            elif random.random() < 0.6:
                self.say(D.line("flee"), aloud=random.random() < 0.5)
            x0, x1, y = self._ledge() or self.ls[0]
            away = 1 if self.x >= self.ptr.x else -1
            tx = x1 - 30 if away > 0 else x0 + 30
            if abs(tx - self.x) < 120:              # cornered: over the pointer he goes
                self.vx, self.vy, self.air = -away * 380, -1150, True
                self.start("air", 0.1)
            else:
                self.start("flee", abs(tx - self.x) / 430, tx=tx, speed=430)
            self.me.emote("sweat", 1.3)
        elif r == "still" and self.act.name not in ("flee", "sleep"):
            if not self.caught and random.random() < 0.3:
                self.say(D.line("caught"), aloud=False, secs=2)
            if not self.caught:
                self.me.emote("!", 1.1)
            self.caught = True
        elif r is None:
            self.caught = False

    def _step_aside(self):
        """Orbit's panel is open: he must not stand in front of the answer. Out the nearer side."""
        if not self.pill or self.air or self.surf != "floor" or self.copying:
            return
        if self.act.name in ("walk", "moonwalk") and self.act.kw.get("aside"):
            return                                       # already on his way out
        if not D.in_zone(self.pill, self.x, self.y, BODY_H):
            return
        L, _, R, _ = self._bounds()
        tx = D.clear_of(self.pill, self.x, self.x, self.y, BODY_H, L + 20, R - 20)
        self._walk_on("floor", tx, speed=260, aside=True)
        if self.bubble_until < time.monotonic():
            self.say(D.line("aside"), aloud=False, secs=1.6)

    def _ledge(self):
        i = D.ledge_under(self.ls, self.x, self.y, tol=6)
        return self.ls[i] if i is not None else None

    def _physics(self, now, dt):
        mw = self.mon["w"]
        if self.air:
            self.vy += D.GRAVITY * dt
            nx, ny = self.x + self.vx * dt, self.y + self.vy * dt
            if nx < 30 or nx > mw - 30:
                self.vx = -self.vx * 0.5; nx = max(30, min(mw - 30, nx))
            hit = D.landing(self.ls, nx, self.y, ny) if self.vy > 0 else None
            self.x = nx
            if hit is not None:
                self.y, self.air, self.vx, self.vy = hit, False, 0.0, 0.0
                self.start("land", 0.4)
                if random.random() < 0.25:
                    self.say(D.line("land"), aloud=False, secs=2)
            else:
                self.y = ny
            return
        if self.act.name == "bonk":                           # knocked back off the wall
            v = self.act.kw["v"]
            self.x += v * dt
            self.act.kw["v"] = v * math.exp(-dt * 7)
            return
        if self.surf == "floor" and not self.act.kw.get("offscreen") and self._ledge() is None:
            # the window under him moved: follow it if it is close, else fall
            near = [l for l in self.ls if l[0] - 2 <= self.x <= l[1] + 2 and abs(l[2] - self.y) < 50]
            if near:
                self.y = min(near, key=lambda l: abs(l[2] - self.y))[2]
            else:
                self.air, self.vx, self.vy = True, 0.0, 0.0
                self.start("fall", 0.1)
                if random.random() < 0.5:
                    self.say(D.line("fall"), secs=2)
                return
        a = self.act
        if a.name in ("walk", "moonwalk", "flee") and not self.caught:
            axis = "y" if self.surf in ("rwall", "lwall") else "x"
            cur, tx = getattr(self, axis), a.kw["tx"]
            step = a.kw["speed"] * dt
            if abs(tx - cur) <= step:
                setattr(self, axis, tx)
                a.dur = 0
            else:
                setattr(self, axis, cur + (step if tx > cur else -step))

    def _advance(self, now, still):
        a = self.act
        t = now - self.act_t0
        if self.air or self.caught:
            return
        if a.name == "jump" and not a.kw.get("gone"):
            a.kw["gone"] = True
            self.vx, self.vy, _ = D.jump_to(a.kw["tx"] - self.x, a.kw["ty"] - self.y)
            self.vy = min(self.vy, -500.0)
            self.me.facing = 1 if self.vx >= 0 else -1
            self.air = True
            return
        if a.name == "sleep" and still < 0.5 and self.ptr.speed > 900:
            self.say(D.line("wake"))
            self.start("look", 1.2)
            return
        if t < a.dur:
            return
        if self.plan and not self.copying:
            if self._step():
                return
        if a.name == "sign":
            subprocess.Popen(["xdg-open", D.Rickroll.URL], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            self.say(D.line("rick_after"))
            self.start("dance", 2.6, move="spin")
            return
        if a.kw.get("tour") or self.surf != "floor":
            self._tour(a)
            return
        if self.busy():
            self.start("dance", 2.0, move="robot")       # dances while Orbit works
            return
        ledge = self._ledge() or self.ls[0]
        nxt = self.brain.next_act(self.x, ledge, self.ls, still, self.mon["w"], ground=ledge == self.ls[0],
                                  music=self.music or self.beat.hearing(now))
        if self.pill and nxt.name in ("detour", "climb"):   # no big tours across the open panel
            nxt = D.Act("look", 1.0)
        if self.pill and nxt.name in ("walk", "moonwalk"):
            L, _, R, _ = self._bounds()
            nxt.kw["tx"] = D.clear_of(self.pill, self.x, nxt.kw["tx"], self.y, BODY_H, L + 20, R - 20)
            nxt.dur = abs(nxt.kw["tx"] - self.x) / nxt.kw.get("speed", 140) + 0.1
        if self.first_gag and ledge == self.ls[0] and not self.pill:
            self.first_gag = False
            nxt = D.Act("detour", 0.0)
        if nxt.name == "detour":
            wall = D.wall_between(self.mon, self.desk.clients, near=self.mon["w"] / 2)
            if abs(wall - self.x) < 120:              # standing at the wall already: just stroll
                nxt = D.Act("look", 1.0)
            else:
                self.plan = D.plan_detour(self.x, wall, self.mon["w"])
                self._step()
                return
        if nxt.name == "climb":
            L, T, R, B = self._bounds()
            tx = R - 14 if nxt.kw["side"] == "right" else L + 14
            self.me.facing = D.facing_for("floor", tx - self.x)
            self.start("walk", abs(tx - self.x) / 150 + 0.1, tx=tx, speed=150, tour=nxt.kw["side"])
            return
        if nxt.name == "sleep":
            self.say(D.line("sleep"), aloud=False, secs=2.5)
        if nxt.name == "dance" and self.beat.on(now):          # dancing to Chrome: a move that fits, 8 beats long
            nxt = D.Act("dance", 8 * self.beat.period(), move=self.beat.move(random))
        self.act, self.act_t0, self.act_bt = nxt, now, 0.0
        if nxt.name in ("walk", "moonwalk"):
            ahead = 1 if nxt.kw["tx"] > self.x else -1
            self.me.facing = ahead if nxt.name == "walk" else -ahead

    def _bounds(self):
        l, t, r, b = self.mon.get("reserved") or (0, 0, 0, 0)
        return l, t, self.mon["w"] - r, self.mon["h"] - b

    def _walk_on(self, surf, to, name="walk", speed=140.0, keep_plan=False, **kw):
        axis = "y" if surf in ("rwall", "lwall") else "x"
        delta = to - getattr(self, axis)
        self.me.facing = D.facing_for(surf, delta, moonwalk=name == "moonwalk")
        self.start(name, abs(delta) / speed + 0.1, keep_plan=keep_plan, tx=to, speed=speed, **kw)

    def _tour(self, a):
        """The climb: floor corner → up the side → along the top upside down → drop."""
        L, T, R, B = self._bounds()
        side = a.kw.get("tour")
        if self.surf == "floor" and side:                     # at the corner: onto the wall
            self.surf = "rwall" if side == "right" else "lwall"
            self.x, self.y = (R if side == "right" else L), B - 14
            self._walk_on(self.surf, T + 14, speed=random.uniform(120, 170))
            if random.random() < 0.3:
                self.say(random.choice(["Going up!", "Parkour!", "Don't tell gravity."]), secs=2)
        elif self.surf in ("rwall", "lwall"):                 # at the top: onto the ceiling
            right = self.surf == "rwall"
            self.surf, self.y = "ceil", T
            self.x = R - 14 if right else L + 14
            far = random.uniform(L + 160, R - 160)
            self._walk_on("ceil", far, name=random.choice(["walk", "moonwalk"]), speed=random.uniform(100, 150))
        elif self.surf == "ceil" and a.name in ("walk", "moonwalk") and random.random() < 0.55:
            self.start("dance", random.uniform(2.2, 3.2), move=random.choice(D.DANCES[:5]))
        else:
            self._drop()

    def _drop(self):
        """Let go of a wall or the top: he flips over in the air and lands below."""
        if self.surf == "floor":
            return
        u = D.up_of(self.surf)
        self.x += u[0] * BODY_H * 0.6
        self.y += u[1] * BODY_H * 0.6 + (BODY_H if self.surf == "ceil" else 0)
        L, T, R, B = self._bounds()
        self.x = max(L + 30, min(R - 30, self.x))
        self.surf, self.air = "floor", True
        self.vx, self.vy = u[0] * 120, -150.0
        self.start("fall", 0.1)

    def _pose_name(self, now):
        a, t = self.act, now - self.act_t0
        if a.name in ("dance", "combo", "look", "sing"):
            t = self.act_bt                      # at the song's tempo when there is one
        if self.air:
            return ("fall", t) if a.name == "fall" or self.vy > 900 else ("air", t)
        if self.caught:
            return "caught", t
        if a.name == "flee":
            self.me.facing = 1 if a.kw["tx"] > self.x else -1
        if a.name == "dance":
            return a.kw["move"], t
        if a.name == "combo":
            seq = a.kw["seq"]
            i = min(len(seq) - 1, int(t / (a.dur / len(seq))))
            return seq[i], t - i * a.dur / len(seq)
        if a.name == "jump":
            return "land", 0.0
        return a.name, t

    def _face(self, now, name):
        me = self.me
        if name == "sleep":
            me.face = "closed"
        elif self.air or name in ("flee", "fall", "bonk"):
            me.face = "wide"
        elif self.act.name == "combo" and now - self.act_t0 < 1.5:
            me.face = "annoyed"
        elif name in ("caught", "sing", "hat", "toe", "jazz", "land", "copy") or (self.task or {}).get("status") == "done":
            me.face = "happy"
        elif (self.task or {}).get("status") in ("failed", "stopped") and self.bubble_until == math.inf:
            me.face = "annoyed"
        else:
            me.face = "open"

    def _gaze(self, dt):
        if (self.caught or self.act.name == "look") and self.ptr.x is not None and not self.air:
            want = self.ptr.y - self.y if self.surf in ("rwall", "lwall") else self.ptr.x - self.x
            if abs(want) > 10:
                self.me.facing = D.facing_for(self.surf, want)
        u = D.up_of(self.surf)
        hx, hy = self.x + u[0] * BODY_H * 0.8, self.y + u[1] * BODY_H * 0.8
        dx, dy = (self.ptr.x or hx) - hx, (self.ptr.y or hy) - hy
        dd = math.hypot(dx, dy) or 1
        want = (dx / dd * self.me.facing, dy / dd)
        k = 1 - math.exp(-dt * 18)
        lx, ly = self.me.look
        self.me.look = (lx + (want[0] * self.me.facing - lx) * k, ly + (want[1] - ly) * k)

    # ------------------------------------------------------------ widgets
    def _place_bubble(self, now):
        if self.bubble.get_visible() and now > self.bubble_until:
            self.bubble.set_visible(False)
        if not self.bubble.get_visible():
            self.bubble_xy = None
            return
        bw, bh = self.bubble.get_width() or 220, self.bubble.get_height() or 40
        x0, y0, w, h = self.body_rect or (self.x - 20, self.y - BODY_H, 40, BODY_H)
        bx, by = x0 + w / 2 - bw / 2, y0 - bh - 6
        if by < 6:                                   # no room above: below him
            by = y0 + h + 6
        bx = max(6, min(self.mon["w"] - bw - 6, bx))
        by = max(6, min(self.mon["h"] - bh - 6, by))
        if self.bubble_xy:
            bx = self.bubble_xy[0] + (bx - self.bubble_xy[0]) * 0.35
            by = self.bubble_xy[1] + (by - self.bubble_xy[1]) * 0.35
        self.bubble_xy = (bx, by)
        self.fixed.move(self.bubble, int(bx), int(by))

    def _set_region(self):
        surf = self.get_surface()
        if not surf:
            return
        rects = []
        if self.alpha > 0.3:
            x0, y0, x1, y1 = self.me.bbox()
            ox, oy = self.x - FOOT_X * S, self.y - FOOT_Y * S
            self.body_rect = (int(ox + x0 * S), int(oy + y0 * S), int((x1 - x0) * S), int((y1 - y0) * S))
            rects.append(self.body_rect)
            if self.bubble_xy and self.bubble.get_visible():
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
        self.me.draw(cr, self.alpha)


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


def helper(script, handler, what):
    """Runs a helper in the project's .venv (numpy and friends) and hands its JSON lines over."""
    if not os.path.exists(VENV_PY):
        print(f"dancer: no .venv, so no {what} (see README)", flush=True)
        return
    while True:
        try:
            proc = subprocess.Popen([VENV_PY, "-I", os.path.join(HERE, script)],
                                    stdout=subprocess.PIPE, text=True, bufsize=1)
            for line in proc.stdout:
                obj = json.loads(line)
                if obj.get("error"):
                    print(f"dancer: {script}:", obj["error"], flush=True)
                    return
                GLib.idle_add(handler, obj)
        except Exception as e:
            print(f"dancer: {script}", e, flush=True)
        time.sleep(5)


def watch(win):
    helper("dancer_watch.py", win.watched, "copying videos")


def listen(win):
    helper("dancer_ear.py", win.heard, "dancing to the beat")


OFF = os.path.join(os.environ.get("XDG_STATE_HOME") or os.path.expanduser("~/.local/state"), "orbit-baby", "dancer.off")


def main():
    if os.path.exists(OFF):          # touch this file to keep him away; remove it to have him back
        print(f"dancer: off ({OFF} exists)", flush=True)
        return
    os.nice(5)                       # audio and your apps come first
    app = Gtk.Application(application_id="local.orbitbaby.Dancer")
    desk = Desk()
    threading.Thread(target=desk.run, daemon=True).start()

    def activate(a):
        win = DancerWindow(a, desk)
        win.hl = capsule_ui.Highlight(a)
        win.present()
        if LISTEN:
            threading.Thread(target=listen, args=(win,), daemon=True).start()
        if COPY:
            threading.Thread(target=watch, args=(win,), daemon=True).start()

    app.connect("activate", activate)
    app.run([])


if __name__ == "__main__":
    main()
