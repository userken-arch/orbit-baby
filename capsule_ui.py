"""capsule_ui.py — what every skin (orb.py, dancer.py, companion.py) shows the same way while
Orbit works on a task:

- the question before a risky action ("Allow: Clicking “Send”?"), with Allow / Stop buttons
  that answer it (/api/allow), like Astra's "review the action before continuing";
- a short-lived highlight around the element the agent is about to click or type into, like
  Skydive drawing on the screen: a click-through layer-shell surface (namespace
  orbit-baby-highlight, which agent_bridge.real_click knows to ignore).

The text and geometry helpers are plain functions, tested in test/test_capsule_ui.py; the GTK
classes are only built when a skin asks for them.
"""
import json, math, os, threading, time, urllib.request

PORT = int(os.environ.get("ORBIT_BABY_PORT", "7474"))
BASE = f"http://127.0.0.1:{PORT}"
REDUCE_MOTION = os.environ.get("ORBIT_BABY_REDUCE_MOTION") == "1"
NAMESPACE = "orbit-baby-highlight"
PAD = 6               # px of air between the element and the ring
FADE_IN, FADE_OUT = 0.12, 0.5


def asking(task):
    """The pending question of a task, or None."""
    return (task or {}).get("confirm") if (task or {}).get("status") == "confirm" else None


def ask_text(task):
    """(headline, sub line) for the capsule while the agent waits for a yes."""
    c = asking(task) or {}
    label = c.get("label") or "this"
    return f"Allow: {label}?", f"It would {c.get('reason') or 'do something you should check'}."


def ring_geometry(rect, pad=PAD, mon=None):
    """Element rect (monitor px) → (x, y, w, h) of the highlight surface, kept on the monitor."""
    if not rect or rect.get("w", 0) < 2 or rect.get("h", 0) < 2:
        return None
    x, y = rect["x"] - pad, rect["y"] - pad
    w, h = rect["w"] + 2 * pad, rect["h"] + 2 * pad
    if mon:
        mw, mh = mon
        x, y = max(0, x), max(0, y)
        w, h = min(w, mw - x), min(h, mh - y)
        if w < 4 or h < 4:
            return None
    return int(x), int(y), int(w), int(h)


def answer(allow):
    """Tell the server yes or no (non-blocking)."""
    def go():
        try:
            req = urllib.request.Request(BASE + "/api/allow", method="POST", data=json.dumps({"allow": bool(allow)}).encode(),
                                         headers={"Content-Type": "application/json"})
            urllib.request.urlopen(req, timeout=10).read()
        except Exception as e:
            print("capsule: answer failed", e, flush=True)
    threading.Thread(target=go, daemon=True).start()


# ------------------------------------------------------------------ GTK parts
def _gtk():
    import gi
    gi.require_version("Gtk", "4.0")
    gi.require_version("Gtk4LayerShell", "1.0")
    from gi.repository import Gtk, Gdk, GLib, Gtk4LayerShell as LS
    return Gtk, Gdk, GLib, LS


CSS = b"""
.ask-row { margin-top: 6px; }
.ask-row button { border-radius: 14px; padding: 2px 14px; min-height: 0; font-size: 12.5px; }
.ask-row .allow { background: #46d9c8; color: #0e1020; }
.ask-row .deny { background: rgba(255,255,255,0.08); color: #eeeaff; }
"""


def ask_row():
    """A Gtk.Box with Allow / Stop. Hidden until show_ask(task) finds a question."""
    Gtk, Gdk, _, _ = _gtk()
    prov = Gtk.CssProvider(); prov.load_from_data(CSS)
    Gtk.StyleContext.add_provider_for_display(Gdk.Display.get_default(), prov, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION + 1)
    row = Gtk.Box(spacing=8)
    row.add_css_class("ask-row")
    for text, cls, yes in (("Allow", "allow", True), ("Stop", "deny", False)):
        b = Gtk.Button(label=text)
        b.add_css_class(cls)
        b.connect("clicked", lambda _b, y=yes: answer(y))
        row.append(b)
    row.set_visible(False)
    return row


class Highlight:
    """A rounded ring around the agent's next target. Click-through, never takes focus;
    fades in when a target arrives and out when it goes."""

    def __init__(self, app):
        Gtk, Gdk, GLib, LS = _gtk()
        self.Gtk, self.Gdk, self.GLib, self.LS = Gtk, Gdk, GLib, LS
        self.win = Gtk.Window(application=app, title=NAMESPACE)
        LS.init_for_window(self.win)
        LS.set_namespace(self.win, NAMESPACE)
        LS.set_layer(self.win, LS.Layer.OVERLAY)
        LS.set_anchor(self.win, LS.Edge.TOP, True)
        LS.set_anchor(self.win, LS.Edge.LEFT, True)
        LS.set_keyboard_mode(self.win, LS.KeyboardMode.NONE)
        LS.set_exclusive_zone(self.win, -1)
        prov = Gtk.CssProvider(); prov.load_from_data(b"window, window.background { background: transparent; }")
        Gtk.StyleContext.add_provider_for_display(Gdk.Display.get_default(), prov, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)
        self.area = Gtk.DrawingArea()
        self.area.set_draw_func(self._draw)
        self.area.set_can_target(False)
        self.win.set_child(self.area)
        self.win.connect("realize", lambda *_: self._click_through())
        self.alpha, self.want, self.t0 = 0.0, 0.0, time.monotonic()
        self.key = None
        self.warn = False
        self.area.add_tick_callback(self._tick)

    def _click_through(self):
        import cairo
        surf = self.win.get_surface()
        if surf:
            surf.set_input_region(cairo.Region())     # every click goes to what is underneath

    def _monitor(self, name):
        mons = self.Gdk.Display.get_default().get_monitors()
        for i in range(mons.get_n_items()):
            m = mons.get_item(i)
            if m.get_connector() == name:
                return m
        return None

    def update(self, task):
        """Show the task's current target (or let the ring fade)."""
        rect = (task or {}).get("target")
        self.warn = bool(asking(task))
        if not rect:
            self.want = 0.0
            return
        mon = self._monitor(rect.get("monitor"))
        size = None
        if mon:
            g = mon.get_geometry()
            size = (g.width, g.height)
        geo = ring_geometry(rect, mon=size)
        if not geo:
            self.want = 0.0
            return
        key = (rect.get("monitor"), geo)
        if key != self.key:
            self.key = key
            x, y, w, h = geo
            if mon:
                self.LS.set_monitor(self.win, mon)
            self.LS.set_margin(self.win, self.LS.Edge.LEFT, x)
            self.LS.set_margin(self.win, self.LS.Edge.TOP, y)
            self.area.set_size_request(w, h)
            self.win.set_default_size(1, 1)           # size follows the area, smaller too
            self.t0 = time.monotonic()
        self.want = 1.0
        if not self.win.get_visible():
            self.win.set_visible(True)
            self._click_through()

    def _tick(self, *_):
        rate = FADE_IN if self.want > self.alpha else FADE_OUT
        step = 1.0 if REDUCE_MOTION else min(1.0, (1 / 60) / rate)
        self.alpha += (self.want - self.alpha) * step
        if self.want == 0 and self.alpha < 0.02 and self.win.get_visible():
            self.alpha = 0.0
            self.win.set_visible(False)
            self.key = None
        self.area.queue_draw()
        return self.GLib.SOURCE_CONTINUE

    def _draw(self, _area, cr, w, h):
        if self.alpha <= 0.01:
            return
        t = time.monotonic() - self.t0
        pulse = 1.0 if REDUCE_MOTION else 0.75 + 0.25 * math.sin(t * 6)
        r, g, b = (1.0, 0.56, 0.42) if self.warn else (0.27, 0.85, 0.78)   # ember when asking, lagoon otherwise
        rad = min(12, w / 2, h / 2)

        def rounded(inset):
            x0, y0, x1, y1 = inset, inset, w - inset, h - inset
            rr = max(1, rad - inset / 2)
            cr.new_sub_path()
            cr.arc(x1 - rr, y0 + rr, rr, -math.pi / 2, 0)
            cr.arc(x1 - rr, y1 - rr, rr, 0, math.pi / 2)
            cr.arc(x0 + rr, y1 - rr, rr, math.pi / 2, math.pi)
            cr.arc(x0 + rr, y0 + rr, rr, math.pi, 3 * math.pi / 2)
            cr.close_path()
        rounded(1.5)
        cr.set_source_rgba(r, g, b, 0.10 * self.alpha)
        cr.fill_preserve()
        cr.set_line_width(5)
        cr.set_source_rgba(r, g, b, 0.25 * self.alpha * pulse)
        cr.stroke()
        rounded(3)
        cr.set_line_width(2)
        cr.set_source_rgba(r, g, b, 0.95 * self.alpha)
        cr.stroke()
