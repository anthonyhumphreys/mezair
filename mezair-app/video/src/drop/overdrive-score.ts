// 180 BPM at 60 fps. Five frames per sixteenth, no rounding at edit points.
export const barFrames = 80;
export const length = 26 * barFrames;
export const events: { frame: number; pad: number; duration: number; hz: number; gain: number }[] =
  [];
for (let bar = 0; bar < 25; bar++) {
  const root = [41.203, 41.203, 43.654, 36.708, 41.203, 48.999, 41.203, 32.703][bar % 8];
  const add = (pad: number, steps: number[], gain = 1, duration = 1, hz = root) => {
    for (const n of steps)
      events.push({ frame: bar * 80 + n * 5, pad, duration: duration / 12, hz, gain });
  };
  if (bar === 24) {
    add(0, [0]);
    add(4, [0], 0.88, 20, 41.203);
    continue;
  }
  if (bar === 0) {
    add(0, [0, 6, 10, 12]);
    add(5, [0, 6], 0.84, 5);
    add(1, [8]);
    continue;
  }
  if (bar === 1) {
    add(9, [0, 2, 4, 6, 8, 10, 12, 14, 15]);
    continue;
  }
  if (bar === 13) {
    add(1, [0, 2, 4, 5, 6, 7, 8, 9], 0.54);
    add(9, [15]);
    continue;
  }
  if (bar === 18) {
    add(9, [0]);
    add(0, [4, 7, 10, 12, 14]);
    add(7, [4], 1, 11, 36.708);
    add(4, [4], 1, 12, 36.708);
    continue;
  }
  const fast = bar >= 19 || bar === 4 || bar === 5;
  const main = bar >= 14;
  const tunnel = bar >= 6 && bar < 12;
  const gain = tunnel ? 0.63 : 1;
  const kicks = fast
    ? bar % 2
      ? [0, 3, 10]
      : [0, 7, 10, 15]
    : tunnel
      ? [0, 6]
      : bar % 2
        ? [0, 3, 7, 11, 14]
        : [0, 6, 10, 11, 14];
  add(0, kicks, gain);
  add(1, fast ? [4, 12] : [8], gain);
  add(8, fast ? [4, 12] : [8], gain * 0.65);
  add(2, [0, 2, 4, 6, 8, 10, 12, 14], gain * 0.74);
  if (fast || main) add(2, [1, 3, 5, 7, 9, 11, 13, 15], 0.43);
  add(3, [2, 10], gain * 0.8);
  if ([2, 4, 8, 14, 19, 21].includes(bar)) add(11, [0], 0.9);
  if (bar % 2) add(10, [3, 13], 0.43);
  if ([5, 11, 12, 17, 23].includes(bar)) add(1, [12, 13, 14, 15], 0.59);
  if (bar === 12) continue;
  add(4, [0], gain, 16);
  if (!tunnel) {
    add(5 + (bar % 3), [0], gain, bar % 2 ? 3 : 6);
    add(6, [6], 0.86, 3, root * 1.5);
    add(7, [10], 0.95, bar % 2 ? 5 : 2);
    if (bar % 2 === 0) add(5, [12, 14], 0.88, 2, root * 0.75);
  }
  const hook = bar % 2 ? [2, 1, 0, 3] : [0, 0, 1, 3];
  hook.forEach((n, i) =>
    add(12 + n, [[0, 3, 6, 11][i]], tunnel ? 0.88 : 0.52, 2, [329.63, 392, 369.99, 293.66][n]),
  );
}
export function impact(frame: number, pad: number) {
  let last = -1000;
  for (const e of events) if (e.pad === pad && e.frame <= frame) last = Math.max(last, e.frame);
  return Math.exp(-(frame - last) / 4);
}
