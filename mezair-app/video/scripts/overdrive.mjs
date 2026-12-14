// Stereo drum and synth buses. The bass compressor is keyed by the actual kick sequence.
import { writeFileSync } from 'node:fs';
import * as overdrive from '../src/drop/overdrive-score.ts';
import * as relay from '../src/relay/score.ts';
import { relayMix } from './relay-mix.mjs';
import * as seat from '../src/seat/score.ts';
import { seatMix } from './seat-mix.mjs';
import { cuts, makeScore } from '../src/pulse/score.ts';
import { pulseMix } from './pulse-mix.mjs';
import * as blackout from '../src/blackout/score.ts';
import { blackoutMix } from './blackout-mix.mjs';
const arena = process.argv.includes('--blackout');
const cut = cuts.find((c) => process.argv.includes('--' + c.id));
const pulse = cut && makeScore(cut);
const race = process.argv.includes('--seat');
const remix = process.argv.includes('--relay');
const { events, length } = arena ? blackout : (pulse ?? (race ? seat : remix ? relay : overdrive));
const rate = 48000,
  N = length * 800;
const bus = () => [new Float32Array(N), new Float32Array(N)];
const drums = bus(),
  music = bus(),
  duck = new Float32Array(N).fill(1);
let seed = 871;
const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2147483648 - 1;
const { sin, PI, exp, min, max, tanh } = Math;
const s = (x) => sin(2 * PI * x);
function voice(out, frame, dur, gain, pan, wave) {
  const start = frame * 800;
  let z = 0,
    lp = 0;
  for (let i = 0; i < dur * rate && i + start < N; i++) {
    const t = i / rate,
      n = random();
    lp += 0.21 * (n - lp);
    const a = wave(t, t / dur, n - z, lp) * min(1, i / 16, (dur - t) * 310) * gain;
    z = n;
    out[0][start + i] += a * (1 - pan);
    out[1][start + i] += a * (1 + pan);
  }
}
for (const { frame, pad: p, duration: d, hz: f, gain: g } of events) {
  const hit = (dur, level, fn, pan = 0) => voice(drums, frame, dur, level * g, pan, fn);
  if (p === 0) {
    for (let i = 0; i < 10560 && frame * 800 + i < N; i++)
      duck[frame * 800 + i] = min(duck[frame * 800 + i], 0.09 + 0.91 * (i / 10560) ** 1.6);
    hit(0.38, 1.28, (t, u, h) => {
      const a = 46 * t + 3.4 * (1 - exp(-50 * t)) + 0.71 * (1 - exp(-510 * t));
      return tanh(2.25 * s(a) + 0.28 * s(2 * a)) * exp(-7.9 * t) + 0.22 * h * exp(-430 * t);
    });
    hit(0.09, 0.43, (t) => s(132 * t + 0.45 * s(270 * t)) * exp(-62 * t));
  }
  if (p === 1) {
    hit(0.36, 0.95, (t, u, h, l) =>
      tanh(
        2.3 * s(177 * t + 0.92 * (1 - exp(-130 * t))) * exp(-18 * t) +
          (0.42 * h + 2.1 * l) * exp(-11 * t),
      ),
    );
    for (const side of [-1, 1])
      hit(
        0.45,
        0.32,
        (t, u, h, l) => (l * 2 + 0.17 * h) * exp(-9 * t) * min(1, t * 70),
        side * 0.8,
      );
  }
  if ([2, 3, 11].includes(p))
    hit(
      p === 11 ? 1.05 : p === 2 ? 0.064 : 0.24,
      p === 11 ? 0.17 : 0.145,
      (t, u, h) => exp(-5 * u) * (h + 0.25 * s(6921 * t + 1.3 * s(3510 * t))),
      p === 2 ? -0.27 : 0.34,
    );
  if (p === 8)
    for (let j = 0; j < 3; j++)
      voice(
        drums,
        frame + j,
        0.28,
        g * 0.44,
        j * 0.55 - 0.55,
        (t, u, h, l) => l * exp(-t * (j === 2 ? 16 : 77)) * 3,
      );
  if (p === 9 || p === 10)
    hit(
      0.16,
      0.55,
      (t, u, h, l) =>
        exp(-54 * t) * (l * 2 + 0.35 * h + s(1260 * t + 0.3 * s(1910 * t))) +
        s(172 * t) * exp(-31 * t),
      p === 10 ? 0.34 : 0,
    );
  if (p === 4)
    voice(
      music,
      frame,
      d,
      0.78 * g,
      0,
      (t, u) =>
        tanh(1.42 * s(f * t) + 0.17 * s(2 * f * t)) *
        min(1, (d - t) * 27) *
        (frame === length - 160 ? exp(-2 * t) : 1),
    );
  if (p >= 5 && p <= 7) {
    // Detuned FM pair through a moving resonant filter. Remove the lows to leave room for the sub.
    for (const side of [-1, 1]) {
      let low = 0,
        band = 0,
        floor = 0;
      voice(music, frame, d, 0.34 * g, side * 0.54, (t, u) => {
        const a = f * t * (1 + side * 0.004),
          v = 0.5 + 0.5 * s((p === 5 ? 1 : p === 6 ? 2 : 1.5) * u + 0.18);
        const x = tanh(
          2.1 * s(2 * a + (0.2 + 1.1 * v) * s((p === 7 ? 5 : 3) * a + 0.17 * s(2 * a))) +
            0.85 * s(3 * a),
        );
        const cutoff = 0.035 + 0.38 * v * v;
        low += cutoff * band;
        band += cutoff * (x - low - 0.44 * band);
        floor += 0.016 * (low - floor);
        return (
          tanh((low - floor) * 1.9 + 0.4 * band) * (0.52 + 0.48 * v) * min(1, t * 120, (d - t) * 52)
        );
      });
    }
  }
  if (!remix && p >= 12)
    for (const delay of [0, 15, 30])
      voice(
        music,
        frame + delay,
        0.54,
        g * 0.27 * 0.4 ** (delay / 15),
        delay === 15 ? 0.64 : -0.41,
        (t) => exp(-10 * t) * (s(f * t + 0.47 * exp(-22 * t) * s(2 * f * t)) + s(f * 1.005 * t)),
      );
}
if (arena) blackoutMix({ voice, music, drums, s });
else if (pulse) pulseMix({ voice, music, drums, s }, cut, pulse);
else if (race) seatMix({ voice, music, drums, s });
else if (remix) relayMix({ voice, music, drums, events, s, random });
else {
  // Reverse air, tension risers and the long tail behind the wordmark.
  for (const [start, end] of [
    [80, 160],
    [400, 480],
    [560, 640],
    [800, 960],
    [960, 1090],
    [1320, 1440],
    [1760, 1920],
  ]) {
    for (const side of [-1, 1])
      voice(
        music,
        start,
        (end - start) / 60,
        0.28,
        side * 0.78,
        (t, u, h, l) => u * u * (l + 0.08 * h + 0.34 * s((164 + side) * t * (1 + u * u))),
      );
  }
  for (const frame of [480, 640, 960, 1920])
    for (const k of [1, 2, 3, 5, 8])
      voice(
        music,
        frame,
        2.55,
        0.14,
        random() * 0.7,
        (t) => s(82.407 * k * t + 0.06 * s(t * 2)) * exp(-1.68 * t),
      );
}
const wav = Buffer.alloc(44 + N * 4);
wav.write('RIFF');
wav.writeUInt32LE(wav.length - 8, 4);
wav.write('WAVEfmt ', 8);
for (const [i, v] of [
  [16, 16],
  [20, 1],
  [22, 2],
  [24, rate],
  [28, 4 * rate],
  [32, 4],
  [34, 16],
  [40, N * 4],
])
  wav.writeUIntLE(v, i, [20, 22, 32, 34].includes(i) ? 2 : 4);
wav.write('data', 36);
for (let ch = 0; ch < 2; ch++) {
  let dc = 0;
  for (let i = 0; i < N; i++) {
    const frame = i / 800;
    const stop = arena
      ? blackout.gate(frame)
      : race || pulse
        ? (pulse ?? seat).sends.reduce(
            (v, send) => (frame < send ? min(v, max(0, (send - 17 - frame) / 2)) : v),
            1,
          )
        : remix
          ? frame < 1035
            ? min(1, max(0, (1018 - frame) / 2))
            : frame < 1755
              ? min(1, max(0, (1738 - frame) / 2))
              : 1
          : frame < 1115
            ? min(1, max(0, (1092 - frame) / 2))
            : frame < 1440
              ? min(1, (1440 - frame) / 2)
              : 1;
    const mix = drums[ch][i] + music[ch][i] * duck[i];
    dc += 0.0017 * (mix - dc);
    const out = 0.76 * tanh((mix - dc) * 1.22) * stop * min(1, (N - i) / 26000);
    wav.writeInt16LE(out * 32767, 44 + i * 4 + ch * 2);
  }
}
writeFileSync(
  arena
    ? 'public/blackout.wav'
    : cut
      ? 'public/pulse-' + cut.id + '.wav'
      : race
        ? 'public/seat.wav'
        : remix
          ? 'public/relay.wav'
          : 'public/overdrive.wav',
  wav,
);
