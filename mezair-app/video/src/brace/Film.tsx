import { useLayoutEffect, useRef } from 'react';
import { AbsoluteFill, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import { Audio } from '@remotion/media';
import { ThreeCanvas } from '@remotion/three';
import { NoToneMapping } from 'three';
import { Studio } from '../drop/Film';
import { clamp, ease } from '../drop/transfer';
import { hot, white, green } from '../drop/screens';
import { Badge, Devices } from './Stage';

const attack = (t: number) => 1 - (1 - clamp(t)) ** 4;
const ink = '#0b1020';
const tau = Math.PI * 2;

// The status ring opens into a bundle of filaments on the drop. All displacement
// is a function of musical time so renders can seek directly to any frame.
function Light({ b }: { b: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const c = ref.current!.getContext('2d')!;
    const kick = Math.exp(-6 * (b % 1));
    c.setTransform(2, 0, 0, 2, 1920, 1080);
    c.clearRect(-960, -540, 1920, 1080);
    c.save();
    if (b < 4) {
      const on = b >= 2;
      const tint = on ? green : hot;
      const r = 689 - 95 * attack(b) + 11 * kick + 420 * ease((b - 3.48) / 0.55);
      c.rotate(b * 0.35);
      for (let j = 0; j < 4; j++) {
        c.strokeStyle = tint;
        c.globalAlpha = [0.15, 0.25, 0.08, 0.13][j];
        c.lineWidth = [0.9, 2, 0.9, 1.5][j];
        c.beginPath();
        c.arc(0, 0, r + [0, 74, 78, 235][j], 0, tau);
        c.stroke();
      }
      for (let i = 0; i < 300; i++) {
        const lit = on || i < 300 * clamp(b / 2);
        c.fillStyle = lit ? tint : white;
        c.globalAlpha = (lit ? 0.84 : 0.13) * (0.56 + 0.44 * Math.cos((i * tau) / 60 + b * 4) ** 2);
        c.fillRect(
          r + 11,
          0,
          (i % 5 === 0 ? 52 : 23) + 7 * Math.cos(i * 0.32 + b * 8),
          i % 5 === 0 ? 5 : 2,
        );
        if (i % 5 === 0) c.fillRect(r + 212, 0, 24, 2);
        c.rotate(tau / 300);
      }
      c.strokeStyle = tint;
      c.lineWidth = 6;
      c.globalAlpha = 0.84;
      c.shadowBlur = 38;
      c.shadowColor = tint;
      for (let i = 0; i < 4; i++) {
        const a = (i * tau) / 4 + b * 2.7;
        c.beginPath();
        c.arc(0, 0, r + 94, a, a + 0.42);
        c.stroke();
      }
    } else {
      const orange = b >= 12 && b < 16;
      const tail = b >= 16;
      const flight = b < 7 ? b - 4 : b < 10 ? b - 7 : b < 12 ? b - 10 : b % 4;
      c.globalCompositeOperation = orange ? 'source-over' : 'lighter';
      const x = 1 - attack(flight / 0.88);
      const fade = tail ? 1 - 0.84 * ease(flight / 2) : 1;
      c.rotate(orange ? -0.23 : tail ? -0.32 : -0.22);
      for (let i = 0; i < 102; i++) {
        const k = i / 101;
        const a = (k - 0.5) * Math.PI;
        const y = Math.sin(a) * (tail ? 615 : 479) + Math.cos(a * 4 + flight * 2.8) * 34;
        const shift = Math.sin(flight * 1.35 + k * 4) * 205;
        c.beginPath();
        c.moveTo(-1490, 1.55 * y + shift);
        c.bezierCurveTo(
          -260,
          y * 1.54 - shift,
          170 + 360 * x,
          -y * 0.6 + shift,
          1530,
          y * 2 - shift,
        );
        c.lineWidth = i % 7 === 0 ? 2.3 : 1;
        c.strokeStyle = orange ? '#ffdfab' : i % 9 === 0 ? '#ffd9af' : hot;
        c.globalAlpha =
          ((orange ? 0.19 : 0.055) + 0.15 * kick + 0.16 * x) * fade * (i % 7 === 0 ? 1 : 0.45);
        c.stroke();
      }
      for (let i = 1; i < 480; i++) {
        const h = ((i * 711.21) % 1230) - 615;
        const z = (i * 1.618) % 1;
        const u = ((i * 121.74 + (flight * 515 + 650 * (1 - x)) * z) % 2400) - 1300;
        c.fillStyle = orange ? '#ffefb8' : i % 3 === 0 ? hot : white;
        c.globalAlpha = (0.18 + 0.55 * z) * fade;
        c.fillRect(u, h, 1 + z * z * (4 + kick * 29 + x * 185), 0.5 + z * 2);
      }
    }
    c.restore();
  }, [b]);
  return (
    <canvas
      ref={ref}
      width={3840}
      height={2160}
      style={{ position: 'absolute', width: '100%', height: '100%' }}
    />
  );
}

function Enrolment({ b }: { b: number }) {
  const go = attack((b - 2) / 0.39);
  const zoom = 1 + 0.14 * (1 - attack(b / 0.56)) + 0.04 * b + 0.37 * ease((b - 3.65) / 0.35);
  return (
    <AbsoluteFill
      style={{ justifyContent: 'center', alignItems: 'center', transform: 'scale(' + zoom + ')' }}
    >
      <div style={{ fontSize: 99, letterSpacing: '-.034em', fontWeight: 600, marginBottom: 20 }}>
        Apple Enrolment
      </div>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 44,
          transform: 'scale(' + (1 + 0.12 * (1 - go) * Number(b >= 2)) + ')',
        }}
      >
        <svg width="186" height="186" viewBox="0 0 200 200">
          <circle
            cx="100"
            cy="100"
            r="89"
            fill={b >= 2 ? green : 'none'}
            stroke={b >= 2 ? green : hot}
            strokeWidth={13}
            pathLength="1"
            strokeDasharray={clamp(0.05 + b * 0.48) + ' 1'}
            transform="rotate(-90 100 100)"
          />
          <path
            d="M51 99L87 135L152 67"
            stroke={go > 0 ? ink : 'none'}
            fill="none"
            strokeWidth="19"
            strokeLinecap="round"
            strokeLinejoin="round"
            pathLength="1"
            strokeDasharray={go + ' 1'}
          />
        </svg>
        <div
          style={{
            fontSize: 272,
            lineHeight: 1,
            letterSpacing: '-.041em',
            paddingRight: 17,
            WebkitTextStroke: b < 2 ? '2px #cbd6e6' : '0px',
            color: b < 2 ? 'transparent' : green,
            textShadow: b < 2 ? 'none' : '0 0 80px #48d59742',
          }}
        >
          Active
        </div>
      </div>
    </AbsoluteFill>
  );
}

function Copy({ b }: { b: number }) {
  if (b < 4) return <Enrolment b={b} />;
  if (b >= 16) {
    const u = attack((b - 16) / 0.52);
    return (
      <div
        style={{
          position: 'absolute',
          top: 690,
          width: '100%',
          textAlign: 'center',
          fontSize: 191,
          letterSpacing: '-.044em',
          transform: 'scale(' + (1 + 0.25 * (1 - u)) + ')',
        }}
      >
        Brace for <span style={{ color: hot }}>beta.</span>
      </div>
    );
  }
  if (b >= 10 && b < 12) return null;
  const [a, z, start] =
    b < 7
      ? (['Parallel', 'agents.', 4] as const)
      : b < 10
        ? (['Approve', 'on iPhone.', 7] as const)
        : (['Mezair', 'incoming.', 12] as const);
  const t = b - start;
  const leave =
    start === 7
      ? ease((t - 1.26) / 0.5)
      : start === 12
        ? ease((t - 3.23) / 0.65)
        : ease((t - 2.76) / 0.3);
  return (
    <div
      style={{
        position: 'absolute',
        left: 111,
        top: '50%',
        transform: 'translateY(-50%) translateX(' + -1000 * leave + 'px)',
        fontSize: start === 12 ? 174 : start === 7 ? 152 : 183,
        letterSpacing: '-.043em',
        lineHeight: 1.01,
        color: start === 12 ? ink : white,
      }}
    >
      {[a, z].map((line, i) => (
        <div
          key={line}
          style={{ overflow: 'hidden', paddingRight: 26, paddingBottom: 20, marginBottom: -20 }}
        >
          <div
            style={{
              transform: 'translateY(' + 110 * (1 - attack((t + 0.04 - i * 0.17) / 0.51)) + '%)',
              color: i && start !== 12 ? (start === 7 ? green : hot) : undefined,
            }}
          >
            {line}
          </div>
        </div>
      ))}
    </div>
  );
}

export function Brace() {
  const { width, height, fps } = useVideoConfig();
  const b = useCurrentFrame() / (fps * 0.4);
  const intro = b < 4;
  const blaze = b >= 12 && b < 16;
  const bg = blaze
    ? 'radial-gradient(ellipse at 66% 38%,#ffbf75,#ff893e 54%,#ff6525)'
    : 'radial-gradient(ellipse at ' +
      (intro ? '50% 50%' : b >= 16 ? '50% 35%' : '76% 49%') +
      ',' +
      (intro ? (b >= 2 ? '#103b36' : '#20273d') : b >= 16 ? '#25334d' : '#79341e') +
      ',#0b1020 49%,#03050a 91%)';
  const flash = Math.max(
    ...[2, 4, 7, 9, 10, 12, 16].map((t) => (b < t ? 0 : Math.exp(-12 * (b - t)))),
  );
  return (
    <AbsoluteFill
      style={{
        background: bg,
        color: white,
        fontFamily: '"Helvetica Neue",Arial,sans-serif',
        fontWeight: 700,
        whiteSpace: 'nowrap',
      }}
    >
      <Audio src={staticFile('brace.wav')} />
      <Light b={b} />
      {!intro && (
        <AbsoluteFill>
          <ThreeCanvas
            width={width}
            height={height}
            camera={{
              position: [0, 0, 24],
              fov: (2 * Math.atan(4.5 / 24) * 180) / Math.PI,
              near: 0.05,
              far: 90,
            }}
            gl={{ antialias: true, alpha: true, toneMapping: NoToneMapping }}
          >
            {b < 12 ? (
              <>
                <Studio t={b * 0.4} />
                <Devices b={b} />
              </>
            ) : (
              <Badge b={b} />
            )}
          </ThreeCanvas>
        </AbsoluteFill>
      )}
      <AbsoluteFill
        style={{
          width: 1920,
          height: 1080,
          transformOrigin: '0 0',
          transform: 'scale(' + width / 1920 + ')',
        }}
      >
        <Copy b={b} />
      </AbsoluteFill>
      <AbsoluteFill
        style={{
          background: b < 4 || (b >= 9 && b < 10) ? green : '#ffe7d5',
          opacity: 0.2 * flash,
        }}
      />
    </AbsoluteFill>
  );
}
