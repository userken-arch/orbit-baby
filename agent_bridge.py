#!/usr/bin/env python3
"""agent_bridge.py — Orbit's hands. One long-lived process that executes ONE tool call at a
time for the agent loop in server.mjs, using the fastd harness (CDP daemon for the browser,
fastd virtual keyboard, Hyprland IPC). JSON lines in, JSON lines out:

    {"id": 1, "tool": "browser_look", "args": {...}}
 -> {"id": 1, "ok": true, "result": "...text for the model...", "image": "<b64 jpeg, optional>"}

Every result is text written for the model to read. Errors come back as ok=false with a
message the model can act on; nothing here raises out of a tool.

Safety: no shell tool. Apps launch only by installed .desktop entry; desktop typing keeps
fastd's focus guard (the target window must be the active one when keys are sent), and never
goes to a terminal unless the goal asks for one: a terminal may be running a shell or another
agent, where typed text + Enter is a command.

Without the CDP debug port, browser `open` still opens a URL (by launching Chromium with it)
and media pause/play/verify fall back to MPRIS (playerctl); the other browser actions say so.
"""
import base64, glob, json, os, re, subprocess, sys, time, traceback, urllib.error, urllib.parse, urllib.request

FASTD_DIR = os.environ.get("ORBIT_BABY_FASTD", os.path.expanduser("~/Projects/tmp/fastd"))
sys.path.insert(0, FASTD_DIR)
sys.path.insert(0, os.path.dirname(FASTD_DIR))
import fastctl as F                      # noqa: E402  Hyprland socket helpers
from cdp_client import CdpClient         # noqa: E402  persistent CDP daemon client
from fastctl3 import FastdClient         # noqa: E402  virtual keyboard / clipboard / screencopy

CDP_BASE = os.environ.get("ORBIT_BABY_CDP_BASE", "http://127.0.0.1:9222")
os.environ["CDP_BASE"] = CDP_BASE
PANEL_CLASS = "chrome-127.0.0.1__-Default"   # Orbit's own panel: never a target
HIGHLIGHT_NS = "orbit-baby-highlight"         # capsule_ui.Highlight: drawn over targets, takes no input

_cdp = None
_fd = None
_goal = ""        # the current task's goal, for the terminal guard

TERMINALS = {"foot", "footclient", "kitty", "alacritty", "org.wezfurlong.wezterm", "com.mitchellh.ghostty", "ghostty",
             "org.kde.konsole", "konsole", "org.gnome.terminal", "gnome-terminal-server", "org.gnome.console",
             "xterm", "urxvt", "st", "st-256color", "terminator", "tilix", "xfce4-terminal", "warp", "dev.warp.warp"}
TERMINAL_GOAL = re.compile(r"\b(terminal|shell|command line|in foot|in kitty|run the command|run command)\b", re.I)
CDP_OFF = ("Browser page control is off: Chromium is not running with --remote-debugging-port=9222. "
           "browser open still opens a URL, media pause_all/play/pause still work, media find gives YouTube links; "
           "to press a button on the page use desktop controls then desktop press; to see it use desktop look.")


def cdp():
    global _cdp
    if _cdp is None:
        _cdp = CdpClient(CDP_BASE)
    return _cdp


def cdp_up():
    try:
        urllib.request.urlopen(CDP_BASE + "/json/version", timeout=0.6).read()
        return True
    except Exception:
        return False


def need_cdp():
    if not cdp_up():
        raise RuntimeError(CDP_OFF)


def playerctl(*args):
    r = subprocess.run(["playerctl", *args], capture_output=True, text=True, timeout=4)
    return r.stdout.strip() if r.returncode == 0 else ""


def mpris_media():
    """What the system media controls report (Chromium exposes each playing tab via MPRIS).
    No fullscreen information here: fullscreen is None = unknown."""
    out = []
    for name in playerctl("-l").splitlines():
        line = playerctl("-p", name, "metadata", "--format", "{{status}}\t{{title}}")
        if "\t" in line:
            status, title = line.split("\t", 1)
            out.append({"paused": status != "Playing", "title": title, "fullscreen": None, "page_fullscreen": None, "via": "mpris"})
    return out


def guard_window(w):
    """Refuse keyboard input to a terminal unless the goal is about the terminal."""
    if w and w.get("class", "").lower() in TERMINALS and not TERMINAL_GOAL.search(_goal):
        raise RuntimeError(f'refused: {w["class"]} is a terminal and may be running a shell or another agent, so typing '
                           'there could run commands. The goal does not ask for a terminal: use the browser or another way, or give_up.')


def guard_look(w):
    """Refuse to screenshot a terminal unless the goal is about one: the picture goes to the model
    provider, and a terminal may show code, keys or another agent's work."""
    if w and w.get("class", "").lower() in TERMINALS and not TERMINAL_GOAL.search(_goal):
        raise RuntimeError(f'refused: {w["class"]} is a terminal; its screen is private unless the goal asks about a '
                           'terminal. Look at the browser or another app instead, or give_up.')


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
    """Start of a new task: forget the previous working tab, remember the goal."""
    global _work_tab, _goal
    _work_tab = None
    _goal = str(a.get("goal") or "")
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
    """Ground truth for the done-gate: which tabs are really playing, and in fullscreen.
    Without CDP, the MPRIS view (no fullscreen information)."""
    if not cdp_up():
        return {"result": json.dumps(mpris_media())}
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
    if w is None:
        raise RuntimeError("no window to look at")
    guard_look(w)
    scale = min(1.0, 1280 / w["size"][0])
    tail = ["-s", f"{scale:.3f}", "-t", "jpeg", "-q", "70", "-"]
    geo = f'{w["at"][0]},{w["at"][1]} {w["size"][0]}x{w["size"][1]}'
    # The window's own pixels (ext-foreign-toplevel capture), so whatever lies on top of it, a
    # terminal included, stays out of the picture; its screen region only if that fails.
    try:
        if not w.get("stableId"):
            raise RuntimeError("no stableId")
        img = subprocess.check_output(["grim", "-T", w["stableId"]] + tail, timeout=5, stderr=subprocess.DEVNULL)
    except Exception:
        img = subprocess.check_output(["grim", "-g", geo] + tail, timeout=5)
    return base64.b64encode(img).decode(), w.get("title", "window")


# ------------------------------------------------------------------ tools
def t_context(a):
    ws, act = windows()
    lines = ["Windows (class: title):"] + [f'- {w["class"]}: {safe(w["title"])[:70]}' + ("  [focused]" if w["address"] == act.get("address") else "") for w in ws]
    try:
        lines.append("Browser tabs:")
        for t in tabs():
            m = [("playing" if not x["paused"] else "paused") for x in (t.get("media") or [])]
            lines.append(f'- "{safe(t["title"])[:70]}" {t["url"][:90]}' + (f"  media: {', '.join(m)}" if m else ""))
    except Exception:
        lines.append(CDP_OFF)
        media = mpris_media()
        if media:
            lines.append("Media (system controls): " + "; ".join(f'{safe(m["title"])[:60]}: {"paused" if m["paused"] else "playing"}' for m in media))
    return "\n".join(lines)


def resolve_go(url):
    """Orbit's short links (http://127.0.0.1:<port>/go/N) → the page they redirect to (else url)."""
    if not re.match(r"^http://(127\.0\.0\.1|localhost):\d+/go/\d+$", url):
        return url
    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, *args, **kw):
            return None
    try:
        urllib.request.build_opener(NoRedirect).open(url, timeout=2)
    except urllib.error.HTTPError as e:
        return e.headers.get("Location") or url
    except OSError:
        return url
    return url


def same_page(u1, u2):
    norm = lambda u: re.sub(r"#.*$", "", re.sub(r"^https?://(www\.)?", "", u or "")).rstrip("/")
    return norm(u1) == norm(u2)


def t_browser_open(a):
    url = a["url"] if re.match(r"^[a-z]+://", a["url"]) else "https://" + a["url"]
    real = resolve_go(url)
    if not cdp_up():
        if not url.startswith(("http://", "https://")):
            raise RuntimeError("only http(s) URLs can be opened")
        subprocess.Popen(["chromium", url], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
        time.sleep(2.5)
        media = mpris_media()
        state = "; ".join(f'{safe(m["title"])[:60]}: {"paused" if m["paused"] else "playing"}' for m in media) or "nothing reported"
        return (f"Opened {url[:120]} in a new Chromium tab. Page control is off (no debug port), so the page cannot be read "
                f"or clicked; desktop look shows it. Media (system controls): {state}.")
    already = next((t for t in tabs() if same_page(t["url"], real)), None)
    if already:                       # open once: a page already in a tab is switched to, not opened again
        globals()["_work_tab"] = already["id"]
        sel = {"target_id": already["id"]}
        cdp().call("activate", sel)
        return "Already open, switched to it.\n" + read_after_open(sel, real)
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
    return read_after_open(sel, real)


def read_after_open(sel, url):
    """Read the page that was just opened. Mid-load (a redirect, a slow page) the page may have no
    body yet: that is not a failure to open it. Wait and read again; if it is still loading, say so
    as a success, or the agent opens the same page again (and again)."""
    for wait in (0, 1.5):
        if wait:
            settle(wait)
        try:
            return describe_page(sel)
        except Exception as e:
            err = e
    return (f"Opened {url[:160]} (the page is still loading, so it could not be read yet: {str(err)[:80]}). "
            "It IS open: do not open it again; use browser look later to read it.")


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


def t_media_find(a):
    """YouTube search without the browser: top videos with direct watch URLs."""
    q = str(a.get("query") or "").strip()
    if not q:
        raise RuntimeError("media find needs query")
    req = urllib.request.Request("https://www.youtube.com/results?search_query=" + urllib.parse.quote_plus(q),
                                 headers={"User-Agent": "Mozilla/5.0", "Accept-Language": "en"})
    html = urllib.request.urlopen(req, timeout=8).read().decode("utf-8", "replace")
    m = re.search(r"var ytInitialData = (\{.*?\});</script>", html)
    if not m:
        raise RuntimeError("could not read YouTube results; open youtube.com/results?search_query=... instead")
    found = []

    def walk(o):
        if isinstance(o, dict):
            v = o.get("videoRenderer")
            if v and v.get("videoId"):
                found.append((v["videoId"], "".join(r.get("text", "") for r in v.get("title", {}).get("runs", [])),
                              (v.get("ownerText", {}).get("runs") or [{}])[0].get("text", ""), v.get("lengthText", {}).get("simpleText", "")))
            for x in o.values():
                walk(x)
        elif isinstance(o, list):
            for x in o:
                walk(x)
    walk(json.loads(m.group(1)))
    if not found:
        return f'No videos found for "{q}".'
    return "YouTube results (open the best match with browser open):\n" + "\n".join(
        f"- {t[:90]}  [{ch}{', ' + ln if ln else ''}]  https://www.youtube.com/watch?v={vid}" for vid, t, ch, ln in found[:6])


def t_media(a):
    action = a["action"]
    if action == "find":
        return t_media_find(a)
    if not cdp_up():
        if action in ("pause_all", "play", "pause"):
            cmd = {"pause_all": ["-a", "pause"], "play": ["play"], "pause": ["pause"]}[action]
            subprocess.run(["playerctl", *cmd], capture_output=True, timeout=4)
            time.sleep(0.5)
            media = mpris_media()
            return "Media (system controls): " + ("; ".join(f'{safe(m["title"])[:60]}: {"paused" if m["paused"] else "playing"}' for m in media) or "no players")
        raise RuntimeError(CDP_OFF + " Fullscreen without it: focus Chromium and press f on a YouTube video.")
    if action == "pause_all":
        r = cdp().call("pause_all_media", {})
        n = sum(len(t.get("results") or []) for t in r.get("targets", []))
        time.sleep(0.3)
        return f"Paused all media in the browser ({n} element(s)).\n" + (media_line() or "Media: nothing playing")
    sel = pick_tab(a.get("tab"))
    if action == "fullscreen":
        st = main_media(sel)
        if not st or st["paused"]:
            raise RuntimeError("no video is playing in this tab, so there is nothing to make fullscreen. Open the video and make sure it plays first.")
        bring_to_front(sel)
        r = cdp().call("fullscreen", sel)
        return with_state(f'Fullscreen on ({r.get("method")}). Media now: {"paused" if main_media(sel)["paused"] else "playing"}.')
    if action == "exit_fullscreen":
        cdp().call("eval", {"expression": "document.fullscreenElement ? document.exitFullscreen().then(() => true) : true", **sel})
        return "Left fullscreen.\n" + page_state(sel)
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
    time.sleep(0.2)
    return "Closed the tab. Tabs now:\n" + t_browser_tabs({})


def t_browser_eval(a):
    sel = pick_tab(a.get("tab"))
    r = cdp().call("eval", {"expression": a["js"], **sel})
    return "Result: " + json.dumps(r.get("value"), default=str)[:1500] + "\n" + page_state(sel)


# ------------------------------------------------------------------ state after an action
# Every action says what the world looks like afterwards (focused window, media), so the model
# reads the result instead of spending a turn on look.
def media_line():
    """Playing / paused per tab (CDP), else per player (MPRIS). '' when nothing has media."""
    items = []
    try:
        if cdp_up():
            for t in tabs():
                for x in (t.get("media") or []):
                    items.append(f'{safe(t["title"])[:50]}: {"paused" if x["paused"] else "playing"}')
        else:
            items = [f'{safe(m["title"])[:50]}: {"paused" if m["paused"] else "playing"}' for m in mpris_media()]
    except Exception:
        return ""
    return ("Media: " + "; ".join(items[:4])) if items else ""


def desktop_state():
    """One or two lines: the focused window now, and what is playing."""
    try:
        ws, act = windows()
        w = next((x for x in ws if x["address"] == act.get("address")), None)
        focus = f'Now focused: {w["class"]}: {safe(w["title"])[:70]}' if w else "Now focused: nothing (no window has focus)"
    except Exception:
        focus = ""
    return "\n".join(x for x in (focus, media_line()) if x)


def with_state(text):
    st = desktop_state()
    return text + ("\n" + st if st else "")


def page_state(sel):
    """Short state of a tab after a script or key: title, URL, media."""
    try:
        s = cdp().call("eval", {"expression": "JSON.stringify({t: document.title, u: location.href})", **sel}).get("value")
        d = json.loads(s or "{}")
        line = f'Tab now: "{safe(d.get("t", ""))[:70]}"  {d.get("u", "")[:120]}'
    except Exception:
        line = ""
    return "\n".join(x for x in (line, media_line()) if x)


def t_desktop_windows(a):
    ws, act = windows()
    return "\n".join(f'- {w["class"]}: {safe(w["title"])[:70]} (workspace {w["workspace"]["name"]})' + ("  [focused]" if w["address"] == act.get("address") else "") for w in ws)


def t_desktop_focus(a):
    w = find_window(a["window"])
    focus_window(w)
    return with_state(f'Focused {w["class"]}: {safe(w["title"])[:60]}.')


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
    if a.get("window"):
        w = find_window(a["window"])
    else:
        ws, act = windows()
        w = next((x for x in ws if x["address"] == act.get("address")), None)
        if not w:
            raise RuntimeError("no focused window to type into; name one with window")
    guard_window(w)
    focus_window(w)
    if F.active()[0] != w["class"]:          # focus guard, as in fastctl3 vk_type expect_class
        raise RuntimeError("refused to type: target window is not focused")
    ack, _ = fd().type_vk(a["text"])
    if not ack.startswith("ok"):
        raise RuntimeError(f"keyboard: {ack}")
    if a.get("enter"):
        fd().key_vk("Return")
    if a.get("enter"):
        time.sleep(0.4)
    return with_state(f'Typed into {w["class"]}' + (" and pressed Enter" if a.get("enter") else "") + ".")


def t_desktop_key(a):
    if a.get("window"):
        w = find_window(a["window"])
        guard_window(w)
        focus_window(w)
    else:
        ws, act = windows()
        guard_window(next((x for x in ws if x["address"] == act.get("address")), None))
    ack, _ = fd().key_vk(a["key"], a.get("mods", ""))
    if not ack.startswith("ok"):
        raise RuntimeError(f"keyboard: {ack}")
    time.sleep(0.3)
    return with_state(f'Pressed {a.get("mods", "") + "+" if a.get("mods") else ""}{a["key"]}.')


# ------------------------------------------------------------------ clicking by name (AT-SPI)
# Without the debug port, or in native apps, controls are pressed through the accessibility
# tree: the model picks a numbered control by its name ("Play"), never a pixel position, and
# the app performs its own action, so nothing lands on the wrong thing if the layout shifts.
_atspi = None
_ptr = None
_controls = {}        # id → Node from the last `controls` listing
_controls_win = None  # the Hyprland window they belong to
CLICKABLE = {"push button", "toggle button", "link", "menu item", "check box", "radio button", "page tab",
             "list item", "combo box", "entry", "check menu item", "radio menu item", "tree item", "cell"}
SKIP_SUBTREE = {"paragraph", "static", "heading", "label", "text", "image", "separator", "scroll bar"}


def atspi():
    global _atspi
    if _atspi is None:
        import atspi_client                      # fastd: gi Atspi, loaded only when needed
        _atspi = (atspi_client, atspi_client.AtspiClient())
    return _atspi


def ptr():
    """fastd's virtual pointer: the layer under the accessibility action, a real mouse click."""
    global _ptr
    if _ptr is None:
        from fastctl2 import PointerServer       # ~/Projects/tmp/fastctl2.py (vinput2)
        _ptr = PointerServer()
    return _ptr


def real_click(w, b):
    """A real left click at the centre of a control, from its accessibility bounds (window
    coordinates) and the window's position. Only on a known element, never a guessed pixel;
    refuses when the point is off the window or something of ours floats over it. The user's
    pointer is put back afterwards."""
    if not b or b[2] <= 0 or b[3] <= 0:
        raise RuntimeError("this control has no on-screen position to click")
    (wx, wy), (ww, wh) = w["at"], w["size"]
    cx, cy = b[0] + b[2] / 2, b[1] + b[3] / 2
    if not (0 <= cx < ww and 0 <= cy < wh):
        raise RuntimeError("the control is outside the visible window (scroll it into view first)")
    sx, sy = int(wx + cx), int(wy + cy)
    try:
        layers = json.loads(subprocess.check_output(["hyprctl", "-j", "layers"], text=True))
        for mon in layers.values():
            for lv in ("2", "3"):                  # top and overlay: bars, the orb, notifications
                for l in mon["levels"].get(lv, []):
                    full = l["w"] >= ww and l["h"] >= wh   # full-screen click-through layers don't block
                    if l.get("namespace") == HIGHLIGHT_NS:  # the agent's own highlight: click-through
                        continue
                    if not full and l["x"] <= sx < l["x"] + l["w"] and l["y"] <= sy < l["y"] + l["h"]:
                        raise RuntimeError(f'"{l["namespace"]}" is on top of that spot, so a click would land on it')
    except (subprocess.SubprocessError, json.JSONDecodeError):
        pass
    focus_window(w)
    if F.active()[0] != w["class"]:
        raise RuntimeError("refused to click: target window is not focused")
    back = F.cursorpos()
    try:
        ptr().click(sx, sy)
    finally:
        try:
            F.move(*back)
        except Exception:
            pass
    return sx, sy


def a11y_window(w):
    """The AT-SPI window object for a Hyprland window: same app, title matches."""
    mod, c = atspi()
    want_app, want_title = w["class"].lower(), w["title"].lower()
    apps = []
    for app in c._children(c.desktop):
        try:
            name = app.get_name() or ""
        except Exception:
            name = ""
        apps.append(name)
        if want_app not in name.lower() and name.lower() not in want_app:
            continue
        wins = c._children(app)
        for win in wins:
            try:
                t = (win.get_name() or "").lower()
            except Exception:
                t = ""
            if t and (t in want_title or want_title.startswith(t[:30])):
                return win
        # untitled windows: the active one, else the only one
        active = [x for x in wins if "active" in mod._states(x)]
        if len(active) == 1 or len(wins) == 1:
            return (active or wins)[0]
    hint = " Chromium only appears here when started with --force-renderer-accessibility." if "chrom" in want_app else ""
    raise RuntimeError(f'{w["class"]} has no accessible window "{w["title"][:50]}".{hint} Accessible apps: {", ".join(a for a in apps if a)}')


def t_desktop_controls(a):
    """Numbered list of the visible, pressable controls in a window."""
    global _controls, _controls_win
    if a.get("window"):
        w = find_window(a["window"])
    else:
        ws, act = windows()
        w = next((x for x in ws if x["address"] == act.get("address")), None)
        if not w:
            raise RuntimeError("no focused window; name one with window")
    guard_window(w)
    mod, c = atspi()
    root = a11y_window(w)
    found, visited, t0 = [], 0, time.time()

    def rec(obj, depth):
        nonlocal visited
        if len(found) >= 60 or visited > 1500 or depth > 40 or time.time() - t0 > 6:
            return
        visited += 1
        n = mod.Node(obj, depth)
        if depth > 1 and "showing" not in n.states:
            return                                 # off-screen or hidden: neither it nor its children
        if n.role in CLICKABLE and (n.actions or n.bounds) and (n.name or n.desc).strip():
            found.append(n)
        if n.role in SKIP_SUBTREE:
            return
        for ch in c._children(obj):
            rec(ch, depth + 1)
    rec(root, 0)
    _controls = {i + 1: n for i, n in enumerate(found)}
    _controls_win = w
    if not found:
        return f'No pressable controls are visible in {w["class"]}: {safe(w["title"])[:60]}.'
    lines = [f'Controls in {w["class"]}: {safe(w["title"])[:60]} (desktop press id):']
    for i, n in _controls.items():
        state = " [checked]" if "checked" in n.states or "pressed" in n.states else ""
        lines.append(f'[{i}] {n.role} "{safe((n.name or n.desc).strip())[:70]}"{state}')
    return "\n".join(lines)


def t_desktop_press(a):
    """Layered: the control's own accessibility action first (no pointer, can't miss); a real
    mouse click on its known position when there is no action, the action fails, or the model
    asks for one (real=true) because the action did nothing (some pages want a real click)."""
    mod, c = atspi()
    n = _controls.get(int(a.get("id") or 0))
    if not n:
        raise RuntimeError("unknown control id: list them first with desktop controls")
    w = next((x for x in windows()[0] if _controls_win and x["address"] == _controls_win["address"]), None)
    if w is None:
        raise RuntimeError("that window is gone; list controls again")
    guard_window(w)
    how, why = None, ""
    if not a.get("real") and n.actions:
        names = [x.lower() for x in n.actions]
        idx = next((names.index(p) for p in mod.PREF_ACTIONS if p in names), 0)
        try:
            if mod._do_action(n.obj, idx) is not False:
                how = n.actions[idx]
            else:
                why = " (its action was refused)"
        except Exception as e:
            why = f" (its action failed: {str(e)[:60]})"
    if how is None:
        sx, sy = real_click(w, mod._bounds(n.obj) or n.bounds)   # fresh bounds: the page may have moved
        how = f"real click at {sx},{sy}{why}"
    time.sleep(0.8)
    return with_state(f'Pressed [{a["id"]}] {n.role} "{safe(n.name)[:60]}" ({how}).')


# ------------------------------------------------------------------ preview (before an action)
# Where the target is on screen (for the highlight the skins draw) and what it is (for the
# agent's check before acting: a password field, a message box). Never acts, never raises
# past a missing piece: an empty answer just means no highlight and no extra facts.
TARGET_JS = """(() => {
  const el = %s; if (!el) return null;
  const r = el.getBoundingClientRect();
  const attr = (k) => el.getAttribute(k) || '';
  const ids = [attr('autocomplete'), el.name || '', el.id || ''].join(' ');
  const words = [el.name || '', attr('placeholder'), attr('aria-label'), el.id || ''].join(' ');
  const password = el.type === 'password' || /password|passwd|pwd/i.test(ids);
  const button = el.tagName === 'BUTTON' || ['submit', 'button'].includes(el.type);
  return JSON.stringify({ x: r.left, y: r.top, w: r.width, h: r.height, iw: innerWidth, ih: innerHeight,
    visible: document.visibilityState === 'visible', password,
    editable: !!(el.isContentEditable || el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !button)),
    searchy: el.type === 'search' || attr('role') === 'searchbox' || !!el.closest('form[role=search], [role=search]') || /search|query|^q$/i.test(words),
    label: (attr('aria-label') || el.innerText || (button ? el.value : '') || attr('placeholder') || attr('title')).replace(/\\s+/g, ' ').trim().slice(0, 80) });
})()"""


def monitors():
    return json.loads(subprocess.check_output(["hyprctl", "-j", "monitors"], text=True))


def on_monitor(rect, w, mons):
    """Screen rect (layout px) → rect relative to the window's monitor, clipped to the window."""
    x, y, rw, rh = rect
    (wx, wy), (ww, wh) = w["at"], w["size"]
    x0, y0, x1, y1 = max(x, wx), max(y, wy), min(x + rw, wx + ww), min(y + rh, wy + wh)
    if x1 - x0 < 2 or y1 - y0 < 2:
        return None                                   # off the window: nothing to show
    m = next((m for m in mons if m.get("id") == w.get("monitor")), mons[0] if mons else None)
    if not m:
        return None
    return {"x": round(x0 - m["x"]), "y": round(y0 - m["y"]), "w": round(x1 - x0), "h": round(y1 - y0), "monitor": m["name"]}


def page_to_screen(w, d):
    """A page rect (CSS px from getBoundingClientRect) → screen rect: Chromium's page area is the
    bottom innerHeight of its window (tabs and toolbar above it), full width."""
    (wx, wy), (_, wh) = w["at"], w["size"]
    top = wy + wh - d["ih"]
    return (wx + d["x"], top + d["y"], d["w"], d["h"])


def chromium_window_for(sel):
    title = next((t["title"] for t in tabs() if t["id"] == sel["target_id"]), "")
    ws, _ = windows()
    return next((w for w in ws if w["class"] == "chromium" and title[:40] and title[:40] in w["title"]), None) \
        or next((w for w in ws if w["class"] == "chromium"), None)


def preview_browser(args):
    if not cdp_up():
        return {}
    sel = pick_tab(args.get("tab"))
    if args.get("action") in ("click", "type") and args.get("id") is not None:
        el = f'document.querySelector(\'[data-orbit-id="{int(args["id"])}"]\')'
    elif args.get("action") in ("type", "press"):
        el = "document.activeElement"
    else:
        return {}
    v = cdp().call("eval", {"expression": TARGET_JS % el, **sel}).get("value")
    d = json.loads(v) if v else None
    if not d:
        return {}
    out = {k: d[k] for k in ("password", "editable", "searchy", "label")}
    w = chromium_window_for(sel)
    if w and d["visible"]:
        out["rect"] = on_monitor(page_to_screen(w, d), w, monitors())
    return out


def preview_desktop(args):
    act = args.get("action")
    if act == "press":
        mod, c = atspi()
        n = _controls.get(int(args.get("id") or 0))
        w = next((x for x in windows()[0] if _controls_win and x["address"] == _controls_win["address"]), None)
        if not n or not w:
            return {}
        out = {"label": (n.name or n.desc or "").strip()[:80], "password": n.role == "password text", "window": w["class"]}
        b = mod._bounds(n.obj) or n.bounds
        if b and b[2] > 0 and b[3] > 0:
            out["rect"] = on_monitor((w["at"][0] + b[0], w["at"][1] + b[1], b[2], b[3]), w, monitors())
        return out
    # type / key: the window that gets the keys
    if args.get("window"):
        w = find_window(args["window"])
    else:
        ws, act_w = windows()
        w = next((x for x in ws if x["address"] == act_w.get("address")), None)
    if not w:
        return {}
    return {"label": safe(w["title"])[:80], "window": w["class"],
            "rect": on_monitor((w["at"][0], w["at"][1], w["size"][0], w["size"][1]), w, monitors())}


def t_preview(a):
    tool, args = a.get("tool"), a.get("args") or {}
    try:
        out = preview_browser(args) if tool == "browser" else preview_desktop(args) if tool == "desktop" else {}
    except Exception as e:                            # a preview never blocks the action itself
        out = {"error": str(e)[:120]}
    if out.get("rect") is None:
        out.pop("rect", None)
    return json.dumps(out)


def t_screen_look(a):
    w = find_window(a["window"]) if a.get("window") else None
    img, title = grab_jpeg(w)
    return {"result": f'Screenshot of "{title}" attached.', "image": img}


def t_browser(a):
    act = a.get("action")
    if act != "open":
        need_cdp()
    fn = {"open": t_browser_open, "look": t_browser_look, "click": t_browser_click, "type": t_browser_type,
          "press": t_browser_press, "scroll": t_browser_scroll, "tabs": t_browser_tabs, "close_tab": t_browser_close_tab,
          "eval": t_browser_eval}.get(act)
    if not fn:
        raise RuntimeError(f"browser action must be one of open, look, click, type, press, scroll, tabs, close_tab, eval (got {act})")
    return fn(a)


def t_desktop(a):
    act = a.get("action")
    fn = {"windows": t_desktop_windows, "focus": t_desktop_focus, "launch": t_desktop_launch, "type": t_desktop_type,
          "key": t_desktop_key, "look": t_screen_look, "controls": t_desktop_controls, "press": t_desktop_press}.get(act)
    if not fn:
        raise RuntimeError(f"desktop action must be one of windows, focus, launch, type, key, look, controls, press (got {act})")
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
