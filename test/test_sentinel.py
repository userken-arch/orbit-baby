"""python3 -m unittest discover -s test -p 'test_*.py'"""
import os, sys, unittest
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import sentinel as S

W, H = 120, 40
no_mask = lambda x, y: False


def frame(fill=0, text_box=None, blink=None, t=0):
    g = [fill] * (W * H)
    if text_box:                                   # striped "text"
        x0, x1, y0, y1 = text_box
        for y in range(y0, y1):
            for x in range(x0, x1):
                g[y * W + x] = 255 if (x // 2 + y // 3) % 2 else 0
    if blink and t % 2:                            # a changing patch: cursor, captions
        x0, x1, y0, y1 = blink
        for y in range(y0, y1):
            for x in range(x0, x1):
                g[y * W + x] = 200
    return g


class FieldTest(unittest.TestCase):
    def test_empty_is_cheap_text_costs_motion_costs_more(self):
        f = S.Field()
        for t in range(6):
            f.update(W, H, frame(text_box=(0, 30, 10, 30), blink=(90, 110, 10, 30), t=t), no_mask)
        empty, text, moving = f.cost(45, 75, 10, 30, no_mask), f.cost(0, 30, 10, 30, no_mask), f.cost(90, 110, 10, 30, no_mask)
        self.assertLess(empty, 0.01)
        self.assertGreater(text, 0.3)
        self.assertGreater(moving, text)

    def test_own_pixels_never_count(self):
        f = S.Field()
        own = lambda x, y: 50 <= x < 70
        for t in range(6):                         # the orb itself animating
            f.update(W, H, frame(blink=(50, 70, 0, H), t=t), own)
        self.assertEqual(f.cost(45, 75, 0, H, own), 0.0)


class PlacementTest(unittest.TestCase):
    calm = {k: 0.0 for k in S.SPOTS}

    def test_stays_home_when_nothing_is_under_it(self):
        p = S.Placement()
        for t in range(5):
            self.assertEqual(p.decide(self.calm, t), ("center", False))

    def test_moves_only_after_confirmation_and_respects_dwell(self):
        p = S.Placement()
        busy = {**self.calm, "center": 0.6, "left-mid": 0.3}
        self.assertEqual(p.decide(busy, 10)[0], "center")          # one look is not enough
        self.assertEqual(p.decide(busy, 10.6)[0], "left")          # confirmed: emptiest spot
        busy_left = {**busy, "left": 0.7}
        self.assertEqual(p.decide(busy_left, 11)[0], "left")       # dwell: no flip-flopping

    def test_never_runs_from_a_reaching_pointer(self):
        p = S.Placement()
        busy = {**self.calm, "center": 0.9}
        for t in range(5):
            self.assertEqual(p.decide(busy, t, frozen=True), ("center", False))

    def test_goes_home_when_home_is_free_again(self):
        p = S.Placement()
        busy = {**self.calm, "center": 0.6}
        p.decide(busy, 0); p.decide(busy, 0.6)
        self.assertNotEqual(p.cur, "center")
        p.decide(self.calm, 5); self.assertEqual(p.decide(self.calm, 5.6)[0], "center")

    def test_ghost_when_everywhere_is_busy(self):
        p = S.Placement()
        self.assertTrue(p.decide({k: 0.8 for k in S.SPOTS}, 0)[1])

    def test_spots_fit_on_screen(self):
        for k in S.SPOTS:
            x = S.spot_x(k, 1920, 420)
            self.assertTrue(0 <= x <= 1920 - 420, k)


class PpmTest(unittest.TestCase):
    def test_parses_grim_ppm(self):
        data = b"P6\n2 1\n255\n" + bytes([255, 255, 255, 0, 0, 0])
        self.assertEqual(S.read_pgm_from_ppm(data), (2, 1, [255, 0]))


if __name__ == "__main__":
    unittest.main()
