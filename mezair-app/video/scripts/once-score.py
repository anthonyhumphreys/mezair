"""ONCE. Stereo 144 BPM electro house / half-time edit, 52 bars.
Uses Apple Loops installed with GarageBand. Source clips never leave the machine.
"""

from functools import lru_cache
from pathlib import Path
import os, subprocess, tempfile, wave
import numpy as np
from scipy import signal
from pedalboard import time_stretch, Reverb, Compressor, Limiter

RATE, BEAT, BARS = 48000, 20000, 52
BAR = 4 * BEAT
N = BARS * BAR
loops_dir = Path(os.environ.get("APPLE_LOOPS", "/Library/Audio/Apple Loops/Apple"))
drums, bass, hook, fx = (np.zeros((N, 2), np.float32) for _ in range(4))
side = np.ones(N, np.float32)
events = []


def filt(sound, hz, kind="highpass", order=3):
    sos = signal.butter(order, hz, btype=kind, fs=RATE, output="sos")
    return signal.sosfilt(sos, sound, axis=0).astype("f")


def gain(db):
    return 10 ** (db / 20)


@lru_cache(None)
def loop(name, transpose=None, hp=0):
    file = next(loops_dir.glob("0[23] */" + name + ".caf"), None)
    if not file:
        raise FileNotFoundError("Apple Loop missing: " + name)
    with tempfile.TemporaryDirectory() as d:
        out = Path(d) / "clip.wav"
        subprocess.run(["afconvert", "-f", "WAVE", "-d", "LEI16", file, out], check=True)
        with wave.open(str(out)) as wav:
            rate = wav.getframerate()
            x = (
                np.frombuffer(wav.readframes(wav.getnframes()), "<i2")
                .reshape(-1, wav.getnchannels())
                .astype("f")
                / 32768
            )
    bars = round(len(x) / rate * (128 if file.parent.name.startswith("02") else 140) / 240)
    # The 128 BPM parts pitch up almost precisely a whole tone on this grid.
    if transpose is not None:
        x = time_stretch(
            x.T.copy(),
            rate,
            stretch_factor=len(x) * RATE / (bars * BAR * rate),
            pitch_shift_in_semitones=transpose,
            preserve_formants=False,
        ).T
    x = signal.resample(x, bars * BAR, axis=0).astype("f")
    if hp:
        x = filt(x, hp)
    return x


def put(target, at, x, level, pan=0, fade=0.012, attack=0.001):
    start = round(at * BAR)
    n = min(N - start, len(x))
    if n < 1:
        return
    src = x[:n].copy()
    if src.ndim == 1:
        src = src[:, None]
    rms = max(np.mean(src**2) ** 0.5, 0.0001)
    src *= min(gain(level) / rms, 1.25 / max(abs(src).max(), 0.001))
    ramp = min(n // 2, round(attack * RATE))
    if ramp:
        src[:ramp] *= np.linspace(0, 1, ramp)[:, None]
    ramp = min(n // 2, round(fade * RATE))
    if ramp:
        src[-ramp:] *= np.linspace(1, 0, ramp)[:, None]
    target[start : start + n] += src * np.array([1 - max(pan, 0), 1 + min(pan, 0)])


def clip(target, b, name, level, start=0, duration=1, hp=0, pitch=None, pan=0, reverse=False):
    x = loop(name, pitch, hp)
    offset = round(start * BAR) % len(x)
    src = x[offset : offset + round(duration * BAR)]
    put(target, b, src[::-1] if reverse else src, level, pan)


# Cut individual hits from full-resolution drum recordings.
kick = loop("Rocket Fuel Beat 03")[:18800]
snap = filt(loop("Armament Beat 02")[:7600], 1500)
snare = filt(loop("Anvil Smash Beat 01")[40000:59000], 150)
clap = loop("Tight Clap Topper", None, 310)[:12900]
hat = loop("Rocket Fuel Beat 04", None, 5600)[10000:14950]


def strike(b, step, db=-12):
    t = b + step / 16
    put(drums, t, kick, db, attack=0.0002)
    put(drums, t, snap, db - 13, attack=0.0002)
    start = round(t * BAR)
    # Fast drop, 30ms hold, curved release into the offbeat.
    duck = 0.09 + 0.91 * np.sin(np.clip((np.arange(15100) - 1450) / 13650, 0, 1) * np.pi / 2) ** 1.8
    side[start : start + len(duck)] = np.minimum(side[start : start + len(duck)], duck)
    events.append(round(t * 100))


def sub(b, step, steps, midi, level):
    # The analogue low layer is mono, with a restrained second harmonic for phones.
    t = np.arange(steps * 5000) / RATE
    p = t * 2 * np.pi * 440 * 2 ** ((midi - 69) / 12)
    put(
        bass,
        b + step / 16,
        np.tanh(1.3 * np.sin(p) + 0.18 * np.sin(2 * p)),
        level,
        fade=0.029,
        attack=0.008,
    )


def send(b, level=-19):
    put(fx, b - 1 / 16, clap[:4450], level, fade=0.025)


# Four acts. The payment motif returns on each transition, with new bass answers.
for b in range(50):
    half = b in [2, 3, 12, 13, 14, 15, 32, 33, 34, 35]
    build = b in [11, 19, 21, 27, 31, 39, 45]
    solo = b in [0, 1, 8, 9, 28, 29, 30, 42, 43]
    drop = b in [4, 5, 6, 7, 20, 22, 23, 24, 25, 36, 37, 40, 41, 46, 47, 48, 49]
    if b in [42, 43]:
        if b == 42:
            strike(b, 0, -15)
        continue
    if half:
        steps = [0, 6, 10, 13] if b % 2 == 0 else [0, 3, 7, 11, 14]
        for step in steps:
            strike(b, step, -11.6)
        put(drums, b + 0.5, snare, -13)
        put(drums, b + 0.5, clap, -19, 0.2)
        clip(drums, b, "Retro Heavy Beat 02", -22, b % 2, hp=1800)
    elif build:
        for step in [0, 4, 8]:
            strike(b, step, -13)
        for i, j in enumerate([0, 2, 4, 6, 8, 9, 10, 11, 12]):
            put(drums, b + j / 16, snare[:4400], -26 + i * 1.34, pan=0.27 * (-1) ** i)
        clip(fx, b, "Rising Synth Effects 02", -23, duration=0.875, hp=450)
    elif solo:
        for step in ([0, 8] if b in [0, 1, 8, 9] else [0]):
            strike(b, step, -13.4)
    else:
        for step in [0, 4, 8, 12]:
            strike(b, step, -11.8 if drop else -13.2)
        for step in [4, 12]:
            put(drums, b + step / 16, clap, -20)
            put(drums, b + step / 16, snare, -21 if drop else -23)
        clip(
            drums,
            b,
            "Rocket Fuel Beat 04" if drop else "Shaker Reverse Topper",
            -26,
            b % 2,
            hp=1900,
        )
        for step in [2, 6, 10, 14]:
            put(drums, b + step / 16, hat, -27, -0.18 if step < 8 else 0.18)
    if b in [0, 2, 4, 8, 12, 16, 20, 22, 24, 28, 32, 36, 40, 42, 46, 48]:
        clip(fx, b, "Diving Synth Effects 04", -22.5, hp=290)
        put(fx, b, snare, -22)
    if b in [7, 15, 23, 25, 35, 41, 49]:
        for j in [12, 13, 14, 15]:
            put(drums, b + j / 16, clap[:3600], -26 + (j - 12) * 1.4, (j - 13.5) * 0.33)

# D minor. The growls trade off in short phrases. No competing full-range bass loops.
for b in [2, 12, 14, 32, 34]:
    for j in range(2):
        at = b + j
        # Slice one low D from the growl and answer up an octave.
        clip(bass, at, "Arguing Robot Bass", -14.8, 2 * j, 0.43, 95, 0, -0.12)
        clip(bass, at + 0.5625, "Classic Wobble Bass", -14.7, 0, 0.37, 95, 0, 0.14)
        if j:
            clip(hook, at + 0.875, "Night Vision Synth Layers", -18, 0, 0.125, 400)
        sub(at, 0, 7, 26, -14.3)
        sub(at, 9, 5, 26, -14.7)
        sub(at, 14, 2, 29 if j else 24, -16)
    clip(drums, b, "Shields Up Beat 02", -25, duration=2, hp=3200)

for b in [4, 20, 36, 46]:
    # The main four-bar hook. First statement is sparse. Last one opens in stereo.
    clip(hook, b, "Epic Anthem Synth", -16 if b != 46 else -14.6, duration=4, hp=152)
    for i, low in enumerate([26, 26, 29, 24]):
        sub(b + i, 0, 16, low, -14.6)
        if i < 2:
            clip(bass, b + i, "Hard Grinding Bass", -17.6, i, 1, 120)
        else:
            clip(bass, b + i, "Pounding Waves Bass", -18, 0, 1, 120, -2 if i == 2 else -7)
    if b == 46:
        clip(hook, b, "Tight House Topper", -24, duration=2, hp=5000)
        for j in [0, 1]:
            clip(hook, b + j + 0.5, "Dance Anthem Lead", -20, 0, 0.5, 620, 0, 0.24)
for b in [0, 8, 16, 24, 28, 40, 44]:
    span = {0: 2, 8: 4, 16: 4, 24: 4, 28: 4, 40: 2, 44: 2}[b]
    for i in range(span):
        offset = (i + (2 if b == 44 else 0)) % 4
        root = [26, 29, 33, 24][offset]
        sub(b + i, 0, 16, root, -17 if b in [0, 8, 28] else -15)
        clip(hook, b + i, "Dance Anthem Lead", -18 if b in [0, 8, 28] else -15.8, offset, 1, 210, 0)
        if b in [16, 24, 40, 44]:
            clip(bass, b + i, "Pounding Waves Bass", -18.8, i % 2, 1, 126, root - 31)
        if b in [8, 28]:
            clip(fx, b + i, "Wind Tunnel Topper", -28, i, 1, 560)
for j in [0, 1]:
    clip(hook, 42 + j, "Dance Anthem Lead", -21.5, j, 1, 270, 0, reverse=True)
    sub(42 + j, 0, 16, 26 if not j else 29, -21)
for b in [10, 18, 26, 30, 38, 44]:
    clip(drums, b, "Big Snare Roll Topper", -23.5, duration=2, hp=270)
for b in [4, 8, 12, 16, 20, 22, 24, 26, 28, 32, 36, 40, 44, 46, 50]:
    clip(fx, b - 0.5, "Diving Synth Effects 03", -24, 0, 0.5, 360, reverse=True)
for b in [6, 12, 15.5, 18, 20, 22, 28, 40, 46]:
    send(b)
strike(50, 0, -11)
put(drums, 50, snare, -17)
sub(50, 0, 12, 26, -17)
clip(hook, 50, "Epic Anthem Synth", -16, 0, 0.25, 130)

# Master chain. Preserve the low-end transient. Gate the return at each hard cut.
duck = side[:, None]
room = Reverb(room_size=0.64, damping=0.6, wet_level=0.27, dry_level=0, width=1)
wet = room(filt(hook + drums * 0.19, 480).T.copy(), RATE).T
delay = np.zeros_like(hook)
for n in range(1, 4):
    lag = 15000 * n
    delay[lag:] += hook[:-lag, ::-1] * 0.23**n
track = drums + fx + (hook + delay + wet) * (0.39 + 0.61 * duck) + bass * duck
track = filt(track, 27, order=2)
track = Compressor(threshold_db=-8, ratio=2, attack_ms=17, release_ms=96)(track.T.copy(), RATE).T
# Level automation leaves headroom for both drops. Pull back on the phone,
# the review panel and the wait for approval.
points = [
    (0, -2.0),
    (1.9, -2),
    (2, 0),
    (7.96, 0),
    (8, -3.8),
    (9.5, -3.8),
    (11.8, -1),
    (12, 0),
    (27.8, 0),
    (28, -3.5),
    (30, -3.5),
    (31.95, -1),
    (32, 0),
    (41.9, 0),
    (42, -5.3),
    (43.8, -5.3),
    (44, -2),
    (45.95, 0),
    (46, 0.45),
    (50, 0),
]
automation = np.interp(np.arange(N) / BAR, *zip(*points)).astype("f")
track = np.tanh(track * 1.22 * gain(automation[:, None])) * 0.85
track = Limiter(threshold_db=-1.0, release_ms=85)(track.T.copy(), RATE).T * 0.78
for b in [12, 20, 22, 28, 32, 40, 46]:
    end = round(b * BAR) - 5000
    track[end - 12100 : end] *= np.linspace(1, 0, 12100)[:, None] ** 4
    track[end - 7800 : end] = 0
track[-2 * BAR :] *= np.exp(-np.linspace(0, 6, 2 * BAR))[:, None]
track[-4800:] *= np.linspace(1, 0, 4800)[:, None]
assert np.isfinite(track).all() and np.max(abs(track)) < 1
with wave.open("public/once.wav", "wb") as out:
    out.setparams((2, 2, RATE, N, "NONE", "NONE"))
    out.writeframes(np.round(track * 32767).astype("<i2").tobytes())
print("ONCE", N, "samples per channel", len(events), "kicks")
