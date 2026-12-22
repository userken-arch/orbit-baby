"""python3 -m unittest discover -s test -p 'test_*.py'"""
import math, os, random, sys, unittest
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import dancer_brain as D
from companion_brain import Pointer

MON = {"x": 0, "y": 0, "w": 1920, "h": 1200, "ws": 1, "reserved": [0, 42, 0, 0]}
BODY_H = 135


def win(x, y, w, h, ws=1, fid=1, **kw):
    return {"at": [x, y], "size": [w, h], "workspace": {"id": ws}, "focusHistoryID": fid,
            "mapped": True, "hidden": False, **kw}


def ptr(x, y, vx=0.0, vy=0.0):
    p = Pointer()
    p.x, p.y, p.vx, p.vy, p.t = x, y, vx, vy, 1.0
    return p


class LedgeTest(unittest.TestCase):
    def test_ground_is_always_first(self):
        ls = D.ledges(MON, [], BODY_H)
        self.assertEqual(ls, [(0.0, 1920.0, 1200.0)])

    def test_window_tops_with_headroom_are_ledges(self):
        ls = D.ledges(MON, [win(100, 600, 800, 500)], BODY_H)
        self.assertIn((100.0, 900.0, 600.0), ls)

    def test_no_ledge_without_headroom_or_on_other_workspaces(self):
        cs = [win(10, 53, 900, 1100), win(1000, 600, 800, 500, ws=2), win(1000, 700, 300, 300, hidden=True)]
        self.assertEqual(D.ledges(MON, cs, BODY_H), [(0.0, 1920.0, 1200.0)])

    def test_a_window_in_front_cuts_the_edge(self):
        back = win(100, 600, 800, 500, fid=2)
        front = win(400, 400, 200, 400, fid=0)          # floating, covers the middle of that edge
        ls = D.ledges(MON, [back, front], BODY_H)
        self.assertIn((100.0, 400.0, 600.0), ls)
        self.assertIn((600.0, 900.0, 600.0), ls)

    def test_a_window_behind_does_not_cut(self):
        front = win(100, 600, 800, 500, fid=0)
        back = win(400, 400, 200, 400, fid=3)
        self.assertIn((100.0, 900.0, 600.0), D.ledges(MON, [front, back], BODY_H))

    def test_monitor_offset(self):
        mon = dict(MON, x=1920)
        self.assertIn((100.0, 900.0, 600.0), D.ledges(mon, [win(2020, 600, 800, 500)], BODY_H))


class PhysicsTest(unittest.TestCase):
    LS = [(0, 1920, 1200), (100, 900, 600)]

    def test_ledge_under(self):
        self.assertEqual(D.ledge_under(self.LS, 500, 601), 1)
        self.assertEqual(D.ledge_under(self.LS, 1000, 600), None)
        self.assertEqual(D.ledge_under(self.LS, 1000, 1200), 0)

    def test_landing_takes_the_highest_ledge_crossed(self):
        self.assertEqual(D.landing(self.LS, 500, 500, 1300), 600)
        self.assertEqual(D.landing(self.LS, 1000, 500, 1300), 1200)
        self.assertIsNone(D.landing(self.LS, 500, 610, 700))

    def test_jump_reaches_its_target(self):
        for dx, dy in ((300, -400), (-500, 200), (0, -300)):
            vx, vy, T = D.jump_to(dx, dy)
            self.assertAlmostEqual(vx * T, dx, places=3)
            self.assertAlmostEqual(vy * T + 0.5 * D.GRAVITY * T * T, dy, places=3)
            self.assertLess(vy, 0, "he always jumps up first")


class BrainTest(unittest.TestCase):
    def test_acts_stay_on_his_ledge(self):
        b = D.Brain(random.Random(1))
        ledge = (100, 900, 600)
        for _ in range(300):
            a = b.next_act(500, ledge, [(0, 1920, 1200), ledge], 1.0, 1920, ground=False)
            self.assertIn(a.name, ("walk", "moonwalk", "dance", "look", "jump", "box"), "no climbing from a window")
            if a.name in ("walk", "moonwalk"):
                self.assertTrue(140 <= a.kw["tx"] <= 860)
            if a.name == "dance":
                self.assertIn(a.kw["move"], D.DANCES)
            if a.name == "jump":
                self.assertEqual(a.kw["ty"], 1200)

    def test_no_jumps_without_somewhere_to_go(self):
        b = D.Brain(random.Random(2))
        g = (0, 1920, 1200)
        self.assertFalse(any(b.next_act(500, g, [g], 1.0, 1920).name == "jump" for _ in range(300)))

    def test_naps_only_when_nobody_is_around(self):
        b = D.Brain(random.Random(3))
        g = (0, 1920, 1200)
        self.assertFalse(any(b.next_act(500, g, [g], 10, 1920).name == "sleep" for _ in range(200)))
        self.assertTrue(any(b.next_act(500, g, [g], 120, 1920).name == "sleep" for _ in range(200)))


    def test_climbs_toward_the_nearer_side(self):
        b = D.Brain(random.Random(5))
        g = (0, 1920, 1200)
        sides = {a.kw["side"] for a in (b.next_act(300, g, [g], 1.0, 1920) for _ in range(300)) if a.name == "climb"}
        self.assertEqual(sides, {"left"})


class SurfaceTest(unittest.TestCase):
    def test_head_points_away_from_the_surface(self):
        for surf, want in (("floor", (0, -1)), ("ceil", (0, 1)), ("rwall", (-1, 0)), ("lwall", (1, 0))):
            u = D.up_of(surf)
            self.assertAlmostEqual(u[0], want[0]); self.assertAlmostEqual(u[1], want[1])

    def test_facing_follows_the_way_he_goes(self):
        self.assertEqual(D.facing_for("floor", 50), 1)
        self.assertEqual(D.facing_for("ceil", 50), -1)        # upside down: screen right is his back
        self.assertEqual(D.facing_for("rwall", -50), 1)       # up the right side, face first
        self.assertEqual(D.facing_for("lwall", -50), -1)
        self.assertEqual(D.facing_for("floor", 50, moonwalk=True), -1)


class PointerTest(unittest.TestCase):
    def test_rushing_pointer_makes_him_flee(self):
        self.assertEqual(D.flee_from(ptr(400, 1100, vx=2000), 550, 1130, BODY_H), "flee")

    def test_pointer_rushing_elsewhere_does_not(self):
        self.assertIsNone(D.flee_from(ptr(400, 1100, vx=-2000), 550, 1130, BODY_H))

    def test_slow_reach_holds_him_still(self):
        self.assertEqual(D.flee_from(ptr(560, 1140, vx=100), 550, 1130, BODY_H), "still")

    def test_far_pointer_is_ignored(self):
        self.assertIsNone(D.flee_from(ptr(100, 100), 550, 1130, BODY_H))


class ClickAndRickTest(unittest.TestCase):
    def test_clicks(self):
        self.assertEqual([D.resolve_clicks(n) for n in (1, 2, 3, 5)], ["dance", "orbit", "combo", "combo"])

    def test_never_when_off(self):
        r = D.Rickroll(0, 0.0)
        self.assertFalse(r.due(1e9, "idle", False, 1.0))

    def test_only_when_someone_is_there_and_nothing_is_going_on(self):
        r = D.Rickroll(1, 0.0, random.Random(4))
        later = r.at + 1
        self.assertFalse(D.Rickroll(1, 0.0, random.Random(4)).due(r.at - 1, "idle", False, 1.0))
        self.assertFalse(r.due(later, "working", False, 1.0))
        self.assertFalse(r.due(later, "idle", True, 1.0))
        self.assertFalse(r.due(later, "idle", False, 30.0), "pointer resting: maybe typing")
        self.assertTrue(r.due(later, "idle", False, 1.0))
        self.assertGreaterEqual(r.at, later + 120, "and not again right away")

    def test_lines_and_song_exist(self):
        for k in D.LINES:
            self.assertTrue(D.line(k))
        self.assertTrue(all(len(t) == 3 for t in D.SONG))


def body(**over):
    """A front-facing person in a 1000x1000 video, standing straight, arms down; override points."""
    pts = {"nose": (500, 150), "leye": (510, 140), "reye": (490, 140), "lear": (520, 150), "rear": (480, 150),
           "lsho": (560, 250), "rsho": (440, 250), "lelb": (570, 370), "relb": (430, 370),
           "lwri": (575, 480), "rwri": (425, 480), "lhip": (540, 500), "rhip": (460, 500),
           "lknee": (545, 680), "rknee": (455, 680), "lank": (545, 860), "rank": (455, 860)}
    pts.update(over)
    names = "nose leye reye lear rear lsho rsho lelb relb lwri rwri lhip rhip lknee rknee lank rank".split()
    return [[pts[n][0] / 1000, pts[n][1] / 1000, 0.0 if n in over.get("_gone", ()) else 0.9] for n in names]


class CopyTest(unittest.TestCase):
    def test_standing_straight(self):
        a, b = D.copy_pose(body(), 1000, 1000)
        self.assertTrue(b["torso"] and b["legs"]); self.assertEqual(b["arms"], 2)
        self.assertAlmostEqual(a["lean"], 0, places=2)
        for k in ("fl1", "fl2", "bl1", "bl2"):
            self.assertLess(abs(a[k]), 0.1)

    def test_arms_out_to_the_sides_copy_as_seen(self):
        a, _ = D.copy_pose(body(lelb=(680, 250), lwri=(800, 250), relb=(320, 250), rwri=(200, 250)), 1000, 1000)
        self.assertAlmostEqual(a["fa1"], math.pi / 2, places=2)     # right of the picture: +x
        self.assertAlmostEqual(a["ba1"], -math.pi / 2, places=2)
        self.assertAlmostEqual(a["fa2"], math.pi / 2, places=2)

    def test_hands_up(self):
        a, _ = D.copy_pose(body(lelb=(560, 130), lwri=(560, 20)), 1000, 1000)
        self.assertAlmostEqual(abs(a["fa1"]), math.pi, places=2)

    def test_lean_and_aspect(self):
        a, _ = D.copy_pose(body(lsho=(660, 250), rsho=(540, 250)), 1000, 1000)
        self.assertGreater(a["lean"], 0.3)                          # shoulders right of hips: leaning right
        wide, _ = D.copy_pose(body(lelb=(680, 250)), 2000, 1000)    # same points, a wider video
        tall, _ = D.copy_pose(body(lelb=(680, 250)), 1000, 1000)
        self.assertAlmostEqual(wide["fa1"], tall["fa1"], places=6)  # horizontal stays horizontal

    def test_unsure_parts_are_left_out(self):
        a, b = D.copy_pose(body(_gone=("lank", "rank", "lknee")), 1000, 1000)
        self.assertFalse(b["legs"]); self.assertNotIn("fl1", a)
        a, b = D.copy_pose(body(_gone=("lelb",)), 1000, 1000)
        self.assertNotIn("fa1", a); self.assertIn("ba1", a); self.assertEqual(b["arms"], 1)

    def test_spot_beside_the_dancer(self):
        self.assertAlmostEqual(D.copy_spot(0.3, 0, 1000), 570)
        self.assertAlmostEqual(D.copy_spot(0.7, 0, 1000), 430)
        self.assertEqual(D.copy_spot(0.99, 0, 1000), 720)
        self.assertAlmostEqual(D.copy_spot(0.01, 100, 300), 156)

    def test_unwrap(self):
        self.assertAlmostEqual(D.unwrap(3.0, -3.0), 2 * math.pi - 3.0)
        self.assertAlmostEqual(D.unwrap(0.2, 0.5), 0.5)


class DetourTest(unittest.TestCase):
    def test_wall_in_the_gap_between_columns(self):
        cs = [win(11, 53, 943, 560), win(966, 53, 943, 560), win(11, 625, 943, 560), win(966, 625, 943, 560)]
        self.assertAlmostEqual(D.wall_between(MON, cs), 960)

    def test_wall_in_the_middle_without_columns(self):
        self.assertEqual(D.wall_between(MON, [win(11, 53, 1898, 1136)]), 960)
        self.assertEqual(D.wall_between(MON, []), 960)

    def test_other_workspaces_do_not_make_walls(self):
        self.assertEqual(D.wall_between(MON, [win(11, 53, 500, 500, ws=2), win(520, 53, 500, 500, ws=2)]), 960)

    def test_plan_bonks_twice_then_wraps_round_to_the_far_side(self):
        steps = D.plan_detour(300, 960, 1920, random.Random(1))
        kinds = [s["do"] for s in steps]
        self.assertEqual(kinds.count("bonk"), 2)
        walks = [s for s in steps if s["do"] == "walk"]
        self.assertTrue(all(w["tx"] < 960 for w in walks[:2]), "never through the wall")
        self.assertLess(walks[2]["tx"], 0, "off the near edge")
        tp = next(s for s in steps if s["do"] == "teleport")
        self.assertGreater(tp["x"], 1920, "back in from the far edge")
        self.assertGreater(walks[3]["tx"], 960, "and ends up on the other side")

    def test_plan_from_the_right(self):
        steps = D.plan_detour(1600, 960, 1920, random.Random(2))
        walks = [s for s in steps if s["do"] == "walk"]
        self.assertTrue(all(w["tx"] > 960 for w in walks[:2]))
        self.assertGreater(walks[2]["tx"], 1920)
        self.assertLess(walks[3]["tx"], 960)
        for s in steps:
            if s["do"] == "say":
                self.assertIn(s["kind"], D.LINES)


def frames(seconds, pose_at, fps=6):
    """Feed a DanceMeter `seconds` of frames; pose_at(t) gives body() overrides. Returns it."""
    m = D.DanceMeter()
    for i in range(int(seconds * fps)):
        t = i / fps
        m.feed(t, pose_at(t), 1000, 1000)
    return m


def shifted(kp, dx=0.0, dy=0.0, k=1.0):
    return [[0.5 + (x - 0.5) * k + dx, 0.5 + (y - 0.5) * k + dy, s] for x, y, s in kp]


class DanceMeterTest(unittest.TestCase):
    def test_a_singer_standing_still_is_not_dancing(self):
        m = frames(8, lambda t: body(lwri=(575 + 8 * math.sin(t * 3), 480)))   # a little hand movement
        self.assertFalse(m.dancing)

    def test_waving_arms_and_bouncing_is_dancing(self):
        def dance(t):
            a = math.sin(t * 2 * math.pi * 1.6)
            return body(lelb=(620 + 60 * a, 300 - 80 * a), lwri=(700 + 100 * a, 200 - 150 * a),
                        relb=(380 - 60 * a, 300 + 80 * a), rwri=(300 - 100 * a, 400 + 150 * a),
                        lknee=(545 + 30 * a, 680), rknee=(455 - 30 * a, 680))
        self.assertTrue(frames(5, dance).dancing)

    def test_needs_a_moment_before_it_counts(self):
        def dance(t):
            a = math.sin(t * 2 * math.pi * 1.6)
            return body(lwri=(700 + 100 * a, 200 - 150 * a), rwri=(300 - 100 * a, 400 + 150 * a))
        self.assertFalse(frames(1.0, dance).dancing)

    def test_a_camera_pan_is_not_dancing(self):
        m = frames(8, lambda t: shifted(body(), dx=0.04 * t))          # the whole body slides across
        self.assertFalse(m.dancing)

    def test_camera_cuts_are_not_a_burst_of_movement(self):
        def cuts(t):
            n = int(t * 2)                                             # a new shot every half second
            return shifted(body(), dx=0.25 * (n % 3 - 1), k=(0.7, 1.0, 1.35)[n % 3])
        self.assertFalse(frames(8, cuts).dancing)

    def test_stops_after_the_dancing_does(self):
        def dance_then_sit(t):
            if t > 5:
                return body()
            a = math.sin(t * 2 * math.pi * 1.6)
            return body(lwri=(700 + 100 * a, 200 - 150 * a), rwri=(300 - 100 * a, 400 + 150 * a),
                        lelb=(620 + 60 * a, 300 - 80 * a), relb=(380 - 60 * a, 300 + 80 * a))
        self.assertTrue(frames(5, dance_then_sit).dancing)
        self.assertTrue(frames(6.5, dance_then_sit).dancing, "not straight away")
        self.assertFalse(frames(10, dance_then_sit).dancing)

    def test_nobody_on_screen(self):
        self.assertFalse(frames(5, lambda t: None).dancing)


class MusicTest(unittest.TestCase):
    def test_music_means_more_dancing_and_no_naps(self):
        g = (0, 1920, 1200)
        quiet = [D.Brain(random.Random(i)).next_act(500, g, [g], 120, 1920).name for i in range(400)]
        music = [D.Brain(random.Random(i)).next_act(500, g, [g], 120, 1920, music=True).name for i in range(400)]
        self.assertIn("sleep", quiet)
        self.assertNotIn("sleep", music)
        self.assertGreater(music.count("dance"), quiet.count("dance") * 2)


class PillTest(unittest.TestCase):
    MON = {"x": 0, "y": 0, "w": 1920, "h": 1200, "ws": 1, "reserved": (0, 0, 0, 0)}
    PILL = {"class": "chrome-127.0.0.1__-Default", "at": [640, 829], "size": [640, 349],
            "workspace": {"id": 1}, "mapped": True, "focusHistoryID": 0}

    def test_the_open_pill_is_not_a_ledge(self):
        ls = D.ledges(self.MON, [self.PILL], 135)
        self.assertEqual(len(ls), 1)                    # just the ground

    def test_zone_only_while_open(self):
        self.assertIsNotNone(D.pill_zone(self.MON, [self.PILL]))
        parked = dict(self.PILL, workspace={"id": -98, "name": "special:orbit-baby"})
        self.assertIsNone(D.pill_zone(self.MON, [parked]))

    def test_walks_stop_short_of_it_and_never_cross(self):
        z = D.pill_zone(self.MON, [self.PILL])
        self.assertLess(D.clear_of(z, 200, 1500, 1200, 135, 0, 1920), z[0])
        self.assertGreater(D.clear_of(z, 1700, 100, 1200, 135, 0, 1920), z[2])
        self.assertEqual(D.clear_of(z, 200, 400, 1200, 135, 0, 1920), 400)     # well clear: untouched

    def test_from_in_front_of_it_out_the_nearer_side(self):
        z = D.pill_zone(self.MON, [self.PILL])
        self.assertLess(D.clear_of(z, 700, 900, 1200, 135, 0, 1920), z[0])
        self.assertGreater(D.clear_of(z, 1250, 900, 1200, 135, 0, 1920), z[2])
        self.assertTrue(D.in_zone(z, 900, 1200, 135))
        self.assertFalse(D.in_zone(z, 300, 1200, 135))

    def test_a_ledge_above_it_is_fine(self):
        z = D.pill_zone(self.MON, [self.PILL])
        self.assertEqual(D.clear_of(z, 200, 1500, 500, 135, 0, 1920), 1500)


class BeatClockTest(unittest.TestCase):
    def clock(self, bpm=120, energy=0.5, conf=0.6, at=100.0):
        c = D.BeatClock()
        c.feed({"on": True, "bpm": bpm, "conf": conf, "next": at, "period": 60 / bpm, "energy": energy}, at - 0.2)
        return c

    def test_pulse_peaks_on_the_beat(self):
        c = self.clock()
        self.assertAlmostEqual(c.pulse(100.0), 1.0, places=3)
        self.assertLess(c.pulse(100.4), 0.02)                 # just before the next one: gone
        self.assertAlmostEqual(c.pulse(100.5), 1.0, places=3)  # and back on the next beat

    def test_moves_keep_the_songs_tempo(self):
        self.assertAlmostEqual(self.clock(120).rate(100), 1.0)
        self.assertAlmostEqual(self.clock(90).rate(100), 0.75)
        self.assertAlmostEqual(self.clock(70).rate(100), 140 / 120)   # half time folds up
        self.assertAlmostEqual(self.clock(174).rate(100), 87 / 120)   # drum & bass folds down

    def test_silence_and_stale_news_mean_no_beat(self):
        c = self.clock()
        self.assertTrue(c.on(100))
        self.assertFalse(c.on(102), "the ear went quiet")
        c.feed({"on": False}, 100.1)
        self.assertFalse(c.on(100.2))
        self.assertFalse(self.clock(conf=0.05).on(100), "not sure of the beat: no dancing to it")
        self.assertEqual(D.BeatClock().pulse(5), 0.0)

    def test_counts_each_beat_once(self):
        c = self.clock()
        news = dict(c.last)
        seen = 0
        for i in range(int(4 * 60)):                     # 4 s at 60 fps, 2 beats/s; the ear writes ~12 times/s
            now = 100 + i / 60
            if i % 5 == 0:
                c.feed(news, now)
            seen += c.crossed(now)
        self.assertIn(seen, (7, 8))

    def test_the_move_fits_the_energy(self):
        rng = random.Random(1)
        self.assertTrue(all(self.clock(energy=0.9).move(rng) in D.BIG_MOVES for _ in range(20)))
        self.assertTrue(all(self.clock(energy=0.2).move(rng) in D.CALM_MOVES for _ in range(20)))


if __name__ == "__main__":
    unittest.main()
