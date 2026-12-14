import { type Surface, white, green, muted, hot } from '../drop/screens';
import { clamp } from '../drop/transfer';
import { pulse, send } from './score';

const sky = '#83e5ff',
  ink = '#0d111b',
  panel = '#1a2232';
const follow = 'Sync it to the kick.';
const stereo = 'Split it into stereo.';
const typed = (line: string, k: number) => line.slice(0, Math.ceil(line.length * clamp(k)));

function waveform(
  { box }: Surface,
  f: number,
  x: number,
  y: number,
  w: number,
  h: number,
  color: string,
) {
  const kick = pulse(f);
  for (let j = 0; j < 81; j++) {
    const u = j / 80;
    const amp =
      0.08 +
      Math.sin(u * Math.PI) *
        (0.24 + 0.74 * kick) *
        (0.5 + 0.5 * Math.cos(19 * u + f * 0.08)) *
        (0.62 + 0.38 * Math.sin(j * 73.1));
    box(x + w * u, y - (amp * h) / 2, w / 120, amp * h, color, w / 240);
  }
}

export type Host = 'MacBook Pro' | 'Studio Mac' | 'Maya’s Mac';
export function workspace(s: Surface, f: number, host: Host) {
  const { type, box } = s;
  const maya = host === 'Maya’s Mac';
  const studio = host === 'Studio Mac';
  const accent = maya ? sky : hot;
  box(426, 0, 1974, 1460, ink);
  box(0, 310, 425, 280, '#101520');
  type('Pulse', 88, 422, 53, white, 700);
  type(host, 87, 490, 33, muted);
  type(maya ? 'Maya   /   Pulse' : 'Alex   /   Pulse', 556, 255, 56, accent, 600);
  const button = (label: string, y: number, active: boolean) => {
    box(560, y, 1635, 157, active ? green : accent, 34);
    type(label, 632, y + 104, 68, ink, 700);
  };
  if (f >= 1280 && f < 1440) {
    type('Share “Pulse”', 550, 449, 120, white, 700);
    type('Share thread with your team', 562, 595, 62, muted);
    box(556, 666, 1635, 190, panel, 30);
    type('Members of Studio North', 623, 789, 70, white, 600);
    type('⌄', 2086, 775, 61, muted);
    button(f < 1400 ? 'Publish link' : '✓   Link copied', 946, f >= 1400);
  } else if (f >= 1440 && f < 1600) {
    type('Pick up a shared thread', 550, 430, 110, white, 700);
    type('From Alex   /   Pulse.mezair-thread', 563, 574, 54, sky, 500, true);
    type('Workspace', 565, 747, 53, muted);
    type('Studio North   /   pulse', 1080, 747, 62, white, 600);
    type('New private thread', 565, 873, 58, white);
    button(f < 1560 ? 'Pick up the thread' : '✓   Thread created', 960, f >= 1560);
  } else if (f >= 1600 && f < 1760) {
    type('New private thread', 554, 392, 86, white, 700);
    type('Alex’s shared context', 561, 540, 56, muted);
    type(follow, 558, 674, 78, white, 600);
    box(551, 810, 1652, 280, panel, 44);
    type(typed(stereo, (f - 1610) / 95) + (f < 1755 ? '|' : ''), 620, 974, 93, white, 600);
    box(1990, 877, 148, 148, f >= 1755 ? white : sky, 74);
    type('↑', 2030, 983, 89, ink, 700);
  } else if (f >= 240 && f < 400) {
    type('Move session', 555, 427, 117, white, 700);
    type('Session on MacBook Pro', 564, 570, 61, muted);
    ['Studio Mac', 'Build server'].forEach((name, i) => {
      const chosen = i === 0 && f >= 300;
      box(558, 660 + i * 205, 1640, 180, chosen ? '#38251d' : panel, 32);
      box(625, 739 + i * 205, 25, 25, green, 13);
      type(name, 703, 774 + i * 205, 76, chosen ? hot : white, 600);
      type(
        chosen ? (f >= 380 ? 'Moving…' : 'Selected') : 'Online',
        1804,
        774 + i * 205,
        59,
        chosen ? hot : muted,
      );
    });
  } else if (f >= 2080) {
    type(maya ? 'Stereo mix' : 'Pulse', 558, 370, 110, white, 700);
    const labels = maya
      ? ['Shared context', 'Left channel', 'Right channel']
      : studio
        ? ['Code review', 'Security scan', 'Tests passed']
        : ['Session on Studio Mac', 'Thread shared', 'Members only'];
    labels.forEach((label, i) => {
      type('✓', 570, 610 + 170 * i, 72, green, 700);
      type(label, 700, 610 + 170 * i, 77, white, 600);
    });
    waveform(s, f, 570, 1200, 1550, 310, accent);
  } else {
    type('Pulse', 550, 407, 118, white, 700);
    const prompt =
      f < 240 ? typed('Build a live visualizer.', (f - 80) / 70) : 'Build a live visualizer.';
    type(prompt, 559, 577, 83, white, 600);
    if (f >= 160) {
      waveform(s, f, 573, 819, 1540, 356, accent);
      const moved = f >= 480;
      type(
        !studio && moved
          ? 'Session on Studio Mac'
          : studio && !moved
            ? 'Waiting for session'
            : f >= 1040
              ? '✓   Kick detection added'
              : '✓   Visualizer ready',
        572,
        1106,
        70,
        studio && !moved ? muted : green,
        600,
      );
    }
  }
}

export function mobile(s: Surface, f: number) {
  const { type, box } = s;
  box(0, 194, 1170, 2210, '#0f141c');
  const open = f >= 780;
  type(open ? '‹   Pulse' : 'Threads', 64, 397, 94, white, 700);
  type('●   Studio Mac', 75, 496, 52, green, 600);
  if (!open) {
    ['Pulse', 'Audio engine', 'Release notes'].forEach((name, i) => {
      const y = 625 + i * 254;
      box(51, y, 1068, 224, !i && f >= 765 ? '#473124' : panel, 43);
      type(name, 113, y + 95, 66, white, 600);
      type(['Visualizer ready', 'Tests passed', 'Draft saved'][i], 115, y + 172, 49, muted);
    });
    return;
  }
  const sent = f >= send;
  box(171, 642, 939, 161, '#242e3f', 48);
  type('Build a live visualizer.', 222, 742, 69, white, 500);
  type('Visualizer ready.', 75, 980, 75, white, 600);
  waveform(s, f, 80, 1120, 980, 212, hot);
  if (sent) {
    box(94, 1310, 1016, 167, '#242e3f', 44);
    type(follow, 140, 1419, 68, white, 500);
    type(
      f < 1100 ? 'Working…' : '✓   Kick detection added',
      77,
      1650,
      67,
      f < 1100 ? muted : green,
      600,
    );
  }
  const y = sent ? 1840 : 1370;
  box(51, y, 1068, 214, panel, 56);
  const typing = f >= 872 && !sent;
  type(
    typing ? typed(follow, (f - 872) / 119) + (f < 1028 ? '|' : '') : 'Message…',
    98,
    y + 129,
    typing ? 65 : 59,
    typing ? white : muted,
  );
  box(948, y + 36, 140, 140, f >= 1029 && f < 1040 ? white : hot, 70);
  type('↑', 988, y + 135, 86, ink, 700);
  if (typing) {
    const keys = ['QWERTYUIOP', 'ASDFGHJKL', 'ZXCVBNM'];
    keys.forEach((row, i) =>
      [...row].forEach((key, j) => {
        const x = (1170 - 112 * row.length) / 2 + j * 112,
          y = 1660 + i * 155;
        const pressed =
          f < 991 &&
          key ===
            typed(follow, (f - 872) / 119)
              .slice(-1)
              .toUpperCase();
        box(x, y, 99, 134, pressed ? hot : '#313947', 19);
        type(key, x + 27, y + 89, 59, pressed ? ink : white);
      }),
    );
    box(264, 2131, 642, 127, '#313947', 24);
    type('space', 505, 2214, 51);
  }
}
