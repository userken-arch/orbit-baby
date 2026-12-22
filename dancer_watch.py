#!/usr/bin/env python3
"""dancer_watch.py — Moonie's eyes on the video you are watching (runs in the project's .venv).

While something plays (playerctl) in a window that is on screen, find the video inside that
window (the region where the picture keeps changing), then follow the dancer in it with
MoveNet (one person, 17 body points, CPU) about 12 times a second.

Prints one JSON object per line to stdout:
  {"video": null, "playing": bool}                    nothing to copy right now (music on or not)
  {"video": [x, y, w, h], "title": "...",            the video, global logical px
   "kp": [[x, y, score] * 17]}                       body points, 0..1 within the video

Frames are small grabs of that region only (grim), scored and dropped: nothing is stored or
sent anywhere. Needs numpy + onnxruntime (.venv) and the model in
~/.local/share/orbit-baby/models/movenet-lightning.onnx.
"""
import json, os, socket, subprocess, sys, time

import numpy as np
import onnxruntime as ort

MODEL = os.path.expanduser(os.environ.get(
    "ORBIT_BABY_POSE_MODEL", "~/.local/share/orbit-baby/models/movenet-lightning.onnx"))
FPS = 6                     # poses a second: enough to follow a dance, light on the CPU
FIND_SCALE = 0.125          # grab scale when looking for the video in its window
FIND_EVERY = 2.5            # s between re-checks of where the video is


def out(obj):
    sys.stdout.write(json.dumps(obj) + "\n"); sys.stdout.flush()


def hypr(cmd):
    p = f"{os.environ['XDG_RUNTIME_DIR']}/hypr/{os.environ['HYPRLAND_INSTANCE_SIGNATURE']}/.socket.sock"
    s = socket.socket(socket.AF_UNIX); s.settimeout(1)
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


def playing_title():
    """Title of something playing in a browser, else None."""
    try:
        r = subprocess.run(["playerctl", "-a", "metadata", "--format", "{{status}}\t{{playerName}}\t{{title}}"],
                           capture_output=True, text=True, timeout=2).stdout
    except (OSError, subprocess.TimeoutExpired):
        return None
    for line in r.splitlines():
        parts = line.split("\t")
        if len(parts) == 3 and parts[0] == "Playing" and parts[2].strip():
            return parts[2].strip()
    return None


def window_for(title):
    """The visible window whose title shows `title` (the browser tab in front), as (x, y, w, h, fullscreen)."""
    mons = hypr("monitors") or []
    active = {(m.get("activeWorkspace") or {}).get("id") for m in mons} - {None}
    key = title.lower()[:40]
    for c in hypr("clients") or []:
        if c.get("hidden") or not c.get("mapped", True) or (c.get("workspace") or {}).get("id") not in active:
            continue
        if key and key in (c.get("title") or "").lower():
            fs = c.get("fullscreen")
            return (*c["at"], *c["size"], bool(fs) and fs != 0)
    # browsers do not always tell the player and the tab title the same name: the browser in front
    c = hypr("activewindow") or {}
    if any(b in (c.get("class") or "").lower() for b in ("chrom", "firefox", "brave", "vivaldi", "zen")) \
            and not (c.get("class") or "").startswith("chrome-127.0.0.1"):
        fs = c.get("fullscreen")
        return (*c["at"], *c["size"], bool(fs) and fs != 0)
    return None


def grab(x, y, w, h, scale):
    """Gray or RGB uint8 array of a screen region (grim, PPM)."""
    ppm = subprocess.run(["grim", "-g", f"{int(x)},{int(y)} {int(w)}x{int(h)}", "-s", f"{scale:.4f}", "-t", "ppm", "-"],
                         capture_output=True, timeout=3).stdout
    return parse_ppm(ppm)


def parse_ppm(b):
    # P6\n<w> <h>\n255\n<rgb...>   (grim writes exactly this header)
    fields, i = [], 0
    while len(fields) < 4:
        while b[i:i + 1].isspace():
            i += 1
        j = i
        while not b[j:j + 1].isspace():
            j += 1
        fields.append(b[i:j]); i = j
    i += 1
    w, h = int(fields[1]), int(fields[2])
    return np.frombuffer(b, dtype=np.uint8, count=w * h * 3, offset=i).reshape(h, w, 3)


def longest_run(mask):
    """(start, end) of the longest run of True."""
    best, start = (0, 0), None
    for i, v in enumerate(list(mask) + [False]):
        if v and start is None:
            start = i
        elif not v and start is not None:
            if i - start > best[1] - best[0]:
                best = (start, i)
            start = None
    return best


def find_video(frames, min_frac=0.04):
    """Where the picture changes across frames: (x0, y0, x1, y1) in frame px, or None."""
    g = [f.astype(np.int16).mean(axis=2) for f in frames]
    moving = np.zeros(g[0].shape, dtype=np.int16)
    for a, b in zip(g, g[1:]):
        moving += (np.abs(a - b) > 10)
    hot = moving >= 1
    if hot.sum() < hot.size * min_frac * 0.2:
        return None
    cols = hot.sum(axis=0)
    x0, x1 = longest_run(cols > max(2, cols.max() * 0.15))
    # rows: movement across a good share of the video's width (not a stray hover below it)
    rows = hot[:, x0:x1].sum(axis=1)
    y0, y1 = longest_run(rows > max(2, (x1 - x0) * 0.25))
    if (y1 - y0) * (x1 - x0) < hot.size * min_frac:
        return None
    return x0, y0, x1, y1


def letterbox(img, size=192):
    """Nearest-neighbour fit into size×size, padded; returns (tensor, scale, pad_x, pad_y)."""
    h, w = img.shape[:2]
    s = size / max(w, h)
    nw, nh = max(1, int(w * s)), max(1, int(h * s))
    ys = (np.arange(nh) / s).astype(np.int32).clip(0, h - 1)
    xs = (np.arange(nw) / s).astype(np.int32).clip(0, w - 1)
    small = img[ys][:, xs]
    canvas = np.zeros((size, size, 3), dtype=np.uint8)
    px, py = (size - nw) // 2, (size - nh) // 2
    canvas[py:py + nh, px:px + nw] = small
    return canvas[None].astype(np.int32), s, px, py, nw, nh


class Pose:
    def __init__(self, path):
        so = ort.SessionOptions(); so.intra_op_num_threads = 1
        self.s = ort.InferenceSession(path, so, providers=["CPUExecutionProvider"])
        self.inp = self.s.get_inputs()[0].name

    def __call__(self, img):
        t, s, px, py, nw, nh = letterbox(img)
        k = self.s.run(None, {self.inp: t})[0][0, 0]          # 17 × (y, x, score) in the 192 square
        return [[float((x * 192 - px) / nw), float((y * 192 - py) / nh), float(sc)] for y, x, sc in k]


def main():
    if not os.path.exists(MODEL):
        out({"error": f"no pose model at {MODEL}"}); return
    os.nice(15)                      # never at the expense of the music it is watching
    pose = Pose(MODEL)
    video, found_at, title, last_none = None, 0.0, None, 0.0
    while True:
        t0 = time.monotonic()
        try:
            if video is None or t0 - found_at > FIND_EVERY:
                was, was_title = video, title
                title = playing_title()
                win = window_for(title) if title else None
                video = None
                if win:
                    x, y, w, h, fs = win
                    frames = []
                    for _ in range(4):
                        frames.append(grab(x, y, w, h, FIND_SCALE)); time.sleep(0.09)
                    r = find_video(frames)
                    if r:
                        k = 1 / FIND_SCALE
                        video = [x + r[0] * k, y + r[1] * k, (r[2] - r[0]) * k, (r[3] - r[1]) * k]
                    elif was and title == was_title:
                        video = was           # a calm shot: the same video is still there
                found_at = time.monotonic()
            if video is None:
                if t0 - last_none > 1.0:
                    out({"video": None, "playing": title is not None}); last_none = t0
                time.sleep(1.0)
                continue
            vx, vy, vw, vh = video
            img = grab(vx, vy, vw, vh, min(1.0, 320 / max(vw, vh)))
            out({"video": [round(v) for v in video], "playing": True, "title": title, "kp": [[round(a, 4) for a in p] for p in pose(img)]})
        except Exception as e:  # keep looking; a bad grab is not fatal
            out({"video": None, "warn": str(e)[:200]})
            video = None
            time.sleep(1.0)
        time.sleep(max(0.0, 1 / FPS - (time.monotonic() - t0)))


if __name__ == "__main__":
    main()
