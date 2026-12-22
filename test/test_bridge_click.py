"""Guards on the real-click layer, with the pointer mocked: nothing is clicked."""
import json, os, sys, unittest
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import agent_bridge as B

WIN = {"class": "chromium", "title": "Spotify", "address": "0x1", "at": [100, 50], "size": [800, 600]}


class FakePtr:
    def __init__(self): self.clicks = []
    def click(self, x, y): self.clicks.append((x, y))


class RealClickTest(unittest.TestCase):
    def setUp(self):
        self.ptr = FakePtr()
        self.moves = []
        self.layers = {"HDMI-A-1": {"levels": {"2": [], "3": []}}}
        self.saved = (B.ptr, B.focus_window, B.F.active, B.F.cursorpos, B.F.move, B.subprocess.check_output)
        B.ptr = lambda: self.ptr
        B.focus_window = lambda w: None
        B.F.active = lambda: ("chromium", "Spotify", "0x1")
        B.F.cursorpos = lambda: (5, 6)
        B.F.move = lambda x, y: self.moves.append((x, y))
        B.subprocess.check_output = lambda *a, **k: json.dumps(self.layers)

    def tearDown(self):
        B.ptr, B.focus_window, B.F.active, B.F.cursorpos, B.F.move, B.subprocess.check_output = self.saved

    def test_clicks_centre_in_screen_coords_and_puts_pointer_back(self):
        self.assertEqual(B.real_click(WIN, [200, 100, 40, 20]), (320, 160))
        self.assertEqual(self.ptr.clicks, [(320, 160)])
        self.assertEqual(self.moves, [(5, 6)])

    def test_refuses_without_a_position_or_off_window(self):
        for b in (None, [10, 10, 0, 0], [790, 590, 40, 40], [-50, 10, 20, 20]):
            with self.assertRaises(RuntimeError):
                B.real_click(WIN, b)
        self.assertEqual(self.ptr.clicks, [])

    def test_refuses_when_a_small_layer_is_on_top(self):
        self.layers["HDMI-A-1"]["levels"]["3"] = [{"namespace": "orbit-baby", "x": 300, "y": 140, "w": 64, "h": 64}]
        with self.assertRaisesRegex(RuntimeError, "orbit-baby"):
            B.real_click(WIN, [200, 100, 40, 20])
        self.assertEqual(self.ptr.clicks, [])

    def test_full_screen_click_through_layer_does_not_block(self):
        self.layers["HDMI-A-1"]["levels"]["3"] = [{"namespace": "companion", "x": 0, "y": 0, "w": 1920, "h": 1200}]
        self.assertEqual(B.real_click(WIN, [200, 100, 40, 20]), (320, 160))

    def test_refuses_when_target_is_not_focused(self):
        B.F.active = lambda: ("foot", "x", "0x2")
        with self.assertRaisesRegex(RuntimeError, "not focused"):
            B.real_click(WIN, [200, 100, 40, 20])
        self.assertEqual(self.ptr.clicks, [])

    def test_terminal_controls_are_refused(self):
        B.t_reset({"goal": "play a song"})
        with self.assertRaisesRegex(RuntimeError, "terminal"):
            B.guard_window({"class": "foot", "title": "OC"})


if __name__ == "__main__":
    unittest.main()
