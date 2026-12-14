import { CanvasTexture, SRGBColorSpace } from 'three';
import { hits, stepSeconds, voices } from './score';

export const hot = '#ff893e',
  white = '#f7f7fa',
  muted = '#9facbf',
  green = '#69d8a6';
export function surface(w: number, h: number) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = 8;
  const c = canvas.getContext('2d')!;
  function box(x: number, y: number, width: number, height: number, color: string, r = 0) {
    c.fillStyle = color;
    c.beginPath();
    c.roundRect(x, y, width, height, r);
    c.fill();
  }
  function type(
    label: string,
    x: number,
    y: number,
    font: number,
    color = white,
    weight = 500,
    mono = false,
  ) {
    c.font =
      weight +
      ' ' +
      font +
      'px ' +
      (mono ? 'Menlo, monospace' : '"Helvetica Neue", Arial, sans-serif');
    c.fillStyle = color;
    c.fillText(label, x, y);
  }
  return { tex, c, box, type };
}
export type Surface = ReturnType<typeof surface>;
export function energy(t: number, pad: number) {
  let last = -100;
  for (const h of hits)
    if (h.pad === pad && h.step * stepSeconds <= t + 0.00001)
      last = Math.max(last, h.step * stepSeconds);
  return Math.exp(-14 * (t - last));
}
export function desktop({ c, type, box, tex }: Surface, t: number, shell: HTMLImageElement) {
  c.drawImage(shell, 0, 0, 2400, 1500);
  box(426, 0, 1974, 1170, '#0e111b');
  box(500, 1160, 1840, 285, '#0e111b');
  box(544, 1180, 1720, 230, '#181e2c', 48);
  const prompt = 'Build a drum machine.';
  const line = prompt.slice(0, Math.min(21, Math.floor((t - 1.6) * 5 + 0.01) * 4 + 1));
  type(t < 3.2 ? line : 'Ask anything…', 602, 1273, 46, t < 3.2 ? white : muted);
  if (t < 3.2) box(606 + c.measureText(line).width, 1229, 5, 58, hot);
  type('+      Agent    ·    This device', 602, 1364, 29, muted);
  type('Codex     ⌄         Build + verify     ⌄', 1595, 1364, 28, muted);
  box(2140, 1302, 80, 80, hot, 40);
  type('↑', 2161, 1358, 54, '#141218', 700);
  box(1570, 76, 685, 112, '#1c2332', 35);
  type(prompt, 1625, 148, 48);
  if (t >= 3.2) {
    type('Workflows', 553, 300, 66, white, 700);
    type('Build, review, and verify', 555, 373, 37, muted);
    ['Audio engine', 'Pad grid', 'Tests'].forEach((name, i) => {
      const y = 450 + 148 * i;
      const running = t >= 3.2 + i * 0.8;
      const done = t > 22;
      box(550, y, 1700, 125, '#191f2d', 23);
      box(595, y + 48, 27, 27, done ? green : running ? hot : '#515865', 15);
      type(name, 665, y + 80, 49, running ? white : muted, 600);
      type(['Codex', 'Claude Code', 'Cursor'][i], 1330, y + 76, 37, muted);
      type(
        done ? 'Passed' : running ? 'Running' : 'Ready',
        1910,
        y + 78,
        39,
        done ? green : running ? hot : muted,
      );
      if (running)
        box(
          565,
          y + 120,
          1660 * Math.min(1, 0.08 + (t - 3.2 - i * 0.8) / 7),
          4,
          done ? green : hot,
        );
    });
  }
  if (t >= 6.4 && t < 9.6) {
    const review = t < 8;
    const beat = Math.floor((t - (review ? 6.4 : 8)) * 2.5 + 0.0001);
    box(450, 0, 1950, 1160, '#0e111b');
    type(review ? 'Code review' : 'Security scan', 550, 403, 114, white, 700);
    if (review) {
      type('src/audio/kick.ts', 559, 500, 44, muted, 500, true);
      type('   kick.start(now);', 600, 655, 52, white, 500, true);
      if (beat >= 1) {
        box(550, 716, 1660, 136, '#311d28', 17);
        type('−  kick.stop(now);', 600, 803, 52, '#ff9aa0', 500, true);
      }
      if (beat >= 2) {
        box(550, 864, 1660, 136, '#102b26', 17);
        type('+  kick.stop(now + 0.36);', 600, 951, 52, green, 600, true);
      }
    } else {
      ['Secrets', 'Dependencies', 'Source code'].forEach((name, i) => {
        const y = 492 + i * 166;
        const done = beat > i;
        box(550, y, 1660, 143, '#191f2d', 20);
        type(name, 610, y + 94, 60, white, 600);
        type(
          done ? '✓  Clear' : beat === i ? 'Scanning…' : 'Queued',
          1740,
          y + 92,
          54,
          done ? green : beat === i ? hot : muted,
          600,
        );
      });
    }
  }
  if (t >= 9.6 && t < 22) {
    box(540, 425, 1720, 650, '#131a26', 36);
    type('>_', 644, 594, 84, hot, 600, true);
    type('Command approval', 808, 590, 70, white, 700);
    type('Start the drum machine preview', 646, 704, 49, muted);
    box(635, 777, 1510, 169, '#080c14', 24);
    type('pnpm dev', 700, 890, 76, white, 500, true);
  }
  if (t >= 22) {
    box(1260, 28, 1090, 1118, '#0e111b');
    box(500, 405, 760, 725, '#0e111b');
    ['Audio engine', 'Pad grid', 'Code review', 'Security scan', '16 tests passed'].forEach(
      (name, i) => {
        const y = 525 + i * 124;
        type('✓', 567, y, 54, green, 600);
        type(name, 653, y, 57, i === 4 ? green : white, 600);
      },
    );
  }
  tex.needsUpdate = true;
}
export function phone({ c, type, box, tex }: Surface, t: number) {
  c.clearRect(0, 0, 1170, 2532);
  box(0, 0, 1170, 2532, '#0f141c', 149);
  type('9:41', 127, 112, 46, white, 700);
  for (let i = 0; i < 4; i++) box(864 + i * 17, 106 - i * 10, 12, 10 + i * 10, white, 4);
  box(956, 72, 82, 41, white, 10);
  box(962, 78, 70, 29, '#0f141c', 5);
  box(968, 84, 51, 17, white, 4);
  box(391, 44, 388, 114, '#000', 65);
  box(686, 74, 53, 53, '#101424', 30);
  box(698, 81, 20, 20, '#272f4c', 12);
  type('Inbox', 64, 365, 104, white, 700);
  type('Needs attention', 64, 554, 59, white, 600);
  type('Across all workspaces', 65, 628, 40, muted);
  const done = t >= 22.4;
  box(985, 485, 114, 95, '#202836', 50);
  type(done ? '0' : '1', 1029, 548, 44);
  box(54, 718, 1062, done ? 360 : 1002, '#171d27', 45);
  if (done) {
    type('Inbox clear', 116, 875, 62, green, 700);
    type('No pending approvals', 116, 963, 46, muted);
  } else {
    type('>_', 110, 874, 60, '#facc15', 700, true);
    type('Command approval', 235, 872, 66, white, 600);
    type('Start the drum machine preview', 113, 978, 50, '#c4cedb');
    box(108, 1050, 953, 161, '#0a0e16', 22);
    type('pnpm dev', 151, 1154, 61, white, 500, true);
    box(110, 1254, 359, 80, '#202836', 35);
    type('drum-machine', 149, 1310, 40, muted);
    const press = t >= 22.3 ? 13 : 0;
    box(110 + press, 1394 + press, 462 - 2 * press, 135 - 2 * press, press ? '#f6fffa' : green, 34);
    type('Approve once', 166, 1479, 52, '#101621', 700);
    box(601, 1394, 459, 135, '#283242', 34);
    type('For session', 684, 1479, 52, white, 600);
    box(110, 1564, 950, 109, '#341d29', 30);
    type('Decline', 491, 1638, 50, '#ff858a', 600);
  }
  box(431, 2462, 308, 13, white, 8);
  tex.needsUpdate = true;
}
export function padFace(i: number, heavy = false) {
  const { tex, c, type, box } = surface(512, 512);
  c.textAlign = 'center';
  box(0, 0, 512, 512, '#141419', 44);
  const g = c.createLinearGradient(10, 0, 420, 512);
  g.addColorStop(0, '#46474d');
  g.addColorStop(0.5, '#25262b');
  g.addColorStop(1, '#16171a');
  c.fillStyle = g;
  c.beginPath();
  c.roundRect(5, 5, 502, 502, 40);
  c.fill();
  type(String(i + 1).padStart(2, '0'), 73, 83, 36, '#bcb9b7', 500, true);
  box(388, 53, 71, 14, hot, 8);
  type(
    heavy && i >= 12 ? ['E', 'G', 'F♯', 'D'][i - 12] : voices[i],
    256,
    436,
    38,
    white,
    600,
    true,
  );
  for (let j = 0; j < 41; j++) {
    const h =
      4 +
      Math.abs(Math.sin(j * 0.38 + i) * Math.cos(j * (i + 1) * 0.07)) *
        146 *
        Math.sin((Math.PI * j) / 41);
    box(95 + j * 8, 242 - h / 2, 4, h, '#d5ccc5', 3);
  }
  return tex;
}
