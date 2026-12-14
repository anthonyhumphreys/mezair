// A step is a sixteenth. Every picture cue and audio transient shares this clock.
export const cuts = [
  { id: 'Drift', step: 5, root: 41.203, mesh: 6, sends: [11, 16, 22], notes: [0, 7, 12, 7] },
  { id: 'Loop', step: 6, root: 36.708, mesh: 6, sends: [11, 18, 22], notes: [0, 3, 7, 10] },
  { id: 'Private', step: 6, root: 43.654, mesh: 10, sends: [6, 15, 22], notes: [0, 1, 7, 1] },
  { id: 'Split', step: 5, root: 46.249, mesh: 6, sends: [11, 14, 22], notes: [12, 10, 7, 3] },
  { id: 'Assembly', step: 5, root: 38.891, mesh: 14, sends: [8, 19, 21, 22], notes: [0, 0, 7, 12] },
] as const;
export type Cut = (typeof cuts)[number];
// Measured on the decoded AAC exports to leave headroom on sharp transients.
export function gainDb(cut: Cut) {
  return cut.id === 'Split' ? -4.3 : cut.id === 'Assembly' ? -4.1 : -3;
}
export function makeScore(cut: Cut) {
  const { id, step, mesh } = cut;
  const bar = step * 16;
  const length = bar * 26;
  const sends = cut.sends.map((b) => b * bar - step);
  const events: { frame: number; pad: number; duration: number; gain: number; hz: number }[] = [];
  const keys = id === 'Split' ? [0, 3, -2, 5] : id === 'Private' ? [0, 1, 0, -2] : [0, 0, -2, 3];
  const bass = (b: number) => {
    // The recorded four-bar phrase loops under the acceptance checks.
    const source = id === 'Loop' && b >= 18 && b < 22 ? b - 4 : b;
    return cut.root * 2 ** ((source >= 22 ? 0 : keys[Math.floor(source / 2) % 4]) / 12);
  };
  for (let b = 0; b <= 24; b++) {
    const hz = bass(b);
    const hit = (pad: number, steps: number[], gain = 1, d = 1, f = hz) => {
      for (const j of steps)
        events.push({ frame: b * bar + j * step, pad, duration: (d * step) / 60, gain, hz: f });
    };
    const taps: Record<Cut['id'], number[]> = {
      Drift: [4, 20],
      Loop: [4, 13],
      Private: [4, 8, 20],
      Split: [16, 18],
      Assembly: [],
    };
    if (taps[id].includes(b + 1)) hit(10, [15], 0.86);
    const lift = sends.includes((b + 1) * bar - step);
    const drop = sends.includes(b * bar - step);
    if (b === 24) {
      hit(0, [0]);
      hit(4, [0], 0.93, 28);
      break;
    }
    if (lift) {
      hit(0, [0]);
      hit(4, [0], 0.84, 10);
      hit(1, [4, 6, 8, 9, 10, 11], 0.58);
      hit(9, [15]);
      continue;
    }
    const bridge = b === mesh || b === mesh + 1;
    const peak = drop || b >= 22 || b === 0 || b === 1 || b === 12 || b === 16;
    const power = peak ? 1 : bridge ? 0.52 : 0.76;
    const kicks =
      id === 'Loop'
        ? [0, 4, 8, 12]
        : id === 'Private'
          ? [0, 6, 11, 14]
          : id === 'Split'
            ? [0, 3, 7, 10, 14]
            : id === 'Assembly'
              ? [0, 3, 6, 10, 12]
              : [0, 2, 7, 10, 13];
    const back = id === 'Private' || (id === 'Drift' && b < 16) ? [8] : [4, 12];
    hit(0, peak || id === 'Loop' ? kicks : bridge ? [0] : [0, 6, 10], power);
    if (!bridge) {
      hit(1, back, power);
      hit(8, back, 0.55 * power);
    }
    hit(4, [0], power, 16);
    hit(2, peak ? [0, 2, 4, 6, 7, 8, 10, 12, 14, 15] : [2, 6, 10, 14], 0.58 * power);
    if (peak) {
      hit(11, [0], 0.8);
      hit(3, [2, 10], 0.62);
      hit(5 + (b % 3), [0], 0.98, 6);
      hit(7, [6], 0.83, 3, hz * 1.5);
      hit(6, [10], 0.92, 4, hz * 0.75);
      hit(5, [14], 0.82, 2);
    } else if (!bridge && b % 2 === 0) hit(7, [10], 0.63, 5);
    if (b === mesh + 2) hit(10, [4, 6, 8, 10, 12, 14], 0.53);
    if (id === 'Assembly' && b >= 2 && b < 14) hit(9, [0, 8], 0.66);
  }
  const kicks = events.filter((e) => e.pad === 0).map((e) => e.frame);
  function kick(frame: number) {
    let last = -80;
    for (const k of kicks) if (k <= frame) last = k;
    return Math.exp(-(frame - last) / 4);
  }
  return { events, length, sends, bar, bass, kick };
}
