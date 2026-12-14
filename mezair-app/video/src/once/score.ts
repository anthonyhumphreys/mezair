// 144 BPM at 60 fps. The audio master uses exactly 20,000 samples per beat.
export const bar = 100;
export const length = 52 * bar;
export const cuts = [
  0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28, 31, 32, 34, 36, 38, 40, 42, 44, 46, 48, 50,
];
export function shot(b: number) {
  let start = 0;
  for (const n of cuts) if (b >= n) start = n;
  return start;
}
export function impact(f: number) {
  const b = Math.floor(f / bar);
  const grid = [2, 3, 12, 13, 14, 15, 32, 33, 34, 35].includes(b)
    ? b % 2
      ? [0, 3, 7, 11, 14]
      : [0, 6, 10, 13]
    : [0, 1, 8, 9].includes(b)
      ? [0, 8]
      : [28, 29, 30, 42, 50].includes(b)
        ? [0]
        : [43, 51].includes(b)
          ? []
          : [11, 19, 21, 27, 31, 39, 45].includes(b)
            ? [0, 4, 8]
            : [0, 4, 8, 12];
  let last = -100;
  for (const step of grid)
    if (Math.round((step * bar) / 16) <= f % bar) last = Math.round((step * bar) / 16);
  return Math.exp(-((f % bar) - last) / 4.1);
}
