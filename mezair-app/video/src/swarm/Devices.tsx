import { ThreeCanvas } from '@remotion/three';
import { NoToneMapping } from 'three';
import { useVideoConfig } from 'remotion';
import { Studio } from '../drop/Film';
import { Laptop, Phone } from '../drop/Rig';
import { Badge } from '../brace/Stage';
import { green, hot, muted, white, type Surface } from '../drop/screens';
import { cue, snap, smooth, impact, type Shot } from './timeline';

function workspace({ c, box, type }: Surface, b: number) {
  box(0, 0, 2400, 1500, '#0b1020');
  for (let i = 0; i < 3; i++) box(60 + i * 64, 54, 36, 36, ['#ff655d', '#ffc14d', green][i], 18);
  type('Mezair', 1024, 116, 92, white, 600);
  box(0, 176, 2400, 4, '#273146');
  type('Workspace', 136, 359, 97, muted);
  type('Acme', 125, 609, 257, white, 700);
  const k = snap((b - 1) / 0.72);
  c.globalAlpha = 0.7 + 0.3 * k;
  type('↻', 1550, 569, 175, green, 600);
  type('Synced', 1750, 560, 133, green, 600);
  c.globalAlpha = 1;
  ['Workflows', 'Custom agents', 'Settings'].forEach((label, i) => {
    const y = 712 + i * 237;
    box(117, y, 2166, 209, '#172033', 30);
    type(label, 197, y + 147, 127, white, 600);
    c.strokeStyle = green;
    c.lineCap = 'round';
    c.lineJoin = 'round';
    c.lineWidth = 20;
    const p = snap((b - 1 - i * 0.13) / 0.34);
    if (b < 1 || p > 0) {
      c.beginPath();
      c.moveTo(2040, y + 105);
      c.lineTo(2081, y + 147);
      c.lineTo(2164, y + 63);
      c.stroke();
    } else box(2033, y + 97, 120, 11, hot, 5);
  });
}

// A paired host thread in the companion. The message moves out of the composer
// at the send transient and the host's live output follows beneath it.
function thread({ c, box, type }: Surface, b: number) {
  box(0, 190, 1170, 2190, '#0f141c');
  type('‹', 58, 340, 124, hot, 500);
  type('Acme', 176, 334, 92, white, 700);
  type('Checkout tests', 66, 531, 106, white, 700);
  type('Codex   ·   MacBook Pro', 72, 636, 62, muted, 500);
  box(63, 727, 921, 182, '#1c2534', 49);
  type('Mac tests passed.', 115, 846, 82, green, 600);
  const sent = snap((b - cue.send) / 0.35);
  const y = 1070 - 87 * sent;
  box(57 + 70 * sent, y, 1056 - 70 * sent, 376, sent ? '#ff934d' : '#262e3e', 64);
  const color = sent ? '#101621' : white;
  type('Now test it on', 117 + 70 * sent, y + 152, 111, color, 650);
  type('Linux too.', 117 + 70 * sent, y + 288, 111, color, 650);
  if (!sent) {
    c.beginPath();
    c.arc(968, y + 253, 87, 0, Math.PI * 2);
    c.fillStyle = hot;
    c.fill();
    type('↑', 933, y + 295, 136, '#111621', 700);
  }
  if (b >= cue.tests) {
    const k = snap((b - cue.tests) / 0.25);
    box(58, 1445, 1054, 304, '#102b25', 47);
    type('Remote Linux', 113, 1556, 73, green, 600);
    type('$ pnpm test', 112, 1682, 88, white, 600, true);
    box(94, 1785, 935 * k, 13, green, 7);
  }
}

function Computers({ b, tall }: Shot) {
  const split = snap((b - 0.83) / 1.05);
  const fly = smooth((b - 2.58) / 0.46);
  const angle = 1 - snap(b / 0.94);
  const scale = (tall ? 0.55 : 0.674) + 0.02 * angle - (tall ? 0.102 : 0.172) * split;
  return (
    <group scale={1 + fly * 3.8} position-y={fly * 2.1}>
      {[-1, 1].map((s) => (
        <group
          key={s}
          position={[s * (tall ? 2.74 : 5.92) * split, tall ? -2.27 : -0.72, -4.25]}
          scale={(tall ? 0.34 : 0.408) * split + 0.001}
          rotation={[-0.045, -s * 0.5, -s * 0.04]}
        >
          <Laptop t={0} monitor paint={(p) => workspace(p, b)} />
        </group>
      ))}
      <group
        position={[0, (tall ? -0.52 : -0.61) + (tall ? 1.82 : 0.15) * split, 0]}
        rotation={[-0.075, 0.37 * angle + 0.085 * Math.cos(1.86 * b), 0.048 * angle]}
        scale={scale + 0.012 * impact(b)}
      >
        <Laptop t={0} paint={(p) => workspace(p, b)} />
      </group>
    </group>
  );
}

function Companion({ b, tall }: Shot) {
  const t = b - cue.phone;
  const land = snap(t / 0.52);
  const send = smooth((b - cue.send + 0.28) / 0.8);
  const scale = tall ? 1.73 - 0.865 * send : 1.83 - 0.956 * send;
  return (
    <group
      position={[
        (tall ? 0 : -2.64 - 1.08 * send) * land,
        tall ? -0.52 + 2.03 * send : -0.44 + 0.44 * send,
        0,
      ]}
      rotation={[
        0.075 - 0.15 * send,
        -0.82 + 0.69 * land + 0.45 * send,
        -0.23 + 0.16 * land + 0.105 * send,
      ]}
      scale={scale * (1 + 0.41 * (1 - land))}
    >
      <Phone t={0} paint={(p) => thread(p, b)} />
    </group>
  );
}

export function Stage(shot: Shot) {
  const { width, height } = useVideoConfig();
  const { b, h, tall } = shot;
  const end = b >= cue.brand;
  if (b >= cue.mesh && b < cue.phone) return null;
  return (
    <ThreeCanvas
      width={width}
      height={height}
      camera={{
        position: [0, 0, 24],
        fov: (2 * Math.atan(h / 240 / 24) * 180) / Math.PI,
        near: 0.05,
        far: 100,
      }}
      gl={{ antialias: true, alpha: true, toneMapping: NoToneMapping }}
    >
      {end ? (
        <group position-y={tall ? 2.11 : 2.01} scale={tall ? 0.53 : 0.49}>
          <Badge b={16 + (b - cue.brand) * 0.76} trace={b - cue.brand} />
        </group>
      ) : (
        <>
          <Studio t={b * 0.4} />
          {b < cue.mesh ? <Computers {...shot} /> : <Companion {...shot} />}
        </>
      )}
    </ThreeCanvas>
  );
}
