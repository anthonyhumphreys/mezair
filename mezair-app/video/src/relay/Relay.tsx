import { useMemo } from 'react';
import { ThreeCanvas } from '@remotion/three';
import { Audio } from '@remotion/media';
import { AbsoluteFill, Img, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import * as T from 'three';
import { Studio } from '../drop/Film';
import { Laptop, Phone, MeshTransfer } from '../drop/Rig';
import { ease, transferDevices } from '../drop/transfer';
import { mobile, workspace, type Host } from './screens';
import { pulse, split } from './score';

const copper = '#ff883f',
  ice = '#79e4ff';
const tau = 2 * Math.PI;

// Pulse's output. Each frequency bin is a bank of machined fins. The centers
// breathe with the sub while the upper harmonics follow the snare and plucks.
function Spectrum({ f, right = false }: { f: number; right?: boolean }) {
  const bins = 192,
    rows = 7;
  const { bars, fin } = useMemo(() => {
    const bars = new T.InstancedMesh(
      new T.BoxGeometry(1, 1, 1),
      new T.MeshStandardMaterial({ metalness: 0.69, roughness: 0.2 }),
      bins * rows,
    );
    bars.frustumCulled = false;
    for (let i = 0; i < bars.count; i++) {
      const row = Math.floor(i / bins);
      bars.setColorAt(i, new T.Color(row === 0 || row === 4 ? '#fffbf2' : right ? ice : copper));
    }
    return { bars, fin: new T.Object3D() };
  }, [right]);
  const kick = pulse(f),
    snare = pulse(f, 1),
    note = pulse(f, right ? 13 : 12);
  for (let i = 0; i < bins; i++) {
    const a = (i * tau) / bins;
    const bend = Math.sin(3 * a + f * 0.048);
    const h =
      0.18 +
      Math.abs(Math.sin(7 * a + f * 0.068) * Math.cos(4 * a - f * 0.024)) * (0.65 + 0.85 * snare) +
      0.4 * note +
      0.46 * kick;
    for (let row = 0; row < rows; row++) {
      const theta = a + row * 0.018;
      const radius = 2.15 + h * 0.42 + 0.18 * bend + row * 0.055 + 0.29 * kick;
      fin.position.set(
        radius * Math.cos(theta),
        radius * Math.sin(theta),
        0.61 * Math.cos(3 * a + f * 0.056) + row * 0.125,
      );
      fin.rotation.set(0.23 * bend, 0.28 * Math.sin(a * 6 + f * 0.035), theta);
      fin.scale.set(h * (1 - 0.085 * row), 0.043, 0.064);
      fin.updateMatrix();
      bars.setMatrixAt(i + row * bins, fin.matrix);
    }
  }
  bars.instanceMatrix.needsUpdate = true;
  return (
    <group
      rotation={[0.19 * Math.sin(f / 30), 0.16 * Math.cos(f / 39), f * (right ? -0.008 : 0.008)]}
    >
      <primitive object={bars} />
      <pointLight
        position={[0, 0, 1]}
        color={right ? ice : copper}
        intensity={54 + 42 * kick + 40 * note}
      />
      <pointLight position={[0, -3, -1]} color={right ? ice : copper} intensity={44 + 31 * snare} />
    </group>
  );
}

function Computer({ f, host }: { f: number; host: Host }) {
  return <Laptop t={f / 60} monitor={host === 'Studio Mac'} paint={(s) => workspace(s, f, host)} />;
}
function Companion({ f }: { f: number }) {
  return <Phone t={f / 60} paint={(s) => mobile(s, f)} />;
}
function Stage({ f }: { f: number }) {
  const hit = pulse(f);
  if (f < 80) {
    const zoom = ease(f / 78);
    return (
      <group
        rotation={[1.12 * (1 - zoom), 0.33 * (1 - zoom), -0.35]}
        scale={2.88 - 1.97 * zoom + 0.04 * hit}
        position={[1.3 * (1 - zoom), 3.1 * (1 - zoom), 0]}
      >
        <Spectrum f={f} />
      </group>
    );
  }
  if (f >= 1420 && f < 1480) {
    const travel = ease((f - 1420) / 60);
    return (
      <>
        <group position={[-4.65, 0, 0.5 - travel]} rotation={[0, 0.62, 0]} scale={0.49}>
          <Computer f={1420} host="Studio Mac" />
        </group>
        <group position={[4.65, 0, travel - 0.5]} rotation={[-0.08, -0.62, 0]} scale={0.49}>
          <Computer f={1480} host="Maya’s Mac" />
        </group>
        <group
          position={[-1 + 2 * travel, 0, 1.2]}
          rotation={[0.26, travel * 1.6 - 0.8, 0.48]}
          scale={0.88 + 0.14 * hit}
        >
          {[-1, 1].map((side) => (
            <mesh key={side} position-x={side * 0.38} rotation-x={side * 0.58}>
              <torusGeometry args={[0.57, 0.12, 20, 96]} />
              <meshStandardMaterial
                color={side === 1 ? ice : copper}
                roughness={0.2}
                metalness={0.72}
                emissive={side === 1 ? ice : copper}
                emissiveIntensity={0.36}
              />
            </mesh>
          ))}
        </group>
      </>
    );
  }
  if (f < 400 || (f >= 1280 && f < 1760)) {
    const host = f < 400 ? 'MacBook Pro' : f < 1440 ? 'Studio Mac' : 'Maya’s Mac';
    const local = f < 400 ? (f - 80) % 160 : f % 160;
    const progress = ease(local / 160);
    const send = f >= 1600;
    const zoom = (send ? 1.42 : 1.34) + progress * (send ? 0.22 : 0.16) + 0.017 * hit;
    return (
      <group
        scale={zoom}
        position={[-zoom * 0.92, send ? progress * 0.65 : -0.27, 0]}
        rotation={[0.025, (f < 400 || send ? 1 : -1) * (0.18 - 0.15 * progress), -0.015]}
      >
        <Computer f={f} host={host} />
      </group>
    );
  }
  if (f < 560) {
    const k = ease((f - 400) / 160);
    return (
      <>
        <group
          position={[-4.42, 0.03, 1 - 2 * k]}
          scale={0.55 - 0.08 * k}
          rotation={[-0.11, 0.42, 0.015]}
        >
          <Computer f={f} host="MacBook Pro" />
        </group>
        <group
          position={[4.1, 0.17, -1 + 2 * k]}
          scale={0.5 + 0.09 * k}
          rotation={[-0.04, -0.42, -0.015]}
        >
          <Computer f={f} host="Studio Mac" />
        </group>
        <group
          position={[-0.98 + 1.78 * ease((f - 422) / 60), 0, 1]}
          scale={(0.14 + 0.025 * hit) * ease((f - 400) / 20) * (1 - ease((f - 478) / 20))}
        >
          <Spectrum f={f} />
        </group>
      </>
    );
  }
  if (f < 720) {
    const t = 14 + (f - 560) / 50;
    const { mac, phone } = transferDevices(t);
    return (
      <>
        <group {...mac}>
          <Computer f={f} host="Studio Mac" />
        </group>
        <MeshTransfer t={t} />
        <group {...phone}>
          <Companion f={f} />
        </group>
      </>
    );
  }
  if (f < 1120) {
    const reveal = ease((f - 720) / 53);
    const push = ease((f - 994) / 40) * (1 - ease((f - 1035) / 21));
    const sent = ease((f - 1035) / 27);
    const enter = ease((f - 815) / 60);
    const zoom = 1.06 + reveal * 0.65 + 0.69 * enter + push * 1.03;
    const scroll = ease((f - 759) / 79);
    return (
      <group
        position={[
          3.62 * (1 - enter) - 0.87 * push,
          -1.65 * reveal + scroll * 1.42 + 0.98 * enter + push * 1.54 + sent * 0.51,
          0,
        ]}
        scale={zoom}
        rotation={[0.03, -0.88 * (1 - reveal) + 0.09 * Math.sin(f / 43), -0.06 * (1 - reveal)]}
      >
        <Companion f={f} />
      </group>
    );
  }
  if (f < 1280) {
    const wide = ease((f - 1120) / 90);
    return (
      <>
        <group
          scale={1.44 - 0.64 * wide}
          position={[-2.7 * wide, 0.12, 0]}
          rotation={[0.18 * (1 - wide), -0.38 * (1 - wide), 0.02]}
        >
          <Spectrum f={f} />
        </group>
        <group
          position={[10.5 - 6.89 * wide, -0.06, 0.7]}
          rotation={[0, -0.22, -0.035]}
          scale={0.98}
        >
          <Companion f={f} />
        </group>
      </>
    );
  }
  if (f < 2080) {
    const open = ease((f - split) / 56);
    const orbit = ease((f - 1840) / 80);
    const finish = ease((f - 2000) / 80);
    const close = f >= 1920 && f < 2000;
    return (
      <group
        rotation={[
          close ? 0.89 - 0.59 * ease((f - 1920) / 80) : 0.16 * orbit,
          0,
          close ? -0.28 : 0.07 * Math.sin(f * 0.04),
        ]}
        scale={
          close
            ? 1.62 - 0.44 * ease((f - 1920) / 80)
            : 1.24 - 0.39 * open + 0.045 * hit - 0.18 * finish
        }
      >
        {[-1, 1].map((side) => (
          <group
            key={side}
            position={[
              side * 4.37 * open,
              0,
              side * (0.55 * (1 - open) + 0.85 * Math.sin(orbit * Math.PI * 2)),
            ]}
            rotation={[0, -side * (0.39 * open + 0.44 * Math.sin(orbit * Math.PI)), 0]}
          >
            <Spectrum f={f} right={side > 0} />
          </group>
        ))}
      </group>
    );
  }
  const settle = ease((f - 2080) / 130);
  return (
    <group scale={0.916 - 0.068 * settle} rotation-y={0.12 * (1 - settle)}>
      <group position={[0, 1.02, -3.8]} scale={0.74}>
        <Computer f={f} host="Studio Mac" />
      </group>
      <group position={[-4.76, -1.11, 0.9]} rotation={[-0.08, 0.44, 0.025]} scale={0.46}>
        <Computer f={f} host="MacBook Pro" />
      </group>
      <group position={[4.74, -1.11, 0.9]} rotation={[-0.08, -0.44, -0.025]} scale={0.46}>
        <Computer f={f} host="Maya’s Mac" />
      </group>
      <group position={[0, -1.13, 3.23]} scale={0.61}>
        <Companion f={f} />
      </group>
    </group>
  );
}

function Title({ f }: { f: number }) {
  if (f >= 720 && f < 870)
    return (
      <AbsoluteFill
        style={{ justifyContent: 'center', paddingLeft: 315, opacity: 1 - ease((f - 815) / 39) }}
      >
        <div style={{ fontSize: 244, lineHeight: 0.99, letterSpacing: '-.065em' }}>
          Continue
          <br />
          the thread.
        </div>
      </AbsoluteFill>
    );
  const cue = (
    [
      [400, 560, 'Move the session.'],
      [560, 720, 'End-to-end encrypted.'],
      [1420, 1480, 'Alex → Maya'],
      [2080, 2240, 'One team.'],
    ] as const
  ).find(([a, b]) => f >= a && f < b);
  if (!cue) return null;
  const [start, end, label] = cue;
  return (
    <AbsoluteFill
      style={{
        alignItems: 'center',
        paddingTop: start === 2080 ? 46 : 97,
        opacity: Math.min(1, (end - f) / 7),
        background: 'linear-gradient(#000d,transparent 36%)',
      }}
    >
      {start === 560 && (
        <div style={{ fontSize: 71, color: copper, letterSpacing: '-.035em' }}>Mezair Mesh</div>
      )}
      <div
        style={{
          fontSize: start === 2080 ? 144 : 193,
          letterSpacing: '-.062em',
          transform: 'scale(' + (1 + 0.062 * (1 - ease((f - start) / 10))) + ')',
        }}
      >
        {label}
      </div>
    </AbsoluteFill>
  );
}
export function Relay() {
  const f = useCurrentFrame();
  const { width, height } = useVideoConfig();
  const dark = f >= split && f < 2080;
  return (
    <AbsoluteFill
      style={{
        fontFamily: '"Helvetica Neue",Arial,sans-serif',
        fontWeight: 700,
        color: 'white',
        background: '#020203',
      }}
    >
      <Audio src={staticFile('relay.wav')} />
      {f < 2240 ? (
        <AbsoluteFill
          style={{
            background: dark
              ? 'radial-gradient(ellipse at 27% 54%,#3c1409,transparent 48%), radial-gradient(ellipse at 75% 54%,#0c2738,transparent 50%)'
              : 'radial-gradient(ellipse at 50% 65%,#22222c,#020203 76%)',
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
            gl={{ antialias: true, alpha: true, toneMapping: T.NoToneMapping }}
          >
            <Studio t={f / 60} />
            <Stage f={f} />
          </ThreeCanvas>
          <AbsoluteFill
            style={{ background: 'radial-gradient(ellipse,transparent 50%,#0007 100%)' }}
          />
          <Title f={f} />
        </AbsoluteFill>
      ) : (
        <AbsoluteFill
          style={{ justifyContent: 'center', alignItems: 'center', opacity: ease((2400 - f) / 20) }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              fontSize: 388,
              gap: 80,
              letterSpacing: '-.066em',
            }}
          >
            <Img
              src={staticFile('mezair-mark.svg')}
              style={{ width: 506, filter: 'brightness(0) invert(1)' }}
            />
            Mezair
          </div>
          <div style={{ fontSize: 100, letterSpacing: '-.04em', opacity: ease((f - 2255) / 12) }}>
            Pick up where they left off.
          </div>
        </AbsoluteFill>
      )}
    </AbsoluteFill>
  );
}
