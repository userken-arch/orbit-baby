"""dancer_brain.py — what Moonie (the dancer skin) decides, kept free of GTK so it can be tested.

  ledges    where he can stand: the bottom of the monitor and the top edges of the windows on
            the visible workspace, minus the parts other (more recent) windows cover
  physics   falling, landing, the jump that reaches a point on another ledge
  Brain     what to do next when an act ends: stroll, moonwalk, a dance move, a jump, a nap,
            or the climb: up a side of the screen, along the top upside down, and a drop
  flee      a pointer rushing at him makes him run; a slow reach makes him stop so he can be clicked
  clicks    one click: a move and a line; two: open Orbit; three or more: the full show
  Rickroll  a rare surprise, only when someone is clearly there and nothing important is going on
"""
import math, random, re

GRAVITY = 2600.0          # px/s²
MIN_LEDGE = 70            # px: shorter window edges are not worth standing on

DANCES = ("spin", "toe", "kick", "robot", "hat", "lean", "sprinkler", "jazz")

LINES = {
    "click": [
        "Five, six, seven, eight!",
        "Careful, these moves are dangerous.",
        "I practise in your RAM at night.",
        "That one's called the Tab Key Shuffle.",
        "My agent says I'm ready for the big screen. Your screen.",
        "Groove level: maximum.",
        "I'm not dancing, my legs are just debugging.",
        "Smooth as a fresh install.",
        "Ow! Watch the halo.",
        "Did you see that? Tell your friends.",
        "Woo!",
        "Hee hee!",
    ],
    "combo": [
        "Okay, okay! You want the full show? Here it is!",
        "Stop poking me, I'm an artist!",
        "Encore? Fine. Just this once.",
    ],
    "flee": ["Nope!", "Not the cursor!", "Too fast, too fast!", "Personal space!"],
    "caught": ["Hi there.", "You rang?", "Yes?"],
    "wake": ["Huh? I was resting my eyes.", "I'm up, I'm up!"],
    "sleep": ["Five minute break…", "Wake me for the encore."],
    "land": ["Stuck the landing!", "Ten out of ten.", "Nailed it."],
    "fall": ["Whoa whoa whoa!", "Where did my floor go?"],
    "rick_intro": ["Hey. Got a second? I made you something."],
    "rick_after": ["Gotcha!", "You just got rolled!"],
}

SONG = [  # (words, pitch %, rate %) sung by espeak, original lyrics
    ("I'm a little dancer", 30, 85), ("living on your screen,", 60, 80),
    ("slickest little mover", 30, 85), ("that you've ever seen!", 70, 75),
    ("Click me once, I spin around,", 40, 90), ("click me twice and Orbit's found!", 80, 75),
]


def line(kind, rng=random):
    return rng.choice(LINES[kind])


# ------------------------------------------------------------------ ledges
def _subtract(segs, a, b):
    out = []
    for x0, x1 in segs:
        if b <= x0 or a >= x1:
            out.append((x0, x1)); continue
        if a > x0:
            out.append((x0, a))
        if b < x1:
            out.append((b, x1))
    return out


# Orbit's panel (Chromium --app on 127.0.0.1): Wayland names it after the URL.
PILL_CLASS = re.compile(r"^chrome-127\.0\.0\.1__")


def is_pill(c):
    return bool(PILL_CLASS.match(c.get("class") or c.get("initialClass") or ""))


def pill_zone(mon, clients, pad=36):
    """The open panel's rect (x0, y0, x1, y1) in monitor px, padded, or None while it is parked."""
    for c in clients:
        if not is_pill(c) or not c.get("mapped", True) or c.get("hidden"):
            continue
        if (c.get("workspace") or {}).get("id") != mon.get("ws"):
            continue                      # parked on its special workspace: closed
        x, y = c["at"][0] - mon["x"], c["at"][1] - mon["y"]
        w, h = c["size"]
        return (x - pad, y - pad, x + w + pad, y + h + pad)
    return None


def in_zone(zone, x, y, body_h, half_w=26):
    """Does his body (feet at x, y) overlap the zone?"""
    if not zone:
        return False
    x0, y0, x1, y1 = zone
    return x + half_w > x0 and x - half_w < x1 and y > y0 and y - body_h < y1


def clear_of(zone, x, tx, y, body_h, lo, hi, half_w=26):
    """Where to walk instead of tx so he never crosses or stops in front of the zone: he stays
    on his side of it, and from inside it leaves by the nearer side that has room."""
    if not zone:
        return tx
    x0, y0, x1, y1 = zone
    if not (y > y0 and y - body_h < y1):
        return tx                         # a ledge above or below it: no conflict
    left, right = x0 - half_w - 4, x1 + half_w + 4
    if x <= left:
        return min(tx, left)
    if x >= right:
        return max(tx, right)
    near, far = (left, right) if x - left < right - x else (right, left)
    return near if lo <= near <= hi else max(lo, min(hi, far))


def ledges(mon, clients, body_h):
    """Walkable segments (x0, x1, y) in monitor px, ground first.

    mon: {"x","y","w","h","ws","reserved":[l,t,r,b]}; clients: Hyprland client dicts."""
    l, t, r, b = mon.get("reserved") or (0, 0, 0, 0)
    W, H = mon["w"], mon["h"]
    ground = (float(l), float(W - r), float(H - b))
    wins = []
    for c in clients:
        if not c.get("mapped", True) or c.get("hidden"):
            continue
        if (c.get("workspace") or {}).get("id") != mon.get("ws"):
            continue
        if is_pill(c):
            continue                      # Orbit's own panel: not something to stand on
        x, y = c["at"][0] - mon["x"], c["at"][1] - mon["y"]
        w, h = c["size"]
        wins.append((c.get("focusHistoryID", 99), x, y, w, h))
    out = [ground]
    for fid, x, y, w, h in wins:
        if y < t + body_h + 8 or y > H - b - 60:
            continue                      # no headroom above it, or too close to the ground
        segs = [(max(x, l), min(x + w, W - r))]
        for fid2, x2, y2, w2, h2 in wins:
            if fid2 < fid and y2 < y and y2 + h2 > y + 1:
                segs = _subtract(segs, x2, x2 + w2)   # a window in front covers this edge
        out += [(float(a), float(c), float(y)) for a, c in segs if c - a >= MIN_LEDGE]
    return out


def ledge_under(ls, x, y, tol=4.0):
    """The ledge he stands on at (x, y), if any (index)."""
    best = None
    for i, (x0, x1, ly) in enumerate(ls):
        if x0 - 2 <= x <= x1 + 2 and abs(ly - y) <= tol:
            if best is None or abs(ly - y) < abs(ls[best][2] - y):
                best = i
    return best


def landing(ls, x, y0, y1):
    """Falling from y0 to y1 at x: the highest ledge crossed (its y), if any."""
    hit = None
    for x0, x1, ly in ls:
        if x0 <= x <= x1 and y0 <= ly <= y1 and (hit is None or ly < hit):
            hit = ly
    return hit


def jump_to(dx, dy, g=GRAVITY):
    """Velocity (vx, vy) and flight time to land dx, dy away (y down), with a pleasing arc."""
    T = max(0.55, min(1.15, 0.45 + math.hypot(dx, dy) / 1500))
    return dx / T, (dy - 0.5 * g * T * T) / T, T


# ------------------------------------------------------------------ surfaces
# He walks on the floor, up the sides and upside down along the top. Each surface turns him
# (drawing rotation) and has an axis he moves along.
ROT = {"floor": 0.0, "rwall": -math.pi / 2, "lwall": math.pi / 2, "ceil": math.pi}


def up_of(surf):
    """Screen direction from his feet to his head."""
    r = ROT[surf]
    return (math.sin(r), -math.cos(r))


def facing_for(surf, delta, moonwalk=False):
    """Facing (+1/-1) to walk `delta` px along the surface's axis (x on floor/ceiling, y on walls)."""
    r = ROT[surf]
    fwd = (math.cos(r), math.sin(r))                     # where his local +x points on screen
    m = (delta, 0.0) if surf in ("floor", "ceil") else (0.0, delta)
    f = 1 if m[0] * fwd[0] + m[1] * fwd[1] >= 0 else -1
    return -f if moonwalk else f


# ------------------------------------------------------------------ choosing acts
BOX_T = 6.4          # the invisible-box mime: press front, back, ceiling, find the door, out


class Act:
    def __init__(self, name, dur, **kw):
        self.name, self.dur, self.kw = name, dur, kw

    def __repr__(self):
        return f"Act({self.name}, {self.dur:.1f}, {self.kw})"


class Brain:
    WEIGHTS = {"walk": 30, "moonwalk": 22, "dance": 22, "look": 10, "jump": 16, "climb": 12, "detour": 9, "box": 8}

    def __init__(self, rng=None):
        self.rng = rng or random.Random()
        self.last = None

    def next_act(self, x, ledge, others, idle_for, mon_w, ground=True, music=False):
        """ledge: (x0, x1, y) he stands on; others: other ledges; idle_for: s since the pointer moved;
        ground: he is on the bottom of the monitor (the only place a climb starts)."""
        r = self.rng
        if idle_for > 90 and not music and r.random() < 0.5:      # nobody naps through a song
            return Act("sleep", r.uniform(20, 40))
        x0, x1, y = ledge
        room = x1 - x0
        w = dict(self.WEIGHTS)
        reach = [o for o in others if o != ledge and abs(o[2] - y) < 650 and
                 min(abs(o[0] - x), abs(o[1] - x), 0 if o[0] <= x <= o[1] else 1e9) < 700]
        if not reach:
            w["jump"] = 0
        if not ground:
            w["climb"] = w["detour"] = 0
        if room < 200:
            w["box"] = 0                  # the mime needs a little floor
        if room < 160:
            w["walk"], w["moonwalk"] = 4, 4
            w["jump"] *= 2
        if self.last in ("dance", "look"):
            w["dance"] //= 2
        if music:                                                    # music on, nobody to copy: he vibes
            w["dance"] *= 3
            w["moonwalk"] *= 2
        name = r.choices(list(w), weights=list(w.values()))[0]
        self.last = name
        if name in ("walk", "moonwalk"):
            lo, hi = x0 + 40, x1 - 40
            if hi <= lo:
                return Act("look", 1.5)
            tx = r.uniform(lo, hi)
            for _ in range(4):           # a real stroll, not a shuffle
                if abs(tx - x) > min(250, room / 3):
                    break
                tx = r.uniform(lo, hi)
            speed = r.uniform(110, 170) if name == "walk" else r.uniform(85, 120)
            return Act(name, abs(tx - x) / speed + 0.1, tx=tx, speed=speed)
        if name == "jump":
            o = r.choice(reach)
            lo, hi = o[0] + 30, o[1] - 30
            tx = min(max(x, lo), hi) if lo < hi else (o[0] + o[1]) / 2
            tx += r.uniform(-120, 120)
            tx = min(max(tx, o[0] + 20), o[1] - 20)
            return Act("jump", 0.35, tx=tx, ty=o[2])
        if name == "detour":
            return Act("detour", 0.0)
        if name == "climb":
            return Act("climb", 0.0, side="right" if x > mon_w / 2 else "left")
        if name == "dance":
            return Act("dance", r.uniform(2.2, 3.6), move=r.choice(DANCES))
        if name == "box":
            return Act("box", BOX_T)
        return Act("look", r.uniform(1.0, 2.5))


def flee_from(ptr, cx, cy, body_h):
    """'flee' when the pointer rushes at his middle (cx, cy), 'still' when it reaches for him slowly."""
    if ptr.x is None:
        return None
    dx, dy = cx - ptr.x, cy - ptr.y
    d = math.hypot(dx, dy)
    sp = ptr.speed
    if d < 230 and sp > 1100 and (ptr.vx * dx + ptr.vy * dy) / (d or 1) > 0.6 * sp:
        return "flee"
    if d < body_h * 0.9 and sp < 500:
        return "still"
    return None


def resolve_clicks(n):
    return "dance" if n <= 1 else "orbit" if n == 2 else "combo"


class Rickroll:
    """A rare surprise: on average every `minutes`; only when someone is clearly there."""
    URL = "https://www.youtube.com/watch?v=dQw4w9WgXcQ"

    def __init__(self, minutes, now, rng=None):
        self.rng = rng or random.Random()
        self.minutes = minutes
        self.at = self._next(now)

    def _next(self, now):
        if self.minutes <= 0:
            return math.inf
        return now + max(120.0, self.rng.expovariate(1 / (self.minutes * 60)))

    def due(self, now, mode, fullscreen, pointer_still):
        if now < self.at:
            return False
        if mode != "idle" or fullscreen or pointer_still > 5 or pointer_still < 0.5:
            return False            # typing (pointer resting), mid-gesture, busy or watching something
        self.at = self._next(now)
        return True


# ------------------------------------------------------------------ copying a dancer in a video
# MoveNet's 17 points: nose, eyes, ears, then left/right shoulder, elbow, wrist, hip, knee, ankle.
KP = {n: i for i, n in enumerate("nose leye reye lear rear lsho rsho lelb relb lwri rwri lhip rhip lknee rknee lank rank".split())}
COPY_MIN = 0.3          # a point the model is less sure of than this is ignored

LINES.update({
    "copy_start": ["Ooh, I know this one!", "Teach me, teach me!", "Hold on, I got this.", "Make room, make room!"],
    "copy_mid": ["Am I doing it right?", "Nailed it.", "My knees weren't built for this.", "Same energy!", "We're basically a duo now."],
    "copy_stop": ["Aw, the music stopped.", "Same time tomorrow?", "Encore? No? Okay."],
    "copy_busy": ["Shh, I'm learning!", "Not now, I'm in the zone!"],
})


def _ang(a, b):
    """Angle of the segment a→b in Moonie's convention: 0 = straight down, + = toward +x."""
    return math.atan2(b[0] - a[0], b[1] - a[1])


def copy_pose(kp, vw, vh):
    """The dancer's body as Moonie's joint angles (only the parts the model is sure of).

    kp: 17 × [x, y, score] in 0..1 of the video; vw, vh: the video's size in px.
    Returns (angles, body) where body says what was seen: {"torso", "arms", "legs", "torso_len",
    "hip": (x, y) 0..1, "ankle_y": px or None}. Angles copy the picture as it looks on screen:
    the dancer's arm on the left of the picture is Moonie's arm on the left."""
    P = {n: (kp[i][0] * vw, kp[i][1] * vh) for n, i in KP.items()}
    ok = {n: kp[i][2] >= COPY_MIN for n, i in KP.items()}
    out, body = {}, {"torso": False, "arms": 0, "legs": False, "torso_len": None, "hip": None, "ankle_y": None}
    mid = lambda a, b: ((P[a][0] + P[b][0]) / 2, (P[a][1] + P[b][1]) / 2)
    if ok["lsho"] and ok["rsho"] and ok["lhip"] and ok["rhip"]:
        sh, hp = mid("lsho", "rsho"), mid("lhip", "rhip")
        out["lean"] = max(-0.7, min(0.7, math.atan2(sh[0] - hp[0], hp[1] - sh[1])))
        body.update(torso=True, torso_len=math.hypot(sh[0] - hp[0], sh[1] - hp[1]),
                    hip=((kp[KP["lhip"]][0] + kp[KP["rhip"]][0]) / 2, (kp[KP["lhip"]][1] + kp[KP["rhip"]][1]) / 2))
        if ok["nose"]:
            out["head"] = max(-0.5, min(0.5, math.atan2(P["nose"][0] - sh[0], sh[1] - P["nose"][1]) - out["lean"]))
    # Moonie's "front" limbs take the dancer's limbs on the right of the picture (their left side).
    for side, m in (("l", "f"), ("r", "b")):
        if ok[side + "sho"] and ok[side + "elb"]:
            out[m + "a1"] = _ang(P[side + "sho"], P[side + "elb"])
            body["arms"] += 1
            if ok[side + "wri"]:
                out[m + "a2"] = _ang(P[side + "elb"], P[side + "wri"])
            else:
                out[m + "a2"] = out[m + "a1"]
    legs = 0
    for side, m in (("l", "f"), ("r", "b")):
        if ok[side + "hip"] and ok[side + "knee"] and ok[side + "ank"]:
            out[m + "l1"] = max(-1.6, min(1.6, _ang(P[side + "hip"], P[side + "knee"])))
            out[m + "l2"] = max(-1.6, min(1.6, _ang(P[side + "knee"], P[side + "ank"])))
            out[m + "f"] = 0.0
            legs += 1
    if legs == 2:
        body["legs"] = True
        body["ankle_y"] = max(P["lank"][1], P["rank"][1])
    return out, body


def copy_spot(hip_x, video_x0, video_x1, room=0.27):
    """Where Moonie stands on the video's bottom edge: beside the dancer, on the side with more room."""
    w = video_x1 - video_x0
    hx = video_x0 + hip_x * w
    x = hx + w * room if hip_x < 0.5 else hx - w * room
    return max(video_x0 + 40, min(video_x1 - 40, x))


def unwrap(prev, new):
    """`new` as the angle nearest `prev` (so smoothing never spins the long way round)."""
    return prev + (new - prev + math.pi) % (2 * math.pi) - math.pi


# ------------------------------------------------------------------ the detour gag
# He walks for the other side of the screen, hits an invisible wall in the middle (the gap
# between your window columns), tries again harder, gives up, walks off the other edge and
# comes back round from the opposite edge (the screen wraps, like an old arcade game).
LINES.update({
    "detour_huh": ["Huh?", "What was that?"],
    "detour_again": ["Let me try that again.", "One more time."],
    "detour_ow": ["Ow!", "Who put a wall here?!"],
    "detour_around": ["Fine. I'll go around.", "Okay. Plan B."],
    "detour_made_it": ["Shortcut!", "Told you I'd make it.", "Work smarter, not harder."],
})


def wall_between(mon, clients, near=None):
    """Where the invisible wall stands: the gap between window columns closest to the middle
    (monitor px), else the middle itself. Only windows on his monitor's visible workspace count."""
    W = mon["w"]
    near = W / 2 if near is None else near
    wins = []
    for c in clients:
        if (c.get("workspace") or {}).get("id") != mon.get("ws") or c.get("hidden"):
            continue
        x = c["at"][0] - mon["x"]
        wins.append((x, x + c["size"][0]))
    gaps = [(r + l) / 2 for _, r in wins for l, _ in wins if 0 <= l - r <= 40 and 100 < (r + l) / 2 < W - 100]
    return min(gaps, key=lambda g: abs(g - near)) if gaps else W / 2


def plan_detour(x, wall, W, rng=random):
    """The detour as steps for the window to play, one after another."""
    d = 1 if x < wall else -1                       # toward the wall
    face = wall - d * 24                             # where his nose meets the wall
    far = wall + d * rng.uniform(160, 420)          # where he wanted to go
    far = max(80.0, min(W - 80.0, far))
    off = -70.0 if d > 0 else W + 70.0              # walk off this edge ...
    back = W + 70.0 if d > 0 else -70.0             # ... and come back in from that one
    return [
        {"do": "walk", "tx": face, "speed": 150},
        {"do": "bonk", "dir": d, "hard": False},
        {"do": "say", "kind": "detour_huh"},
        {"do": "look", "dur": 0.9},
        {"do": "say", "kind": "detour_again"},
        {"do": "walk", "tx": face, "speed": 280},
        {"do": "bonk", "dir": d, "hard": True},
        {"do": "say", "kind": "detour_ow"},
        {"do": "look", "dur": 1.3},
        {"do": "say", "kind": "detour_around"},
        {"do": "walk", "tx": off, "speed": 170, "offscreen": True},
        {"do": "teleport", "x": back},
        {"do": "walk", "tx": far, "speed": 190, "offscreen": True},
        {"do": "say", "kind": "detour_made_it"},
        {"do": "dance", "move": "hat", "dur": 2.0},
    ]


# ------------------------------------------------------------------ is anyone actually dancing?
LINES.update({
    "copy_quiet": ["Okay, nobody's dancing anymore.", "Show's over, folks.", "I'll just vibe then."],
})
LINES.update({"aside": ["Oop, sorry!", "Not in your way.", "I'll stand over here.", "Excuse me!"]})
LIMBS = ("lwri", "rwri", "lelb", "relb", "lknee", "rknee", "lank", "rank")


class DanceMeter:
    """How much a person's arms and legs move, measured against their own body.

    Positions are taken relative to the middle of their hips and in torso lengths, so a camera
    pan or the person walking across the frame does not count, and the size of the shot does
    not matter. A camera cut (the body jumps or changes size from one frame to the next) resets
    the measure instead of counting as a burst of movement. Dancing starts after START energy
    for START_FOR seconds and stops after STOP energy for STOP_FOR seconds (hysteresis, so he
    does not flicker in and out of copying)."""
    START, STOP = 0.9, 0.45            # torso lengths per second, limbs averaged
    START_FOR, STOP_FOR = 1.5, 3.0

    def __init__(self):
        self.prev = None               # (t, {limb: (x, y)}, torso length, hip (x, y))
        self.energy = 0.0
        self.dancing = False
        self.above_since = self.below_since = None

    def reset(self):
        self.prev, self.energy = None, 0.0
        self.above_since = self.below_since = None

    def feed(self, t, kp, vw, vh):
        """kp: 17 × [x, y, score] (0..1 of the video) or None when nobody is seen."""
        body = None
        if kp:
            P = {n: (kp[i][0] * vw, kp[i][1] * vh) for n, i in KP.items() if kp[i][2] >= COPY_MIN}
            if all(k in P for k in ("lsho", "rsho", "lhip", "rhip")):
                hip = ((P["lhip"][0] + P["rhip"][0]) / 2, (P["lhip"][1] + P["rhip"][1]) / 2)
                sh = ((P["lsho"][0] + P["rsho"][0]) / 2, (P["lsho"][1] + P["rsho"][1]) / 2)
                torso = math.hypot(sh[0] - hip[0], sh[1] - hip[1])
                if torso > 8:
                    limbs = {k: ((P[k][0] - hip[0]) / torso, (P[k][1] - hip[1]) / torso) for k in LIMBS if k in P}
                    body = (t, limbs, torso, hip)
        if body is None:
            self._decay(t, 0.0)
            self.prev = None
            return self.dancing
        if self.prev:
            t0, limbs0, torso0, hip0 = self.prev
            dt = t - t0
            jump = math.hypot(body[3][0] - hip0[0], body[3][1] - hip0[1]) / torso0
            cut = dt <= 0 or dt > 1.0 or not (0.7 < body[2] / torso0 < 1.4) or jump > 1.2
            common = [k for k in body[1] if k in limbs0]
            if cut or len(common) < 3:
                self.prev = body                  # a new shot: start measuring afresh
                return self.dancing
            speed = sum(math.hypot(body[1][k][0] - limbs0[k][0], body[1][k][1] - limbs0[k][1]) for k in common) / len(common) / dt
            self._decay(t, min(speed, 6.0), dt)
        self.prev = body
        return self.dancing

    def _decay(self, t, speed, dt=0.15):
        a = 1 - math.exp(-dt / 0.8)               # ~0.8 s memory
        self.energy += (speed - self.energy) * a
        if self.energy >= self.START:
            self.above_since = self.above_since or t
            self.below_since = None
        elif self.energy <= self.STOP:
            self.below_since = self.below_since or t
            self.above_since = None
        else:
            self.above_since = self.below_since = None
        if not self.dancing and self.above_since and t - self.above_since >= self.START_FOR:
            self.dancing = True
        elif self.dancing and self.below_since and t - self.below_since >= self.STOP_FOR:
            self.dancing = False


# ------------------------------------------------------------------ dancing to what Chrome plays
CALM_MOVES = ("lean", "jazz", "hat", "toe", "groove")       # a verse, a slow song
BIG_MOVES = ("spin", "kick", "robot", "sprinkler", "jazz")  # a chorus, a hype track
LINES.update({"drop": ["DROP!", "Here it comes!", "Ohhh!", "That bass!"]})


class BeatClock:
    """What dancer_ear.py hears, turned into timing he can dance to by his own clock.

    feed() the ear's JSON; on() says a usable beat is playing; pulse() is a kick on every beat
    (1 right on it, gone by the next); rate() is how fast to play a dance move so its steps keep
    the song's tempo (moves are written for about 120 BPM; half or double time folds into 80–160)."""
    STALE = 1.5          # s without news from the ear: the music stopped
    MIN_CONF = 0.15

    def __init__(self):
        self.last = None
        self.at = -1e9
        self.beat_n = None

    def feed(self, obj, now):
        if obj.get("on") is False:
            self.last = None
        elif obj.get("on"):
            self.last, self.at = obj, now

    def hearing(self, now):
        """Music is playing in Chrome (beat or no beat)."""
        return self.last is not None and now - self.at < self.STALE

    def on(self, now):
        o = self.last
        return self.hearing(now) and bool(o.get("bpm")) and bool(o.get("next")) and o.get("conf", 0) >= self.MIN_CONF

    def bpm(self):
        b = self.last["bpm"]
        while b < 80:
            b *= 2
        while b > 160:
            b /= 2
        return b

    def period(self):
        return 60 / self.bpm()

    def phase(self, now):
        """0 on a beat, rising to 1 just before the next one."""
        o = self.last
        return ((now - o["next"]) / o["period"]) % 1.0

    def pulse(self, now):
        return math.exp(-self.phase(now) * 6) if self.on(now) else 0.0

    def rate(self, now):
        return self.bpm() / 120 if self.on(now) else 1.0

    def energy(self):
        return (self.last or {}).get("energy", 0.5)

    def crossed(self, now):
        """True once each time a new beat starts."""
        if not self.on(now):
            self.beat_n = None
            return False
        o = self.last
        n = math.floor((now - o["next"]) / o["period"])
        new = self.beat_n is not None and n != self.beat_n
        self.beat_n = n
        return new

    def move(self, rng):
        """A dance move that fits how hard the song is going right now."""
        return rng.choice(BIG_MOVES if self.energy() >= 0.5 else CALM_MOVES)
