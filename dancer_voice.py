#!/usr/bin/env python3
"""dancer_voice.py — Moonie's voice (runs in the project's .venv: piper-tts + numpy).

Reads JSON lines on stdin:
  {"say": "text"}      speak a line
  {"song": [[words, ...], ...]}   rap the lines over a little beat
  {"stop": true}       stop talking
  {"warm": [text, ...]}  render these ahead of time (in the background), so they play at once

Lines are rendered with Piper (a neural voice, on this machine), resampled to 48 kHz stereo
with a short fade in and out, cached in ~/.cache/orbit-baby/voice, and played with pw-play
as an ordinary stream. Nothing talks to the sound card directly, so starting to speak does
not disturb music that is already playing.

Mixing: like a voice-over on a track. His voice is shaped to sit in the music instead of on top
of it (high-pass at 150 Hz so it leaves the bass alone, a presence lift around 3 kHz so it is
heard at a lower level, gentle compression so it stays even), levelled well below full scale,
and while he talks the other streams dip by DUCK_DB with a quick fade down and a slow fade back,
so the music breathes instead of chopping. Music near full scale plus the ducked voice stays
under 0 dBFS: a voice at full scale on top of the music was the old screech.

Env: ORBIT_BABY_VOICE_MODEL (default ~/.local/share/orbit-baby/voices/en_US-ryan-medium.onnx),
ORBIT_BABY_VOICE_VOLUME (0..1, default 1.0: on top of the levelling), ORBIT_BABY_DUCK_DB
(how far the music dips while he talks, default 5; 0 = not at all).
"""
import hashlib, json, os, subprocess, sys, threading, time, wave

import numpy as np

MODEL = os.path.expanduser(os.environ.get("ORBIT_BABY_VOICE_MODEL",
                                          "~/.local/share/orbit-baby/voices/en_US-ryan-medium.onnx"))
CACHE = os.path.join(os.environ.get("XDG_CACHE_HOME") or os.path.expanduser("~/.cache"), "orbit-baby", "voice")
VOLUME = float(os.environ.get("ORBIT_BABY_VOICE_VOLUME", "1.0"))
DUCK_DB = float(os.environ.get("ORBIT_BABY_DUCK_DB", "5"))
# PipeWire/Pulse volume percent is cubic (amplitude = pct³): to dip by N dB, scale pct by this.
DUCK = (10 ** (-DUCK_DB / 20)) ** (1 / 3)
ATTACK, RELEASE = 0.08, 0.4     # s: fade the music down quickly, bring it back slowly
RATE = 48000
TARGET_RMS = 0.07       # about -23 dBFS: a voice, not a wall of sound
PEAK = 0.35             # hard ceiling, leaves room for the music under him


def biquad(x, b, a):
    """Direct form I filter (a[0] == 1)."""
    y = np.zeros_like(x)
    x1 = x2 = y1 = y2 = 0.0
    b0, b1, b2 = b; _, a1, a2 = a
    for i, v in enumerate(x.tolist()):
        o = b0 * v + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2
        x2, x1, y2, y1 = x1, v, y1, o
        y[i] = o
    return y


def highpass(fc, fs, q=0.707):
    w = 2 * np.pi * fc / fs; c, s_ = np.cos(w), np.sin(w); al = s_ / (2 * q); a0 = 1 + al
    return [(1 + c) / 2 / a0, -(1 + c) / a0, (1 + c) / 2 / a0], [1, -2 * c / a0, (1 - al) / a0]


def peak(fc, fs, db, q=1.0):
    A = 10 ** (db / 40); w = 2 * np.pi * fc / fs; al = np.sin(w) / (2 * q); c = np.cos(w); a0 = 1 + al / A
    return [(1 + al * A) / a0, -2 * c / a0, (1 - al * A) / a0], [1, -2 * c / a0, (1 - al / A) / a0]


def compress(x, fs, thresh_db=-20.0, ratio=3.0, attack=0.005, release=0.12):
    """A gentle feed-forward compressor on the envelope (keeps him even, not squashed)."""
    env = np.abs(x)
    a_att, a_rel = np.exp(-1 / (attack * fs)), np.exp(-1 / (release * fs))
    e = np.zeros_like(env); prev = 0.0
    for i, v in enumerate(env.tolist()):
        prev = a_att * prev + (1 - a_att) * v if v > prev else a_rel * prev + (1 - a_rel) * v
        e[i] = prev
    db = 20 * np.log10(np.maximum(e, 1e-6))
    over = np.maximum(0.0, db - thresh_db)
    return x * (10 ** (-(over - over / ratio) / 20)).astype(np.float32)


def shape(x, fs):
    """Make a voice that sits in a mix: clear the low end, add presence, even it out."""
    x = biquad(x, *highpass(150, fs))
    x = biquad(x, *peak(3000, fs, 3.0, q=0.9))
    return compress(x, fs)


def to_out(samples, rate, voice=True):
    """float mono at `rate` → int16 stereo at 48 kHz, shaped (voice), levelled, faded in and out."""
    x = np.asarray(samples, dtype=np.float32)
    if voice and len(x) > 64:
        x = shape(x, rate)
    if rate != RATE and len(x) > 1:
        n = int(len(x) * RATE / rate)
        x = np.interp(np.linspace(0, len(x) - 1, n), np.arange(len(x)), x).astype(np.float32)
    voiced = x[np.abs(x) > 0.02]
    rms = float(np.sqrt((voiced ** 2).mean())) if len(voiced) else 0.0
    if rms > 0:
        x = x * (TARGET_RMS / rms)
    x = np.tanh(x / PEAK) * PEAK             # soft ceiling: no hard clipping, ever
    f = min(len(x) // 2, int(0.012 * RATE))
    if f > 0:
        ramp = np.linspace(0, 1, f, dtype=np.float32)
        x[:f] *= ramp; x[-f:] *= ramp[::-1]
    x = np.clip(x * VOLUME, -1, 1)
    s = (x * 32767).astype(np.int16)
    return np.repeat(s[:, None], 2, axis=1)


def write_wav(path, stereo):
    tmp = path + ".tmp"
    with wave.open(tmp, "wb") as w:
        w.setnchannels(2); w.setsampwidth(2); w.setframerate(RATE)
        w.writeframes(stereo.tobytes())
    os.replace(tmp, path)


class Voice:
    def __init__(self):
        try:
            from piper_tts import PiperVoice, SynthesisConfig
        except ImportError:
            from piper import PiperVoice, SynthesisConfig
        self.v = PiperVoice.load(MODEL)
        self.cfg = SynthesisConfig
        self.rate = self.v.config.sample_rate

    def speech(self, text, speed=1.0):
        """Float mono samples at self.rate."""
        cfg = self.cfg(length_scale=1 / speed, noise_scale=0.7, noise_w_scale=0.8)
        parts = [c.audio_float_array for c in self.v.synthesize(text, syn_config=cfg)]
        return np.concatenate(parts) if parts else np.zeros(1, np.float32)


def beat(bars, bpm=96, rate=RATE):
    """A small original beat: kick on 1 and 3, snare on 2 and 4, hats on the eighths."""
    spb = 60 / bpm
    n = int(bars * 4 * spb * rate)
    out = np.zeros(n, np.float32)
    rng = np.random.default_rng(7)

    def put(at, sound):
        i = int(at * rate)
        j = min(n, i + len(sound))
        out[i:j] += sound[:j - i]

    t = np.arange(int(0.25 * rate)) / rate
    kick = np.sin(2 * np.pi * (50 + 90 * np.exp(-t * 30)) * t) * np.exp(-t * 9) * 0.9
    ts = np.arange(int(0.18 * rate)) / rate
    snare = (rng.uniform(-1, 1, len(ts)) * 0.5 + np.sin(2 * np.pi * 190 * ts) * 0.3) * np.exp(-ts * 22)
    th = np.arange(int(0.05 * rate)) / rate
    hat = rng.uniform(-1, 1, len(th)) * np.exp(-th * 90) * 0.18
    for b in range(bars * 4):
        at = b * spb
        put(at, kick if b % 2 == 0 else snare)
        put(at, hat); put(at + spb / 2, hat)
    return out * 0.55


class Speaker:
    def __init__(self):
        os.makedirs(CACHE, exist_ok=True)
        self.voice = None
        self.player = None
        self.lock = threading.Lock()          # one synthesis at a time (warming runs alongside)

    def _voice(self):
        if self.voice is None:
            self.voice = Voice()
        return self.voice

    def _path(self, text):
        return os.path.join(CACHE, hashlib.sha1(("say3|" + MODEL + "|" + text).encode()).hexdigest() + ".wav")

    def render(self, text):
        path = self._path(text)
        if not os.path.exists(path):
            with self.lock:
                if not os.path.exists(path):
                    v = self._voice()
                    write_wav(path, to_out(v.speech(text, speed=1.12), v.rate))
        return path

    def warm(self, lines):
        def go():
            for t in lines:
                try:
                    self.render(t)
                except Exception as e:
                    print(f"dancer_voice: warm {e}", file=sys.stderr, flush=True)
        threading.Thread(target=go, daemon=True).start()

    def _play(self, path):
        self.stop()
        self.duck()
        self.player = p = subprocess.Popen(["pw-play", "--media-role", "Game", "--properties",
                                            "{ application.name = orbit-baby-voice }", path],
                                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

        def wait():
            p.wait()
            if self.player is p:             # (a newer line keeps the music down)
                self.unduck()
        threading.Thread(target=wait, daemon=True).start()

    # ---- ducking: other streams down while he talks, back to exactly where they were after.
    # `base` holds each stream's own volume, read once before we first touch it and kept until
    # the music is fully back up: a volume read while it is dipped or fading must never become
    # "where it was" (each line would shave a little more off until it went silent).
    base = None                              # {sink-input id: the user's volume %}
    level = 1.0                              # where the dip is now (1 = not dipped)
    gen = 0                                  # bumps on each duck/unduck: a newer fade cancels an older one
    dlock = threading.Lock()

    def duck(self):
        if DUCK >= 0.999:
            return
        with self.dlock:
            self.gen += 1; g = self.gen
            if self.base is None:
                self.base = {}
            for sid, vol, app in sink_inputs():
                if app != "orbit-baby-voice" and sid not in self.base:
                    self.base[sid] = vol                # a stream we never touched sits at its own volume
        self._fade(g, DUCK, ATTACK)

    def unduck(self):
        with self.dlock:
            if self.base is None:
                return
            self.gen += 1; g = self.gen
        threading.Thread(target=self._fade, args=(g, 1.0, RELEASE, True), daemon=True).start()

    def _fade(self, g, to, secs, done=False, steps=8):
        k0 = self.level
        for i in range(1, steps + 1):
            with self.dlock:
                if g != self.gen:                # a newer duck/unduck took over from here
                    return
                self.level = k = k0 * (to / k0) ** (i / steps)
                vols = dict(self.base or {})
            for sid, vol in vols.items():
                set_volume(sid, vol * k)
            time.sleep(secs / steps)
        with self.dlock:
            if done and g == self.gen:
                for sid, vol in (self.base or {}).items():
                    set_volume(sid, vol)         # exactly the user's volume, no rounding drift
                self.base, self.level = None, 1.0

    def stop(self):
        if self.player and self.player.poll() is None:
            self.player.terminate()
        self.unduck()

    def say(self, text):
        self._play(self.render(text))

    def song(self, lines):
        """Rap the lines over a little beat, one line per bar."""
        key = "song3|" + MODEL + "|" + json.dumps(lines)
        path = os.path.join(CACHE, hashlib.sha1(key.encode()).hexdigest() + ".wav")
        if not os.path.exists(path):
            with self.lock:
                v = self._voice()
                bpm = 96
                bar = 4 * 60 / bpm
                mix = beat(len(lines) + 1, bpm)
                for i, words in enumerate(lines):
                    s = shape(v.speech(words, speed=1.25), v.rate)
                    s = s / max(1e-3, float(np.abs(s).max())) * 0.9
                    s = np.interp(np.linspace(0, len(s) - 1, int(len(s) * RATE / v.rate)), np.arange(len(s)), s)
                    at = int((bar * i + bar / 8) * RATE)
                    end = min(len(mix), at + len(s))
                    mix[at:end] += s[:end - at].astype(np.float32) * 1.1
                write_wav(path, to_out(mix / max(1.0, float(np.abs(mix).max())), RATE, voice=False))
        self._play(path)


def sink_inputs():
    """(id, volume %, application name) of every playing stream."""
    try:
        out = json.loads(subprocess.run(["pactl", "-f", "json", "list", "sink-inputs"],
                                        capture_output=True, text=True, timeout=2).stdout or "[]")
    except (OSError, ValueError, subprocess.TimeoutExpired):
        return []
    res = []
    for si in out:
        vols = [int(str(c.get("value_percent", "100%")).rstrip("%")) for c in (si.get("volume") or {}).values()]
        res.append((si["index"], max(vols) if vols else 100, (si.get("properties") or {}).get("application.name", "")))
    return res


def set_volume(sid, pct):
    subprocess.run(["pactl", "set-sink-input-volume", str(sid), f"{max(0, round(pct))}%"],
                   capture_output=True, timeout=2)


def main():
    os.nice(10)
    sp = Speaker()
    for line in sys.stdin:
        try:
            m = json.loads(line)
            if m.get("stop"):
                sp.stop()
            elif m.get("say"):
                sp.say(m["say"])
            elif m.get("song"):
                sp.song(m["song"])
            elif m.get("warm"):
                sp.warm(m["warm"])
        except Exception as e:
            print(f"dancer_voice: {e}", file=sys.stderr, flush=True)
    sp.stop()                                # never leave your music turned down


if __name__ == "__main__":
    main()
