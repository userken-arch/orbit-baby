"""Runs under the project's .venv (numpy + onnxruntime): .venv/bin/python -m unittest test.test_watch
Skipped under a Python without numpy."""
import os, sys, unittest
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
try:
    import numpy as np
    import dancer_watch as W
except ImportError:
    np = None


@unittest.skipIf(np is None, "needs numpy + onnxruntime (.venv)")
class WatchTest(unittest.TestCase):
    def test_finds_the_moving_region(self):
        rng = np.random.default_rng(0)
        frames = []
        for _ in range(4):
            f = np.full((140, 240, 3), 30, dtype=np.uint8)              # a static page
            f[20:110, 10:170] = rng.integers(0, 255, (90, 160, 3))      # the video
            f[120:130, 200:230] = rng.integers(0, 255, (10, 30, 3))     # a small animated thumbnail
            frames.append(f)
        x0, y0, x1, y1 = W.find_video(frames)
        self.assertTrue(abs(x0 - 10) <= 2 and abs(x1 - 170) <= 2 and abs(y0 - 20) <= 2 and abs(y1 - 110) <= 2)

    def test_nothing_moves_nothing_found(self):
        f = np.full((140, 240, 3), 30, dtype=np.uint8)
        self.assertIsNone(W.find_video([f, f, f, f]))

    def test_ppm_and_letterbox(self):
        img = W.parse_ppm(b"P6\n4 2\n255\n" + bytes(range(24)))
        self.assertEqual(img.shape, (2, 4, 3)); self.assertEqual(img[1, 3].tolist(), [21, 22, 23])
        t, s, px, py, nw, nh = W.letterbox(np.zeros((90, 160, 3), np.uint8))
        self.assertEqual(t.shape, (1, 192, 192, 3)); self.assertEqual((nw, px), (192, 0)); self.assertEqual(nh + 2 * py, 192 - (192 - nh) % 2)



@unittest.skipIf(np is None, "needs numpy (.venv)")
class VoiceAudioTest(unittest.TestCase):
    def test_48k_stereo_faded_and_never_clipping(self):
        import dancer_voice as V
        x = np.ones(22050, np.float32) * 3.0                       # 1 s, far too loud, at Piper's rate
        out = V.to_out(x, 22050)
        self.assertEqual(out.shape, (48000, 2))
        self.assertEqual(out.dtype, np.int16)
        self.assertEqual(int(out[0, 0]), 0)                        # fades in from silence
        self.assertEqual(int(out[-1, 1]), 0)                       # and out to silence
        self.assertLessEqual(int(np.abs(out).max()), 32767)

    def test_beat_is_quiet_enough_to_talk_over(self):
        import dancer_voice as V
        b = V.beat(2)
        self.assertGreater(len(b), 0)
        self.assertLess(float(np.abs(b).max()), 1.0)


@unittest.skipIf(np is None, "needs numpy (.venv)")
class DuckingTest(unittest.TestCase):
    """A fake mixer stands in for PipeWire: the music must always come back to the user's volume."""
    def setUp(self):
        import dancer_voice as V
        self.V = V
        self.vol = {7: 100}                         # Chromium at 100%
        self.saved = (V.sink_inputs, V.set_volume, V.ATTACK, V.RELEASE)
        V.sink_inputs = lambda: [(sid, round(v), "Chromium") for sid, v in self.vol.items()]
        V.set_volume = lambda sid, pct: self.vol.__setitem__(sid, max(0, round(pct)))
        V.ATTACK, V.RELEASE = 0.004, 0.02
        self.sp = V.Speaker()

    def tearDown(self):
        self.V.sink_inputs, self.V.set_volume, self.V.ATTACK, self.V.RELEASE = self.saved

    def settle(self):
        import time
        time.sleep(0.15)

    def test_dips_then_comes_back(self):
        self.sp.duck()
        self.assertLess(self.vol[7], 90)
        self.sp.unduck(); self.settle()
        self.assertEqual(self.vol[7], 100)

    def test_many_lines_in_a_row_never_shrink_the_music(self):
        import time
        for i in range(50):                        # each new line interrupts the last (stop → duck)
            self.sp.unduck()
            time.sleep(0.001 * (i % 4))            # mid-way through the fade back up
            self.sp.duck()
        self.assertGreater(self.vol[7], 75)        # dipped, not shrinking
        self.sp.unduck(); self.settle()
        self.assertEqual(self.vol[7], 100)

    def test_a_stream_that_starts_mid_line_is_put_back_too(self):
        self.sp.duck()
        self.vol[9] = 60                           # a new tab starts playing while he talks
        self.sp.duck()
        self.sp.unduck(); self.settle()
        self.assertEqual(self.vol, {7: 100, 9: 60})


def drums(bpm, secs, sr=11025, kick=1.0, hats=0.25, seed=0, quiet_until=0.0):
    """A made-up beat: a kick on every beat, hats on the off-beats, some noise; quiet (no kick) at first."""
    rng = np.random.default_rng(seed)
    n = int(secs * sr)
    x = rng.normal(0, 0.01, n).astype(np.float32)
    period = 60 / bpm
    t = np.arange(int(0.25 * sr)) / sr
    k = (np.sin(2 * np.pi * 55 * t) * np.exp(-t * 18)).astype(np.float32)
    h = (rng.normal(0, 1, int(0.04 * sr)) * np.exp(-np.arange(int(0.04 * sr)) / sr * 90)).astype(np.float32)
    b = 0.0
    while b < secs:
        i = int(b * sr)
        if b >= quiet_until:
            x[i:i + len(k)] += kick * 0.6 * k[:n - i]
        j = int((b + period / 2) * sr)
        if j < n:
            x[j:j + len(h)] += hats * h[:n - j]
        b += period
    return x


@unittest.skipIf(np is None, "needs numpy (.venv)")
class EarTest(unittest.TestCase):
    def hear(self, x, chunk=1024):
        import dancer_ear as E
        ear = E.Ear()
        drops = 0
        for i in range(0, len(x), chunk):
            ear.feed(x[i:i + chunk])
            drops += ear.drop()
            if (i // chunk) % 5 == 0:
                ear.tempo()
        ear.tempo()
        return ear, drops

    def test_finds_the_tempo(self):
        for bpm in (120, 92, 140):
            ear, _ = self.hear(drums(bpm, 10, seed=bpm))
            self.assertAlmostEqual(ear.bpm, bpm, delta=bpm * 0.03, msg=f"{bpm} BPM heard as {ear.bpm}")
            self.assertGreater(ear.conf, 0.3)

    def test_knows_where_the_beat_falls(self):
        import dancer_ear as E
        bpm, secs = 120, 10
        ear, _ = self.hear(drums(bpm, secs, seed=3))
        nb = ear.next_beat(secs, secs)                 # the last sample fed is at t = 10 s; kicks fall on whole beats
        off = (nb % (60 / bpm))
        off = min(off, 60 / bpm - off)
        self.assertLess(off, 0.06, f"next beat {nb:.3f} is {off * 1000:.0f} ms off the kick")

    def test_silence_is_not_music(self):
        ear, _ = self.hear(np.zeros(11025 * 4, np.float32))
        self.assertFalse(ear.playing())

    def test_the_drop(self):
        ear, drops = self.hear(drums(124, 14, seed=5, quiet_until=8.0))
        self.assertEqual(drops, 1)
        _, none = self.hear(drums(124, 14, seed=6))
        self.assertEqual(none, 0, "a steady beat is not a drop")


if __name__ == "__main__":
    unittest.main()
