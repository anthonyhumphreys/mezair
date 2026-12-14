export function seatMix({ drums, music, voice, s }) {
  const { exp, min } = Math;
  // Stereo pairs answer each other, then collapse to a single center hit.
  for (let bar = 0; bar <= 34; bar++) {
    const base = bar * 80;
    const hz = [369.99, 369.99, 329.63, 277.18, 369.99, 415.3, 329.63, 349.23][bar % 8];
    for (const side of [-1, 1]) {
      const pan = bar >= 32 ? 0 : side * 0.67;
      const start = base + (side === 1 && bar < 32 ? 10 : 0);
      for (const echo of [0, 15, 30])
        voice(
          music,
          start + echo,
          0.59,
          0.21 * 0.42 ** (echo / 15),
          echo === 15 ? -pan : pan,
          (t) =>
            exp(-9 * t) * (s(hz * t + 0.38 * exp(-19 * t) * s(3 * hz * t)) + 0.3 * s(2 * hz * t)),
        );
      if ([0, 2, 5, 8, 13, 17, 22, 24, 28, 30, 32, 34].includes(bar)) {
        for (const k of [1, 1.5, 2.38]) {
          const note = (hz * k * (1 + side * 0.004)) / 4;
          voice(
            music,
            base,
            bar === 34 ? 2.58 : 1.65,
            0.094,
            side * 0.63,
            (t, u) =>
              min(1, t * 40) *
              exp(-3.6 * u) *
              (s(note * t) + 0.4 * s(note * 2 * t) + 0.2 * s(note * 3 * t)),
          );
        }
      }
    }
  }
  for (const frame of [160, 240, 1040, 1080, 1920, 1960, 2560]) {
    const pan = frame >= 2560 ? 0 : frame % 160 === 0 ? -0.55 : 0.55;
    voice(
      drums,
      frame,
      0.18,
      0.78,
      pan,
      (t, u, h, l) => exp(-38 * t) * (s(201 * t + 0.34 * s(717 * t)) + h * 0.32 + l),
    );
    voice(music, frame, 0.47, 0.18, pan, (t) => exp(-9 * t) * s((frame < 1920 ? 932 : 1108) * t));
  }
  for (const end of [
    160, 320, 640, 800, 1018, 1200, 1360, 1440, 1738, 1920, 2080, 2400, 2538, 2720,
  ]) {
    for (const side of [-1, 1])
      voice(
        music,
        end - 80,
        80 / 60,
        0.29,
        side * 0.74,
        (t, u, h, l) => u * u * (l + 0.11 * h + 0.26 * s((185 + side) * t * (1 + u * u))),
      );
  }
}
