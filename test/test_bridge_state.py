"""Every action returns the state it left behind, and preview says where and what the target is.
Hyprland, CDP and the media players are mocked: nothing on the desktop is touched."""
import json, os, sys, unittest
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import agent_bridge as B

CHROME = {"class": "chromium", "title": "Inbox - Mail", "address": "0x1", "at": [1920, 30], "size": [1000, 800],
          "monitor": 1, "workspace": {"name": "2"}}
EDITOR = {"class": "org.gnome.TextEditor", "title": "notes.txt", "address": "0x2", "at": [10, 40], "size": [600, 400],
          "monitor": 0, "workspace": {"name": "1"}}
MONS = [{"id": 0, "name": "eDP-1", "x": 0, "y": 0}, {"id": 1, "name": "DP-1", "x": 1920, "y": 0}]


class Mocked(unittest.TestCase):
    def setUp(self):
        self.saved = {k: getattr(B, k) for k in ("windows", "cdp_up", "tabs", "mpris_media", "cdp", "monitors", "focus_window", "find_window", "pick_tab", "time")}
        self.focused = EDITOR
        B.windows = lambda: ([CHROME, EDITOR], {"address": self.focused["address"]})
        B.cdp_up = lambda: True
        B.tabs = lambda: [{"id": "T1", "title": "Inbox - Mail", "url": "https://mail.example/", "media": []},
                          {"id": "T2", "title": "Song - YouTube", "url": "https://youtube.com/watch?v=x", "media": [{"paused": False}]}]
        B.mpris_media = lambda: [{"title": "Song", "paused": True}]
        B.monitors = lambda: MONS
        B.focus_window = lambda w: setattr(self, "focused", w)
        B.find_window = lambda q: CHROME if "chrom" in q else EDITOR
        B.pick_tab = lambda tab=None: {"target_id": "T1"}
        B.time = type("T", (), {"sleep": staticmethod(lambda s: None), "time": staticmethod(lambda: 0)})

    def tearDown(self):
        for k, v in self.saved.items():
            setattr(B, k, v)


class ReturnedStateTest(Mocked):
    def test_desktop_state_names_focus_and_media(self):
        st = B.desktop_state()
        self.assertIn("Now focused: org.gnome.TextEditor: notes.txt", st)
        self.assertIn("Media: Song - YouTube: playing", st)

    def test_media_falls_back_to_system_players_without_cdp(self):
        B.cdp_up = lambda: False
        self.assertEqual(B.media_line(), "Media: Song: paused")

    def test_focus_returns_the_new_state(self):
        out = B.t_desktop_focus({"window": "chromium"})
        self.assertIn("Focused chromium", out)
        self.assertIn("Now focused: chromium: Inbox - Mail", out)

    def test_state_never_breaks_the_action(self):
        def boom():
            raise RuntimeError("hyprctl gone")
        B.windows = boom
        B.tabs = boom
        self.assertEqual(B.with_state("Pressed a."), "Pressed a.")

    def test_pause_all_says_what_is_still_playing(self):
        class Cdp:
            def call(self, cmd, args):
                return {"targets": [{"results": [1, 2]}]}
        B.cdp = lambda: Cdp()
        out = B.t_media({"action": "pause_all"})
        self.assertIn("Paused all media in the browser (2 element(s)).", out)
        self.assertIn("Media:", out)

    def test_close_tab_lists_the_tabs_left(self):
        class Cdp:
            def call(self, cmd, args):
                return {}
        B.cdp = lambda: Cdp()
        out = B.t_browser_close_tab({"tab": "mail"})
        self.assertIn("Tabs now:", out)
        self.assertIn("Song - YouTube", out)


class PreviewTest(Mocked):
    def test_page_rect_to_monitor_rect(self):
        # page area = bottom 700 px of the 800 px window (tabs + toolbar above)
        d = {"x": 100, "y": 50, "w": 80, "h": 30, "ih": 700}
        self.assertEqual(B.page_to_screen(CHROME, d), (2020, 180, 80, 30))
        self.assertEqual(B.on_monitor((2020, 180, 80, 30), CHROME, MONS), {"x": 100, "y": 180, "w": 80, "h": 30, "monitor": "DP-1"})

    def test_rect_clipped_to_window_and_none_off_it(self):
        self.assertEqual(B.on_monitor((1900, 20, 60, 40), CHROME, MONS), {"x": 0, "y": 30, "w": 40, "h": 30, "monitor": "DP-1"})
        self.assertIsNone(B.on_monitor((0, 0, 50, 50), CHROME, MONS))

    def test_browser_preview_reads_the_element(self):
        el = {"x": 10, "y": 20, "w": 50, "h": 20, "iw": 1000, "ih": 700, "visible": True,
              "password": True, "editable": True, "searchy": False, "label": "Password"}
        seen = []

        class Cdp:
            def call(self, cmd, args):
                seen.append(args["expression"])
                return {"value": json.dumps(el)}
        B.cdp = lambda: Cdp()
        out = json.loads(B.t_preview({"tool": "browser", "args": {"action": "type", "id": 4, "text": "x"}}))
        self.assertTrue(out["password"])
        self.assertEqual(out["rect"], {"x": 10, "y": 150, "w": 50, "h": 20, "monitor": "DP-1"})
        self.assertIn('[data-orbit-id="4"]', seen[0])
        self.assertNotIn("el.value :", seen[0].replace("(button ? el.value : '')", ""), "never reads what is typed in a field")

    def test_hidden_tab_has_no_highlight(self):
        el = {"x": 10, "y": 20, "w": 50, "h": 20, "iw": 1000, "ih": 700, "visible": False,
              "password": False, "editable": False, "searchy": False, "label": "Send"}

        class Cdp:
            def call(self, cmd, args):
                return {"value": json.dumps(el)}
        B.cdp = lambda: Cdp()
        out = json.loads(B.t_preview({"tool": "browser", "args": {"action": "click", "id": 1}}))
        self.assertEqual(out["label"], "Send")
        self.assertNotIn("rect", out)

    def test_desktop_type_previews_the_window(self):
        out = json.loads(B.t_preview({"tool": "desktop", "args": {"action": "type", "text": "hi", "enter": True}}))
        self.assertEqual(out["window"], "org.gnome.TextEditor")
        self.assertEqual(out["rect"], {"x": 10, "y": 40, "w": 600, "h": 400, "monitor": "eDP-1"})

    def test_preview_never_raises(self):
        B.cdp_up = lambda: True

        class Cdp:
            def call(self, cmd, args):
                raise RuntimeError("target closed")
        B.cdp = lambda: Cdp()
        out = json.loads(B.t_preview({"tool": "browser", "args": {"action": "click", "id": 1}}))
        self.assertIn("error", out)


class HighlightLayerTest(unittest.TestCase):
    def test_real_click_ignores_our_own_highlight(self):
        saved = (B.ptr, B.focus_window, B.F.active, B.F.cursorpos, B.F.move, B.subprocess.check_output)
        clicks = []
        B.ptr = lambda: type("P", (), {"click": lambda self, x, y: clicks.append((x, y))})()
        B.focus_window = lambda w: None
        B.F.active = lambda: ("chromium", "", "0x1")
        B.F.cursorpos = lambda: (0, 0)
        B.F.move = lambda x, y: None
        layers = {"DP-1": {"levels": {"2": [], "3": [{"namespace": B.HIGHLIGHT_NS, "x": 300, "y": 140, "w": 60, "h": 40}]}}}
        B.subprocess.check_output = lambda *a, **k: json.dumps(layers)
        try:
            w = {"class": "chromium", "title": "x", "address": "0x1", "at": [100, 50], "size": [800, 600]}
            self.assertEqual(B.real_click(w, [200, 100, 40, 20]), (320, 160))
            self.assertEqual(clicks, [(320, 160)])
        finally:
            B.ptr, B.focus_window, B.F.active, B.F.cursorpos, B.F.move, B.subprocess.check_output = saved


if __name__ == "__main__":
    unittest.main()
