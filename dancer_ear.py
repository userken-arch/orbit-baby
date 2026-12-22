"""dancer_ear.py — Moonie listens to what Chrome is playing and finds the beat (runs in the .venv).

Only Chrome's own stream is captured (parec --monitor-stream=<its sink input>: not the mic, not
other apps), analysed in memory a few seconds at a time, and thrown away: nothing is recorded,
saved or sent anywhere. What comes out is a handful of numbers, as JSON lines on stdout:

  {"on": true, "bpm": 122.0, "conf": 0.6, "next": <monotonic s>, "period": 0.49,
   "energy": 0.7, "bass": 0.5}                         about 12 times a second while music plays
  {"on": false}                                         silence / nothing playing (about once a second)
  {"drop": true}                                        the bass slams back in after a quieter stretch

"next" is on the shared CLOCK_MONOTONIC (time.monotonic() in any process on this machine), so the
dancer can land his moves on the beat by his own clock, whatever the pipe delay.

How (a DJ's ear, in numbers): an onset envelope (spectral flux of a log spectrum: how much new
sound starts in each 23 ms) → tempo from its autocorrelation over the last 8 s, with a gentle
preference for 90–140 BPM so it does not lock onto double or half time → beat phase from a comb
over the last 4 s → loudness and bass, each relative to the recent past, for energy and drops.
"""
import json, math, os, subprocess, sys, time

import numpy as np

SR = 11025
HOP = 256                       # 23 ms
WIN = 1024
FPS = SR / HOP
HIST_S = 8.0
LATENCY = 0.05                  # s from the speaker-side sample to us reading it (parec latency + a bit)


class Ear:
    """Feed it audio; ask it for the beat. Pure numpy, no I/O, so it can be tested on made-up music."""

    def __init__(self):
        self.buf = np.zeros(0, np.float32)
        self.win = np.hanning(WIN).astype(np.float32)
        self.prev = None
        n = int(HIST_S * FPS)
        self.env = np.zeros(n, np.float32)          # onset strength per hop, newest last
        self.rms = np.zeros(n, np.float32)
        self.bass = np.zeros(n, np.float32)
        self.benv = np.zeros(n, np.float32)         # onsets in the low end only (kicks: where the beat is)
        self.frames = 0                             # hops seen
        self.fed = 0                                # samples fed
        f = np.fft.rfftfreq(WIN, 1 / SR)
        self.bass_bins = (f >= 35) & (f <= 160)
        self.low_bins = f <= 220
        self.bpm, self.conf, self.phase0 = None, 0.0, 0.0   # phase0: frame index of a beat
        self.cand, self.cand_n = None, 0
        self.last_drop = -1e9
        self.loud_max = 0.05

    # ---- audio in
    def feed(self, samples):
        """samples: float32 mono at SR. Returns the number of new hops analysed."""
        samples = np.asarray(samples, np.float32)
        self.fed += len(samples)
        self.buf = np.concatenate([self.buf, samples])
        n = 0
        while len(self.buf) >= WIN:
            frame = self.buf[:WIN]
            self.buf = self.buf[HOP:]
            self._hop(frame)
            n += 1
        return n

    def _hop(self, frame):
        mag = np.abs(np.fft.rfft(frame * self.win))
        lg = np.log1p(30 * mag)
        flux = 0.0 if self.prev is None else float(np.maximum(lg - self.prev, 0).sum())
        lflux = 0.0 if self.prev is None else float(np.maximum(lg[self.low_bins] - self.prev[self.low_bins], 0).sum())
        self.prev = lg
        rms = float(np.sqrt(np.mean(frame[-HOP:] ** 2)))
        bass = float(np.sqrt(np.mean(mag[self.bass_bins] ** 2))) / WIN
        for arr, v in ((self.env, flux), (self.rms, rms), (self.bass, bass), (self.benv, lflux)):
            arr[:-1] = arr[1:]; arr[-1] = v
        self.frames += 1
        self.loud_max = max(self.loud_max * 0.9995, rms)

    # ---- what it hears
    def playing(self):
        return float(self.rms[-int(1.5 * FPS):].max()) > 0.004

    def tempo(self):
        """Re-estimate BPM and phase from the onset history. Cheap: call a few times a second."""
        if self.frames < int(3 * FPS):
            return
        e = self.env[-min(self.frames, len(self.env)):].astype(np.float64)
        e = e - np.convolve(e, np.ones(9) / 9, mode="same")          # keep the peaks, drop the slope
        e = np.maximum(e, 0)
        if e.std() < 1e-6:
            self.conf = 0.0
            return
        e = (e - e.mean()) / (e.std() + 1e-9)
        ac = np.correlate(e, e, mode="full")[len(e) - 1:] / len(e)
        lo, hi = int(FPS * 60 / 185), int(FPS * 60 / 68) + 1
        lags = np.arange(lo, min(hi, len(ac)))
        if len(lags) < 3:
            return
        bpms = 60 * FPS / lags
        prior = np.exp(-0.5 * (np.log2(bpms / 115.0) / 0.55) ** 2)   # 90–140 likeliest, not a wall
        # a true beat also lines up at twice its period: count that in, against octave errors
        two = np.array([ac[2 * l] if 2 * l < len(ac) else 0 for l in lags])
        score = (ac[lags] + 0.5 * two) * prior
        i = int(np.argmax(score))
        lag = float(lags[i])
        if 0 < i < len(lags) - 1:                                   # parabolic refine
            a, b, c = score[i - 1], score[i], score[i + 1]
            den = a - 2 * b + c
            if abs(den) > 1e-9:
                lag += 0.5 * (a - c) / den
        conf = float(max(0.0, min(1.0, ac[lags[i]] / (ac[0] + 1e-9) * 4.0)))    # real music: peaks of 0.05–0.25
        bpm = 60 * FPS / lag
        # hold on to the tempo we have unless the new one persists (no flicker between estimates)
        if self.bpm is None or abs(bpm / self.bpm - 1) < 0.04:
            self.bpm = bpm if self.bpm is None else self.bpm * 0.7 + bpm * 0.3
            self.cand, self.cand_n = None, 0
        elif self.cand and abs(bpm / self.cand - 1) < 0.04:
            self.cand_n += 1
            if self.cand_n >= 2:
                self.bpm, self.cand, self.cand_n = bpm, None, 0
        else:
            self.cand, self.cand_n = bpm, 1
        self.conf = conf
        # phase: which offset puts the most onsets on the beat over the last 4 s
        P = 60 * FPS / self.bpm
        # the kick marks the beat: weight the low end in (hi-hats would put him on the off-beat)
        a, b = self.env[-int(4 * FPS):].astype(np.float64), self.benv[-int(4 * FPS):].astype(np.float64)
        recent = a / (a.max() + 1e-9) + 2.0 * b / (b.max() + 1e-9)
        n = len(recent)
        best, best_s = 0.0, -1.0
        for k in range(int(P * 4)):
            off = k / 4
            idx = (n - 1 - off - P * np.arange(int(n / P))).round().astype(int)
            idx = idx[idx >= 0]
            s = recent[idx].sum() + 0.5 * recent[np.clip(idx - 1, 0, n - 1)].sum()
            if s > best_s:
                best, best_s = off, s
        self.phase0 = self.frames - 1 - best          # a frame (absolute index) on which a beat fell

    ONSET_LAG = 0.022            # s: an onset peaks in the frame whose window ends this long after it

    def next_beat(self, now, fed_t):
        """Monotonic time of the next beat after `now`; fed_t: the time of the last sample fed."""
        if not self.bpm:
            return None
        period = 60 / self.bpm
        newest_end = (self.frames - 1) * HOP + WIN            # sample index where the newest frame ends
        newest_t = fed_t - (self.fed - newest_end) / SR - self.ONSET_LAG
        t_beat = newest_t - (self.frames - 1 - self.phase0) / FPS
        k = math.ceil((now - t_beat) / period)
        return t_beat + k * period

    def energy(self):
        """0..1: the last second against the last 8 (0.5 = as usual; a chorus goes up, a verse down)."""
        return float(min(1.0, 0.5 * self.rms[-int(FPS):].mean() / (self.rms.mean() + 1e-6)))

    def bass_level(self):
        return float(min(1.0, self.bass[-int(FPS / 2):].mean() / (self.bass.max() + 1e-9)))

    def drop(self):
        """The bass comes back hard after at least 3 s of much less of it (once per 10 s at most)."""
        if self.frames - self.last_drop < 10 * FPS or self.frames < int(5 * FPS):
            return False
        now = self.bass[-int(0.5 * FPS):].mean()
        before = self.bass[-int(4.5 * FPS):-int(0.7 * FPS)].mean()
        if now > 0.12 * self.bass.max() and now > 2.6 * (before + 1e-6) and self.rms[-int(0.5 * FPS):].mean() > 0.02:
            self.last_drop = self.frames
            return True
        return False


# ------------------------------------------------------------------ Chrome's stream
def chrome_stream():
    """The sink input index of Chrome/Chromium's playback (the one not paused), or None."""
    try:
        out = json.loads(subprocess.run(["pactl", "-f", "json", "list", "sink-inputs"],
                                        capture_output=True, text=True, timeout=2).stdout or "[]")
    except (OSError, ValueError, subprocess.TimeoutExpired):
        return None
    best = None
    for si in out:
        pr = si.get("properties") or {}
        name = (pr.get("application.name", "") + " " + pr.get("application.process.binary", "")).lower()
        if "chrom" not in name:
            continue
        if not si.get("corked"):
            return si["index"]
        best = best or si["index"]
    return best


def out(obj):
    sys.stdout.write(json.dumps(obj) + "\n"); sys.stdout.flush()


def main():
    try:
        os.nice(15)
    except OSError:
        pass
    ear, stream, proc = Ear(), None, None
    last_scan = last_tempo = last_out = last_off = 0.0
    read = HOP * 4 * 4                                            # bytes: 4 hops of float32
    while True:
        now = time.monotonic()
        if now - last_scan > 3.0 or proc is None:
            last_scan = now
            s = chrome_stream()
            if s != stream:
                if proc:
                    proc.kill(); proc.wait()
                    proc = None
                stream, ear = s, Ear()
                if s is not None:
                    proc = subprocess.Popen(["parec", f"--monitor-stream={s}", "--format=float32le", f"--rate={SR}",
                                             "--channels=1", "--latency-msec=30"],
                                            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        if proc is None:
            if now - last_off > 1.0:
                out({"on": False}); last_off = now
            time.sleep(0.5)
            continue
        data = proc.stdout.read(read)
        if not data:
            proc.wait(); proc = None; stream = None
            continue
        ear.feed(np.frombuffer(data, np.float32))
        now = time.monotonic()
        if ear.drop():
            out({"drop": True})
        if now - last_tempo > 0.5:
            last_tempo = now
            ear.tempo()
        if now - last_out > 0.08:
            last_out = now
            if not ear.playing():
                if now - last_off > 1.0:
                    out({"on": False}); last_off = now
                continue
            nb = ear.next_beat(now, now - LATENCY)
            out({"on": True, "bpm": round(ear.bpm, 1) if ear.bpm else None, "conf": round(ear.conf, 2),
                 "next": nb, "period": 60 / ear.bpm if ear.bpm else None,
                 "energy": round(ear.energy(), 2), "bass": round(ear.bass_level(), 2)})


if __name__ == "__main__":
    try:
        main()
    except (BrokenPipeError, KeyboardInterrupt):
        pass
