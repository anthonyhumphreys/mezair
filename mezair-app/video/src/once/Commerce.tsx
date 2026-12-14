import { useEffect, useMemo } from 'react';
import { AbsoluteFill } from 'remotion';
import * as T from 'three';
import { surface } from '../drop/screens';
import { ease, clamp } from '../drop/transfer';
import { Phone } from '../drop/Rig';
import { red, ice, fire, price } from './screens';

const ink = '#10121a',
  paper = '#f7f4ed',
  lime = '#8bf3af';
function wallet(s: ReturnType<typeof surface>, b: number) {
  const { box, type, c } = s;
  box(0, 188, 1170, 2197, ink);
  const charged = b >= 1;
  type('‹    MERCURY', 76, 371, 68, '#f6f6fa', 700);
  type('Order #8042', 80, 609, 62, '#adbdcf');
  type('Studio headphones', 75, 749, 88, 'white', 650);
  // Brushed-metal card with an inset chip and a fine engraved wave field.
  const surfaceColor = c.createLinearGradient(88, 900, 1005, 1410);
  surfaceColor.addColorStop(0, '#e7ecfc');
  surfaceColor.addColorStop(0.43, '#aeb8d1');
  surfaceColor.addColorStop(1, '#646e83');
  c.fillStyle = surfaceColor;
  c.beginPath();
  c.roundRect(74, 884, 1022, 558, 54);
  c.fill();
  c.save();
  c.clip();
  for (let i = 0; i < 83; i++) {
    c.strokeStyle = i % 5 === 0 ? '#ffffff80' : '#ffffff2b';
    c.lineWidth = 2.7;
    c.beginPath();
    c.moveTo(140 + i * 11, 1490);
    c.bezierCurveTo(900 + i * 15, 1200, 360 + i * 11, 1170, 430 + i * 14, 846);
    c.stroke();
  }
  c.restore();
  type('M', 140, 1047, 94, ink, 800);
  box(141, 1117, 153, 115, '#ded0aa', 20);
  for (let j = 0; j < 3; j++) box(141, 1144 + j * 29, 153, 2, '#938260');
  box(180, 1137, 75, 78, '#b5a178', 14);
  box(183, 1140, 69, 72, '#e4d5b1', 12);
  type('••••   4431', 142, 1350, 64, ink, 700, true);
  type('Total', 86, 1707, 69, '#c0c7d6');
  type(price, 723, 1707, 87, 'white', 700);
  box(65, 1833, 1040, 201, charged ? lime : b > 0.91 ? ice : paper, 67);
  c.textAlign = 'center';
  type(charged ? '✓   Paid' : 'Pay ' + price, 585, 1962, 84, ink, 700);
  c.textAlign = 'left';
}
function Receipt({ duplicate, b }: { duplicate: boolean; b: number }) {
  const geo = useMemo(() => new T.PlaneGeometry(4.77, 5.42, 1, 60), []);
  const map = useMemo(() => {
    const { c, box, type, tex } = surface(1056, 1200);
    box(0, 0, 1056, 1200, paper);
    c.globalCompositeOperation = 'destination-out';
    for (let i = 0; i <= 33; i++) {
      for (const y of [0, 1200]) {
        const x = 32 * i;
        c.beginPath();
        c.moveTo(x - 16, y);
        c.lineTo(x, y === 0 ? 19 : 1181);
        c.lineTo(x + 16, y);
        c.fill();
      }
    }
    c.globalCompositeOperation = 'source-over';
    type('MERCURY', 79, 159, 78, ink, 800);
    type('Order #8042', 80, 258, 51, ink, 550, true);
    for (let j = 0; j < 30; j++) box(81 + j * 30, 337, 16, 4, ink);
    type('Card payment', 80, 468, 55, ink);
    type(price, 70, 687, 194, ink, 700);
    box(77, 758, 894, 107, duplicate ? '#fac6c4' : '#c1efd1', 22);
    type(duplicate ? 'PAID   /   TX-4902' : 'PAID   /   TX-4901', 122, 832, 56, ink, 700, true);
    for (let i = 0; i < 115; i++) {
      const start = 80 + i * 7.77;
      box(start, 966, (i * (duplicate ? 31 : 13)) % 17 < 6 ? 2 : 5, 124, ink);
    }
    return tex;
  }, [duplicate]);
  useEffect(
    () => () => {
      geo.dispose();
      map.dispose();
    },
    [geo, map],
  );
  const attr = geo.attributes.position;
  const t = b % 2;
  for (let i = 0; i < attr.count; i++) {
    const y = attr.getY(i);
    attr.setZ(i, 0.092 * y * y + 0.1 * Math.sin(y * 1.04 - 3.5 * t) * (1.2 - y * 0.31));
  }
  attr.needsUpdate = true;
  geo.computeVertexNormals();
  return (
    <mesh geometry={geo}>
      <meshStandardMaterial
        map={map}
        side={T.DoubleSide}
        alphaTest={0.5}
        roughness={0.88}
        emissiveMap={map}
        emissive="white"
        emissiveIntensity={0.18}
      />
    </mesh>
  );
}

export function Commerce({ b, hit }: { b: number; hit: number }) {
  const after = b >= 48;
  if (b < 2) {
    const turn = ease(b / 0.8),
      press = ease((b - 0.64) / 0.32),
      pull = ease((b - 1.13) / 0.88);
    return (
      <group
        position={[3.57 - press * 1.12, 1.7 + press * 1.96 - pull * 3.9, 0]}
        scale={1.82 + turn * 0.29 + press * 0.47 - 1.32 * pull + 0.021 * hit}
        rotation={[-0.11 + 0.12 * turn, -0.75 + 0.65 * turn - 0.33 * pull, -0.17 + 0.21 * turn]}
      >
        <Phone t={(b * 100) / 60} paint={(s) => wallet(s, b)} />
      </group>
    );
  }
  const reveal = ease((b - (after ? 48 : 2)) / 0.43);
  const double = after ? 0 : ease((b - 2.5) / 0.25);
  return (
    <group position={[0, -1.02, 0]} scale={0.82 + 0.064 * reveal + 0.012 * hit}>
      {double > 0 && (
        <group
          position={[3.17 * double, 0.01, -0.55 + 0.4 * double]}
          rotation={[-0.11, -0.38 * double, -0.13 * double]}
        >
          <Receipt duplicate b={b} />
        </group>
      )}
      <group
        position={[-3.07 * double, -1.32 * (1 - reveal), 0]}
        rotation={[-0.12, 0.91 * (1 - reveal) + 0.27 * double + 0.06, 0.106 * double + 0.043]}
      >
        <Receipt duplicate={false} b={b} />
      </group>
    </group>
  );
}

export function CommerceTitle({ b }: { b: number }) {
  if (b < 2)
    return (
      <AbsoluteFill
        style={{
          justifyContent: 'center',
          paddingLeft: 261,
          fontSize: 295,
          lineHeight: 0.96,
          letterSpacing: '-.069em',
        }}
      >
        <div>One tap.</div>
        <div style={{ color: lime, opacity: ease((b - 1) * 8) }}>{price}</div>
      </AbsoluteFill>
    );
  const fixed = b >= 48;
  return (
    <AbsoluteFill style={{ alignItems: 'center', paddingTop: 145 }}>
      <div style={{ fontSize: 221, letterSpacing: '-.066em' }}>One order.</div>
      <div
        style={{
          fontSize: 215,
          letterSpacing: '-.066em',
          lineHeight: 1,
          color: fixed ? lime : red,
          opacity: fixed ? ease((b - 48.28) * 6) : ease((b - 2.5) * 9),
        }}
      >
        {fixed ? 'Charged once.' : 'Charged twice.'}
      </div>
    </AbsoluteFill>
  );
}

export function Crash({ b }: { b: number }) {
  const t = b - 32;
  return (
    <AbsoluteFill style={{ padding: '270px 295px', justifyContent: 'center' }}>
      <div style={{ fontSize: 88, color: fire, marginBottom: 86, letterSpacing: '-.03em' }}>
        Order #8042 / Crash replay
      </div>
      {['Gateway took £84.', 'Worker died before saving.', 'Retry took another £84.'].map(
        (line, i) => {
          const u = clamp((t - i * 0.5) * 6);
          return (
            <div
              key={i}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 75,
                opacity: u,
                transform: 'translateX(' + (1 - ease(u)) * 145 + 'px)',
                color: i === 2 ? red : 'white',
              }}
            >
              <div style={{ fontFamily: 'Menlo,monospace', fontSize: 88, color: '#abb5c6' }}>
                0{i + 1}
              </div>
              <div style={{ fontSize: 202, lineHeight: 1.27, letterSpacing: '-.063em' }}>
                {line}
              </div>
            </div>
          );
        },
      )}
    </AbsoluteFill>
  );
}
