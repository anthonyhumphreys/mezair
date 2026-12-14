import { Driver, productTime } from './Overdrive';
import { impact } from './overdrive-score';
import { useMemo } from 'react';
import { AbsoluteFill, Img, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import { Audio } from '@remotion/media';
import { ThreeCanvas } from '@remotion/three';
import * as T from 'three';
import { Block, Laptop, MeshTransfer, Pads, Phone } from './Rig';
import { ease, clamp, transferDevices } from './transfer';
import { energy, hot, surface } from './screens';

export function Studio({ t }: { t: number }) {
  const env = useMemo(() => {
    const { tex, box } = surface(1024, 512);
    box(0, 0, 1024, 512, '#100f12');
    box(0, 42, 1024, 33, '#ffffff');
    box(0, 435, 1024, 15, '#8c98bf');
    box(40, 80, 125, 279, '#f8f8ff');
    box(200, 131, 16, 237, '#fff');
    box(414, 12, 55, 398, '#fff3ec');
    box(723, 120, 42, 340, '#ff873e');
    box(904, 111, 65, 272, '#fff');
    tex.mapping = T.EquirectangularReflectionMapping;
    return tex;
  }, []);
  return (
    <>
      <primitive attach="environment" object={env} />
      <ambientLight intensity={0.36} />
      <directionalLight position={[-6, 5, 5]} intensity={2.15} />
      <directionalLight position={[7, -3, -2]} intensity={3.2} color="#ffb989" />
      <pointLight position={[Math.sin(t * 3) * 8, 3, 6]} intensity={65} color="#ffeadb" />
    </>
  );
}

function Devices({ t, frame }: { t: number; frame?: number }) {
  const end = t >= 30.4;
  const wide = ease((t - 30.4) / 1.6);
  const { mac, phone } = transferDevices(t);
  return (
    <>
      <group
        position={end ? [0.2 - 2.77 * wide, 0.33, -1] : mac.position}
        rotation={end ? [-0.08, 0.12 + 0.23 * wide, 0.015] : mac.rotation}
        scale={end ? 1.18 - 0.38 * wide - 0.035 * ease((t - 32) / 3.2) : mac.scale}
      >
        <Laptop t={t} />
        {end && (
          <group position={[2.95, 0.12, 0.47]} scale={0.515}>
            <Pads t={t} frame={frame} />
          </group>
        )}
      </group>
      <group
        position={end ? [11 - 5.29 * wide, -0.26, 1.45] : phone.position}
        rotation={end ? [0.02, -0.27 + 0.18 * ease((t - 32) / 3.2), -0.04] : phone.rotation}
        scale={end ? 0.83 : phone.scale}
      >
        <Phone t={t} />
      </group>
    </>
  );
}

function Shot({ t, frame }: { t: number; frame?: number }) {
  if (frame !== undefined) {
    if (frame < 50 || (frame >= 1460 && frame < 1600)) return <Driver frame={frame} />;
    if (frame >= 1440 && frame < 1460) return null;
  }
  if (t < 1.6) {
    const strike = frame === undefined ? Math.exp(-21 * (t % 0.4)) : impact(frame, 0),
      push = ease(t / 1.6);
    return (
      <group
        rotation={[1.09 - 0.43 * push, -0.32 + 0.25 * push, 0.21]}
        scale={2.5 - push}
        position={[2.4 - 2.4 * push, -0.68, 0]}
      >
        <Block size={[8, 5, 0.35]} color="#646467" radius={0.17} />
        <group position-z={0.44 - 0.22 * strike}>
          <Block size={[6.8, 3.78, 0.55]} color="#222227" radius={0.24} />
          {[
            [1.24, 0.39, 0.09, 1.02],
            [0.32, -0.1, 1.91, 0.09],
            [-0.41, 0.11, 0.67, 0.09],
            [-0.41, -0.31, 0.67, 0.09],
          ].map(([x, y, w, h], i) => (
            <mesh key={i} position={[x, y, 0.28]} rotation-z={i === 2 ? 0.72 : i === 3 ? -0.72 : 0}>
              <boxGeometry args={[w, h, 0.012]} />
              <meshBasicMaterial color="#fff4de" />
            </mesh>
          ))}
        </group>
      </group>
    );
  }
  if (t < 11.6) {
    const prompt = t < 3.2,
      checks = t >= 6.4 && t < 9.6,
      request = t >= 9.6;
    const focus = ease((t - 10.54) / 1.06);
    const zoom = prompt
      ? 3.55 - 0.38 * ease((t - 1.6) / 1.6)
      : request
        ? 1.5 + 3.65 * focus
        : checks
          ? 1.64 + 0.14 * ease(((t - 6.4) % 1.6) / 1.6)
          : 1.25 + 0.55 * ease((t - 3.2) / 3.2);
    return (
      <group
        rotation={[
          prompt ? -0.14 : 0.025,
          request
            ? -0.2 * (1 - focus)
            : prompt
              ? 0.12
              : checks
                ? t < 8
                  ? -0.14
                  : 0.14
                : 0.26 - 0.07 * (t - 3.2),
          prompt ? -0.038 : 0,
        ]}
        position={
          prompt
            ? [1.86 * zoom, 2.53 * zoom, 0]
            : request
              ? [zoom * (-1 + 2.58 * focus), 0.57 * zoom, 0]
              : [-0.77 * zoom, -0.17, 0]
        }
        scale={zoom}
      >
        <Laptop t={t} />
      </group>
    );
  }
  if (t < 19.2)
    return (
      <>
        <MeshTransfer t={t} />
        {t > 13.12 && t < 18.05 && <Devices t={t} frame={frame} />}
      </>
    );
  if (t < 22.4) {
    const reveal = ease((t - 19.2) / 0.65),
      press = ease((t - 21.45) / 0.81);
    return (
      <group
        rotation={[0.07 * (1 - press), -0.75 * (1 - reveal), -0.1 * (1 - reveal)]}
        scale={1.08 + 1.36 * reveal + 2.42 * press}
        position={[3.59 * press, -0.3 + 3.17 * press, 0]}
      >
        <Phone t={t} />
      </group>
    );
  }
  if (t < 30.4) {
    const a = ease((t - 22.4) / 1.6),
      b = ease((t - 24) / 1.6),
      d = ease((t - 25.6) / 1.6),
      e = ease((t - 27.2) / 3.2);
    const kick = frame === undefined ? energy(t, 0) : impact(frame, 0);
    if (t < 24)
      return (
        <group
          scale={3.5 - 1.84 * a + 0.05 * kick}
          position={[11.46 - 9.14 * a, -11.42 + 9 * a, 0]}
          rotation={[a * 0.57, a * 0.16, a * 0.12]}
        >
          <Pads t={t} frame={frame} />
        </group>
      );
    if (t < 25.6)
      return (
        <group
          scale={2.05}
          position={[-3.1 + 6.2 * b, 0.7, 0]}
          rotation={[1.12, 0.22, -0.3 + 0.56 * b]}
        >
          <Pads t={t} frame={frame} />
        </group>
      );
    if (t < 27.2)
      return (
        <group
          scale={1.54}
          position={[2 - 4 * d, -0.2, 0]}
          rotation={[0.35, -0.54, 0.08 - 0.35 * d]}
        >
          <Pads t={t} frame={frame} />
        </group>
      );
    return (
      <group
        scale={1.48 - 0.7 * e + 0.038 * kick}
        rotation={[0.89 * (1 - e), 0.42 * (1 - e), -0.37 * (1 - e)]}
      >
        <Pads t={t} frame={frame} />
      </group>
    );
  }
  return <Devices t={t} frame={frame} />;
}

export function Film() {
  return <Cut heavy={false} />;
}
export function Overdrive() {
  return <Cut heavy />;
}
function Cut({ heavy }: { heavy: boolean }) {
  const { width, height, fps } = useVideoConfig(),
    frame = useCurrentFrame(),
    t = heavy ? productTime(frame) : frame / fps;
  const kick = heavy ? impact(frame, 0) : 0;
  const snare = heavy ? impact(frame, 1) : 0;
  const punch =
    heavy && (frame < 480 || (frame >= 1120 && frame < 1680)) ? kick * 0.055 + snare * 0.024 : 0;
  const mesh = t >= 13.6 && t < 17.6;
  const bg = t < 1.6 ? '#030304' : t >= 22.4 && t < 30.4 ? '#461907' : '#24232b';
  return (
    <AbsoluteFill
      style={{
        background: '#020203',
        color: 'white',
        fontFamily: '"Helvetica Neue", Arial, sans-serif',
        letterSpacing: '-.055em',
        fontWeight: 700,
      }}
    >
      <Audio src={staticFile(heavy ? 'overdrive.wav' : 'drop.wav')} />
      {t < 35.2 ? (
        <AbsoluteFill
          style={{ background: 'radial-gradient(ellipse at 50% 72%, ' + bg + ', #020203 75%)' }}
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
            <Studio t={t} />
            <group scale={1 + punch}>
              <Shot t={t} frame={heavy ? frame : undefined} />
            </group>
          </ThreeCanvas>
          <AbsoluteFill
            style={{ background: 'radial-gradient(ellipse,transparent 48%,rgba(0,0,0,.48) 100%)' }}
          />
          {heavy && frame >= 1440 && frame < 1460 && (
            <AbsoluteFill
              style={{
                background: '#020203',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: 530,
                letterSpacing: '-.075em',
                transform: 'scale(' + (1 + 0.04 * ease((frame - 1440) / 20)) + ')',
              }}
            >
              Harder.
            </AbsoluteFill>
          )}
          {mesh && (
            <AbsoluteFill
              style={{
                alignItems: 'center',
                paddingTop: 136,
                opacity: clamp((t - 13.6) * 5) * clamp((17.6 - t) * 5),
                background: 'linear-gradient(#000b, transparent 42%)',
              }}
            >
              <div style={{ fontSize: 74, color: hot, letterSpacing: '-.04em' }}>Mezair Mesh</div>
              <div style={{ fontSize: 184, letterSpacing: '-.061em' }}>End-to-end encrypted.</div>
            </AbsoluteFill>
          )}
          {t >= 3.2 && t < 4.8 && (
            <AbsoluteFill
              style={{
                justifyContent: 'flex-end',
                alignItems: 'center',
                paddingBottom: 108,
                background: 'linear-gradient(transparent 55%,#000 100%)',
              }}
            >
              <div style={{ fontSize: 185, letterSpacing: '-.055em' }}>Agents in parallel.</div>
            </AbsoluteFill>
          )}
        </AbsoluteFill>
      ) : (
        <AbsoluteFill
          style={{
            alignItems: 'center',
            justifyContent: 'center',
            opacity: clamp((38.4 - t) * 2.5),
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 82,
              fontSize: 390,
              letterSpacing: '-.065em',
            }}
          >
            <Img
              src={staticFile('mezair-mark.svg')}
              style={{ width: 520, filter: 'brightness(0) invert(1)' }}
            />
            Mezair
          </div>
          <div
            style={{
              fontSize: 102,
              letterSpacing: '-.04em',
              fontWeight: 500,
              opacity: ease((t - 35.56) / 0.32),
            }}
          >
            {heavy ? 'Your agents. Your call.' : 'Your agents. Under your thumb.'}
          </div>
        </AbsoluteFill>
      )}
    </AbsoluteFill>
  );
}
