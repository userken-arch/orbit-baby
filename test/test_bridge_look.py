"""The agent's screenshots: terminals stay private unless the goal asks about one, and only the
window itself is captured (grim is mocked: nothing is grabbed)."""
import os, sys, unittest
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import agent_bridge as B

TERM = {"class": "foot", "title": "✳ Blobe version 2 launch", "address": "0x2", "stableId": "1800002b", "at": [0, 0], "size": [943, 1136]}
WEB = {"class": "chromium", "title": "YouTube", "address": "0x1", "stableId": "1800000e", "at": [10, 50], "size": [1898, 1136]}


class LookTest(unittest.TestCase):
    def setUp(self):
        self.calls = []
        self.saved = (B.subprocess.check_output, B._goal)
        B.subprocess.check_output = lambda args, **kw: self.calls.append(args) or b"jpeg"

    def tearDown(self):
        B.subprocess.check_output, B._goal = self.saved

    def test_terminal_refused_unless_goal_asks(self):
        B._goal = "open all of them on a new chrome tab"
        with self.assertRaisesRegex(RuntimeError, "refused: foot is a terminal"):
            B.grab_jpeg(TERM)
        self.assertEqual(self.calls, [])
        B._goal = "what is the error in my terminal"
        B.grab_jpeg(TERM)
        self.assertEqual(self.calls[0][:3], ["grim", "-T", "1800002b"])

    def test_window_only_capture_with_region_fallback(self):
        B._goal = "play a song"
        B.grab_jpeg(WEB)
        self.assertEqual(self.calls[0][:3], ["grim", "-T", "1800000e"])

        def failing_T(args, **kw):
            self.calls.append(args)
            if "-T" in args:
                raise B.subprocess.CalledProcessError(1, args)
            return b"jpeg"
        B.subprocess.check_output = failing_T
        self.calls.clear()
        B.grab_jpeg(WEB)
        self.assertEqual(self.calls[1][:3], ["grim", "-g", "10,50 1898x1136"])


if __name__ == "__main__":
    unittest.main()
