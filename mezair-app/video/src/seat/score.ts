// The two requests are an eighth apart. They resolve together on the merge.
export const length = 2880;
export const sends = [1035, 1755, 2555];
export const events: { frame: number; pad: number; duration: number; gain: number; hz: number }[] =
  [];
for (let b = 0; b <= 34; b++) {
  const root = [46.249, 46.249, 41.203, 34.648, 46.249, 51.913, 41.203, 43.654][b % 8];
  function hit(pad: number, steps: number[], gain = 1, n = 1, hz = root) {
    for (const step of steps)
      events.push({ frame: b * 80 + 5 * step, pad, duration: n / 12, gain, hz });
  }
  if (b === 34) {
    hit(0, [0]);
    hit(4, [0], 1, 20);
    break;
  }
  if ([12, 21, 31].includes(b)) {
    hit(1, [0, 2, 4, 5, 6, 7, 8, 9, 10], 0.63);
    hit(9, [15]);
    continue;
  }
  const loud = b < 4 || [8, 9, 13, 14, 22, 23, 24, 32, 33].includes(b);
  const rush = [3, 9, 14, 23, 24, 32, 33].includes(b);
  const g = loud ? 1 : 0.68;
  hit(0, rush ? [0, 3, 7, 10, 15] : loud ? [0, 2, 6, 10, 13] : [0, 6, 11], g);
  hit(1, rush ? [4, 12] : [8], g);
  hit(8, rush ? [4, 12] : [8], 0.6 * g);
  hit(4, [0], g, 16);
  hit(2, [0, 2, 4, 6, 8, 10, 12, 14], 0.57 * g);
  hit(3, [2, 10], 0.67 * g);
  if ([0, 2, 8, 13, 18, 22, 26, 32].includes(b)) hit(11, [0], 0.84);
  if (loud) {
    hit(5 + (b % 3), [0], 0.96, 6);
    hit(7, [6], 0.86, 2, root * 1.5);
    hit(6, [9], 0.89, 4, root * 0.75);
    hit(5, [13], 0.82, 3);
    hit(2, [1, 5, 7, 9, 11, 13, 15], 0.45);
  }
  if ([7, 11, 17, 20, 25, 30].includes(b)) hit(1, [12, 13, 14, 15], 0.51);
  if ([4, 11, 20].includes(b)) hit(9, [0, 2, 4, 6, 8, 10, 12, 14], 0.64);
}
export function kick(f: number) {
  let last = -100;
  for (const e of events) if (!e.pad && e.frame <= f) last = Math.max(e.frame, last);
  return Math.exp(-(f - last) / 4.5);
}
