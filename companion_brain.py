"""companion_brain.py — where the companion wants to be. Pure logic, no GTK, testable.

It perches near the pointer, like a pet that keeps you company, and picks the perch that
hides the least of what you are doing:

  * busy    — what is under the perch (companion_eyes.py: content + recent change)
  * ahead   — the pointer's path: never sit where the pointer is heading
  * near    — it likes to stay close, but not on top of you
  * travel  — moving has a price, so it doesn't hop for nothing
  * side    — a slight taste for one side (right, a little below), so it feels settled

A perch it already has is kept while it is still fine (hysteresis), so a pointer working in a
small area doesn't drag it around: it follows on a slack leash. When the pointer rushes at it,
it gets out of the way. When the pointer comes slowly (reaching for it, to click it), it holds
still instead: a button that runs from the pointer would be the worst of both.
"""
import math

ANGLES = [i * math.pi / 6 for i in range(12)]
RADII = (135, 190, 250)
MIN_GAP = 34          # px between the pointer and the body: closer than this, the body is in the way
MAX_DIST = 330        # px from the pointer: further than this it has fallen behind, catch up
KEEP = 0.12           # a better perch must win by this much before it moves
DWELL = 0.45          # s after a move before it considers another (unless the perch goes bad)
SIDE = math.radians(20)   # favourite direction from the pointer: right, a little below
REACH_SPEED = 260     # px/s: slower than this towards it = reaching for it
RUSH_SPEED = 420      # px/s: faster than this towards it = get out of the way
GHOST_AT = 0.55       # everywhere this busy: go see-through


class Pointer:
    """Pointer samples → smoothed velocity, speed and how long it has been still."""

    def __init__(self):
        self.x = self.y = None
        self.vx = self.vy = 0.0
        self.t = None
        self.moved_at = 0.0

    def feed(self, x, y, t):
        if self.t is None:
            self.x, self.y, self.t, self.moved_at = x, y, t, t
            return
        dt = t - self.t
        if dt <= 0:
            return
        ivx, ivy = (x - self.x) / dt, (y - self.y) / dt
        a = 1 - math.exp(-dt * 14)                 # ~70 ms smoothing
        self.vx += (ivx - self.vx) * a
        self.vy += (ivy - self.vy) * a
        if x != self.x or y != self.y:
            self.moved_at = t
        self.x, self.y, self.t = x, y, t

    @property
    def speed(self):
        return math.hypot(self.vx, self.vy)

    def still_for(self, now):
        return now - self.moved_at


class BusyMap:
    """The monitor's busy cells, pasted together from the eyes' replies. 0..1 per cell."""

    def __init__(self):
        self.cell, self.gw, self.gh, self.v = 16, 0, 0, bytearray()

    def paste(self, r):
        if not r.get("cw"):
            return
        if (r["gw"], r["gh"]) != (self.gw, self.gh) or r["cell"] != self.cell:
            self.cell, self.gw, self.gh = r["cell"], r["gw"], r["gh"]
            self.v = bytearray(self.gw * self.gh)
        b, cw = r["busy"], r["cw"]
        for j in range(r["ch"]):
            y = r["y0"] + j
            if 0 <= y < self.gh:
                row = bytes(min(255, max(0, v)) for v in b[j * cw:(j + 1) * cw])
                x0 = r["x0"]
                x1 = min(self.gw, x0 + cw)
                self.v[y * self.gw + x0:y * self.gw + x1] = row[:x1 - x0]

    def cost(self, x0, y0, x1, y1):
        """Mean busy (0..1) over a rect in monitor px."""
        if not self.gw:
            return 0.0
        c = self.cell
        cx0, cy0 = max(0, int(x0 // c)), max(0, int(y0 // c))
        cx1, cy1 = min(self.gw, int(-(-x1 // c))), min(self.gh, int(-(-y1 // c)))
        n = s = 0
        for y in range(cy0, cy1):
            row = y * self.gw
            for x in range(cx0, cx1):
                s += self.v[row + x]; n += 1
        return s / n / 255 if n else 0.0


def rect_at(cx, cy, fw, fh):
    return cx - fw / 2, cy - fh / 2, cx + fw / 2, cy + fh / 2


def gap(px, py, r):
    """Distance from a point to a rect (0 inside)."""
    x0, y0, x1, y1 = r
    dx = max(x0 - px, 0, px - x1)
    dy = max(y0 - py, 0, py - y1)
    return math.hypot(dx, dy)


class Brain:
    def __init__(self, fw, fh):
        self.fw, self.fh = fw, fh          # the body's footprint (what it actually covers)
        self.target = None
        self.moved_at = -1e9
        self.mood = "follow"
        self.cost_now = 0.0

    def _valid(self, x, y, mon_w, mon_h, px, py, pad=6):
        r = rect_at(x, y, self.fw, self.fh)
        if r[0] < pad or r[1] < pad or r[2] > mon_w - pad or r[3] > mon_h - pad:
            return False
        return gap(px, py, r) >= MIN_GAP and math.hypot(x - px, y - py) <= MAX_DIST

    def _ghost(self, at, busy):
        return bool(busy) and busy.cost(*rect_at(at[0], at[1], self.fw, self.fh)) >= GHOST_AT

    def _cost(self, x, y, ptr, busy, stay):
        px, py = ptr.x, ptr.y
        dx, dy = x - px, y - py
        d = math.hypot(dx, dy) or 1
        c = busy.cost(*rect_at(x, y, self.fw, self.fh)) if busy else 0.0
        s = ptr.speed
        if s > 120:
            cos = (dx * ptr.vx + dy * ptr.vy) / (d * s)
            c += 1.2 * max(0.0, cos) ** 2 * min(1.0, s / 700)
        c += 0.25 * max(0.0, d - RADII[0]) / 200
        if not stay and self.target:
            c += 0.35 * math.hypot(x - self.target[0], y - self.target[1]) / 800
        c += 0.08 * (1 - math.cos(math.atan2(dy, dx) - SIDE)) / 2
        return c

    def decide(self, now, ptr, pos, mon_w, mon_h, busy=None, hovered=False):
        """ptr: Pointer (monitor px). pos: where the body is now (its centre).
        Returns (target, mood, ghost). mood: follow | reach | dodge."""
        if ptr.x is None:
            return pos, "follow", False
        px, py = ptr.x, ptr.y
        here = rect_at(pos[0], pos[1], self.fw, self.fh)
        g = gap(px, py, here)
        towards = 0.0                              # the pointer's own speed towards her (not hers)
        if ptr.speed > 1:
            tx, ty = pos[0] - px, pos[1] - py
            towards = (tx * ptr.vx + ty * ptr.vy) / ((math.hypot(tx, ty) or 1))
        # Reaching for it: hovered, resting on it, or coming in slowly. Hold still so it can be clicked.
        if hovered or g == 0 or (g < 70 and 25 < towards < REACH_SPEED):
            self.mood = "reach"
            self.target = pos
            return pos, "reach", False
        rush = g < 110 and towards > RUSH_SPEED
        if self.target is None:
            self.target = pos
        stay_ok = not rush and self._valid(*self.target, mon_w, mon_h, px, py)
        stay_cost = self._cost(*self.target, ptr, busy, True) if stay_ok else math.inf
        if stay_ok and now - self.moved_at < DWELL:
            self.cost_now = stay_cost
            return self.target, "follow", self._ghost(self.target, busy)
        best, best_cost = None, math.inf
        for r in RADII:
            for a in ANGLES:
                x, y = px + math.cos(a) * r, py + math.sin(a) * r
                if not self._valid(x, y, mon_w, mon_h, px, py):
                    continue
                c = self._cost(x, y, ptr, busy, False)
                if c < best_cost:
                    best, best_cost = (x, y), c
        if best is None:                     # nowhere fits (pointer in a corner): keep clear of it
            if stay_ok:
                return self.target, "follow", self._ghost(self.target, busy)
            x = px - 160 if px > mon_w / 2 else px + 160
            y = py - 160 if py > mon_h / 2 else py + 160
            best, best_cost = (x, y), 1.0
        if stay_ok and stay_cost <= best_cost + KEEP:
            self.cost_now = stay_cost
            return self.target, "follow", self._ghost(self.target, busy)
        self.target, self.moved_at = best, now
        self.cost_now = best_cost
        return best, ("dodge" if rush else "follow"), self._ghost(best, busy)
