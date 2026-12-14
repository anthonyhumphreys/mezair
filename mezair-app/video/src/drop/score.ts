// Sixteenth-note grid shared by the stereo mix and the physical pad rig.
export const fps = 60;
export const stepSeconds = 60 / 150 / 4;
export const frames = Math.round(24 * 16 * stepSeconds * fps);
export const voices = [
  'KICK',
  'SNARE',
  'CLOSED',
  'OPEN',
  'SUB',
  'GROWL',
  'REESE',
  'FM',
  'CLAP',
  'RIM',
  'METAL',
  'CRASH',
  'F',
  'A♭',
  'E♭',
  'C',
];
export const hits: { step: number; pad: number; length: number; pitch: number; gain: number }[] =
  [];
for (const bar of [2, 3, 4, 5, 14, 15, 16, 17, 18, 19, 20, 21]) {
  const big = bar >= 14;
  const fill = bar === 5 || bar === 19;
  const root = [43.654, 43.654, 51.913, 38.891][bar % 4];
  function add(pad: number, steps: number[], gain = 1, length = 1, pitch = root) {
    for (const s of steps) hits.push({ step: bar * 16 + s, pad, gain, length, pitch });
  }
  add(0, bar % 2 ? [0, 5, 10, 11.5] : [0, 6, 11]);
  add(1, [8]);
  add(8, [8.15], 0.65);
  add(2, [0, 2, 4, 6, 8, 10, 12, 14], 0.62);
  add(3, [2, 10], 0.7);
  if (bar % 2) add(9, [3, 7, 13], 0.6);
  if (big || bar > 2) add(2, [1, 5, 7, 11, 13, 15], 0.34);
  if (fill) add(1, [12, 13, 14, 14.5, 15, 15.5], 0.55);
  if (bar === 14 || bar === 2 || bar === 18) add(11, [0], 0.85);
  add(4, [0], big ? 1 : 0.68, 16);
  if (big) {
    add(5 + (bar % 3), [0], 0.94, bar % 2 ? 5 : 6);
    add(7, [6], 0.84, 2, root * 1.5);
    add(6, [9], 0.82, 3);
    if (!fill) add(5, [12, 14], 0.86, 2, root * 0.75);
    add(10, [4, 11], 0.58);
  }
  const notes = bar % 2 ? [3, 2, 0, 1] : [0, 3, 1, 2];
  notes.forEach((n, i) =>
    add(12 + n, [[0, 3, 6, 10][i]], big ? 0.58 : 0.83, 2, [349.23, 415.3, 311.13, 523.25][n]),
  );
}
