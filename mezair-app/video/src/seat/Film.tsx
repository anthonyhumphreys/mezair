import { AbsoluteFill, Img, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import { Audio } from '@remotion/media';
import { ThreeCanvas } from '@remotion/three';
import { NoToneMapping } from 'three';
import { Studio } from '../drop/Film';
import { Laptop, Phone, MeshTransfer } from '../drop/Rig';
import { ease, transferDevices } from '../drop/transfer';
import { Theatre, Ticket, Tickets } from './Theatre';
import { desktop, phone } from './screens';
import { kick, length } from './score';

function Computer({ f, monitor = false }: { f: number; monitor?: boolean }) {
  return <Laptop t={f / 60} monitor={monitor} paint={(s) => desktop(s, f)} />;
}
function Mobile({ f }: { f: number }) {
  return <Phone t={f / 60} paint={(s) => phone(s, f)} />;
}
function Stage({ f }: { f: number }) {
  if (f < 160) return <Theatre f={f} />;
  if (f < 320) return <Tickets f={f} />;
  if (f >= 640 && f < 800) {
    const t = 14 + (f - 640) / 50;
    const { mac, phone: pose } = transferDevices(t);
    return (
      <>
        <group {...mac}>
          <Computer f={f} />
        </group>
        <MeshTransfer t={t} />
        <group {...pose}>
          <Mobile f={f} />
        </group>
      </>
    );
  }
  if (f >= 800 && f < 1040) {
    const enter = ease((f - 800) / 72),
      press = ease((f - 990) / 46);
    return (
      <group
        scale={1.44 + enter * 0.97 + press * 0.94}
        position={[3.53 * (1 - enter) - 0.75 * press, -0.65 + 1.92 * enter + 1.02 * press, 0]}
        rotation={[0.02, -0.59 * (1 - enter) + 0.086, -0.055 * (1 - enter)]}
      >
        <Mobile f={f} />
      </group>
    );
  }
  if (f >= 1040 && f < 1100) {
    const k = ease((f - 1040) / 55);
    return (
      <group
        scale={2.92 - 0.65 * k + 0.06 * kick(f)}
        position={[0, 2.78 - 0.86 * k, 0]}
        rotation={[0, -0.09 + 0.18 * k, 0.02]}
      >
        <Mobile f={f} />
      </group>
    );
  }
  if (f >= 1360 && f < 1440) {
    const fly = ease((f - 1360) / 80);
    return (
      <>
        <group position={[-4.42, -0.27, 0.4 - fly]} scale={0.51} rotation={[-0.09, 0.56, 0.01]}>
          <Computer f={1350} />
        </group>
        <group position={[4.42, -0.27, fly - 0.6]} scale={0.51} rotation={[0, -0.56, -0.01]}>
          <Computer f={1450} monitor />
        </group>
        <group position={[-0.69 + 1.38 * fly, 0, 1.6]} rotation={[0.24, 0.64 - fly * 1.28, 0.56]}>
          {[-1, 1].map((side) => (
            <mesh key={side} position-x={side * 0.31} rotation-x={side * 0.59}>
              <torusGeometry args={[0.46, 0.11, 15, 96]} />
              <meshStandardMaterial
                metalness={0.62}
                roughness={0.2}
                emissive={side < 0 ? '#ff5800' : '#4fbfff'}
                emissiveIntensity={0.67}
              />
            </mesh>
          ))}
        </group>
      </>
    );
  }
  if (f >= 2640) {
    const k = ease((f - 2640) / 68);
    return (
      <>
        <group position-z={-5}>
          <Theatre f={92 - 30 * k} />
        </group>
        <group
          position={[0, -0.39, 5]}
          rotation={[-0.11, 0.41 - 0.57 * k, -0.055]}
          scale={1.12 - 0.13 * k}
        >
          <Ticket />
        </group>
      </>
    );
  }
  const maya = f >= 1440 && f < 2080;
  const start =
    [2560, 2400, 2240, 2080, 1920, 1760, 1600, 1440, 1200, 1040, 480, 320].find((n) => n <= f) ??
    320;
  const u = ease((f - start) / 155);
  const tight = start === 1600 || start === 2400;
  const zoom = 1.33 + (tight ? 0.24 : start === 1760 ? 0.32 : 0.115) * u + 0.016 * kick(f);
  const pull =
    f >= 2560
      ? ease((f - 2560) / 76)
      : start === 320
        ? 1 - ease((f - 320) / 56)
        : start === 1920
          ? 0.89 * ease((f - 2010) / 62)
          : 0;
  return (
    <group
      position={[-0.91 * zoom * (1 - pull), -0.19 + (tight ? 0.73 * u : 0) + 0.26 * pull, 0]}
      scale={zoom - 0.36 * pull}
      rotation={[0.02, (maya ? -0.16 : 0.16) * (1 - 0.79 * u), 0.012 * (maya ? 1 : -1)]}
    >
      <Computer f={f} monitor={maya} />
    </group>
  );
}

function Copy({ f }: { f: number }) {
  if (f >= 800 && f < 870)
    return (
      <AbsoluteFill
        style={{ justifyContent: 'center', paddingLeft: 255, opacity: 1 - ease((f - 805) / 46) }}
      >
        <div style={{ fontSize: 219, lineHeight: 0.98, letterSpacing: '-.06em' }}>
          Test it
          <br />
          from here.
        </div>
      </AbsoluteFill>
    );
  const cue = (
    [
      [0, 160, 'One seat left.'],
      [160, 320, 'Sold twice.'],
      [640, 800, 'End-to-end encrypted.'],
      [1360, 1440, 'Alex → Maya'],
      [2640, 2720, 'One seat. One ticket.'],
    ] as const
  ).find(([a, b]) => f >= a && f < b);
  if (!cue) return null;
  const [a, b, title] = cue;
  return (
    <AbsoluteFill
      style={{
        alignItems: 'center',
        paddingTop: 113,
        opacity: ease((b - f) / 9),
        background: 'linear-gradient(#000e,transparent 45%)',
      }}
    >
      {a === 640 && <div style={{ fontSize: 72, color: '#ff893e' }}>Mezair Mesh</div>}
      <div
        style={{
          fontSize: a === 640 ? 182 : 227,
          letterSpacing: '-.066em',
          transform: 'scale(' + (1 + 0.085 * (1 - ease((f - a) / 11))) + ')',
        }}
      >
        {title}
      </div>
    </AbsoluteFill>
  );
}

export function LastSeat() {
  const f = useCurrentFrame(),
    { width, height } = useVideoConfig();
  return (
    <AbsoluteFill
      style={{
        background: '#020203',
        color: 'white',
        fontFamily: '"Helvetica Neue",Arial,sans-serif',
        fontWeight: 700,
      }}
    >
      <Audio src={staticFile('seat.wav')} />
      {f < 2720 ? (
        <AbsoluteFill
          style={{ background: 'radial-gradient(ellipse at 50% 64%,#22212b,#020203 80%)' }}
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
            <Studio t={f / 60} />
            <Stage f={f} />
          </ThreeCanvas>
          <AbsoluteFill
            style={{ background: 'radial-gradient(ellipse,transparent 42%,#0009 100%)' }}
          />
          <Copy f={f} />
        </AbsoluteFill>
      ) : (
        <AbsoluteFill
          style={{
            alignItems: 'center',
            justifyContent: 'center',
            opacity: ease((length - f) / 20),
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 78,
              fontSize: 392,
              letterSpacing: '-.064em',
            }}
          >
            <Img
              src={staticFile('mezair-mark.svg')}
              style={{ width: 510, filter: 'brightness(0) invert(1)' }}
            />
            Mezair
          </div>
          <div style={{ fontSize: 104, letterSpacing: '-.045em', opacity: ease((f - 2736) / 15) }}>
            From bug to merge.
          </div>
        </AbsoluteFill>
      )}
    </AbsoluteFill>
  );
}
