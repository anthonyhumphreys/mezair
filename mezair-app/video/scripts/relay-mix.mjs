// Additional instruments for Relay. The low end stays centered while the plucks,
// metallic tails and high strings move between the machines.
export function relayMix({ voice, music, drums, events, s, random }) {
  const { exp, min, sin, PI } = Math;
  for (const e of events) {
    const { frame, hz, gain } = e;
    if (e.pad >= 12) {
      const side = frame >= 1760 ? (e.pad % 2 ? 1 : -1) : Math.floor(frame / 80) % 2 ? 1 : -1;
      for (const [delay, level, pan] of [
        [0, 0.23, 0.73],
        [10, 0.095, -0.82],
        [25, 0.066, 0.45],
        [40, 0.04, -0.6],
      ]) {
        voice(music, frame + delay, 0.69, level * gain, side * pan, (t) => {
          const a = hz * t;
          return (
            min(1, 270 * t) *
            exp(-9 * t) *
            (s(a + 0.28 * exp(-24 * t) * s(3 * a)) + 0.48 * s(2.004 * a) + 0.15 * s(4.01 * a))
          );
        });
      }
    }
    if (e.pad === 1 && frame >= 1760) {
      voice(drums, frame + 1, 0.38, 0.27, 0.48, (t, u, h, l) => exp(-13 * t) * (h * 0.13 + 2 * l));
    }
  }
  for (const bar of [
    1, 2, 5, 7, 8, 9, 10, 11, 13, 14, 15, 16, 17, 18, 19, 20, 22, 23, 24, 25, 26, 27, 28,
  ]) {
    const chord = [
      [174.61, 261.63, 415.3],
      [155.56, 233.08, 349.23],
      [207.65, 311.13, 392],
      [130.81, 196, 311.13],
    ][bar % 4];
    for (const note of chord)
      for (const side of [-1, 1]) {
        const f = note * (1 + side * 0.004),
          phase = random();
        voice(music, bar * 80, bar === 28 ? 2.55 : 1.5, 0.073, side * 0.86, (t, u) => {
          const a = t * f + phase;
          const shape = bar === 28 ? exp(-3 * u) : min(1, t * 12) * sin(PI * u) ** 0.6;
          return shape * (s(a) + 0.46 * s(2 * a) + 0.24 * s(3 * a) + 0.13 * s(4 * a));
        });
      }
  }
  for (const [a, b] of [
    [190, 240],
    [350, 400],
    [485, 560],
    [840, 1018],
    [1210, 1280],
    [1530, 1600],
    [1600, 1738],
    [1860, 1920],
    [2160, 2240],
  ]) {
    for (const side of [-1, 1])
      voice(
        music,
        a,
        (b - a) / 60,
        0.31,
        0.8 * side,
        (t, u, h, l) => u * u * (l + 0.09 * h + 0.32 * s((174 + side) * t * (1 + u ** 3))),
      );
  }
  // Short pitched echo across the snapshot cut.
  for (let i = 0; i < 6; i++) {
    voice(
      music,
      1420 + i * 10,
      0.19,
      0.22,
      -0.88 + i * 0.35,
      (t) => exp(-19 * t) * s(349.23 * (1 + i / 5) * t + 0.16 * s(1396 * t)),
    );
  }
  for (const [frame, pan] of [
    [400, -0.74],
    [480, 0.74],
    [720, 0],
    [1035, 0],
    [1400, -0.42],
    [1560, 0.5],
    [1755, 0],
    [2240, 0],
  ]) {
    voice(
      drums,
      frame,
      0.12,
      0.54,
      pan,
      (t, u, h) => exp(-58 * t) * (s(t * 1450) + 0.24 * h + s(t * 330)),
    );
    for (const ratio of [1, 1.5, 2])
      voice(music, frame, 0.73, 0.12, -pan, (t) => exp(-6 * t) * s(698.46 * t * ratio));
  }
}
