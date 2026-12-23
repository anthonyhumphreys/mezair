import { useLayoutEffect, useRef } from 'react';
import { cue, clamp, impact, ports, smooth, snap, type Shot } from './timeline';
import { hot, green } from '../drop/screens';

const tau = 2 * Math.PI;
type XY = [number, number];
const seed = (i: number) => Math.sin(311.51 * i) * 0.5 + 0.5;

// Each bundle has two moving tangents. Packets travel on the actual cubic,
// so the hot white leading edge never detaches while the ends move.
function cable(
  c: CanvasRenderingContext2D,
  end: XY,
  phase: number,
  bend: number,
  color: string,
  start: XY = [0, 0],
  opacity = 1,
) {
  const [x, y] = end,
    [sx, sy] = start;
  const dx = x - sx,
    dy = y - sy;
  const length = Math.hypot(dx, dy) || 1;
  const nx = -dy / length,
    ny = dx / length;
  const wobble = Math.sin(phase * 1.78) * bend * 0.36;
  const curve = (offset: number) => {
    const a = bend + offset + wobble,
      d = -bend * 0.45 + offset * 0.78 + wobble;
    return [
      sx + dx * 0.27 + nx * a,
      sy + dy * 0.27 + ny * a,
      sx + dx * 0.65 + nx * d,
      sy + dy * 0.65 + ny * d,
    ] as const;
  };
  c.save();
  c.strokeStyle = color;
  for (let i = -8; i <= 8; i++) {
    const center = i === 0;
    c.beginPath();
    c.moveTo(sx, sy);
    c.bezierCurveTo(...curve(i * (5 + 3 * Math.sin(i * 0.19 + phase))), x, y);
    c.lineWidth = center ? 3 : i % 3 === 0 ? 1.65 : 0.85;
    c.globalAlpha = opacity * (center ? 0.86 : 0.26);
    c.stroke();
    if (center) {
      c.lineWidth = 15;
      c.globalAlpha = 0.09 * opacity;
      c.stroke();
      c.lineWidth = 41;
      c.globalAlpha = 0.037 * opacity;
      c.stroke();
    }
  }
  const [ax, ay, bx, by] = curve(0);
  function at(u: number): XY {
    const v = 1 - u;
    return [
      v ** 3 * sx + 3 * v * v * u * ax + 3 * v * u * u * bx + u ** 3 * x,
      v ** 3 * sy + 3 * v * v * u * ay + 3 * v * u * u * by + u ** 3 * y,
    ];
  }
  for (let i = 0; i < 2; i++) {
    const p = (phase + i * 0.5) % 1;
    if (p < 0) continue;
    const [cx, cy] = at(p);
    c.globalAlpha = opacity;
    c.beginPath();
    c.moveTo(...at(Math.max(0, p - 0.055)));
    c.lineTo(cx, cy);
    c.strokeStyle = '#fff2d9';
    c.lineWidth = 4;
    c.stroke();
    const halo = c.createRadialGradient(cx, cy, 0, cx, cy, 43);
    halo.addColorStop(0, '#ffffff');
    halo.addColorStop(0.1, color);
    halo.addColorStop(1, color + '00');
    c.fillStyle = halo;
    c.fillRect(cx - 43, cy - 43, 86, 86);
  }
  c.restore();
}

export function Reins({ b, tall, w, h }: Shot) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const c = ref.current!.getContext('2d')!;
    c.setTransform(2, 0, 0, 2, w, h);
    c.clearRect(-w / 2, -h / 2, w, h);
    c.save();
    c.globalCompositeOperation = 'lighter';
    const hit = impact(b),
      end = b >= cue.brand,
      phone = b >= cue.phone && !end;
    const focusY = (tall ? -324 : -293) * smooth((b - 14.56) / 0.44);
    const flash = smooth((b - 2.55) / 0.45) * (1 - smooth((b - 3) / 0.55));
    const drive = b >= cue.swarm && b < cue.phone;
    const pull = smooth((b - 14.55) / 0.72);
    const fade = end ? 1 - 0.93 * smooth((b - 15) / 1.45) : 1;
    c.translate(0, focusY);
    for (let i = 1; i < 710; i++) {
      const t = (i * 0.618034 + b * (0.023 + 0.053 * seed(i)) + flash * 0.22 + pull * 0.11) % 1;
      const r = 74 + t * t * 1300;
      const angle = i * 2.39996 + 0.086 * Math.sin(b * 0.85 + i);
      const x = r * Math.cos(angle),
        y = r * Math.sin(angle);
      const streak = (drive ? 0.065 : 0.005) + 0.022 * hit + 0.12 * flash + 0.14 * pull;
      c.strokeStyle = i % 4 === 0 ? '#e5f5ff' : hot;
      c.lineWidth = 0.52 + seed(i) * 2.2;
      c.globalAlpha = fade * (0.13 + 0.73 * seed(4 * i)) * t;
      c.beginPath();
      c.moveTo(x, y);
      c.lineTo(x * (1 + streak), y * (1 + streak));
      c.stroke();
    }
    c.globalAlpha = 1;
    if (b >= cue.mesh && b < cue.swarm) {
      for (const [i, node] of ports({ w, h, b, tall }).entries()) {
        const age = node.age;
        if (age < 0) continue;
        cable(
          c,
          [node.x, node.y],
          age * 0.88,
          (i % 2 ? -1 : 1) * (tall ? 86 : 125),
          i < 4 ? '#ff762c' : '#66bbff',
          [0, 0],
          node.pop,
        );
      }
    }
    const count = drive ? 18 : phone ? 15 : 12;
    for (let i = 0; i < count; i++) {
      const a = i * 2.39996 + 0.17 * b;
      const r = 1350 * (1 - pull * 0.93);
      const y = Math.sin(a) * r;
      const opacity = b < 3 ? 0.48 : b < 8 ? 0.135 : drive ? 0.44 : phone ? 0.63 : 0.48;
      const src: XY = b < 3 ? [0, 108] : phone ? [tall ? 0 : -365, 50] : [0, 0];
      cable(
        c,
        [Math.cos(a) * r, y],
        b * 0.61 + i * 0.13,
        Math.sin(a * 4 + b) * 324,
        i % 5 ? '#ff7024' : '#4597ff',
        src,
        fade * opacity,
      );
    }
    if (phone && b >= cue.send) {
      const t = b - cue.send;
      const start: XY = tall ? [135, 45] : [-290, 22];
      const to: XY = tall ? [0, 466] : [466, -24];
      const k = snap(t / 0.59);
      cable(
        c,
        [start[0] + (to[0] - start[0]) * k, start[1] + (to[1] - start[1]) * k],
        t * 1.25,
        146,
        green,
        start,
      );
    }
    c.restore();
  }, [b, tall, w, h]);
  return (
    <canvas
      ref={ref}
      width={2 * w}
      height={2 * h}
      style={{ position: 'absolute', width: w, height: h }}
    />
  );
}
