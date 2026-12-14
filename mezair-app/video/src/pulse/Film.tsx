import { AbsoluteFill, Img, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import { Audio } from '@remotion/media';
import { ThreeCanvas } from '@remotion/three';
import { NoToneMapping } from 'three';
import { Studio } from '../drop/Film';
import { Laptop, Phone, MeshTransfer } from '../drop/Rig';
import { ease, transferDevices } from '../drop/transfer';
import { cuts, makeScore, type Cut } from './score';
import { Instrument } from './Instrument';
import { stories } from './stories';
import { desktop, mobile } from './screens';

const scores = cuts.map(makeScore);
function Stage({ cut, b, hit }: { cut: Cut; b: number; hit: number }) {
  const story = stories[cut.id],
    t = (b * cut.step * 16) / 60;
  if (b < 2 || b >= 22) return <Instrument cut={cut} b={b} hit={hit} />;
  const age = b - cut.mesh;
  const laptop = (
    <Laptop
      t={t}
      monitor={(cut.id === 'Split' && b >= 14) || (cut.id === 'Assembly' && b < 14)}
      paint={(s) => desktop(s, cut, b)}
    />
  );
  const phone = <Phone t={t} paint={(s) => mobile(s, cut, b)} />;
  if (age >= 0 && age < 2) {
    const time = 14 + age * 1.59;
    const poses = transferDevices(time);
    return (
      <>
        <group {...poses.mac}>{laptop}</group>
        <MeshTransfer t={time} />
        <group {...poses.phone}>{phone}</group>
      </>
    );
  }
  if (age >= 2 && age < 5) {
    const enter = ease((age - 2) / 0.72),
      press = ease((age - 4.42) / 0.52);
    return (
      <group
        scale={1.42 + 0.94 * enter + 0.79 * press}
        position={[3.66 * (1 - enter) - 0.6 * press, -0.55 + 1.57 * enter + 1.11 * press, 0]}
        rotation={[0.02, -0.58 * (1 - enter) + 0.087, -0.041 * (1 - enter)]}
      >
        {phone}
      </group>
    );
  }
  if (age >= 5 && age < 5.61) {
    const pull = ease((age - 5) / 0.63);
    return (
      <group
        scale={2.69 - 0.59 * pull + 0.04 * hit}
        position={[0, 2.29 - 0.71 * pull, 0]}
        rotation={[0, 0.11 - 0.21 * pull, 0.012]}
      >
        {phone}
      </group>
    );
  }
  const shot = story.shots.reduce((i, [at], j) => (b >= at ? j : i), 0);
  const start = story.shots[shot][0];
  const k = ease((b - start) / 1.92);
  const open = start === 2 ? 1 - ease((b - 2) / 0.7) : 0;
  const pull = open + 0.92 * ease((age + 0.68) / 0.68) * (age < 0 ? 1 : 0);
  const push =
    start === 4 || start === 16 || start === 18 ? ease((b - start - 0.33) / 0.98) * (1 - pull) : 0;
  const side = shot % 2 === 0 ? 1 : -1;
  const zoom = 1.28 + 0.101 * k + hit * 0.019 + push * 0.13;
  return (
    <group
      scale={zoom - 0.43 * pull}
      position={[-0.93 * zoom * (1 - pull), -0.11 + 0.19 * k - push * 0.27, 0]}
      rotation={[0.035, side * (0.21 - 0.19 * k + 0.27 * pull), side * (-0.026 + 0.02 * k)]}
    >
      {laptop}
    </group>
  );
}
export function Pulse({ index }: { index: number }) {
  const f = useCurrentFrame(),
    { width, height, fps } = useVideoConfig();
  const cut = cuts[index],
    score = scores[index],
    b = f / score.bar;
  const { hook, tint, tag, result } = stories[cut.id];
  const mesh = b >= cut.mesh && b < cut.mesh + 2;
  const link = b >= cut.mesh + 2 && b < cut.mesh + 2.76;
  const headline =
    b < 2 ? hook[Math.floor(b)] : mesh ? 'End-to-end encrypted.' : b >= 22 ? result : '';
  const label = mesh
    ? 'Mezair Mesh'
    : b < 2
      ? tag
      : cut.id === 'Split'
        ? 'Maya → Alex'
        : cut.id === 'Assembly'
          ? 'Done   /   8 of 8'
          : cut.id === 'Private'
            ? 'Merged   /   PR #95'
            : cut.id === 'Drift'
              ? 'Merged   /   PR #72'
              : 'Merged   /   PR #84';
  const beat = b < 2 ? b % 1 : mesh ? b - cut.mesh : b - 22;
  return (
    <AbsoluteFill
      style={{
        fontFamily: '"Helvetica Neue", Arial, sans-serif',
        backgroundColor: '#020203',
        color: 'white',
        fontWeight: 700,
      }}
    >
      <Audio src={staticFile('pulse-' + cut.id + '.wav')} />
      {b < 24 ? (
        <AbsoluteFill
          style={{ background: 'radial-gradient(ellipse at 50% 64%,' + tint + '27,#020203 80%)' }}
        >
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
            <Studio t={f / fps} />
            <Stage cut={cut} b={b} hit={score.kick(f)} />
          </ThreeCanvas>
          <AbsoluteFill
            style={{ background: 'radial-gradient(ellipse,transparent 46%,#0009 100%)' }}
          />
          {headline && (
            <AbsoluteFill
              style={{
                alignItems: 'center',
                paddingTop: 104,
                background: 'linear-gradient(#000f,transparent 42%)',
              }}
            >
              <div style={{ color: tint, fontSize: 75, letterSpacing: '-.027em' }}>{label}</div>
              <div
                style={{
                  letterSpacing: '-.065em',
                  fontSize: headline.length > 19 ? 199 : 239,
                  transform: 'scale(' + (1 + 0.071 * (1 - ease(beat * 8))) + ')',
                }}
              >
                {headline}
              </div>
            </AbsoluteFill>
          )}
          {link && (
            <AbsoluteFill
              style={{
                justifyContent: 'center',
                paddingLeft: 268,
                fontSize: 209,
                lineHeight: 0.99,
                letterSpacing: '-.061em',
                opacity: 1 - ease((b - cut.mesh - 2.08) / 0.32),
              }}
            >
              Same thread.
              <br />
              On mobile.
            </AbsoluteFill>
          )}
        </AbsoluteFill>
      ) : (
        <AbsoluteFill
          style={{
            alignItems: 'center',
            justifyContent: 'center',
            opacity: ease((score.length - f) / 22),
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 76,
              fontSize: 397,
              letterSpacing: '-.064em',
              transform: 'scale(' + (1 + 0.065 * (1 - ease((b - 24) * 6))) + ')',
            }}
          >
            <Img
              src={staticFile('mezair-mark.svg')}
              style={{ width: 507, filter: 'brightness(0) invert(1)' }}
            />
            Mezair
          </div>
          <div
            style={{
              fontSize: 102,
              letterSpacing: '-.041em',
              color: tint,
              opacity: ease((b - 24.15) * 5),
            }}
          >
            {tag}
          </div>
        </AbsoluteFill>
      )}
    </AbsoluteFill>
  );
}
