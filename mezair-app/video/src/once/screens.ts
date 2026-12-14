import { type Surface, white, muted, green } from '../drop/screens';
import { clamp, ease } from '../drop/transfer';
import proof from './replay.json';
import { shot } from './score';

export const ice = '#92d8ff',
  fire = '#ff914a',
  iris = '#bc9dff',
  red = '#ff6d76';
const bg = '#090f19',
  card = '#141e2d',
  border = '#29374a';
const fmt = (n: number) => n.toLocaleString('en-US');
export const price = '£' + (proof.amount / 100).toFixed(2);
const write = (s: string, k: number) => s.slice(0, Math.ceil(s.length * clamp(k)));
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
    maya = b >= 16,
    accent = maya ? ice : fire;
  const repo = maya ? 'payments' : 'checkout';
  box(420, 0, 1980, 1500, bg);
  box(0, 291, 420, 292, '#111b28');
  type('Mercury', 61, 389, 54, white, 700);
  type('Order 8042', 60, 469, 41, accent, 600);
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
    head('Mezair    /    Linear    /    PAY-318', '“I only tapped once.”', red);
    row(0, 'Order #8042', price, white);
    row(1, 'Customer charged', '£168.00', red);
    button('Trace the payment', 6);
  } else if (b < 10) {
    head('Architecture    /    3 repositories', 'The reply never arrived.');
    ['Checkout', 'Worker', 'Gateway'].forEach((name, i) => {
      const x = 550 + 604 * i;
      c.globalAlpha = ease((t - i * 0.2) / 0.19);
      box(x, 586, 480, 236, card, 34);
      type('0' + (i + 1), x + 36, 673, 43, accent, 600, true);
      label(s, name, x + 36, 768, 66, 398);
      if (i < 2) type('→', x + 498, 734, 77, muted);
      c.globalAlpha = 1;
    });
    const d = clamp((t - 0.37) / 0.68);
    box(553, 899, 1682 * d, 8, green, 4);
    if (d === 1) {
      type('Payment accepted', 558, 1037, 64, green, 600);
      type('Response timed out', 1550, 1037, 64, red, 600);
    }
  } else if (b < 14) {
    head('Terminal    /    Alex’s MacBook Pro', 'Charged again on retry.');
    line(0, 'Same order. Two transaction IDs.');
    terminal('replay 8042 --timeout', proof.before + ' charges   ×   ' + price, red, t / 0.34);
  } else if (b < 16) {
    head('Thread sharing    /    Mercury', 'Bring Maya in.');
    row(0, 'Order #8042', 'Snapshot', ice);
    row(1, 'Trace + failing test', 'Included');
    label(s, 'Studio members only', 558, 951, 51, 1480, muted);
    button('Publish link', 15.56, 'Link copied');
  } else if (b < 18) {
    head('Maya’s Mac Studio    /    From Alex', 'Pick up the thread');
    line(0, 'PAY-318.mezair-thread', ice, true);
    row(1, 'Workspace', 'Mercury', white);
    button('Create private copy', 18);
  } else if (b < 20) {
    head('New task    /    Run on', 'Mezair Cloud Agents');
    row(0, 'Repository', 'payments', white);
    row(1, 'Codex', 'Isolated', ice);
    label(s, 'Test a receipt cache on retry.', 560, 957, 64, 1640);
    button('Start cloud agent', 20);
  } else if (b < 24) {
    head('Provider cloud sessions', 'Codex Cloud', iris);
    line(0, 'Trace how checkout generates retry keys.');
    line(1, 'Only the task prompt is shared.', muted);
    button('Send to Codex Cloud', 22);
  } else if (b < 26) {
    head('Cloud results    /    PAY-318', 'The cache works. So far.');
    row(0, 'Codex Cloud', 'Keys change', iris);
    row(1, 'Cached receipt', '1 charge');
    line(3, 'What if we lose the receipt?', white);
  } else if (b < 28) {
    head('Skills    /    Theo', 'Ask Council.');
    prompt('$council', 'Challenge the retry logic.');
    button('Run three reviews', 28);
  } else if (b < 34) {
    head('Recovery test    /    Order #8042', 'Crash the worker.');
    row(0, 'Gateway', 'Paid', green, 0);
    row(1, 'Worker', 'Crashed', red, 0.23);
    row(2, 'Local receipt', 'Missing', red, 0.46);
  } else if (b < 36) {
    head('Coder    /    payment.ts', 'One key per payment.');
    line(0, '−  key = randomUUID()', red, true);
    line(1, '+  key = payment.id', green, true);
    label(s, 'Save it before calling the gateway.', 558, 962, 72, 1660);
    label(s, 'Reuse it on every retry.', 558, 1080, 72, 1660, ice);
  } else if (b < 38) {
    head('Code & security review', 'Check the edge cases.');
    row(0, 'Different merchant', 'Isolated', green);
    row(1, 'Changed amount', 'Rejected', green);
    row(2, 'Same payment key', '1 receipt', green);
  } else if (b < 40) {
    head('Skills    /    Theo', 'Full Stop');
    prompt('$full-stop', 'Take this to a merge-ready PR.');
    button('Run and stop before merge', 40);
  } else if (b < 42) {
    head('Software factory    /    PAY-318', 'Prove the final patch.');
    row(0, 'Regression tests', '✓ Passed');
    row(1, 'Security review', '✓ Passed', green, 0.5);
    row(2, 'Council re-review', '✓ Clear', green, 1);
    const station = Math.min(5, Math.floor(t * 3.2));
    ['Intake', 'Build', 'Verify', 'PR', 'Checks', 'Merge', 'Confirm', 'Done'].forEach((name, i) => {
      const x = 552 + 213 * i;
      box(x, 1051, 193, 16, i < station ? green : i === station ? ice : border, 8);
      type(name, x, 1136, 42, i === station ? ice : i < station ? white : muted, 600);
    });
  } else if (b < 44) {
    head('Full Stop    /    PR #319', 'Ready to merge.', green);
    line(0, 'Checks passed. Reviews complete.');
    row(1, 'Auto-merge', 'Off', muted);
    label(s, 'Open. Waiting for Maya.', 560, 1060, 78, 1622, ice);
  } else if (b < 46) {
    head('GitHub    /    Mercury    /    Maya', 'Fix duplicate charges  #319');
    row(0, 'Alex', '✓ Approved');
    row(1, 'CI checks', '✓ Passed');
    button(t < 1.1 ? 'Merge pull request' : 'Confirm merge', 46);
  } else {
    head('Merged    /    PR #319', 'Crash. Restart. Retry.');
    row(0, 'Lost replies', fmt(proof.trials), white);
    row(1, 'Concurrent retries', fmt(proof.retries), ice);
    row(2, 'Duplicate charges', String(proof.duplicates), green, 0.9);
  }
}

export function mobile(s: Surface, b: number) {
  const { box, type } = s;
  const typed = write('Replay in test.', (b - 10.5) / 1.07);
  box(0, 190, 1170, 2207, bg);
  type('‹   Order #8042', 72, 354, 83, white, 700);
  type('●   Alex’s MacBook Pro', 78, 468, 49, green);
  box(125, 599, 984, 168, card, 45);
  type('Trace the payment.', 191, 709, 75, white, 600);
  type('Mezair', 74, 937, 54, fire, 650);
  type('Charge accepted.', 74, 1049, 77, white, 600);
  type('Reply timed out.', 74, 1143, 77, white, 600);
  if (b >= 12 - 1 / 16) {
    box(232, 1288, 857, 167, card, 45);
    type('Replay in test.', 293, 1397, 75, white, 600);
    type('Running on MacBook Pro', 76, 1659, 61, ice, 650);
    return;
  }
  box(49, 1348, 1074, 214, card, 55);
  label(s, typed ? typed + '|' : 'Message…', 102, 1487, 73, 806, typed ? white : muted);
  box(941, 1385, 139, 139, b >= 11.84 ? white : fire, 70);
  type('↑', 981, 1482, 80, bg, 700);
  if (b >= 10.43) {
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
