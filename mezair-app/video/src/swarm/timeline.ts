// Time in quarter notes at 150 BPM. Both layouts share the same edit and score.
export const bpm = 150;
export const fps = 60;
export const frames = 20 * (60 / bpm) * fps;
export const cue = {
  mesh: 3,
  swarm: 8,
  share: 9,
  pickup: 10,
  phone: 12,
  send: 13.5,
  tests: 14,
  brand: 15,
};
export const clamp = (v: number) => Math.min(1, Math.max(0, v));
export const snap = (v: number) => 1 - (1 - clamp(v)) ** 4;
export const smooth = (v: number) => clamp(v) ** 2 * (3 - 2 * clamp(v));
export const impact = (b: number) => Math.exp(-7 * (b % 1));
export type Shot = { b: number; tall: boolean; w: number; h: number };
export const layout = (b: number, tall: boolean): Shot => ({
  b,
  tall,
  w: tall ? 1080 : 1920,
  h: tall ? 1350 : 1080,
});

export const hosts = [
  ['Codex Cloud', 'cloud'],
  ['Claude', 'cloud'],
  ['Devin', 'cloud'],
  ['Grok', 'cloud'],
  ['Local Mac', 'laptop'],
  ['Remote Linux', 'terminal'],
  ['Mezair Cloud Agents', 'mark'],
] as const;

// The same positions anchor the live labels, cable ends and light pulses.
// Provider sessions have their own paths into the workspace, separate from the device links.
export function ports({ b, tall, w, h }: Shot) {
  const places = tall
    ? [
        [-0.252, -0.365],
        [0.253, -0.365],
        [-0.3, -0.211],
        [0.31, -0.211],
        [-0.287, 0.19],
        [0.271, 0.19],
        [0, 0.35],
      ]
    : [
        [-0.313, -0.32],
        [0.296, -0.32],
        [-0.36, -0.045],
        [0.363, -0.045],
        [-0.32, 0.233],
        [0.315, 0.233],
        [0, 0.348],
      ];
  return hosts.map(([label, icon], i) => {
    const [x, y] = places[i];
    const age = b - cue.mesh - [0.02, 0.42, 0.89, 1.27, 1.65, 2, 2.42][i];
    const pop = snap(age / 0.51);
    const dist = 0.64 + 0.36 * pop + 0.012 * Math.sin(2 * b + i);
    return {
      label,
      icon,
      age,
      pop,
      x: x * w * dist,
      y: y * h * dist + 8 * Math.sin(b * 1.42 + i * 2),
    };
  });
}
