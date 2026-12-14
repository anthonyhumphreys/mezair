// 150 BPM. Each bar = 96 frames = 76,800 stereo samples at 48 kHz.
export const bar = 96,
  length = 64 * bar;
export const pickups = [16, 22, 24, 26, 36, 44, 48, 54, 56].map((b) => b * bar - 6);
export const events: { frame: number; pad: number; duration: number; gain: number; hz: number }[] =
  [];
export const root = (b: number) => 36.7081 * 2 ** ([0, 0, -2, -2, 3, 3, -4, -4][b % 8] / 12);
export const motif = [0, 7, 10, 12, 15, 12, 7, 3];
export const drops = [0, 2, 8, 16, 22, 24, 26, 28, 32, 36, 39, 44, 48, 54, 56, 58, 60, 62];
for (let b = 0; b <= 62; b++) {
  const hz = root(b);
  if (b === 8 || b === 32) {
    add(10, [8], 1.25);
    add(9, [18], 1.45);
  }
  if (b === 5) add(10, [15], 0.8);
  if (b === 19) add(10, [8], 0.86);
  function add(pad: number, grid: number[], gain = 1, n = 1, pitch = hz) {
    for (const step of grid)
      events.push({ frame: b * bar + step * 6, pad, gain, hz: pitch, duration: n / 10 });
  }
  const heavy = (b >= 16 && b < 19) || (b >= 26 && b < 30) || (b >= 44 && b < 46) || b >= 56;
  const solo = b === 3 || b === 50 || b === 51;
  const build = pickups.includes((b + 1) * bar - 6);
  const accent = drops.includes(b);
  if (b === 62) {
    add(0, [0]);
    add(4, [0], 0.9, 26, 36.7081);
    add(11, [0], 0.68);
    break;
  }
  if (b === 3) continue;
  if (solo) {
    add(9, b === 50 ? [0] : [0, 4, 8], 0.75);
    continue;
  }
  if (accent) add(11, [0], 0.8);
  if (build) {
    add(0, [0, 6], 0.92);
    add(4, [0], 0.82, 10);
    add(1, b === 55 ? [0, 2, 4, 5, 6, 7, 8, 9, 10] : [4, 6, 8, 9, 10], 0.56);
    add(9, [15]);
    continue;
  }
  if (
    b < 3 ||
    b === 4 ||
    b === 5 ||
    b === 10 ||
    b === 11 ||
    b === 20 ||
    b === 34 ||
    b === 46 ||
    b === 52 ||
    b === 54
  ) {
    add(0, b === 2 ? [0, 4, 8, 12] : [0, 10], 0.94);
    add(4, [0], 0.85, 15);
    add(2, [0, 2, 6, 8, 10, 14], 0.36);
    if (b < 3) add(5, [0], 0.68, 7);
    continue;
  }
  const finale = b >= 56;
  const drums = finale
    ? [0, 4, 8, 12]
    : heavy
      ? b % 2
        ? [0, 3, 7, 10, 13]
        : [0, 2, 6, 11, 14]
      : [0, 6, 10];
  const back = finale || (b >= 36 && b < 39) ? [4, 12] : [8];
  add(0, drums, heavy ? 1 : 0.88);
  add(1, back, heavy ? 0.98 : 0.81);
  add(8, back, 0.48);
  add(4, [0], heavy ? 1 : 0.83, 16);
  add(2, heavy ? [0, 2, 4, 6, 7, 8, 10, 12, 14, 15] : [2, 6, 10, 14], 0.6);
  add(3, [2, 10], 0.68);
  if (heavy) {
    add(5 + (b % 3), [0], 0.89, 6);
    add(7, [6], 0.88, 3, hz * 1.5);
    add(6, [10], 0.86, 4, hz * 0.75);
    add(5, [14], 0.76, 2);
  } else if (b % 2 === 0) add(6, [10], 0.56, 5);
  if ([7, 9, 17, 27, 31, 33, 38, 41, 45, 57, 59].includes(b)) add(1, [12, 13, 14, 15], 0.38);
  if (b === 13 || b === 14 || b === 34) add(10, [0, 2, 4, 6, 8, 10, 12, 14], 0.39);
}
const kicks = events.filter((e) => !e.pad).map((e) => e.frame);
export function impact(frame: number) {
  let last = -100;
  for (const k of kicks) if (k <= frame) last = k;
  return Math.exp(-(frame - last) / 4.7);
}
export function gate(frame: number) {
  if (frame >= 3 * bar - 2 && frame < 4 * bar) return Math.max(0, (3 * bar - frame) / 2);
  for (const f of pickups)
    if (frame < f && frame > f - 20) return Math.max(0, (f - 18 - frame) / 2);
  return 1;
}
