"""Brace • 150 BPM, five bars. Run with Python 3, NumPy and SciPy."""
from pathlib import Path
import wave
import sys

import numpy as np
from scipy import signal

swarm = "--swarm" in sys.argv
final_hit = 6.0 if swarm else 6.4
RATE = 48000
BEAT = 60 / 150
N = round(20 * BEAT * RATE)
TAU = 2 * np.pi
rng = np.random.default_rng(150)
drums, strings, low, air = (np.zeros((N, 2)) for _ in range(4))
duck = np.ones(N)


def clock(seconds):
    return np.arange(round(seconds * RATE)) / RATE


def hz(key):
    return 440 * 2 ** ((key - 69) / 12)


def band(x, lo, hi):
    sos = signal.butter(2, [lo, hi], fs=RATE, btype="bandpass", output="sos")
    return signal.sosfilt(sos, x)


def noise(t, lo, hi):
    x = band(rng.normal(size=t.size), lo, hi)
    return x / x.std()


def put(bus, at, x, pan=0):
    start = round(at * RATE)
    y = x[:N-start].copy()
    y[-96:] *= np.linspace(1, 0, 96)
    bus[start:start+len(y)] += y[:, None] * np.sqrt([1-pan, 1+pan])


def bow(at, key, length, level, pan=0, scoop=0.45, cents=0):
    # Bow pressure shifts the contact notch. Body and bridge resonances stay
    # fixed in Hz as the player's fingering moves up the string.
    t = clock(length + .05)
    f = hz(key)
    vib = np.sin(TAU * rng.uniform(5.4, 6.3) * t + rng.uniform(0, TAU))
    bend = .24 * vib * (1-np.exp(-12*t)) - scoop*np.exp(-110*t)
    phase = TAU/RATE * np.cumsum(f * 2 ** ((bend + cents/100) / 12))
    contact = rng.uniform(.095, .15)
    tone = np.zeros_like(t)
    for h in range(1, min(55, int(11500/f))):
        freq = h*f
        body = sum(g*np.exp(-((freq-c)/w)**2) for c, w, g in
                   [(470, 125, .7), (1040, 290, .6), (2750, 790, 1.65)])
        weight = (.68+body) * np.sinc(h*contact*.62) / h**.84
        tone += weight*np.sin(h*phase + .32*np.log(h))
    grit = noise(t, 1500, 8000) * (.033 + .28*np.exp(-120*t))
    env = (1-np.exp(-285*t)) * np.exp(-60*np.maximum(t-length, 0))
    env *= (.71+.42*np.exp(-22*t)) * (1+.05*vib)
    if length > .6:
        env *= np.exp(-1.95*t)
    put(strings, at, level*env*np.tanh(1.2*tone+grit), pan)


def kick(at, gain):
    t = clock(.36)
    phase = TAU*(46*t + 2.8*(1-np.exp(-42*t)) + 1.7*(1-np.exp(-420*t)))
    body = np.tanh(1.75*np.sin(phase))*np.exp(-5*t-32*t*t)
    put(drums, at, gain*(body+.32*noise(t, 1800, 9300)*np.exp(-440*t)))
    i = round(at*RATE)
    duck[i:i+t.size] = 1-.94*np.exp(-(t/.101)**2)


def snare(at, gain):
    t = clock(.235)
    shell = np.sin(TAU*(191*t+.84*(1-np.exp(-90*t))))
    clap = sum(np.exp(-90*np.maximum(t-d, 0))*(t >= d) for d in (.009, .021))
    put(drums, at, gain*(shell*np.exp(-23*t) +
        noise(t, 950, 10500)*(.54*np.exp(-17*t)+.24*clap)))


def bass(at, key, length, gain=1):
    t = clock(length)
    p = TAU*hz(key)*t
    # Sweeping FM growl above a centred, clean sub.
    depth = .38+2.9*np.exp(-13*t)+.54*np.sin(TAU*5*t)
    growl = np.tanh(2.8*np.sin(2*p + depth*np.sin(3*p)))
    env = np.minimum(1, t*300)*np.minimum(1, (length-t)*70)
    put(low, at, gain*env*(.67*np.sin(p)+.32*band(growl, 95, 2800)))


def crash(at, gain, length):
    t = clock(length)
    for side in (-1, 1):
        wash = noise(t, 4900, 15000)+.46*noise(t, 720, 5600)
        put(air, at, gain*wash*np.exp(-4*t/length), side)


# Two struck fifths, answered by a pickup into the downbeat.
for at, top in [(0, 78), (.8, 85)]:
    kick(at, .91)
    crash(at, .106, .47)
    bass(at, 30, .31, .7)
    bow(at, 54, .16, .34, -.4)
    bow(at, top, .24, .29, .2, 1.4)
    bow(at+.3, top-12, .063, .16, -.48)
for i, key in enumerate([66, 69, 73, 77]):
    bow(1.2+.1*i, key, .074, .21+.024*i)
    snare(1.2+.1*i, .09+.038*i)

# Each pair of beats is a new cut. The lead vaults over a repeated open
# fifth, then sequences the figure up to a C# dominant with a raised seventh.
phrases = [
    (30, [78, None, 73, 78, 81, None, 80, 73]),
    (38, [86, None, 81, 78, 76, 78, 81, 85]),
    (35, [83, None, 78, 83, 86, None, 85, 78]),
    (40, [88, None, 86, 83, 80, 76, 80, 83]),
    (37, [85, None, 80, 85, 89, None, 88, 86]),
    (37, [85, 80, 77, 73, None, None, None, None]),
]
for i, (root, keys) in enumerate(phrases):
    if swarm and i == 4:
        break
    at = 1.6+.8*i
    kick(at, 1.23 if i == 0 else 1.12)
    crash(at, .142 if i == 0 else .094, .66)
    bow(at, root+24, .151, .34, -.34)
    bass(at, root, .268)
    if i < 5:
        kick(at+.4, .94)
        snare(at+.4, .47)
        for offset, step, duration in [(.3, 12, .088), (.49, 0, .174), (.7, 7, .086)]:
            bass(at+offset, root+step, duration, .81)
    for j, key in enumerate(keys):
        if key is None:
            continue
        held = j < 7 and keys[j+1] is None and i < 5
        length = .179 if held else .074
        pos = at+.1*j
        bow(pos, key, length, .42 if held else .32, .08, 1.1 if held else .32)
        bow(pos+.006, key-12, length, .192, .44 if j%2 else -.44, .6, -7)
        t = clock(.133 if j%4 == 2 else .045)
        put(drums, pos, .068*noise(t, 7600, 16700)*np.exp(-4*t/t[-1]),
            .56 if j%2 else -.48)

# Pull the room down with the band, leaving just a reverse intake.
for start, end in [(.97, 1.565), (final_hit-.46, final_hit-.045)]:
    t = clock(end-start)
    put(air, start, .091*noise(t, 1100, 9400)*(t/t[-1])**2)

kick(final_hit, 1.46)
snare(final_hit, .41)
crash(final_hit, .174, 1.52)
t = clock(1.6)
put(low, final_hit, 1.05*np.tanh(1.65*np.sin(TAU*hz(30)*t))*np.exp(-2.88*t))
for key, pan, level in [(42, 0, .42), (54, -.6, .36), (61, .5, .33),
                        (69, -.35, .27), (73, .69, .26), (78, .06, .39)]:
    bow(final_hit, key, 1.33, level, pan, .65, 9*pan)

# Crossed dotted-eighth returns and a diffuse stereo tail above the sub.
room = np.zeros_like(strings)
for ch in range(2):
    src = strings[:, 1-ch]
    for delay, send in [(.021+.008*ch, .18), (.3, .168), (.6, .068)]:
        d = round(delay*RATE)
        room[d:, ch] += send*src[:-d]
    t = clock(1.47)
    ir = noise(t, 390, 6300)*np.exp(-5.2*t)*(1-np.exp(-68*t))
    room[:, ch] += .39*signal.fftconvolve(src, ir)[:N]/np.linalg.norm(ir)

# Pass the leading edge of the device cuts through the stereo field.
# Keep the thump and the approval click in the centre for phone speakers.
sweeps = (0.4, 1.2, 1.6, 3.2, 4.8, final_hit) if swarm else (1.6, 2.8, 3.6, 4., 4.8, 6.4)
for hit in sweeps:
    t = clock(.36)
    for side in (-1, 1):
        x = t - (.238 + .014*side)
        jet = .12*noise(t, 230, 1150) + .041*noise(t, 1500, 12400)
        put(air, hit-.24, jet*np.exp(-abs(x)*22), side)
    if hit in (1.6, 3.2, 4.8, final_hit):
        t = clock(.68)
        dive = np.sin(TAU*(36*t + 4.6*(1-np.exp(-18*t))))
        put(drums, hit, .32*dive*np.exp(-4.6*t)*(1-np.exp(-14*t)))
t = clock(.13)
tick = np.sin(TAU*hz(90)*t) + .46*np.sin(TAU*hz(97)*t)
put(air, 5.4 if swarm else 3.6, .22*tick*np.exp(-36*t))

if swarm:
    # Three uneven, damped strikes per beat. Alternate the resonant body
    # and pan to keep the gallop separate from the downbeat and string lead.
    t = clock(.147)
    for beat in range(12):
        for j, offset in enumerate((0, .188, .301)):
            f = [119, 173, 143][j] + (beat%2)*9
            wood = np.sin(TAU*(f*t + .36*(1-np.exp(-84*t))))
            strike = np.exp(-32*t)*wood + .63*noise(t, 680, 3600)*np.exp(-95*t)
            put(drums, beat*BEAT+offset, [.31,.20,.25][j]*strike, [-.27,.45,-.5][j])
    # Heavier swarm downbeat, then a full break for the phone. Two rising
    # notes connect Send to the remote Linux response.
    kick(3.2, 1.49)
    crash(3.2, .15, .95)
    for at, key in [(5.4, 78), (5.6, 85)]:
        t = clock(.28)
        put(air, at, .24*np.sin(TAU*hz(key)*t)*np.exp(-19*t))
    kick(5.6, .68)

time = clock(8)
if swarm:
    from swarm_mix import mix_swarm
    gate = np.interp(time, [4.77,4.83,5.97,6.0], [1,.09,.09,1])
    master = mix_swarm(RATE, drums, air, low, strings, room, gate)
else:
    gate = np.interp(time, [5.97, 6.07, 6.399, 6.4], [1, .045, .045, 1])
    mix = drums+air+low*duck[:, None]
    mix += (strings*(.74+.26*duck[:, None])+room)*gate[:, None]
    mix = signal.sosfilt(signal.butter(2, 27, 'highpass', fs=RATE, output='sos'), mix, axis=0)
    master = np.tanh(.81*mix)
master *= np.clip((8-time)/.29, 0, 1)[:, None]**2
master *= 10**(-1.65/20)/np.max(np.abs(master))
out = Path(__file__).resolve().parents[1]/'public'/('swarm.wav' if swarm else 'brace.wav')
with wave.open(str(out), 'wb') as wav:
    wav.setparams((2, 2, RATE, N, 'NONE', 'PCM'))
    wav.writeframes(np.rint(master*32767).astype('<i2').tobytes())
