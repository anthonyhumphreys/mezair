// Each film plays a different part on the same instruments.
export function pulseMix({ voice, music, drums, s }, cut, score) {
  const { exp, min } = Math;
  const { id, notes, step, mesh } = cut;
  const { bar, bass, sends } = score;
  for (let b = 0; b <= 24; b++) {
    const base = b * bar,
      root = bass(b);
    const chord = b >= 22 ? [0, 7, 12, 15] : id === 'Private' ? [0, 1, 7] : [0, 7, 10];
    if (b % 2 === 0 || sends.includes(base - step))
      for (const side of [-1, 1]) {
        for (const n of chord) {
          const f = root * 4 * 2 ** (n / 12) * (1 + side * 0.003);
          voice(
            music,
            base,
            bar / 30,
            0.069,
            side * 0.77,
            (t, u) =>
              min(t * 16, 1) *
              exp(-3.6 * u) *
              (s(f * t) + 0.34 * s(f * 2 * t) + 0.12 * s(f * 3 * t)),
          );
        }
      }
    if (b === 24) break;
    const layers =
      id === 'Loop'
        ? Math.min(4, 1 + Math.floor(b / 4))
        : id === 'Assembly'
          ? Math.min(4, 1 + Math.floor(b / 6))
          : 4;
    const stereo = id === 'Split' ? (b < 4 ? -0.72 : b < 11 ? 0.72 : 0) : 0;
    for (let j = 0; j < layers; j++) {
      if (id === 'Private' && b >= 6 && b < 10 && j > 0) continue;
      const n = notes[(j + (b % 2 === 1 ? 2 : 0)) % 4];
      const f = root * 8 * 2 ** (n / 12);
      const start =
        base +
        step *
          (id === 'Split' ? [0, 3, 6, 10] : id === 'Private' ? [0, 2, 8, 10] : [0, 4, 8, 12])[j];
      for (const echo of [0, 3, 6]) {
        const pan = stereo || (j % 2 ? 1 : -1) * (echo === 3 ? -0.69 : 0.45);
        voice(
          music,
          start + echo * step,
          0.67,
          0.225 * 0.35 ** (echo / 3),
          pan,
          (t) =>
            exp(-t * (id === 'Split' ? 6 : 10)) *
            (s(f * t + 0.31 * exp(-15 * t) * s(f * 3 * t)) + 0.24 * s(2 * f * t)),
        );
      }
    }
    if (id === 'Split' && (b < 4 || b >= 18)) {
      // Pad strikes under the left hand. The right hand answers on keys.
      for (let j = 0; j < 8; j++) {
        const f = root * 4 * 2 ** (notes[j % 4] / 12);
        voice(
          drums,
          base + j * step * 2,
          0.19,
          0.38,
          -0.64,
          (t, u, h) => exp(-21 * t) * (s(f * t + 1.18 * (1 - exp(-52 * t))) + 0.09 * h),
        );
      }
    }
    if (id === 'Drift') {
      // A second clock creeps 100 ms ahead until the absolute-time fix.
      for (let beat = 0; beat < 4; beat++) {
        const offset = b >= 16 ? 0 : Math.min(6, Math.floor((b * 4 + beat) / 3));
        const frame = base + beat * step * 4 - offset;
        voice(drums, frame, 0.13, 0.42, 0.39, (t, u, h) => exp(-49 * t) * (s(1190 * t) + 0.28 * h));
      }
    }
    if (id === 'Assembly' || (id === 'Loop' && b >= 12)) {
      for (const j of [0, 3, 6, 8, 11, 14]) {
        const f = [402, 604, 803, 1004][id === 'Loop' ? (b - 10) % 4 : Math.floor(b / 4) % 4];
        voice(
          drums,
          base + j * step,
          0.18,
          0.24,
          j % 2 ? -0.55 : 0.55,
          (t, u, h) => exp(-30 * t) * (s(f * t + 0.55 * s(2.76 * f * t)) + 0.33 * h),
        );
      }
    }
    if (b === mesh || sends.includes((b + 1) * bar - step) || b === 23) {
      const dur = (bar - (b === mesh || b === 23 ? 0 : 4 * step)) / 60;
      for (const side of [-1, 1])
        voice(
          music,
          base,
          dur,
          0.28,
          side * 0.77,
          (t, u, h, l) => u * u * (l + 0.11 * h + 0.31 * s((root * 4 + side) * t * (1 + u * u))),
        );
    }
  }
  for (const end of [...sends.map((x) => x + step), 24 * bar]) {
    const f = bass(end / bar);
    for (const ratio of [4, 6, 8, 12])
      voice(
        music,
        end,
        1.75,
        0.14,
        ratio === 6 ? 0.55 : -0.28,
        (t) => exp(-2.85 * t) * s(f * ratio * t + 0.27 * s(f * 2 * t)),
      );
  }
}
