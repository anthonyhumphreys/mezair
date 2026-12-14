import { AbsoluteFill, Img, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import { Audio } from '@remotion/media';
import { ThreeCanvas } from '@remotion/three';
import { NoToneMapping } from 'three';
import { Studio } from '../drop/Film';
import { Laptop, Phone, MeshTransfer } from '../drop/Rig';
import { ease, transferDevices } from '../drop/transfer';
import { bar, impact, length, shot } from './score';
import { desktop, mobile, ice, fire, iris } from './screens';
import { Commerce, CommerceTitle, Crash } from './Commerce';
import { Orbits } from '../blackout/Orbits';

type Scene = { b: number; hit: number };
function Stage({ b, hit }: Scene) {
  if (b < 4 || b >= 48) return <Commerce b={b} hit={hit} />;
  const t = (b * bar) / 60;
  const computer = (at: number, monitor = false) => (
    <Laptop t={t} monitor={monitor} paint={(s) => desktop(s, at)} />
  );
  const phone = <Phone t={t} paint={(s) => mobile(s, b)} />;
  if ((b >= 22 && b < 24) || (b >= 28 && b < 31))
    return <Orbits b={b + (b < 24 ? 4 : 8)} hit={hit} />;
  if (b >= 8 && b < 10) {
    const time = 14 + (b - 8) * 1.61;
    const poses = transferDevices(time);
    return (
      <>
        <group {...poses.mac}>{computer(7.96)}</group>
        <MeshTransfer t={time} />
        <group {...poses.phone}>{phone}</group>
      </>
    );
  }
  if (b >= 10 && b < 12.42) {
    const zoom = ease((b - 10.12) / 0.54),
      send = ease((b - 11.64) / 0.28),
      reply = ease((b - 11.97) / 0.39);
    return (
      <group
        position={[
          3.79 * (1 - zoom) - 0.61 * send + 0.61 * reply,
          -0.21 + 1.27 * zoom + 1.17 * send - 0.36 * reply,
          0,
        ]}
        scale={1.23 + 1.06 * zoom + 0.73 * send - 0.65 * reply + hit * 0.012}
        rotation={[-0.025, -0.53 + 0.6 * zoom - 0.21 * reply, -0.086 + 0.09 * zoom]}
      >
        {phone}
      </group>
    );
  }
  if (b >= 15.5 && b < 16.49) {
    const k = ease((b - 15.5) / 1.05);
    return (
      <>
        <group
          position={[-4.42, -0.56, 0.73 - 1.4 * k]}
          scale={0.57}
          rotation={[-0.11, 0.61, -0.022]}
        >
          {computer(15.98)}
        </group>
        <group
          position={[4.42, -0.56, -0.73 + 1.4 * k]}
          scale={0.57}
          rotation={[-0.1, -0.61, 0.02]}
        >
          {computer(16.86, true)}
        </group>
        <group
          position={[-1.6 + 3.2 * k, 0.52 * Math.sin(Math.PI * k) - 0.42, 2.4]}
          rotation={[0.1, -0.75 + 1.5 * k, 0.71]}
        >
          {[fire, ice].map((color, i) => (
            <mesh key={i} position-x={i * 0.68 - 0.34} rotation-x={i ? 0.88 : -0.88}>
              <torusGeometry args={[0.52, 0.13, 16, 96]} />
              <meshStandardMaterial
                emissive={color}
                emissiveIntensity={0.48}
                color={color}
                metalness={0.81}
                roughness={0.19}
              />
            </mesh>
          ))}
        </group>
      </>
    );
  }
  const a = shot(b),
    elapsed = b - a,
    k = ease(elapsed / 1.86);
  const side = [4, 12, 16, 20, 24, 31, 36, 40, 44].includes(a) ? 1 : -1;
  const retreat = (b < 8 ? ease((b - 7.36) / 0.64) : 0) + (b >= 46 ? ease((b - 47.51) / 0.47) : 0);
  const enter = a === 4 || a === 14 || a === 26 || a === 38 ? 1 - ease(elapsed / 0.59) : 0;
  const pull = Math.max(enter, retreat);
  const macro = [6, 20, 24, 34, 42].includes(a);
  const scaling = 1.29 + 0.107 * k + 0.097 * k * Number(macro) + 0.012 * hit;
  return (
    <group
      scale={scaling - 0.47 * pull}
      position={[-scaling * (0.92 + side * 0.095) * (1 - pull), -0.18 - 0.05 * k + 0.28 * pull, 0]}
      rotation={[
        0.018 - 0.11 * pull,
        side * (0.22 - 0.196 * k + 0.38 * pull),
        side * (0.034 - 0.035 * k),
      ]}
    >
      {computer(b, b >= 16 && b < 44)}
    </group>
  );
}
function Titles({ b, hit }: Scene) {
  if (b < 4 || b >= 48) return <CommerceTitle b={b} />;
  if (b >= 32 && b < 34) return <Crash b={b} />;
  if (b >= 10 && b < 10.7)
    return (
      <AbsoluteFill
        style={{
          justifyContent: 'center',
          paddingLeft: 238,
          fontSize: 219,
          letterSpacing: '-.062em',
          lineHeight: 0.97,
          opacity: 1 - ease((b - 10.15) / 0.33),
        }}
      >
        Same thread.
        <br />
        On mobile.
      </AbsoluteFill>
    );
  if ((b >= 22 && b < 24) || (b >= 28 && b < 31)) {
    const council = b >= 28;
    const titles = council ? ['Claude', 'GPT', 'Gemini'] : ['Mezair Cloud', 'Codex Cloud'];
    const captions = council
      ? ['Cache hits pass.', 'Keys still change.', 'Crash after pay?']
      : ['Testing retries', 'Tracing keys'];
    return (
      <AbsoluteFill style={{ alignItems: 'center' }}>
        <div style={{ fontSize: 187, letterSpacing: '-.064em', paddingTop: 95 }}>
          {council ? 'Council' : 'Two agents. In parallel.'}
        </div>
        {titles.map((title, i) => {
          const x = 50 + (i - (titles.length - 1) / 2) * (council ? 30.56 : 46);
          const color = (council ? [fire, ice, iris] : [ice, iris])[i];
          return (
            <div
              key={title}
              style={{
                position: 'absolute',
                left: x + '%',
                top: '75%',
                transform: 'translateX(-50%)',
                textAlign: 'center',
                whiteSpace: 'nowrap',
                opacity: council ? ease((b - 28 - i) * 6) : 1,
              }}
            >
              <div style={{ fontSize: 87, color, letterSpacing: '-.035em' }}>{title}</div>
              <div style={{ fontSize: 106, letterSpacing: '-.048em', marginTop: 12 }}>
                {captions[i]}
              </div>
            </div>
          );
        })}
      </AbsoluteFill>
    );
  }
  const mesh = b >= 8 && b < 10;
  if (!mesh && !(b >= 15.5 && b < 16.49)) return null;
  const title = mesh ? 'End-to-end encrypted.' : 'Alex → Maya';
  const origin = mesh ? 8 : 15.5;
  const kicker = mesh ? 'Mezair Mesh' : 'Thread handoff';
  return (
    <AbsoluteFill
      style={{
        alignItems: 'center',
        background: 'linear-gradient(#020307ed,transparent 41%)',
        paddingTop: 125,
      }}
    >
      {kicker && (
        <div style={{ fontSize: 79, color: b >= 15 ? ice : fire, letterSpacing: '-.03em' }}>
          {kicker}
        </div>
      )}
      <div
        style={{
          fontSize: title.length > 18 ? 196 : 239,
          letterSpacing: '-.068em',
          textShadow: '0 8px 60px #020613',
          transform: 'scale(' + (1 + 0.09 * (1 - ease((b - origin) * 7)) + 0.006 * hit) + ')',
        }}
      >
        {title}
      </div>
    </AbsoluteFill>
  );
}
export function Once() {
  const frame = useCurrentFrame(),
    { width, height, fps } = useVideoConfig(),
    b = frame / bar,
    hit = impact(frame);
  const orbit = (b >= 22 && b < 24) || (b >= 28 && b < 31);
  const backdrop = orbit ? '#241840' : b < 16 ? '#352118' : '#152538';
  return (
    <AbsoluteFill
      style={{
        backgroundColor: '#010204',
        fontFamily: '"Helvetica Neue",Arial,sans-serif',
        color: '#fafcff',
        fontWeight: 700,
      }}
    >
      <Audio src={staticFile('once.wav')} />
      {b >= 50 ? (
        <AbsoluteFill
          style={{
            alignItems: 'center',
            justifyContent: 'center',
            opacity: ease((length - frame) / 21),
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 78,
              fontSize: 409,
              letterSpacing: '-.064em',
              transform: 'scale(' + (1 + 0.055 * (1 - ease((b - 50) * 5))) + ')',
            }}
          >
            <Img
              src={staticFile('mezair-mark.svg')}
              style={{ width: 515, filter: 'brightness(0) invert(1)' }}
            />
            Mezair
          </div>
          <div
            style={{
              fontSize: 103,
              letterSpacing: '-.045em',
              opacity: ease((b - 50.26) * 4),
              color: ice,
            }}
          >
            Ship with confidence.
          </div>
        </AbsoluteFill>
      ) : (
        <>
          {(b < 32 || b >= 34) && (
            <AbsoluteFill
              style={{
                background: 'radial-gradient(ellipse at 50% 61%,' + backdrop + ',#010205 76%)',
              }}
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
                <Studio t={frame / fps} />
                <Stage b={b} hit={hit} />
              </ThreeCanvas>
              <AbsoluteFill
                style={{ background: 'radial-gradient(ellipse,transparent 46%,#0008 100%)' }}
              />
            </AbsoluteFill>
          )}
          <Titles b={b} hit={hit} />
        </>
      )}
    </AbsoluteFill>
  );
}
