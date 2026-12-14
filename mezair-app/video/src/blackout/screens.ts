import { type Surface, white, muted, green } from '../drop/screens';
import { clamp, ease } from '../drop/transfer';
import { proof } from './replay';

export const ice = '#75d9ff',
  fire = '#ff873f',
  iris = '#bc9dff',
  red = '#ff6d76';
const bg = '#090f19',
  card = '#141e2d',
  border = '#29374a';
const fmt = (n: number) => n.toLocaleString('en-US');
const count = fmt(proof.count);
const write = (s: string, k: number) => s.slice(0, Math.ceil(s.length * clamp(k)));
export const cuts = [
  4, 6, 8, 10, 12, 16, 18, 20, 22, 24, 26, 28, 30, 32, 34, 36, 39, 41, 43, 44, 46, 48, 50, 52, 54,
  56, 58, 60, 62,
];
export function shot(b: number) {
  let a = 0;
  for (const at of cuts) if (b >= at) a = at;
  return a;
}
function label(
  s: Surface,
  text: string,
  x: number,
  y: number,
  size: number,
  width: number,
  color = white,
  w = 600,
  mono = false,
) {
  s.c.font =
    w + ' ' + size + 'px ' + (mono ? 'Menlo,monospace' : '"Helvetica Neue",Arial,sans-serif');
  s.type(
    text,
    x,
    y,
    Math.min(size, (size * width) / Math.max(1, s.c.measureText(text).width)),
    color,
    w,
    mono,
  );
}
export function desktop(s: Surface, b: number) {
  const { c, box, type } = s;
  const a = shot(b),
    t = b - a,
    maya = b >= 20,
    accent = maya ? ice : fire;
  const repo = maya ? 'receiver' : 'show-control';
  box(420, 0, 1980, 1500, bg);
  box(0, 291, 420, 292, '#111b28');
  type('Aurora', 61, 389, 54, white, 700);
  type('Blackout', 60, 469, 41, accent, 600);
  box(420, 0, 1980, 130, '#0c141f');
  type('Mezair', 60, 212, 54, white, 700);
  label(s, (maya ? 'Maya' : 'Alex') + '   /   ' + repo, 60, 269, 34, 316, muted);
  const head = (feature: string, title: string, tint = accent) => {
    type(feature, 552, 265, 52, tint, 650);
    label(s, title, 543, 438, 113, 1694, white, 700);
  };
  const line = (i: number, text: string, color = white, mono = false) => {
    const k = ease((t - 0.12 - i * 0.27) / 0.14);
    c.globalAlpha = k;
    label(
      s,
      text,
      563 + 38 * (1 - k),
      590 + 132 * i,
      mono ? 64 : 73,
      1660,
      color,
      mono ? 500 : 550,
      mono,
    );
    c.globalAlpha = 1;
  };
  const row = (i: number, name: string, status: string, tint = green, delay = 0.12 + i * 0.25) => {
    const k = ease((t - delay) / 0.17),
      y = 510 + i * 163;
    c.globalAlpha = k;
    box(551, y, 1690, 141, card, 26);
    label(s, name, 608, y + 92, 63, 965, white);
    label(s, status, 1621, y + 92, 59, 557, tint);
    c.globalAlpha = 1;
  };
  const button = (text: string, at: number, done?: string) => {
    const touch = at - 1 / 16,
      pressed = b >= touch;
    const color = pressed ? (done ? green : white) : accent;
    box(552, 1021, 1690, 160, color, 36);
    label(s, pressed && done ? done : text, 620, 1128, 72, 1400, bg, 700);
    type(pressed && done ? '✓' : '→', 2056, 1133, 87, bg, 700);
    const p = ease((b - touch + 0.28) / 0.28);
    if (p > 0) {
      c.strokeStyle = white;
      c.lineWidth = 5;
      c.beginPath();
      c.arc(2101, 1098, 108 - 51 * p, 0, Math.PI * 2);
      c.stroke();
    }
  };
  const terminal = (name: string, out: string, tint: string, k = 1) => {
    box(552, 828, 1690, 311, '#03070e', 28);
    box(552, 828, 9, 311, tint, 4);
    label(s, '$ ' + name, 608, 933, 55, 1540, muted, 500, true);
    label(s, write(out, k), 608, 1061, 66, 1580, tint, 650, true);
  };
  const prompt = (cmd: string, text: string) => {
    box(552, 582, 1690, 314, card, 36);
    const txt = write(cmd, t / 0.46);
    label(s, txt, 612, 699, 67, 1443, accent, 600, true);
    label(
      s,
      write(text, (t - 0.46) / 0.84) + (t < 1.75 ? '|' : ''),
      612,
      818,
      68,
      1506,
      white,
      550,
    );
  };
  if (b < 6) {
    head('Mezair    /    Linear    /    AUR-204', 'Blackout at rehearsal.', red);
    line(0, 'Every light cut out at once.');
    row(1, 'Affected receivers', count, red);
    button('Trace the last cue', 6);
  } else if (b < 8) {
    head('Architecture    /    3 repositories', 'Follow the signal.');
    ['Controller', 'Relay', 'Receiver'].forEach((name, i) => {
      const x = 550 + 604 * i,
        k = ease((t - i * 0.27) / 0.23);
      c.globalAlpha = k;
      box(x, 625, 478, 234, card, 36);
      type('0' + (i + 1), x + 40, 704, 45, accent, 600, true);
      label(s, name, x + 40, 800, 67, 395);
      if (i < 2) type('→', x + 500, 762, 77, muted);
      c.globalAlpha = 1;
    });
    const frac = clamp((t - 0.6) / 1.28);
    box(550, 951, 1681, 8, border, 4);
    box(550, 951, 1681 * frac, 8, accent, 4);
    box(535 + 1681 * frac, 936, 38, 38, white, 19);
    label(s, 'Failover at 21:04:07', 551, 1102, 56, 1560, muted, 500, true);
  } else if (b < 12) {
    head('Blackout    /    Event trace', 'An old cue arrived late.');
    row(0, 'New desk    /    Cue 1', 'LIGHTS ON', ice);
    row(1, 'Old desk    /    Cue 942', 'BLACKOUT', red, 0.63);
    if (t > 1.05 || b >= 10) label(s, 'The last packet wins.', 557, 1056, 76, 1600, white, 650);
  } else if (b < 18) {
    head('Terminal    /    Alex’s MacBook Pro', 'Failover replay');
    line(0, 'The backup desk starts again at 1.');
    terminal('replay --failover', fmt(proof.arrival.dark) + ' receivers dark', red, t / 0.56);
  } else if (b < 20) {
    head('Thread sharing    /    Aurora', 'Bring Maya in.');
    row(0, 'Blackout', 'Snapshot', ice);
    row(1, 'Trace + failing replay', 'Included');
    label(s, 'Studio members only', 558, 951, 51, 1480, muted);
    button('Publish link', 19.6, 'Link copied');
  } else if (b < 22) {
    head('Maya’s Mac Studio    /    From Alex', 'Pick up the thread');
    line(0, 'Blackout.mezair-thread', ice, true);
    row(1, 'Workspace', 'Aurora', white);
    button('Create private copy', 22);
  } else if (b < 24) {
    head('New task    /    Run on', 'Mezair Cloud Agents');
    row(0, 'Repository', 'receiver', white);
    row(1, 'Codex', 'Isolated', ice);
    label(s, 'Replay delayed cues across all devices.', 560, 961, 60, 1640);
    button('Start cloud agent', 24);
  } else if (b < 28) {
    head('Provider cloud sessions', 'Codex Cloud', iris);
    line(0, 'Trace the sequence reset in show-control.');
    line(1, 'Only the task prompt is shared.', muted);
    button('Send to Codex Cloud', 26);
  } else if (b < 30) {
    head('Cloud results    /    Alex’s replay', 'Sequence alone fails.');
    row(0, 'Codex Cloud', '942 → 1', iris);
    row(1, 'Mezair Cloud', fmt(proof.counter.lost) + ' missed', red);
    label(s, 'A new desk needs a new generation.', 555, 1036, 72, 1680);
  } else if (b < 32) {
    head('Coder    /    receiver.ts', 'Compare generation first.');
    line(0, '−  cue.seq > last.seq', red, true);
    line(1, '+  newer(cue, last)', green, true);
    row(2, 'Generation 8   /   Cue 1', 'Accept');
    row(3, 'Generation 7   /   Cue 942', 'Ignore', muted);
  } else if (b < 34) {
    head('Regression tests    /    receiver', 'Replay the takeover.');
    line(0, 'Old blackout rejected.', green);
    terminal('replay --failover', fmt(proof.volatile.dark) + ' lights lost', green, t / 0.46);
  } else if (b < 36) {
    head('Skills    /    Theo', 'Ask Council.');
    prompt('$council', 'Review the failover patch.');
    button('Run three reviews', 36);
  } else if (b < 41) {
    head('Council    /    Recovery', 'Restart one in four.', red);
    line(0, 'The latest cue only lives in memory.');
    terminal('replay --restart 25%', fmt(proof.volatile.spoiled) + ' lights lost', red, t / 0.64);
  } else if (b < 44) {
    head('Code & security review', 'Verify before saving.');
    row(0, 'Verify the sender', 'Required', ice);
    line(1, '+  verifyLease(cue)', green, true);
    line(2, '+  await storeIfNewer(cue)', green, true);
    label(s, 'Restore the saved cue on boot.', 558, 1088, 68, 1650);
  } else if (b < 46) {
    head('Local replay    /    Receiver fleet', 'Run it under failure.');
    row(0, 'Restarted', fmt(proof.volatile.spoiled), white);
    row(1, 'Untrusted cues blocked', fmt(proof.durable.ignored));
    row(2, 'Lights lost', String(proof.durable.spoiled));
  } else if (b < 48) {
    head('Skills    /    Theo', 'Full Stop');
    prompt('$full-stop', 'Take this to a merge-ready PR.');
    button('Run and stop before merge', 48);
  } else if (b < 50) {
    head('Software factory    /    AUR-204', 'Prove the final patch.');
    row(0, 'Regression tests', '✓ Passed');
    row(1, 'Security review', '✓ Passed', green, 0.5);
    row(2, 'Council re-review', '✓ Clear', green, 1);
    const station = Math.min(5, Math.floor(t * 3.2));
    ['Intake', 'Build', 'Verify', 'PR', 'Checks', 'Merge', 'Confirm', 'Done'].forEach((name, i) => {
      const x = 552 + 213 * i;
      box(x, 1051, 193, 16, i < station ? green : i === station ? ice : border, 8);
      type(name, x, 1136, 42, i === station ? ice : i < station ? white : muted, 600);
    });
  } else if (b < 52) {
    head('Full Stop    /    PR #205', 'Ready to merge.', green);
    line(0, 'Checks passed. Reviews complete.');
    row(1, 'Auto-merge', 'Off', muted);
    label(s, 'Open. Waiting for Maya.', 560, 1060, 78, 1622, ice);
  } else if (b < 54) {
    head('GitHub    /    Aurora    /    Maya', 'Keep the lights on.  #205');
    row(0, 'Alex', '✓ Approved');
    row(1, 'CI checks', '✓ Passed');
    button(t < 1.1 ? 'Merge pull request' : 'Confirm merge', 54);
  } else {
    head('GitHub    /    #205    /    Merged', 'One more rehearsal.');
    row(0, 'Stage build', 'Ready', green);
    row(1, 'Receivers', count, ice);
    button('Replay the blackout', 56);
  }
}

export function mobile(s: Surface, b: number) {
  const { box, type } = s;
  const typed = write('Replay failover.', (b - 13) / 1.72);
  box(0, 190, 1170, 2207, bg);
  type('‹   Blackout', 72, 354, 83, white, 700);
  type('●   Alex’s MacBook Pro', 78, 468, 49, green);
  box(125, 599, 984, 168, card, 45);
  type('Trace the last cue.', 191, 709, 75, white, 600);
  type('Mezair', 74, 937, 54, fire, 650);
  type('The old desk sent', 74, 1049, 77, white, 600);
  type('a late blackout.', 74, 1143, 77, white, 600);
  if (b >= 16 - 1 / 16) {
    box(232, 1288, 857, 167, card, 45);
    type('Replay failover.', 293, 1397, 75, white, 600);
    type('Running on MacBook Pro', 76, 1659, 61, ice, 650);
    return;
  }
  box(49, 1348, 1074, 214, card, 55);
  label(s, typed ? typed + '|' : 'Message…', 102, 1487, 73, 806, typed ? white : muted);
  box(941, 1385, 139, 139, b >= 15.82 ? white : fire, 70);
  type('↑', 981, 1482, 80, bg, 700);
  if (b >= 12.67) {
    ['QWERTYUIOP', 'ASDFGHJKL', 'ZXCVBNM'].forEach((letters, j) =>
      [...letters].forEach((key, i) => {
        const x = (1170 - 112 * letters.length) / 2 + 112 * i,
          y = 1640 + 155 * j,
          active = key === typed.at(-1)?.toUpperCase();
        box(x, y, 99, 135, active ? fire : '#2e3746', 19);
        type(key, x + 26, y + 88, 58, active ? bg : white);
      }),
    );
    box(265, 2134, 641, 111, '#2e3746', 25);
    type('space', 492, 2205, 52);
  }
}
