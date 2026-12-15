#!/usr/bin/env python3
"""companion_eyes.py — the companion's eyes: what on screen is worth not covering.

Runs as its own process (so its pixel loops never stall the 60 fps drawing in companion.py),
talking JSON lines over stdin/stdout, one request → one reply:

  request  {"mon": [x, y, w, h], "crop": [x, y, w, h], "mask": [[x, y, w, h], ...]}
           logical px; crop and mask are relative to the monitor. mask = the companion's
           own pixels (now and a moment ago), which are neither content nor activity.
  reply    {"cell": 16, "gw": .., "gh": .., "x0": .., "y0": .., "cw": .., "ch": .., "busy": [...]}
           a "busy" byte (0..255) per 16 px cell for the crop's cells. The caller keeps a map
           of the whole monitor and pastes each reply into it.

Busy = static content (edges: text, buttons, images) + recent change (heat: video, typing,
a scrolling log, captions), with change weighing more because it is where eyes go.

The field covers the whole monitor at quarter resolution and is updated only where the crop
looks, so motion is still measured correctly while the crop follows the pointer around.
Frames are tiny grayscale grabs: scored and dropped, never stored or sent anywhere.
"""
import json, subprocess, sys

SCALE = 4             # logical px per field px (grim -s 0.25)
CELL = 16             # logical px per busy cell (= 4x4 field px)
EDGE_T = 28           # luma step that counts as an edge
MOTION_T = 18         # luma change that counts as motion
DECAY = 0.75          # heat kept per look: change is remembered for a second or two
EDGE_W = 2.0          # edge density → busy (text at quarter scale is ~30-50 % edges)
MOTION_W = 2.5        # change weighs more than static content
BUSY_MAX = 1.0 + MOTION_W


def read_ppm(data):
    """grim -t ppm → (w, h, luma list). P6, 8 bit, no comments."""
    parts, i = [], 0
    while len(parts) < 4:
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


def grab(x, y, w, h):
    out = subprocess.run(["grim", "-g", f"{x},{y} {w}x{h}", "-s", str(1 / SCALE), "-t", "ppm", "-"],
                         capture_output=True, timeout=3).stdout
    return read_ppm(out)


class Field:
    """Edges + heat over a whole monitor, in field px (logical / SCALE)."""

    def __init__(self, mon_w, mon_h):
        self.w, self.h = -(-mon_w // SCALE), -(-mon_h // SCALE)
        n = self.w * self.h
        self.luma = [-1] * n          # -1: never seen
        self.edge = bytearray(n)
        self.heat = [0.0] * n
        self.prev_mask = []

    def update(self, ox, oy, w, h, g, mask):
        """Paste a w×h luma frame whose top-left is field px (ox, oy). mask: logical rects."""
        W = self.w
        rects = [(x // SCALE - 1, y // SCALE - 1, -(-(x + mw) // SCALE) + 1, -(-(y + mh) // SCALE) + 1)
                 for x, y, mw, mh in list(mask) + self.prev_mask]
        self.prev_mask = list(mask)
        luma, edge, heat = self.luma, self.edge, self.heat
        for y in range(h):
            fy = oy + y
            if fy >= self.h:
                break
            row_rects = [(a, c) for a, b, c, d in rects if b <= fy < d]
            for x in range(w):
                fx = ox + x
                if fx >= W:
                    break
                if row_rects and any(a <= fx < c for a, c in row_rects):
                    heat[fy * W + fx] *= DECAY     # its own pixels: let what was there fade
                    edge[fy * W + fx] = 0
                    continue
                i = fy * W + fx
                v = g[y * w + x]
                e = 0
                if x and y:
                    e = abs(v - g[y * w + x - 1]) + abs(v - g[(y - 1) * w + x]) > EDGE_T
                edge[i] = 1 if e else 0
                old = luma[i]
                changed = 1.0 if old >= 0 and abs(v - old) > MOTION_T else 0.0
                heat[i] = heat[i] * DECAY + changed * (1 - DECAY)
                luma[i] = v

    def cells(self, cx0, cy0, cx1, cy1):
        """Busy bytes for cells [cx0, cx1) × [cy0, cy1), row-major."""
        k = CELL // SCALE
        out = []
        W, edge, heat = self.w, self.edge, self.heat
        for cy in range(cy0, cy1):
            for cx in range(cx0, cx1):
                e = m = n = 0
                for y in range(cy * k, min(self.h, cy * k + k)):
                    row = y * W
                    for x in range(cx * k, min(W, cx * k + k)):
                        e += edge[row + x]; m += heat[row + x]; n += 1
                if not n:
                    out.append(0); continue
                busy = min(1.0, EDGE_W * e / n) + MOTION_W * min(1.0, 4 * m / n)
                out.append(min(255, int(busy / BUSY_MAX * 255)))
        return out


def align_crop(crop, mon_w, mon_h):
    """Snap a crop to whole cells inside the monitor, so field px and cells line up."""
    x, y, w, h = crop
    x0, y0 = max(0, int(x) // CELL * CELL), max(0, int(y) // CELL * CELL)
    x1 = min(mon_w // CELL * CELL, -(-int(x + w) // CELL) * CELL)
    y1 = min(mon_h // CELL * CELL, -(-int(y + h) // CELL) * CELL)
    return x0, y0, max(0, x1 - x0), max(0, y1 - y0)


def serve(inp=sys.stdin, out=sys.stdout, grabber=grab):
    field, mon = None, None
    for line in inp:
        try:
            req = json.loads(line)
            m = tuple(int(v) for v in req["mon"])
            if m != mon:
                mon, field = m, Field(m[2], m[3])
            x, y, w, h = align_crop(req["crop"], m[2], m[3])
            if w < CELL or h < CELL:
                out.write(json.dumps({"cell": CELL, "cw": 0, "ch": 0, "busy": []}) + "\n"); out.flush()
                continue
            gw, gh, g = grabber(m[0] + x, m[1] + y, w, h)
            field.update(x // SCALE, y // SCALE, gw, gh, g, [tuple(r) for r in req.get("mask", [])])
            cx0, cy0, cw, ch = x // CELL, y // CELL, w // CELL, h // CELL
            busy = field.cells(cx0, cy0, cx0 + cw, cy0 + ch)
            out.write(json.dumps({"cell": CELL, "gw": -(-m[2] // CELL), "gh": -(-m[3] // CELL),
                                  "x0": cx0, "y0": cy0, "cw": cw, "ch": ch, "busy": busy}) + "\n")
        except Exception as e:     # no grim, odd monitor: say so and keep serving
            out.write(json.dumps({"error": str(e)[:200]}) + "\n")
        out.flush()


if __name__ == "__main__":
    serve()
