import { AbsoluteFill, Img, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import { Audio } from '@remotion/media';
import { type CSSProperties } from 'react';
import { green, hot, white } from '../drop/screens';
import { cue, layout, bpm, impact, snap, smooth, ports, type Shot } from './timeline';
import { Stage } from './Devices';
import { Handoff } from './Handoff';
import { Reins } from './Reins';

const ice = '#81d3ff';
const ink = '#0b1020';
const center: CSSProperties = { display: 'flex', justifyContent: 'center', alignItems: 'center' };
const glass = 'linear-gradient(168deg,#28354c,#10192aeF 54%,#0b1120)';
const mark = (size: number) => (
  <Img
    src={staticFile('mezair-mark.svg')}
    style={{ width: size, filter: 'brightness(0) invert(1)' }}
  />
);
const mono = 'Menlo, monospace';

function Glyph({ name, size = 48 }: { name: string; size?: number }) {
  if (name === 'mark') return mark(size * 1.21);
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {name === 'cloud' ? (
        <path d="M7 19a6 6 0 1 1 10-8 4 4 0 1 1 0 8H7Z" />
      ) : name === 'laptop' ? (
        <path d="M3 17V6Q3 4 5 4H19Q21 4 21 6V17ZM1 20H23" />
      ) : (
        <path d="M4 5L11 12L4 19M13 19H21" />
      )}
    </svg>
  );
}

function Mesh(shot: Shot) {
  const { b, tall } = shot;
  const t = b - cue.mesh;
  const fly = smooth((b - 7.62) / 0.42);
  const diameter = tall ? 220 : 265;
  return (
    <AbsoluteFill
      style={{ ...center, transform: 'scale(' + (1 + fly * 2.4) + ')', opacity: 1 - 0.93 * fly }}
    >
      <div
        style={{
          ...center,
          width: diameter,
          height: diameter,
          borderRadius: diameter * 0.245,
          transform:
            'perspective(900px) rotateY(' +
            (-56 * (1 - snap(t / 0.74)) + 9 * Math.sin(t * 1.3)) +
            'deg) scale(' +
            (1 + impact(t) * 0.07) +
            ')',
          background: 'linear-gradient(145deg,#46506a,#10192a 38%,#070c16 77%,#34303b)',
          border: '3px solid #ecf3ffb8',
          boxShadow:
            'inset 0 0 14px #fff4,0 0 0 7px #0c1321,0 0 0 9px #ffa367,0 0 110px 28px #ff661d94',
        }}
      >
        {mark(diameter * 0.79)}
      </div>
      {ports(shot).map(({ label, icon, age, pop, x, y }, i) => {
        const color = i === 6 ? hot : i < 4 ? '#ffab70' : ice;
        const size = tall ? (i === 6 ? 46 : 44) : 52;
        return (
          <div
            key={label}
            style={{
              position: 'absolute',
              ...center,
              gap: 18,
              padding: tall ? '25px 29px' : '28px 39px',
              background: glass,
              border: '2px solid ' + color + 'a3',
              borderRadius: 29,
              boxShadow: '0 28px 40px #0007, inset 0 1px 0 #ffffff36,0 0 54px ' + color + '28',
              transform:
                'translate(' +
                x +
                'px,' +
                y +
                'px) scale(' +
                pop * (1 + 0.16 * Math.exp(-4 * Math.max(0, age))) +
                ')',
              opacity: pop,
              fontWeight: 600,
              fontSize: size,
              letterSpacing: '-.035em',
            }}
          >
            <span style={{ ...center, color }}>
              <Glyph name={icon} size={size * 1.05} />
            </span>
            {label}
          </div>
        );
      })}
    </AbsoluteFill>
  );
}

const tasks = [
  ['Code review', '+42   −12   checkout.ts', green],
  ['Security audit', '1 high severity finding', '#ff788e'],
  ['Running tests', '✓  48 tests passed', green],
  ['Editing files', '+ await retry(order)', ice],
  ['Pull request', 'Review changes  ↗', hot],
  ['Workflow', 'Build   →   Verify', ice],
  ['Dependencies', '12 packages checked', green],
  ['Terminal', '$ pnpm test', hot],
] as const;

function Fragment({ index, b }: { index: number; b: number }) {
  const [title, line, color] = tasks[index % tasks.length];
  return (
    <div
      style={{
        width: 580,
        height: 188,
        background: glass,
        borderRadius: 29,
        border: '2px solid #6c829c8a',
        boxShadow: '0 24px 54px #000a,0 0 32px ' + color + '23',
        padding: '31px 37px',
        position: 'relative',
        overflow: 'hidden',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 22,
          fontSize: 46,
          letterSpacing: '-.036em',
        }}
      >
        <div
          style={{
            width: 35,
            height: 35,
            borderRadius: 40,
            border: '5px solid ' + color,
            borderTopColor: 'transparent',
            transform: 'rotate(' + b * 260 + 'deg)',
          }}
        />
        {title}
      </div>
      <div style={{ fontSize: 32, fontWeight: 500, color, fontFamily: mono, marginTop: 16 }}>
        {line}
      </div>
      <div
        style={{
          position: 'absolute',
          left: 0,
          bottom: 0,
          height: 5,
          background: color,
          width: 53 + 45 * Math.sin(b * 2 + index) + '%',
        }}
      />
    </div>
  );
}

function Swarm(shot: Shot) {
  const { b, tall, w, h } = shot;
  const t = b - cue.swarm;
  const slam = 1 + 0.049 * impact(b);
  const punch = smooth((t - 3.6) / 0.4);
  return (
    <AbsoluteFill style={{ ...center, transform: 'scale(' + (1 + 0.06 * punch) + ')' }}>
      {Array.from({ length: 38 }, (_, i) => {
        const a = i * 2.39996 + 0.12 * t;
        const z = (i * 0.72953 + t * 0.236) % 1;
        const d = 0.08 + z ** 2 * 1.06;
        return (
          <div
            key={i}
            style={{
              position: 'absolute',
              opacity: 0.51 * smooth(z * 3) * (1 - smooth((z - 0.85) / 0.15)),
              transform:
                'translate(' +
                Math.cos(a) * w * d +
                'px,' +
                Math.sin(a) * h * d +
                'px) rotate(' +
                Math.cos(a) * 16 +
                'deg) scale(' +
                (z ** 2 * 1.55 + 0.08) +
                ')',
            }}
          >
            <Fragment index={i} b={b} />
          </div>
        );
      })}
      <AbsoluteFill
        style={{
          background: 'radial-gradient(ellipse at center,#04070c 8%,#070d19e8 27%,transparent 63%)',
        }}
      />
      <Handoff {...shot} />
      {[0, 1].map((i) => {
        const side = i % 2 ? 1 : -1;
        const k = 1 - snap((t - 0.09 * i) / 0.68);
        const x = side * (tall ? 236 : 529);
        const y = (i < 2 ? -1 : 1) * (tall ? 414 : 342);
        return (
          <div
            key={i}
            style={{
              position: 'absolute',
              transform:
                'translate(' +
                (x * (1 + 1.33 * k) + (tall ? 20 : 48) * Math.sin(t * 1.47 + i)) +
                'px,' +
                (y * (1 + k) + 24 * Math.cos(t + i)) +
                'px) perspective(1100px) rotateY(' +
                -side * 14 +
                'deg) rotate(' +
                side * (i < 2 ? 5 : -6) +
                'deg) scale(' +
                (tall ? 0.72 : 1.035) * slam +
                ')',
            }}
          >
            <Fragment index={i} b={b} />
          </div>
        );
      })}
      <div
        style={{
          position: 'relative',
          textAlign: 'center',
          fontSize: tall ? 119 : 161,
          letterSpacing: '-.055em',
          lineHeight: 1.01,
          textShadow: '0 6px 32px #02050b,0 0 55px #030610',
          transform: 'scale(' + slam + ')',
        }}
      >
        One team.
        <div
          style={{
            color: hot,
            transform: 'scale(' + (1 + 0.27 * (1 - snap((t - 0.62) / 0.45))) + ')',
            opacity: snap((t - 0.62) / 0.45),
          }}
        >
          One swarm.
        </div>
      </div>
    </AbsoluteFill>
  );
}

function Response({ b, tall }: Shot) {
  const running = b >= cue.tests;
  const k = snap((b - cue.phone - (tall ? 1.39 : 0.16)) / 0.45);
  return (
    <div
      style={{
        position: 'absolute',
        top: tall ? 1012 : 380,
        left: tall ? 97 : 1168,
        width: tall ? 886 : 642,
        background: glass,
        borderRadius: 42,
        border: '2px solid ' + (running ? green : ice),
        boxShadow: '0 20px 80px #030611a8,0 0 67px ' + (running ? '#48d5976e' : '#5ec8ff40'),
        padding: tall ? '28px 40px' : '48px',
        opacity: k,
        transform: 'scale(' + k * (1 + 0.06 * impact(b)) + ')',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 26,
          fontSize: tall ? 54 : 64,
          letterSpacing: '-.044em',
        }}
      >
        <span style={{ color: running ? green : ice }}>
          <Glyph name="terminal" size={60} />
        </span>
        Remote Linux
      </div>
      <div
        style={{
          marginTop: 16,
          fontFamily: mono,
          fontSize: tall ? 44 : 47,
          fontWeight: 500,
          color: running ? green : ice,
        }}
      >
        {running ? 'Running tests…' : 'Connected'}
      </div>
    </div>
  );
}

function End({ b, tall }: Shot) {
  const k = snap((b - cue.brand) / 0.5);
  const font = tall ? 165 : 168;
  return (
    <div
      style={{
        position: 'absolute',
        width: '100%',
        textAlign: 'center',
        top: tall ? 524 : 375,
        letterSpacing: '-.045em',
      }}
    >
      <div
        style={{
          fontSize: font,
          lineHeight: 1,
          letterSpacing: '-.056em',
          transform: 'scale(' + (1 + 0.055 * (1 - k)) + ')',
        }}
      >
        Mezair
      </div>
      <div style={{ fontSize: tall ? 75 : 80, marginTop: 22, letterSpacing: '-.043em' }}>
        Take the reins.
      </div>
      <div style={{ ...center, marginTop: tall ? 94 : 74 }}>
        <div
          style={{
            ...center,
            gap: 26,
            background: hot,
            color: ink,
            padding: tall ? '33px 53px' : '29px 64px',
            borderRadius: 120,
            fontSize: tall ? 81 : 88,
            letterSpacing: '-.044em',
            boxShadow: 'inset 0 3px 1px #ffd2a6,0 0 90px #ff702c43',
          }}
        >
          mezair.dev/waitlist
          <svg width="66" height="66" viewBox="0 0 64 64">
            <path d="M9 55L55 9M12 9H55V52" fill="none" stroke={ink} strokeWidth="8" />
          </svg>
        </div>
      </div>
    </div>
  );
}

export function SwarmFilm() {
  const { width, height, fps } = useVideoConfig();
  const b = (useCurrentFrame() * bpm) / (fps * 60);
  const shot = layout(b, height > width);
  const { tall, w, h } = shot;
  const end = b >= cue.brand;
  const flash = Math.max(...[1, 3, 8, 12, 15].map((s) => (b >= s ? Math.exp(-11 * (b - s)) : 0)));
  return (
    <AbsoluteFill
      style={{
        background: '#040711',
        fontFamily: '"Helvetica Neue",Arial,sans-serif',
        fontWeight: 700,
        whiteSpace: 'nowrap',
        color: white,
      }}
    >
      <Audio src={staticFile('swarm.wav')} />
      <AbsoluteFill
        style={{
          width: w,
          height: h,
          transformOrigin: '0 0',
          transform: 'scale(' + width / w + ')',
          background: end
            ? 'radial-gradient(ellipse at 50% 30%,#27364e,#0b1020 41%,#03050b 87%)'
            : 'radial-gradient(ellipse at center,#4a241a,#101a30 40%,#040611 81%)',
        }}
      >
        <Reins {...shot} />
        {b >= cue.mesh && b < cue.swarm && <Mesh {...shot} />}
        {b >= cue.swarm && b < cue.phone && <Swarm {...shot} />}
      </AbsoluteFill>
      <AbsoluteFill>
        <Stage {...shot} />
      </AbsoluteFill>
      <AbsoluteFill
        style={{
          width: w,
          height: h,
          transformOrigin: '0 0',
          transform: 'scale(' + width / w + ')',
        }}
      >
        {b < cue.mesh && (
          <div
            style={{
              textAlign: 'center',
              fontSize: tall ? 106 : 132,
              letterSpacing: '-.05em',
              marginTop: tall ? 93 : 55,
              textShadow: '0 0 32px #020609',
              transform: 'scale(' + (1 + 0.04 * impact(b)) + ')',
              opacity: 1 - smooth((b - 2.6) / 0.32),
            }}
          >
            Everything in <span style={{ color: hot }}>sync.</span>
          </div>
        )}
        {b >= cue.phone && !end && <Response {...shot} />}
        {end && <End {...shot} />}
      </AbsoluteFill>
      <AbsoluteFill style={{ background: '#ffead3', opacity: 0.19 * flash }} />
    </AbsoluteFill>
  );
}
