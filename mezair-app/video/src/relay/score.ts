// Frames are the shared clock for the synth, edits, touch feedback and visualizer.
export const length = 2400;
export const send = 1035;
export const split = 1760;
export const events: { frame: number; pad: number; gain: number; duration: number; hz: number }[] =
  [];
for (let bar = 0; bar <= 28; bar++) {
  const hz = [43.654, 43.654, 51.913, 38.891, 43.654, 43.654, 32.703, 38.891][bar % 8];
  const hit = (pad: number, steps: number[], gain = 1, beats = 1, note = hz) => {
    for (const step of steps)
      events.push({ frame: bar * 80 + step * 5, pad, gain, duration: beats / 12, hz: note });
  };
  if (bar === 28) {
    hit(0, [0]);
    hit(4, [0], 1, 18);
    break;
  }
  if (bar === 12 || bar === 21) {
    hit(1, [0, 2, 4, 5, 6, 7, 8, 9, 10], 0.52);
    hit(9, [15]);
    continue;
  }
  const drop = bar >= 22 || bar === 13 || bar === 14 || bar === 15;
  const open = (bar >= 7 && bar <= 11) || (bar >= 16 && bar <= 20);
  const half = bar < 5 || bar === 13 || bar === 14 || bar === 22 || bar === 23;
  const strength = open ? 0.63 : 1;
  hit(
    0,
    open
      ? [0, 6]
      : half
        ? bar % 2
          ? [0, 3, 7, 10, 14]
          : [0, 6, 10, 12, 15]
        : bar % 2
          ? [0, 3, 10, 13]
          : [0, 7, 10],
    strength,
  );
  const snares = half || open ? [8] : [4, 12];
  hit(1, snares, strength);
  hit(8, snares, strength * 0.58);
  if ([4, 6, 11, 15, 20, 25, 27].includes(bar)) hit(1, [12, 14, 15], 0.52);
  hit(2, [0, 2, 4, 6, 8, 10, 12, 14], 0.56 * strength);
  if (drop) hit(2, [1, 3, 5, 7, 9, 11, 13, 15], 0.38);
  hit(3, [2, 10], 0.63 * strength);
  if ([0, 5, 7, 13, 16, 22, 24, 26].includes(bar)) hit(11, [0], 0.84);
  if (bar === 11 || bar === 1) hit(9, [0, 2, 4, 6, 8, 10, 12, 14], 0.52);
  if ([3, 9, 17, 19].includes(bar)) hit(9, [12]);
  hit(4, [0], strength, 16);
  if (!open) {
    hit(5 + (bar % 3), [0], drop ? 1 : 0.72, 6);
    hit(7, [6], 0.75, 2, hz * 1.5);
    hit(6, [9], 0.93, bar % 2 ? 3 : 6, hz * 0.75);
    if (bar % 2) hit(5, [12, 14], 0.8, 2);
  }
  // A four-note call on the laptop, answered in the other ear on the phone.
  const notes = bar % 2 ? [523.25, 415.3, 392, 311.13] : [349.23, 415.3, 523.25, 622.25];
  for (const [i, step] of [0, 3, 6, 11].entries())
    hit(12 + i, [step], open ? 0.98 : 0.63, 2, notes[i]);
}
export function pulse(frame: number, pad = 0) {
  let last = -100;
  for (const e of events) if (e.frame <= frame && e.pad === pad) last = Math.max(e.frame, last);
  return Math.exp(-(frame - last) / 5);
}
