"""sentinel.py — where should the orb sit so that it hides the least of what matters?

The orb watches the strip of screen it lives in (the bottom band) and keeps an attention
field over it:

  * edges  — static content: text, buttons, a progress bar. Cheap stand-in for "something
             is drawn here", as opposed to empty background.
  * heat   — a decaying memory of change: where things *happen* (a shell prompt, captions,
             a scrolling log, a seek bar). Change is the strongest signal of where a person
             is looking, so it weighs more than edges.

Each candidate spot gets a cost from the field under its footprint, plus the pointer: a spot
the pointer is working near costs more. The orb then moves only when that clearly pays off
(hysteresis, a dwell time, a pull back home), because an orb that jitters around is worse
than one that covers a few pixels. If every spot is busy it turns into a ghost instead.

Everything here stays on this machine: frames are tiny grayscale grabs of the band, scored
and dropped; nothing is stored or sent.

The orb's own pixels are always masked out, so it never reacts to itself.
"""
import json, subprocess

BAND = 110            # logical px at the bottom of the monitor that the orb lives in (+ its ring)
SCALE = 0.25          # grab at quarter resolution: enough to see text and motion
EDGE_T = 28           # luma step that counts as an edge
MOTION_T = 18         # luma change that counts as motion
DECAY = 0.8           # heat kept per tick (~0.6 s): change is remembered for a few seconds
MOTION_W = 2.5        # motion matters more than static content
POINTER_R = 170       # logical px: the pointer working this close makes a spot costly
RING = 14             # logical px around a footprint that also count (content runs past edges)

HOME = "center"
HOME_BIAS = 0.08      # pull back to the usual place (more than MOVE_COST, or it never returns)
MOVE_COST = 0.06      # moving has a price of its own
BUSY = 0.10           # below this the current spot is fine: no reason to move
DWELL = 3.0           # s to stay after a move before considering another
CONFIRM = 2           # ticks the same better spot must win before moving
GHOST = 0.35          # every spot at least this busy: go see-through instead of moving

SPOTS = ("center", "left", "right", "left-mid", "right-mid")


def spot_x(name, mon_w, w, pad=24):
    """Left edge (logical px, from the monitor's left) of a spot for a surface of width w."""
    return int({
        "center": (mon_w - w) / 2,
        "left": pad,
        "right": mon_w - w - pad,
        "left-mid": mon_w * 0.27 - w / 2,
        "right-mid": mon_w * 0.73 - w / 2,
    }[name])


# ------------------------------------------------------------------ frames
def read_pgm_from_ppm(data):
    """grim -t ppm → (w, h, luma list). P6, 8 bit."""
    parts, i = [], 0
    while len(parts) < 4:                      # magic, w, h, maxval (comments are not emitted by grim)
        while data[i:i + 1].isspace():
            i += 1
        j = i
        while not data[j:j + 1].isspace():
            j += 1
        parts.append(data[i:j]); i = j
    i += 1
    w, h = int(parts[1]), int(parts[2])
    px = data[i:i + w * h * 3]
    return w, h, [(px[k] * 77 + px[k + 1] * 150 + px[k + 2] * 29) >> 8 for k in range(0, len(px), 3)]


def grab(x, y, w, h, scale=SCALE):
    out = subprocess.run(["grim", "-g", f"{x},{y} {w}x{h}", "-s", str(scale), "-t", "ppm", "-"],
                         capture_output=True, timeout=3).stdout
    return read_pgm_from_ppm(out)


# ------------------------------------------------------------------ the field
class Field:
    def __init__(self):
        self.prev = None
        self.heat = None
        self.edges = None
        self.size = (0, 0)

    def update(self, w, h, g, masked, boxes=None):
        """masked(x, y) → True for pixels that are the orb itself (image coords).
        boxes: only these (x0, x1, y0, y1) regions are scored; default the whole frame."""
        n = w * h
        if self.size != (w, h):
            self.prev, self.heat, self.size = None, [0.0] * n, (w, h)
        edges = [0] * n
        heat, prev = self.heat, self.prev
        seen = set()
        for x0, x1, y0, y1 in boxes or [(0, w, 0, h)]:
            for y in range(max(1, y0), min(h, y1)):
                row = y * w
                for x in range(max(1, x0), min(w, x1)):
                    i = row + x
                    if i in seen:
                        continue
                    seen.add(i)
                    if masked(x, y):
                        continue               # the orb itself: neither content nor activity
                    v = g[i]
                    if abs(v - g[i - 1]) + abs(v - g[i - w]) > EDGE_T and not (masked(x - 1, y) or masked(x, y - 1)):
                        edges[i] = 1           # (its outline is not content either)
                    changed = 1.0 if prev is not None and abs(v - prev[i]) > MOTION_T else 0.0
                    heat[i] = heat[i] * DECAY + changed * (1 - DECAY)
        self.prev, self.edges = g, edges

    def cost(self, x0, x1, y0, y1, masked):
        """Mean attention over a box (image coords), ignoring masked pixels. 0 = empty, ~1 = busy."""
        w, h = self.size
        x0, x1, y0, y1 = max(0, x0), min(w, x1), max(0, y0), min(h, y1)
        e = m = cnt = 0
        for y in range(y0, y1):
            for x in range(x0, x1):
                if masked(x, y):
                    continue
                i = y * w + x
                e += self.edges[i]; m += self.heat[i]; cnt += 1
        if not cnt:
            return 0.0
        # heat saturates fast (a blinking cursor is a few pixels), so scale it up before mixing
        return min(1.0, e / cnt) + MOTION_W * min(1.0, 4 * m / cnt)


# ------------------------------------------------------------------ the decision
class Placement:
    """Turns noisy per-spot costs into calm moves."""

    def __init__(self):
        self.cur = HOME
        self.moved_at = -1e9
        self.pending, self.votes = None, 0

    def decide(self, costs, now, frozen=False):
        """costs: spot → cost. frozen: the user is reaching for the orb, never move then.
        Returns (spot, ghost)."""
        ghost = min(costs.values()) >= GHOST and costs.get(self.cur, 0) >= GHOST
        if frozen or now - self.moved_at < DWELL:
            self.pending, self.votes = None, 0
            return self.cur, ghost and not frozen

        def score(k):
            return costs[k] + (0 if k == HOME else HOME_BIAS) + (0 if k == self.cur else MOVE_COST)

        best = min(costs, key=score)
        stay_ok = costs[self.cur] < BUSY and not (self.cur != HOME and best == HOME)
        if best == self.cur or stay_ok:
            self.pending, self.votes = None, 0
            return self.cur, ghost
        self.votes = self.votes + 1 if best == self.pending else 1
        self.pending = best
        if self.votes >= CONFIRM:
            self.cur, self.moved_at, self.pending, self.votes = best, now, None, 0
        return self.cur, ghost


# ------------------------------------------------------------------ desktop facts
def hypr(what):
    return json.loads(subprocess.check_output(["hyprctl", "-j", what], text=True, timeout=2) or "null")


def focused_monitor():
    ms = hypr("monitors")
    m = next((x for x in ms if x.get("focused")), ms[0])
    s = m.get("scale") or 1
    return {"x": m["x"], "y": m["y"], "w": round(m["width"] / s), "h": round(m["height"] / s)}


def fullscreen_now():
    """A fullscreen window (video, game, slides) on the focused monitor: get out of the way entirely."""
    w = hypr("activewindow") or {}
    return int(w.get("fullscreen") or 0) >= 2 or w.get("fullscreen") is True


def cursor():
    c = hypr("cursorpos")
    return c["x"], c["y"]


class Sentinel:
    """One look at the screen → where the orb should be. Called from a background thread."""

    def __init__(self):
        self.field = Field()
        self.place = Placement()
        self.last_dist = None
        self.last_costs, self.still = None, 0

    def tick(self, orb, now):
        """orb: {'x','w','h','bottom','hovered'} in logical px relative to the monitor.
        Returns {'spot', 'ghost', 'hidden', 'costs'}."""
        mon = focused_monitor()
        if fullscreen_now():
            return {"spot": self.place.cur, "ghost": False, "hidden": True, "costs": {}}
        band_y = mon["h"] - BAND
        w_img, h_img, g = grab(mon["x"], mon["y"] + band_y, mon["w"], BAND)
        k = w_img / mon["w"]
        oy0 = mon["h"] - orb["bottom"] - orb["h"] - band_y
        own = (int(orb["x"] * k) - 1, int((orb["x"] + orb["w"]) * k) + 1, int(oy0 * k) - 1, int((oy0 + orb["h"]) * k) + 1)

        def masked(x, y):
            return own[0] <= x < own[1] and own[2] <= y < own[3]

        boxes = {}
        for name in SPOTS:
            sx = spot_x(name, mon["w"], orb["w"])
            boxes[name] = (int((sx - RING) * k), int((sx + orb["w"] + RING) * k), int((oy0 - RING) * k), int((oy0 + orb["h"] + RING) * k))
        self.field.update(w_img, h_img, g, masked, list(boxes.values()))
        cx, cy = cursor()
        cx, cy = cx - mon["x"], cy - mon["y"]
        costs = {}
        for name in SPOTS:
            sx = spot_x(name, mon["w"], orb["w"])
            c = self.field.cost(*boxes[name], masked)
            # the pointer working near a spot (not on the orb itself): that is where the user is
            px, py = sx + orb["w"] / 2, mon["h"] - orb["bottom"] - orb["h"] / 2
            d = ((cx - px) ** 2 + (cy - py) ** 2) ** 0.5
            if d < POINTER_R and name != self.place.cur:
                c += 0.5 * (1 - d / POINTER_R)
            costs[name] = round(c, 3)
        # Reaching for the orb (on it, or closing in on it) freezes it: a button that runs from the
        # pointer is the worst thing it could do. A pointer that just sits near it while the user
        # works there is not reaching, so it may still move out of the way.
        ox, oy = orb["x"] + orb["w"] / 2, mon["h"] - orb["bottom"] - orb["h"] / 2
        dist = ((cx - ox) ** 2 + (cy - oy) ** 2) ** 0.5
        closing = self.last_dist is not None and dist < POINTER_R and dist < self.last_dist - 8
        self.last_dist = dist
        reaching = bool(orb.get("hovered")) or closing
        spot, ghost = self.place.decide(costs, now, frozen=reaching)
        # calm: nothing changing under any spot for a few looks → the caller can look less often
        same = self.last_costs is not None and all(abs(costs[n] - self.last_costs[n]) < 0.02 for n in costs)
        self.still = self.still + 1 if same and not reaching else 0
        self.last_costs = costs
        return {"spot": spot, "ghost": ghost, "hidden": False, "costs": costs, "mon_w": mon["w"], "calm": self.still >= 3}
