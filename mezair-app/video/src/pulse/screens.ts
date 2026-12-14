import { type Surface, green, muted, white } from '../drop/screens';
import { clamp } from '../drop/transfer';
import type { Cut } from './score';
import { stories } from './stories';

const bg = '#0b0f17',
  card = '#191f2c',
  red = '#ff7279';
function fit(
  s: Surface,
  text: string,
  x: number,
  y: number,
  size: number,
  width: number,
  color = white,
  weight = 600,
  mono = false,
) {
  s.c.font =
    weight +
    ' ' +
    size +
    'px ' +
    (mono ? 'Menlo, monospace' : '"Helvetica Neue", Arial, sans-serif');
  const font = Math.min(size, (size * width) / Math.max(1, s.c.measureText(text).width));
  s.type(text, x, y, font, color, weight, mono);
}

export function desktop(s: Surface, cut: Cut, b: number) {
  const { box, type, c } = s;
  const { tint, shots, tag } = stories[cut.id];
  const index = shots.reduce((n, shot, i) => (shot[0] <= b ? i : n), 0);
  const [start, title, detail, lines, action, view] = shots[index];
  const end = Math.min(shots[index + 1]?.[0] ?? 22, start < cut.mesh ? cut.mesh : 22);
  const elapsed = b - start,
    active = b >= end - 1 / 16;
  const mono = detail.includes('.ts');
  const git = detail.startsWith('GitHub');
  box(420, 0, 1980, 1500, bg);
  box(0, 298, 420, 327, '#121724');
  type('Pulse', 69, 406, 57, white, 700);
  fit(s, tag, 70, 478, 37, 300, muted);
  fit(s, detail, 555, 225, 53, 1680, git ? muted : tint);
  fit(s, cut.id === 'Assembly' && b >= 21.7 ? 'Done' : title, 548, 432, 110, 1690, white, 700);
  if (view === 'rail') {
    const current =
      b < 4
        ? 0
        : b < 6
          ? 1
          : b < 8
            ? 2
            : b < 10
              ? 1
              : b < 12
                ? 3
                : b < 14
                  ? 4
                  : b < 21
                    ? 5
                    : b < 21.7
                      ? 6
                      : 7;
    const names = ['Intake', 'Build', 'Verify', 'PR', 'Checks', 'Merge', 'Confirm', 'Done'];
    for (let i = 0; i < 8; i++) {
      const x = 548 + i * 214,
        color = i === current ? tint : i < current ? green : muted;
      box(x, 540, 193, 14, i > current ? '#343b49' : color, 7);
      type(names[i], x, 623, 42, color, i === current ? 700 : 500);
    }
  }
  lines.forEach((line, i) => {
    const k = clamp((elapsed - i * 0.31) / 0.15);
    if (k <= 0) return;
    const y = (view === 'rail' ? 714 : 531) + i * 171;
    const color = /^(✕|−|High)/.test(line) ? red : /^(✓|\+)/.test(line) ? green : white;
    c.globalAlpha = k;
    box(550, y, 1690, 145, card, 25);
    fit(s, line, 607 + 24 * (1 - k), y + 95, mono ? 65 : 70, 1570, color, 550, mono);
    c.globalAlpha = 1;
  });
  if (action) {
    const y = 941;
    box(550, y, 1690, 164, active ? white : git ? '#57cd8b' : tint, 32);
    type(action, 623, y + 106, 68, bg, 700);
    type('→', 2060, y + 105, 80, bg, 700);
    if (b > end - 0.52) {
      c.strokeStyle = white;
      c.lineWidth = 6;
      c.beginPath();
      c.arc(2102, y + 79, active ? 88 : 54, 0, Math.PI * 2);
      c.stroke();
    }
  }
  if (view === 'clock') {
    const gap = b >= 16 ? 0 : Math.min(1, (b - 4) / 5);
    for (let i = 0; i < 16; i++) {
      const x = 623 + 101 * i;
      const lit = Math.floor(b * 16) % 16 === i;
      box(x, 923, 16, 74, lit ? white : muted, 8);
      box(x - i * 4 * gap, 1017, 16, 74, gap ? red : green, 8);
    }
  }
  if (view === 'wave') {
    const record = cut.id === 'Loop' && start === 14;
    const progress = record ? clamp((b - start) / 4) : 1;
    for (let i = 0; i < 128; i++) {
      const h =
        (26 + Math.abs(Math.sin(i * 6.2) * Math.cos(i * 0.31)) * 172) *
        (0.84 + 0.16 * Math.cos(i + b * 24));
      const x = 554 + 13 * i;
      box(x, 989 - h / 2, 8, h, i / 128 > progress ? '#343949' : tint, 4);
    }
    if (record)
      type('Bar ' + Math.min(4, 1 + Math.floor(b - start)) + ' / 4', 556, 754, 62, tint, 700);
  }
  if (view === 'pads' || view === 'both' || view === 'keys') {
    const both = view === 'both';
    if (view !== 'keys')
      for (let i = 0; i < 8; i++) {
        const w = both ? 183 : 403;
        box(
          550 + (i % 4) * (w + 18),
          740 + Math.floor(i / 4) * 190,
          w,
          170,
          i === Math.floor(b * 8) % 8 ? white : i % 3 === 0 ? tint : '#543e75',
          21,
        );
      }
    if (view !== 'pads')
      for (let i = 0; i < 8; i++) {
        const w = both ? 106 : 210,
          x = (both ? 1390 : 550) + w * i;
        box(
          x,
          740,
          w - 8,
          362,
          i === (Math.floor(b) % 2) * 4 + [0, 3, 6, 10].filter((n) => n <= (b % 1) * 16).length - 1
            ? tint
            : white,
          13,
        );
        if (![0, 3, 7].includes(i)) box(x - w * 0.33, 740, w * 0.58, 215, bg, 9);
      }
  }
}

export function mobile(s: Surface, cut: Cut, b: number) {
  const { box, type } = s;
  const {
    mobile: [title, question, reply, prompt, response],
    tint,
  } = stories[cut.id];
  const age = b - cut.mesh - 2,
    sent = age >= 3 - 1 / 16;
  box(0, 190, 1170, 2206, bg);
  fit(s, '‹   ' + title, 73, 363, 86, 1030, white, 700);
  type('●   Alex’s MacBook Pro', 79, 471, 48, green);
  box(112, 585, 991, 169, card, 42);
  fit(s, question, 169, 699, 71, 880);
  type('Mezair', 74, 939, 55, tint, 700);
  fit(s, reply, 74, 1063, 75, 1030);
  if (sent) {
    box(160, 1280, 947, 173, card, 45);
    fit(s, prompt, 223, 1391, 77, 825);
    fit(s, response, 74, 1660, 78, 1030, cut.id === 'Drift' ? red : green);
    return;
  }
  const line = prompt.slice(0, Math.ceil(clamp((age - 0.51) / 1.7) * prompt.length));
  box(45, 1340, 1080, 218, card, 55);
  fit(s, line ? line + '|' : 'Message…', 99, 1479, 68, 813, line ? white : muted);
  box(945, 1380, 141, 141, age >= 2.85 ? white : tint, 73);
  type('↑', 982, 1478, 89, bg, 700);
  if (age > 0.39) {
    ['QWERTYUIOP', 'ASDFGHJKL', 'ZXCVBNM'].forEach((row, r) =>
      [...row].forEach((key, i) => {
        const lit = key === line.at(-1)?.toUpperCase();
        const x = (1170 - 112 * row.length) / 2 + i * 112,
          y = 1632 + r * 155;
        box(x, y, 99, 135, lit ? tint : '#303947', 18);
        type(key, x + 26, y + 88, 57, lit ? bg : white);
      }),
    );
    box(270, 2118, 630, 125, '#303947', 22);
    type('space', 502, 2200, 52);
  }
}
