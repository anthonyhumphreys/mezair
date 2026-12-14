import { bar, root, motif, drops, pickups } from '../src/blackout/score.ts';

export function blackoutMix({ voice, drums, music, s }) {
  const { min, exp, tanh, PI } = Math;
  const tone = (frame, f, vol, pan, decay = 7) => {
    for (const lag of [0, 18, 36, 54]) {
      voice(
        music,
        frame + lag,
        1.7,
        vol * 0.38 ** (lag / 18),
        lag % 36 ? -pan : pan,
        (t, u) =>
          exp(-decay * t) *
          (s(f * t + 0.38 * exp(-19 * t) * s(f * 2 * t)) +
            0.31 * s(2.01 * f * t) +
            0.15 * s(3.02 * f * t)),
      );
    }
  };
  const saw = (x) => 2 * (x - Math.floor(x + 0.5));
  for (let b = 0; b <= 62; b++) {
    if (b === 3) continue;
    const f = b * bar,
      bass = b === 62 ? root(0) : root(b);
    const show = b >= 56 && b < 62;
    const hush = b === 50 || b === 51;
    const fast = show || [2, 8, 16, 17, 26, 27, 28, 32, 44, 45].includes(b);
    // A descending three-note reply becomes the complete eight-note hook.
    if (!hush && b < 62) {
      const pattern = show ? [0, 3, 6, 8, 10, 12, 14, 15] : fast ? [0, 3, 6, 10, 12] : [0, 6, 10];
      const pan = b === 22 || b === 23 ? -0.65 : b === 24 || b === 25 ? 0.65 : 0;
      pattern.forEach((n, i) => {
        const pitch = motif[(i + (b % 2 ? 3 : 0)) % 8];
        tone(
          f + n * 6,
          bass * 8 * 2 ** (pitch / 12),
          show ? 0.205 : 0.176,
          pan || (i % 2 ? 0.43 : -0.43),
          fast ? 8 : 5.9,
        );
      });
    }
    if (b === 8 || b === 32) {
      tone(f + 48, 587.33, 0.48, 0.43, 5);
      tone(f + 108, b === 8 ? 146.83 : 880, 0.53, 0.39, 4);
    }
    if (hush) {
      // Almost empty at the decision. The human gets the last beat.
      tone(f, 293.665, 0.26, 0, 3.6);
      continue;
    }
    // Detuned stereo chord bed with a slow attack. Bass stays mono.
    const voices = b === 62 ? [0, 3, 7, 14] : [0, 7, 12];
    if (b % 2 === 0 || show)
      for (const side of [-1, 1])
        for (const n of voices) {
          const freq = bass * 4 * 2 ** (n / 12) * (1 + side * 0.0037);
          voice(
            music,
            f,
            show ? 1.6 : 3.15,
            show ? 0.08 : 0.066,
            side * 0.71,
            (t, u) =>
              min(1, 9 * t) *
              exp(-2.9 * u) *
              (s(freq * t) + 0.32 * s(2 * freq * t) + 0.19 * s(3 * freq * t)),
          );
        }
    if (b >= 36 && b < 39) {
      // Each member of Council gets its own pitch and stereo position.
      const j = b - 36;
      tone(f, 293.665 * 2 ** ([0, 3, 7][j] / 12), 0.48, (j - 1) * 0.77, 2.7);
    }
    if (show || b === 1 || b === 2 || b === 44 || b === 45) {
      for (const side of [-1, 1]) {
        for (const [step, n, d] of [
          [0, 12, 3],
          [3, 10, 3],
          [6, 7, 4],
          [10, 3, 2],
          [12, 7, 4],
        ]) {
          const freq = bass * 8 * 2 ** (n / 12);
          let low = 0;
          voice(music, f + 6 * step, d / 10, show ? 0.185 : 0.095, side * 0.72, (t, u) => {
            const p = freq * t;
            const x =
              saw(p * (1 + side * 0.006)) +
              saw(p * (1 - side * 0.012)) * 0.56 +
              0.42 * saw(0.5 * p);
            low += (0.11 + 0.37 * (1 - u)) * (x - low);
            return tanh(low * 1.6) * min(1, 65 * t, (1 - u) * 12);
          });
        }
      }
    }
    if (drops.includes(b)) {
      voice(
        drums,
        f,
        0.76,
        0.5,
        0,
        (t, u, h, l) => exp(-7 * t) * (s(87 * t + 1.6 * (1 - exp(-75 * t))) + l * 1.8 + 0.11 * h),
      );
      for (const k of [2, 4, 6, 8])
        voice(
          music,
          f,
          1.9,
          0.14,
          k % 4 ? 0.53 : -0.53,
          (t) => exp(-3 * t) * s(bass * k * t + 0.21 * s(t * 2)),
        );
    }
    if (
      pickups.includes(f + bar - 6) ||
      [3, 6, 8, 10, 12, 18, 20, 28, 30, 32, 34, 39, 41, 46, 50, 52, 62].includes(b + 1)
    ) {
      const duration = pickups.includes(f + bar - 6) ? 1.2 : 1.6;
      for (const side of [-1, 1])
        voice(
          music,
          f,
          duration,
          0.29,
          side * 0.75,
          (t, u, h, l) =>
            u * u * (l + 0.14 * h + 0.25 * s((bass * 4 + side * 1.2) * t * (1 + u * u))),
        );
    }
    if (show || b < 3)
      for (const side of [-1, 1]) {
        // The arena breathes as the beams sweep. Filtered noise fills the space behind the lead.
        let z = 0;
        voice(music, f, 1.6, 0.118, side * 0.83, (t, u, h, l) => {
          z += 0.18 * (l - z);
          return (z * 2.6 + 0.16 * l) * (0.5 + 0.5 * Math.sin(PI * u));
        });
      }
  }
}
