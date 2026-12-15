"""python3 -m unittest discover -s test -p 'test_*.py'"""
import io, json, math, os, sys, unittest
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import companion_brain as B
import companion_eyes as E

MON = (1920, 1200)
FW, FH = 95, 134


def pointer(x, y, vx=0.0, vy=0.0, still=0.0):
    p = B.Pointer()
    p.x, p.y, p.vx, p.vy, p.t = x, y, vx, vy, 100.0
    p.moved_at = 100.0 - still
    return p


def busy_map(fill=0, boxes=()):
    """A whole-monitor busy map: fill everywhere, 255 inside boxes (monitor px)."""
    m = B.BusyMap()
    gw, gh = -(-MON[0] // 16), -(-MON[1] // 16)
    cells = []
    for cy in range(gh):
        for cx in range(gw):
            x, y = cx * 16 + 8, cy * 16 + 8
            cells.append(255 if any(x0 <= x < x1 and y0 <= y < y1 for x0, y0, x1, y1 in boxes) else fill)
    m.paste({"cell": 16, "gw": gw, "gh": gh, "x0": 0, "y0": 0, "cw": gw, "ch": gh, "busy": cells})
    return m


def covers(target, px, py):
    return B.gap(px, py, B.rect_at(*target, FW, FH)) == 0


class BrainTest(unittest.TestCase):
    def test_perches_near_the_pointer_without_covering_it(self):
        b = B.Brain(FW, FH)
        t, mood, _ = b.decide(10, pointer(900, 600), (300, 300), *MON)
        d = math.hypot(t[0] - 900, t[1] - 600)
        self.assertLessEqual(d, B.MAX_DIST)
        self.assertGreaterEqual(B.gap(900, 600, B.rect_at(*t, FW, FH)), B.MIN_GAP)
        self.assertEqual(mood, "follow")

    def test_keeps_its_perch_while_the_pointer_works_nearby(self):
        b = B.Brain(FW, FH)
        first, _, _ = b.decide(10, pointer(900, 600), (300, 300), *MON)
        again, _, _ = b.decide(12, pointer(930, 610), first, *MON)
        self.assertEqual(first, again)

    def test_follows_when_the_pointer_goes_far(self):
        b = B.Brain(FW, FH)
        first, _, _ = b.decide(10, pointer(500, 600), (300, 300), *MON)
        later, _, _ = b.decide(12, pointer(1500, 600), first, *MON)
        self.assertLessEqual(math.hypot(later[0] - 1500, later[1] - 600), B.MAX_DIST)

    def test_avoids_busy_content(self):
        # everything right of the pointer is busy (a video, a document): perch on the left
        b = B.Brain(FW, FH)
        busy = busy_map(boxes=[(960, 0, 1920, 1200)])
        t, _, ghost = b.decide(10, pointer(950, 600), (1200, 600), *MON, busy=busy)
        self.assertLess(t[0], 950)
        self.assertFalse(ghost)

    def test_moves_off_content_that_becomes_busy(self):
        b = B.Brain(FW, FH)
        first, _, _ = b.decide(10, pointer(900, 600), (300, 300), *MON)
        x0, y0, x1, y1 = B.rect_at(*first, FW, FH)
        busy = busy_map(boxes=[(x0 - 30, y0 - 30, x1 + 30, y1 + 30)])
        t, _, _ = b.decide(11, pointer(900, 600), first, *MON, busy=busy)
        self.assertNotEqual(t, first)

    def test_never_sits_where_the_pointer_is_heading(self):
        b = B.Brain(FW, FH)
        t, _, _ = b.decide(10, pointer(900, 600, vx=1500), (300, 300), *MON)
        self.assertLess(t[0], 900 + 40)          # not out in front (to the right)

    def test_rushing_pointer_makes_it_dodge(self):
        b = B.Brain(FW, FH)
        pos = (1000, 600)
        b.decide(10, pointer(700, 600), pos, *MON)
        # pointer racing straight at it, just short of its body
        t, mood, _ = b.decide(11, pointer(900, 600, vx=1400), pos, *MON)
        self.assertEqual(mood, "dodge")
        self.assertFalse(covers(t, 900 + 140, 600))   # out of the pointer's path

    def test_slow_approach_holds_still_to_be_clicked(self):
        b = B.Brain(FW, FH)
        pos = (1000, 600)
        b.decide(10, pointer(850, 600), pos, *MON)
        t, mood, _ = b.decide(11, pointer(920, 600, vx=120), pos, *MON)
        self.assertEqual(mood, "reach")
        self.assertEqual(t, pos)
        t, mood, _ = b.decide(12, pointer(1000, 600), pos, *MON, hovered=True)
        self.assertEqual((t, mood), (pos, "reach"))

    def test_stays_on_screen_in_corners(self):
        for px, py in [(5, 5), (1915, 5), (5, 1195), (1915, 1195)]:
            b = B.Brain(FW, FH)
            t, _, _ = b.decide(10, pointer(px, py), (960, 600), *MON)
            x0, y0, x1, y1 = B.rect_at(*t, FW, FH)
            self.assertTrue(0 <= x0 and x1 <= MON[0] and 0 <= y0 and y1 <= MON[1], (px, py, t))
            self.assertFalse(covers(t, px, py))

    def test_ghost_when_everywhere_is_busy(self):
        b = B.Brain(FW, FH)
        _, _, ghost = b.decide(10, pointer(900, 600), (300, 300), *MON, busy=busy_map(fill=255))
        self.assertTrue(ghost)


class PointerTest(unittest.TestCase):
    def test_velocity_and_stillness(self):
        p = B.Pointer()
        for i in range(30):
            p.feed(100 + i * 10, 100, i / 100)       # 1000 px/s to the right
        self.assertGreater(p.vx, 800)
        self.assertAlmostEqual(p.vy, 0, places=3)
        for i in range(30, 60):
            p.feed(390, 100, i / 100)
        self.assertLess(p.speed, 50)
        self.assertAlmostEqual(p.still_for(0.59), 0.30, places=2)


class EyesTest(unittest.TestCase):
    W, H = 160, 80        # field px (= 640×320 logical)

    def frame(self, t, text=None, blink=None):
        g = [30] * (self.W * self.H)
        for box, on in ((text, True), (blink, t % 2)):
            if box and on:
                x0, y0, x1, y1 = box
                for y in range(y0, y1):
                    for x in range(x0, x1):
                        g[y * self.W + x] = 230 if (box is blink or (x // 2 + y // 3) % 2) else 30
        return g

    def run_frames(self, mask=(), n=6, text=(0, 0, 40, 40), blink=(120, 0, 160, 40)):
        f = E.Field(self.W * 4, self.H * 4)
        for t in range(n):
            f.update(0, 0, self.W, self.H, self.frame(t, text, blink), list(mask))
        return f

    def test_empty_cheap_text_costs_motion_costs_more(self):
        f = self.run_frames()
        cell = lambda x, y: f.cells(x, y, x + 1, y + 1)[0]   # 16 px cells = 4 field px
        empty, text, moving = cell(18, 4), cell(4, 4), cell(34, 4)
        self.assertEqual(empty, 0)
        self.assertGreater(text, 20)
        self.assertGreater(moving, text)

    def test_its_own_pixels_are_ignored(self):
        f = self.run_frames(mask=[(480, 0, 160, 160)])          # logical px over the blinking patch
        self.assertEqual(f.cells(32, 2, 38, 8), [0] * 36)

    def test_align_crop_snaps_to_cells_inside_the_monitor(self):
        self.assertEqual(E.align_crop([-50, 10, 200, 100], 1920, 1200), (0, 0, 160, 112))
        self.assertEqual(E.align_crop([1800, 1150, 400, 400], 1920, 1200), (1792, 1136, 128, 64))

    def test_serve_round_trip(self):
        frames = iter([self.frame(0, (0, 0, 40, 40), (120, 0, 160, 40)), self.frame(1, (0, 0, 40, 40), (120, 0, 160, 40))])
        grabber = lambda x, y, w, h: (w // 4, h // 4, next(frames)[: (w // 4) * (h // 4)])
        req = json.dumps({"mon": [0, 0, 640, 320], "crop": [0, 0, 640, 320], "mask": []}) + "\n"
        out = io.StringIO()
        E.serve(io.StringIO(req * 2), out, grabber)
        replies = [json.loads(l) for l in out.getvalue().splitlines()]
        self.assertEqual(len(replies), 2)
        r = replies[1]
        self.assertEqual((r["cw"], r["ch"], len(r["busy"])), (40, 20, 800))
        m = B.BusyMap(); m.paste(r)
        self.assertGreater(m.cost(0, 0, 160, 160), m.cost(200, 200, 400, 300))


if __name__ == "__main__":
    unittest.main()
