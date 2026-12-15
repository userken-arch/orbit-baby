#!/usr/bin/env python3
"""agent_bridge.py — Orbit's hands. One long-lived process that executes ONE tool call at a
time for the agent loop in server.mjs, using the fastd harness (CDP daemon for the browser,
fastd virtual keyboard, Hyprland IPC). JSON lines in, JSON lines out:

    {"id": 1, "tool": "browser_look", "args": {...}}
 -> {"id": 1, "ok": true, "result": "...text for the model...", "image": "<b64 jpeg, optional>"}

Every result is text written for the model to read. Errors come back as ok=false with a
message the model can act on; nothing here raises out of a tool.

Safety: no shell tool. Apps launch only by installed .desktop entry; desktop typing keeps
fastd's focus guard (the target window must be the active one when keys are sent).
"""
import base64, glob, json, os, re, subprocess, sys, time, traceback

FASTD_DIR = os.environ.get("ORBIT_BABY_FASTD", os.path.expanduser("~/Projects/tmp/fastd"))
sys.path.insert(0, FASTD_DIR)
sys.path.insert(0, os.path.dirname(FASTD_DIR))
import fastctl as F                      # noqa: E402  Hyprland socket helpers
from cdp_client import CdpClient         # noqa: E402  persistent CDP daemon client
from fastctl3 import FastdClient         # noqa: E402  virtual keyboard / clipboard / screencopy

CDP_BASE = os.environ.get("ORBIT_BABY_CDP_BASE", "http://127.0.0.1:9222")
os.environ["CDP_BASE"] = CDP_BASE
PANEL_CLASS = "chrome-127.0.0.1__-Default"   # Orbit's own panel: never a target

_cdp = None
_fd = None


def cdp():
    global _cdp
    if _cdp is None:
        _cdp = CdpClient(CDP_BASE)
    return _cdp


def fd():
    global _fd
    if _fd is None:
        _fd = FastdClient()
    return _fd


# ------------------------------------------------------------------ privacy
_CODE = re.compile(r"\b\d{4,8}\b")
_EMAIL = re.compile(r"[\w.+-]+@[\w-]+(\.[\w-]+)+")
_SENSITIVE = re.compile(r"\b(verification|one[- ]time|otp|passcode|security code|login code|2fa|password reset)\b", re.I)


def safe(title):
    """Titles go to the model provider: mask codes and email addresses (e.g. "670101 is your
    verification code - you@example.com")."""
    t = _EMAIL.sub("[email]", str(title))
    return _CODE.sub("[code]", t) if _SENSITIVE.search(t) or _CODE.search(t) and "@" in str(title) else t


# ------------------------------------------------------------------ browser helpers
def tabs():
    return [t for t in cdp().targets(media=True) if not t["url"].startswith(("devtools://", "chrome-extension://"))]


_work_tab = None   # the tab this task is working in; never silently switch to the user's tab


def pick_tab(tab):
    """Resolve the agent's `tab` (a word from its title or URL) to a CDP selector.
    Without `tab`, stay in the tab the task has been working in."""
    global _work_tab
    ts = tabs()
    if not ts:
        raise RuntimeError("no browser tabs are open")
    if tab:
        low = str(tab).lower()
        for t in ts:
            if low in t["title"].lower() or low in t["url"].lower():
                _work_tab = t["id"]
                return {"target_id": t["id"]}
        raise RuntimeError(f'no tab matches "{tab}". Open tabs: ' + "; ".join(safe(t["title"])[:50] for t in ts))
    if _work_tab and any(t["id"] == _work_tab for t in ts):
        return {"target_id": _work_tab}
    raise RuntimeError("no working tab yet: open a URL (browser open) or name a tab. Open tabs: " + "; ".join(safe(t["title"])[:50] for t in ts))


def t_reset(a):
    """Start of a new task: forget the previous working tab."""
    global _work_tab
    _work_tab = None
    return "ok"


def bring_to_front(sel):
    """Fullscreen is only granted to the visible tab in the focused window."""
    cdp().call("activate", sel)
    time.sleep(0.25)
    title = next((t["title"] for t in tabs() if t["id"] == sel["target_id"]), "")
    ws, _ = windows()
    win = next((w for w in ws if w["class"] == "chromium" and title[:40] and title[:40] in w["title"]), None) \
        or next((w for w in ws if w["class"] == "chromium"), None)
    if win:
        focus_window(win)
        time.sleep(0.2)


def describe_page(sel, max_elements=30):
    s = cdp().call("snapshot", {**sel, "max": max_elements})
    lines = [f'Tab: "{s["title"]}"  {s["url"][:150]}']
    if s.get("media"):
        lines.append("Media: " + ", ".join(s["media"]))
    if s.get("fullscreen"):
        lines.append("The page is in fullscreen.")
    lines.append("Elements:")
    lines += s["elements"] or ["(none visible)"]
    if s.get("more"):
        lines.append(f'(+{s["more"]} more elements not listed; scroll or use browser_look with a larger max)')
    lines.append("Page text: " + s.get("text", "")[:280])
    return "\n".join(lines)


MAIN_MEDIA_JS = """(() => {
  const ms = [...document.querySelectorAll('video, audio')].filter((m) => m.duration || m.currentTime || m.readyState)
    .sort((a, b) => (b.clientWidth * b.clientHeight || 1) - (a.clientWidth * a.clientHeight || 1));
  const m = ms[0]; if (!m) return null;
  const fs = document.fullscreenElement;
  return JSON.stringify({ paused: m.paused, t: Math.round(m.currentTime), fullscreen: !!fs && (fs === m || fs.contains(m)),
                          page_fullscreen: !!fs, title: document.title, url: location.href, big: m.clientWidth > 300 });
})()"""


def main_media(sel):
    v = cdp().call("eval", {"expression": MAIN_MEDIA_JS, **sel}).get("value")
    return json.loads(v) if v else None


def t_verify(a):
    """Ground truth for the done-gate: which tabs are really playing, and in fullscreen."""
    out = []
    for t in tabs():
        try:
            m = main_media({"target_id": t["id"]})
        except Exception:
            m = None
        if m:
            out.append(m)
    return {"result": json.dumps(out)}


def settle(seconds=0.9):
    time.sleep(seconds)


# ------------------------------------------------------------------ desktop helpers
def windows():
    cs = json.loads(subprocess.check_output(["hyprctl", "-j", "clients"], text=True))
    act = json.loads(subprocess.check_output(["hyprctl", "-j", "activewindow"], text=True) or "{}")
    return [c for c in cs if c["class"] != PANEL_CLASS and not c["workspace"]["name"].startswith("special:")], act


def find_window(query):
    q = str(query).lower()
    ws, _ = windows()
    hits = [w for w in ws if q in w["class"].lower() or q in w["title"].lower()]
    if not hits:
        raise RuntimeError(f'no window matches "{query}". Windows: ' + "; ".join(f'{w["class"]}: {safe(w["title"])[:40]}' for w in ws))
    return sorted(hits, key=lambda w: w.get("focusHistoryID", 99))[0]


def focus_window(w):
    F.focus(w["class"], w["title"])
    for _ in range(15):
        if F.active()[0] == w["class"]:
            return
        time.sleep(0.05)
    raise RuntimeError(f'could not focus {w["class"]}')


def desktop_entries():
    out = {}
    for path in glob.glob("/usr/share/applications/*.desktop") + glob.glob(os.path.expanduser("~/.local/share/applications/*.desktop")):
        try:
            txt = open(path, errors="replace").read()
        except OSError:
            continue
        if re.search(r"^NoDisplay=true", txt, re.M):
            continue
        m = re.search(r"^Name=(.+)$", txt, re.M)
        if m:
            out[os.path.basename(path)[:-8]] = m.group(1).strip()
    return out


def grab_jpeg(w=None):
    if w is None:
        ws, act = windows()
        w = act if act and act.get("class") != PANEL_CLASS else (sorted(ws, key=lambda x: x.get("focusHistoryID", 99))[0] if ws else None)
    geo = f'{w["at"][0]},{w["at"][1]} {w["size"][0]}x{w["size"][1]}' if w else None
    scale = min(1.0, 1280 / w["size"][0]) if w else 0.6
    args = ["grim"] + (["-g", geo] if geo else []) + ["-s", f"{scale:.3f}", "-t", "jpeg", "-q", "70", "-"]
    return base64.b64encode(subprocess.check_output(args, timeout=5)).decode(), (w or {}).get("title", "screen")


# ------------------------------------------------------------------ tools
def t_context(a):
    ws, act = windows()
    lines = ["Windows (class: title):"] + [f'- {w["class"]}: {safe(w["title"])[:70]}' + ("  [focused]" if w["address"] == act.get("address") else "") for w in ws]
    try:
        lines.append("Browser tabs:")
        for t in tabs():
            m = [("playing" if not x["paused"] else "paused") for x in (t.get("media") or [])]
            lines.append(f'- "{safe(t["title"])[:70]}" {t["url"][:90]}' + (f"  media: {', '.join(m)}" if m else ""))
    except Exception as e:
        lines.append(f"Browser not reachable ({str(e)[:80]}). Chromium must run with --remote-debugging-port=9222.")
    return "\n".join(lines)


def t_browser_open(a):
    url = a["url"] if re.match(r"^[a-z]+://", a["url"]) else "https://" + a["url"]
    if a.get("new_tab"):
        global _work_tab
        r = cdp().call("new_tab", {"url": url})
        sel = {"target_id": r.get("id") or r.get("target_id")}
        _work_tab = sel["target_id"]
    else:
        try:
            sel = pick_tab(a.get("tab"))
        except RuntimeError:
            # no working tab yet: reuse a tab of the same site if there is one, else open a new tab
            host = re.sub(r"^www\.", "", re.sub(r"^[a-z]+://", "", url).split("/")[0])
            same = next((t for t in tabs() if host and host in t["url"]), None)
            if same:
                sel = {"target_id": same["id"]}
                globals()["_work_tab"] = same["id"]
            else:
                r = cdp().call("new_tab", {"url": url})
                sel = {"target_id": r.get("id") or r.get("target_id")}
                globals()["_work_tab"] = sel["target_id"]
        cdp().call("goto", {"url": url, **sel})
    cdp().call("activate", sel)
    settle(1.2)
    return describe_page(sel)


def t_browser_look(a):
    sel = pick_tab(a.get("tab"))
    return describe_page(sel, a.get("max", 40))


def page_url(sel):
    return cdp().call("eval", {"expression": "location.href", **sel}).get("value") or ""


def t_browser_click(a):
    sel = pick_tab(a.get("tab"))
    before = page_url(sel)
    r = cdp().call("click_id", {"id": int(a["id"]), **sel})
    note = f'Clicked [{a["id"]}].'
    href = r.get("href") or ""
    if r.get("tag") == "a" and href.startswith("http") and href.split("#")[0] != before.split("#")[0]:
        # A link should navigate. If an overlay (hover previews etc.) swallowed the click, open it directly.
        for _ in range(20):
            if page_url(sel) != before:
                break
            time.sleep(0.1)
        else:
            cdp().call("goto", {"url": href, **sel})
            note = f'Clicked [{a["id"]}] but the page did not change, so opened its link directly.'
    settle()
    return note + "\n" + describe_page(sel)


def t_browser_type(a):
    sel = pick_tab(a.get("tab"))
    cdp().call("type_id", {"id": a.get("id"), "text": a["text"], "submit": bool(a.get("submit")), **sel})
    settle(1.2 if a.get("submit") else 0.3)
    return f'Typed "{a["text"][:60]}"' + (" and pressed Enter" if a.get("submit") else "") + ".\n" + describe_page(sel)


def t_browser_press(a):
    sel = pick_tab(a.get("tab"))
    cdp().call("press", {"key": a["key"], **sel})
    settle(0.6)
    return f'Pressed {a["key"]}.\n' + describe_page(sel)


def t_browser_scroll(a):
    sel = pick_tab(a.get("tab"))
    dy = {"down": 0.8, "up": -0.8}.get(a.get("direction", "down"), 0.8)
    cdp().call("eval", {"expression": f"window.scrollBy(0, innerHeight * {dy}); true", **sel})
    settle(0.6)
    return describe_page(sel)


def t_media(a):
    action = a["action"]
    if action == "pause_all":
        r = cdp().call("pause_all_media", {})
        n = sum(len(t.get("results") or []) for t in r.get("targets", []))
        return f"Paused all media in the browser ({n} element(s))."
    sel = pick_tab(a.get("tab"))
    if action == "fullscreen":
        st = main_media(sel)
        if not st or st["paused"]:
            raise RuntimeError("no video is playing in this tab, so there is nothing to make fullscreen. Open the video and make sure it plays first.")
        bring_to_front(sel)
        r = cdp().call("fullscreen", sel)
        return f'Fullscreen on ({r.get("method")}). Media now: {"paused" if main_media(sel)["paused"] else "playing"}.'
    if action == "exit_fullscreen":
        cdp().call("eval", {"expression": "document.fullscreenElement ? document.exitFullscreen().then(() => true) : true", **sel})
        return "Left fullscreen."
    if action in ("play", "pause"):
        # Only the main player (largest media element that has a duration). Pages like YouTube
        # carry hidden preview videos whose play() never settles, so each call is time-boxed.
        js = """(async () => {
          const ms = [...document.querySelectorAll('video, audio')].filter((m) => m.duration || m.currentTime || m.readyState)
            .sort((a, b) => (b.clientWidth * b.clientHeight || 1) - (a.clientWidth * a.clientHeight || 1));
          const m = ms[0]; if (!m) return 'no media element on this page';
          if ('%s' === 'play') { await Promise.race([m.play().catch(() => {}), new Promise((r) => setTimeout(r, 1500))]); }
          else m.pause();
          await new Promise((r) => setTimeout(r, 400));
          return (m.paused ? 'paused' : 'playing') + ' at ' + Math.round(m.currentTime) + 's';
        })()""" % action
        r = cdp().call("eval", {"expression": js, **sel})
        return f'Media now: {r.get("value")}'

    raise RuntimeError(f"unknown media action {action}")


def t_browser_tabs(a):
    out = []
    for t in tabs():
        m = [("playing" if not x["paused"] else "paused") for x in (t.get("media") or [])]
        out.append(f'- "{safe(t["title"])[:70]}" {t["url"][:90]}' + (f"  media: {', '.join(m)}" if m else ""))
    return "\n".join(out) or "No tabs."


def t_browser_close_tab(a):
    sel = pick_tab(a["tab"])
    cdp().call("close", sel)
    return "Closed the tab."


def t_browser_eval(a):
    sel = pick_tab(a.get("tab"))
    r = cdp().call("eval", {"expression": a["js"], **sel})
    return "Result: " + json.dumps(r.get("value"), default=str)[:1500]


def t_desktop_windows(a):
    ws, act = windows()
    return "\n".join(f'- {w["class"]}: {safe(w["title"])[:70]} (workspace {w["workspace"]["name"]})' + ("  [focused]" if w["address"] == act.get("address") else "") for w in ws)


def t_desktop_focus(a):
    w = find_window(a["window"])
    focus_window(w)
    return f'Focused {w["class"]}: {w["title"][:60]}'


def t_desktop_launch(a):
    entries = desktop_entries()
    q = a["app"].lower()
    hit = next((k for k, n in entries.items() if q == k.lower() or q == n.lower()), None) or \
          next((k for k, n in entries.items() if q in k.lower() or q in n.lower()), None)
    if not hit:
        raise RuntimeError(f'no installed app matches "{a["app"]}". Some installed apps: ' + ", ".join(sorted(set(entries.values()))[:40]))
    F.ev(f'hl.dispatch(hl.dsp.exec_cmd("gtk-launch {hit}"))')
    time.sleep(1.5)
    return f'Launched {entries[hit]}.\n' + t_desktop_windows({})


def t_desktop_type(a):
    w = find_window(a["window"])
    focus_window(w)
    if F.active()[0] != w["class"]:          # focus guard, as in fastctl3 vk_type expect_class
        raise RuntimeError("refused to type: target window is not focused")
    ack, _ = fd().type_vk(a["text"])
    if not ack.startswith("ok"):
        raise RuntimeError(f"keyboard: {ack}")
    if a.get("enter"):
        fd().key_vk("Return")
    return f'Typed into {w["class"]}' + (" and pressed Enter" if a.get("enter") else "") + "."


def t_desktop_key(a):
    if a.get("window"):
        focus_window(find_window(a["window"]))
    ack, _ = fd().key_vk(a["key"], a.get("mods", ""))
    if not ack.startswith("ok"):
        raise RuntimeError(f"keyboard: {ack}")
    return f'Pressed {a.get("mods", "") + "+" if a.get("mods") else ""}{a["key"]} in {F.active()[0]}.'


def t_screen_look(a):
    w = find_window(a["window"]) if a.get("window") else None
    img, title = grab_jpeg(w)
    return {"result": f'Screenshot of "{title}" attached.', "image": img}


def t_browser(a):
    act = a.get("action")
    fn = {"open": t_browser_open, "look": t_browser_look, "click": t_browser_click, "type": t_browser_type,
          "press": t_browser_press, "scroll": t_browser_scroll, "tabs": t_browser_tabs, "close_tab": t_browser_close_tab,
          "eval": t_browser_eval}.get(act)
    if not fn:
        raise RuntimeError(f"browser action must be one of open, look, click, type, press, scroll, tabs, close_tab, eval (got {act})")
    return fn(a)


def t_desktop(a):
    act = a.get("action")
    fn = {"windows": t_desktop_windows, "focus": t_desktop_focus, "launch": t_desktop_launch, "type": t_desktop_type,
          "key": t_desktop_key, "look": t_screen_look}.get(act)
    if not fn:
        raise RuntimeError(f"desktop action must be one of windows, focus, launch, type, key, look (got {act})")
    return fn(a)


TOOLS = {k[2:]: v for k, v in globals().items() if k.startswith("t_")}


def main():
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        req = json.loads(line)
        t0 = time.time()
        try:
            fn = TOOLS.get(req["tool"])
            if not fn:
                raise RuntimeError(f'unknown tool {req["tool"]}')
            r = fn(req.get("args") or {})
            out = {"id": req["id"], "ok": True, **(r if isinstance(r, dict) else {"result": r})}
        except Exception as e:
            msg = str(e).strip().splitlines()[0] if str(e).strip() else type(e).__name__
            out = {"id": req["id"], "ok": False, "result": f"ERROR: {msg[:400]}"}
            if os.environ.get("ORBIT_BABY_DEBUG"):
                traceback.print_exc(file=sys.stderr)
        out["ms"] = int((time.time() - t0) * 1000)
        sys.stdout.write(json.dumps(out) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
