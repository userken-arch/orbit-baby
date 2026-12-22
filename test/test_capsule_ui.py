"""The question text and the highlight geometry the skins share (no GTK needed)."""
import os, sys, unittest
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import capsule_ui as C


class AskTest(unittest.TestCase):
    def test_only_a_confirm_status_asks(self):
        q = {"label": "Clicking “Send”", "reason": "send or post something"}
        self.assertEqual(C.asking({"status": "confirm", "confirm": q}), q)
        self.assertIsNone(C.asking({"status": "running", "confirm": q}))
        self.assertIsNone(C.asking(None))

    def test_text(self):
        t = {"status": "confirm", "confirm": {"label": "Clicking “Send”", "reason": "send or post something"}}
        self.assertEqual(C.ask_text(t), ("Allow: Clicking “Send”?", "It would send or post something."))


class RingTest(unittest.TestCase):
    def test_padded_around_the_element(self):
        self.assertEqual(C.ring_geometry({"x": 100, "y": 50, "w": 80, "h": 30}, pad=6), (94, 44, 92, 42))

    def test_kept_on_the_monitor(self):
        self.assertEqual(C.ring_geometry({"x": 2, "y": 3, "w": 80, "h": 30}, pad=6, mon=(1920, 1080)), (0, 0, 92, 42))
        self.assertEqual(C.ring_geometry({"x": 1900, "y": 1070, "w": 80, "h": 30}, pad=6, mon=(1920, 1080)), (1894, 1064, 26, 16))

    def test_nothing_to_draw(self):
        self.assertIsNone(C.ring_geometry(None))
        self.assertIsNone(C.ring_geometry({"x": 0, "y": 0, "w": 1, "h": 30}))
        self.assertIsNone(C.ring_geometry({"x": 1919, "y": 0, "w": 1, "h": 30}, mon=(1920, 1080)))


if __name__ == "__main__":
    unittest.main()
