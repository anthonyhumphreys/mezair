import { type Surface, white, green, muted, hot } from '../drop/screens';
import { clamp } from '../drop/transfer';
import { replay } from './replay';

const cyan = '#83deff',
  red = '#ff787c',
  purple = '#c69aff',
  bg = '#0c111a',
  card = '#1a2231';
const challenge = 'Race two replicas.';
const write = (line: string, k: number) => line.slice(0, Math.ceil(clamp(k) * line.length));
const sql = replay.sql.split(/ (?=SET|WHERE|AND|RETURNING)/);
export function desktop(s: Surface, f: number) {
  const { box, type } = s;
  const maya = f >= 1440 && f < 2080;
  const git = f >= 2400;
  const accent = maya ? cyan : hot;
  box(420, 0, 1980, 1500, bg);
  box(0, 300, 420, 360, '#111621');
  type('Checkout', 65, 400, 52, white, 700);
  type('Seat 7A', 65, 481, 40, muted);
  const head = (label: string, size = 100) => type(label, 551, 432, size, white, 700);
  const action = (label: string, active: boolean) => {
    box(551, 953, 1650, 162, active ? green : accent, 32);
    type(label, 625, 1059, 69, bg, 700);
  };
  function row(y: number, left: string, right: string, color = white) {
    box(551, y, 1650, 165, card, 30);
    type(left, 614, y + 105, 61, white, 600);
    type(right, 1440, y + 105, 59, color, 600);
  }
  if (git) {
    const merged = f >= 2560;
    box(0, 0, 2400, 1500, '#0d1117');
    type('GitHub    /    studio    /    checkout', 555, 234, 54, muted, 600);
    head('Fix double booking  #482', 93);
    type('Maya    •    fix/seat-race   →   main', 560, 549, 52, muted);
    row(628, 'Alex', '✓  Approved', green);
    row(821, 'CI checks', '✓  Passed', green);
    box(550, 1046, 1650, 161, merged ? '#8957e5' : f >= 2555 ? white : '#238636', 26);
    type(
      merged ? '✓   Maya merged into main' : f < 2500 ? 'Merge pull request' : 'Confirm merge',
      626,
      1150,
      68,
      f >= 2555 && !merged ? bg : white,
      700,
    );
    if (merged) type('Merged', 1870, 236, 56, purple, 700);
    return;
  }
  type(
    'Mezair    /    ' + (maya ? 'Maya' : 'Alex') + '    /    checkout',
    554,
    225,
    52,
    accent,
    600,
  );
  if (f < 480) {
    head('Double booking');
    type(write('Trace both requests for 7A.', (f - 320) / 53), 560, 578, 72, white, 500);
    if (f >= 380) row(669, 'Worker A', 'Read   •   free', hot);
    if (f >= 420) row(869, 'Worker B', 'Read   •   free', cyan);
  } else if (f < 1040) {
    head('A race condition.');
    type('Both read “free” before either wrote.', 556, 581, 72, muted);
    type('Proposed fix', 562, 771, 56, hot, 600);
    box(552, 842, 1650, 207, card, 32);
    type('Lock the seat in memory.', 621, 974, 78, white, 600);
  } else if (f < 1200 || (f >= 1920 && f < 2080)) {
    const fixed = f >= 1920;
    const results = fixed ? replay.after : replay.before;
    head(fixed ? 'Replay the race.' : 'Two servers. Two locks.', 94);
    type('Concurrent requests    /    seat 7A', 560, 560, 57, muted);
    results.forEach((status, i) => {
      const visible = f >= (fixed ? 1920 : 1040) + i * 40;
      row(
        623 + i * 193,
        'Request ' + (i + 1),
        visible ? (status === 201 ? '201   Created' : '409   Conflict') : 'Pending',
        visible ? (fixed ? green : red) : muted,
      );
    });
    if (f >= (fixed ? 2000 : 1120))
      type(
        fixed ? replay.trials + ' runs. Zero duplicates.' : 'Still booked twice.',
        558,
        1154,
        77,
        fixed ? green : red,
        700,
      );
  } else if (f < 1440) {
    head('Share “Seat 7A”');
    type('Thread snapshot', 560, 596, 67, muted);
    type('Reproduction + failing test', 560, 724, 71, white, 600);
    type('Members of Studio North', 560, 847, 56, accent);
    action(f < 1320 ? 'Publish link' : '✓   Link copied', f >= 1320);
  } else if (f < 1600) {
    head('Pick up a shared thread', 99);
    type('Alex    /    Seat 7A.mezair-thread', 559, 580, 59, cyan, 500, true);
    row(666, 'Workspace', 'checkout');
    action(f < 1560 ? 'Pick up the thread' : '✓   Private thread created', f >= 1560);
  } else if (f < 1760) {
    head('Maya’s private thread', 99);
    type('Alex’s test    /    two successful writes', 556, 583, 60, muted);
    box(550, 738, 1650, 303, card, 35);
    type(
      write('Use one atomic write.', (f - 1610) / 85) + (f < 1755 ? '|' : ''),
      618,
      920,
      83,
      white,
      600,
    );
    box(1994, 822, 139, 139, f < 1755 ? cyan : white, 70);
    type('↑', 2031, 918, 82, bg, 700);
  } else if (f < 1920) {
    head('Claim only if free.');
    type('checkout.sql', 555, 551, 51, muted, 500, true);
    sql.forEach((line, i) => {
      const key = i === 3;
      if (f < 1760 + 15 * i) return;
      if (key) box(544, 909, 1650, 108, '#123529', 16);
      type(line, 603, 675 + i * 106, 68, key ? green : white, key ? 700 : 500, true);
    });
  } else if (f < 2240) {
    head('PR review   #482');
    type('Maya    /    Fix double booking', 560, 565, 60, cyan);
    box(550, 653, 1640, 177, card, 31);
    type('AND owner IS NULL', 616, 765, 69, green, 600, true);
    type('Alex', 559, 959, 53, hot, 600);
    type(write('What if no row comes back?', (f - 2120) / 60), 556, 1077, 75, white, 600);
  } else {
    head('Review changes');
    type('Maya    /    checkout.ts', 558, 557, 52, cyan, 500, true);
    type('−  return created();', 574, 704, 62, red, 500, true);
    if (f >= 2260) type('+  if (!seat) return conflict();', 574, 821, 62, green, 500, true);
    if (f >= 2280) type('+  return created();', 574, 925, 62, green, 500, true);
    if (f >= 2320) type('✓   409 Conflict test passed', 560, 1110, 75, green, 600);
  }
}

export function phone(s: Surface, f: number) {
  const { box, type } = s;
  box(0, 190, 1170, 2210, '#0f141c');
  type('‹   Seat 7A', 60, 365, 88, white, 700);
  type('●   Alex’s MacBook Pro', 77, 473, 47, green);
  box(142, 605, 971, 149, card, 42);
  type('Trace both requests.', 213, 705, 72, white, 500);
  type('Both saw a free seat.', 73, 940, 70, white, 600);
  type('Proposed fix', 74, 1102, 52, hot, 600);
  type('Use a local lock.', 75, 1209, 70, white, 600);
  const line = write(challenge, (f - 866) / 109);
  if (f >= 1035) {
    box(240, 1348, 862, 181, card, 43);
    type(challenge, 314, 1463, 70, white, 600);
    type(
      f < 1070 ? 'Running test…' : '✕   Duplicate booking',
      79,
      1713,
      67,
      f < 1070 ? muted : red,
      600,
    );
  } else {
    box(48, 1371, 1074, 210, card, 54);
    type(f < 866 ? 'Message…' : line + '|', 102, 1502, 66, f < 866 ? muted : white);
    box(947, 1405, 138, 138, f >= 1029 ? white : hot, 70);
    type('↑', 985, 1501, 86, bg, 700);
    if (f >= 859) {
      ['QWERTYUIOP', 'ASDFGHJKL', 'ZXCVBNM'].forEach((keys, r) =>
        [...keys].forEach((key, i) => {
          const x = (1170 - 112 * keys.length) / 2 + i * 112,
            y = 1657 + 155 * r;
          const active = key === line.at(-1)?.toUpperCase() && f < 975;
          box(x, y, 99, 135, active ? hot : '#313947', 19);
          type(key, x + 26, y + 89, 58, active ? bg : white);
        }),
      );
      box(262, 2132, 644, 125, '#313947', 22);
      type('space', 501, 2215, 52);
    }
  }
}
