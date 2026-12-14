// Offline, deterministic synth. No samples or network assets.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { voices, hits, frames, fps, stepSeconds } from '../src/drop/score.ts';
const sr = 48000,
  size = Math.round((sr * frames) / fps);
const L = new Float32Array(size),
  R = new Float32Array(size);
let seed = 71230;
const noise = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2147483648 - 1;
const { sin, PI, exp, tanh, min } = Math,
  tau = 2 * PI;
const osc = (x) => sin(tau * x);
function play(start, duration, gain, pan, fn) {
  const base = Math.round(start * sr);
  let prev = 0,
    low = 0;
  for (let i = 0; i < duration * sr && i + base < size; i++) {
    const t = i / sr,
      n = noise();
    low += 0.13 * (n - low);
    const sample = fn(t, t / duration, n - prev, low) * gain * min(1, i / 12, (duration - t) * 300);
    prev = n;
    L[base + i] += sample * (1 - pan);
    R[base + i] += sample * (1 + pan);
  }
}
function trigger({ step, pad: p, length, pitch: f, gain }) {
  const s = step * stepSeconds,
    d = length * stepSeconds;
  const hit = (dur, vol, fn, pan = 0) => play(s, dur, vol * gain, pan, fn);
  if (p === 0)
    hit(
      0.36,
      1.3,
      (t, u, h) =>
        tanh(2.5 * osc(48 * t + 2.8 * (1 - exp(-t * 63)) + 0.56 * (1 - exp(-t * 700)))) *
          exp(-10 * t) +
        0.27 * h * exp(-470 * t),
    );
  if (p === 1)
    hit(0.43, 1, (t, u, h, l) =>
      tanh(
        1.6 * osc(181 * t + 0.63 * (1 - exp(-85 * t))) * exp(-19 * t) +
          (0.5 * h + 3 * l) * exp(-12 * t),
      ),
    );
  if ([2, 3, 11].includes(p))
    hit(
      p === 11 ? 1.3 : p === 3 ? 0.22 : 0.065,
      p === 11 ? 0.2 : 0.155,
      (t, u, h) => exp(-5 * u) * (h + 0.36 * osc(6370 * t + 1.3 * osc(4511 * t))),
      p === 3 ? 0.34 : -0.22,
    );
  if (p === 4)
    hit(d, 0.72, (t) => tanh(1.65 * osc(f * t)) * min(1, (t % 0.4) * 10) * min(1, (d - t) * 20));
  if (p >= 5 && p <= 7) {
    for (const side of [-1, 1])
      hit(
        d,
        0.37,
        (t, u) => {
          const a = f * t * (1 + side * 0.006),
            w = 0.5 - 0.5 * osc(u * (p === 5 ? 2 : 0.75) + 0.25);
          const fm = osc(2 * a + (1 + w * 5) * osc(a * (p === 7 ? 5 : 2) + 0.7 * osc(3 * a)));
          return (
            tanh(2.5 * fm + 1.3 * osc(3 * a + 2 * w)) *
            (0.36 + 0.64 * w) *
            min(1, t * 24, (d - t) * 28)
          );
        },
        side * 0.52,
      );
  }
  if (p === 8)
    for (let j = 0; j < 3; j++)
      play(
        s + j * 0.011,
        0.25,
        0.64 * gain,
        j * 0.36 - 0.36,
        (t, u, h, l) => l * exp(-t * (j === 2 ? 18 : 110)) * 3,
      );
  if (p === 9 || p === 10)
    hit(
      0.23,
      0.46,
      (t, u, h) => exp(-30 * t) * (osc(t * 780 + 2 * osc(t * 1207)) + 0.25 * h),
      0.48,
    );
  if (p >= 12)
    for (const echo of [0, 1, 2])
      play(
        s + echo * 0.3,
        0.5,
        gain * 0.25 * 0.36 ** echo,
        echo % 2 ? 0.45 : -0.32,
        (t, u) =>
          exp(-11 * t) * (osc(f * t + 1.9 * exp(-16 * t) * osc(f * 2 * t)) + osc(f * 1.006 * t)),
      );
}
if (process.argv.includes('--kit')) {
  const samples = voices.map((name, pad) => {
    L.fill(0);
    R.fill(0);
    const event = hits.find((h) => h.pad === pad && h.step >= 224);
    trigger({ ...event, step: 0 });
    const length = Math.round(sr * Math.max(1.45, event.length * stepSeconds));
    for (const channel of [L, R])
      for (let i = 0; i < length; i++) channel[i] = 0.49 * tanh(channel[i] * 1.4);
    return { name, audio: encode(length).toString('base64') };
  });
  mkdirSync('out', { recursive: true });
  const template = readFileSync('scripts/pads.html', 'utf8');
  writeFileSync('out/Mezair-Pads.html', template.replace('/*SAMPLES*/', JSON.stringify(samples)));
  process.exit(0);
}
hits.forEach(trigger);
// Key switches, pressure sweeps and the Mesh interlude
for (const s of [
  0, 0.4, 0.8, 1.2, 1.6, 1.8, 2, 2.2, 2.4, 2.6, 3.1, 9.6, 12.8, 19.2, 22.3, 32, 32.4, 32.8, 33.2,
  35.2,
]) {
  play(
    s,
    0.16,
    0.7,
    noise() * 0.24,
    (t, u, h, l) => exp(-65 * t) * (h * 0.38 + osc(1030 * t) + 2 * l) + osc(152 * t) * exp(-32 * t),
  );
}
for (const s of [0, 9.6, 12.8, 16, 19.2, 35.2]) {
  play(s, 2.7, 0.64, 0, (t) => osc(43.65 * t + 1.8 * (1 - exp(-52 * t))) * exp(-2.7 * t));
  for (const k of [1, 2, 3, 6, 9])
    play(
      s,
      2.9,
      0.095,
      noise() * 0.8,
      (t) => osc(87.307 * k * t + 0.08 * osc(t * 2)) * exp(-t * 1.25) * min(1, t * 4),
    );
}
for (let i = 0; i < 180; i++)
  play(
    11.2 + i * 0.044,
    0.33,
    0.052,
    osc(i / 89 - 0.25) * 0.8,
    (t, u, h) => exp(-19 * t) * (osc([698, 1046, 1396, 1661, 2093][i % 5] * t) + 0.5 * h),
  );
for (const [s, d] of [
  [1.6, 1.6],
  [7.9, 1.7],
  [10, 2.8],
  [16, 3.2],
  [19.2, 2.8],
  [33.6, 1.6],
]) {
  for (const side of [-1, 1])
    play(
      s,
      d,
      0.32,
      side * 0.8,
      (t, u, h, l) => u * u * (l + 0.28 * osc((174 + side) * t * (1 + u * u)) + 0.095 * h),
    );
}
for (const c of [L, R]) {
  for (let i = 1; i < size; i++) {
    const t = i / sr;
    const gate = t < 9.6 ? min(1, (9.6 - t) * 120) : t >= 22 && t < 22.3 ? 0 : 1;
    c[i] = 0.49 * tanh(c[i] * 1.4) * gate * min(1, (size - i) / 24000);
  }
}
function encode(size) {
  const wav = Buffer.alloc(44 + 4 * size);
  wav.write('RIFF');
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  for (const [i, v] of [
    [16, 16],
    [20, 1],
    [22, 2],
    [24, sr],
    [28, 4 * sr],
    [32, 4],
    [34, 16],
    [40, size * 4],
  ])
    wav.writeUIntLE(v, i, [20, 22, 32, 34].includes(i) ? 2 : 4);
  wav.write('data', 36);
  for (let i = 0; i < size; i++) {
    wav.writeInt16LE(L[i] * 32767, 44 + 4 * i);
    wav.writeInt16LE(R[i] * 32767, 46 + 4 * i);
  }
  return wav;
}
writeFileSync('public/drop.wav', encode(size));
