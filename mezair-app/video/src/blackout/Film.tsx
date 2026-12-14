import { AbsoluteFill, Img, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import { Audio } from '@remotion/media';
import { ThreeCanvas } from '@remotion/three';
import { NoToneMapping } from 'three';
import { Studio } from '../drop/Film';
import { Laptop, Phone, MeshTransfer } from '../drop/Rig';
import { ease, transferDevices } from '../drop/transfer';
import { bar, impact, length } from './score';
import { desktop, mobile, shot, ice, fire, iris } from './screens';
import { Cue, CueTitles, cueShot } from './Cue';
import { Arena } from './Arena';
import { Orbits } from './Orbits';
import { proof } from './replay';

type Scene = { b: number; hit: number };
function Stage({ b, hit }: Scene) {
  if (cueShot(b)) return <Cue b={b} hit={hit} />;
  const t = (b * bar) / 60;
  const computer = (at: number, monitor = false) => (
    <Laptop t={t} monitor={monitor} paint={(s) => desktop(s, at)} />
  );
  const phone = <Phone t={t} paint={(s) => mobile(s, b)} />;
  if (b < 3 || b >= 56 || (b >= 43 && b < 44)) return <Arena b={b} hit={hit} />;
  if ((b >= 26 && b < 28) || (b >= 36 && b < 39)) return <Orbits b={b} hit={hit} />;
  if (b >= 10 && b < 12) {
    const time = 14 + (b - 10) * 1.61;
    const poses = transferDevices(time);
    return (
      <>
        <group {...poses.mac}>{computer(9.9)}</group>
        <MeshTransfer t={time} />
        <group {...poses.phone}>{phone}</group>
      </>
    );
  }
  if (b >= 12 && b < 16.58) {
    const zoom = ease((b - 12.32) / 0.84),
      send = ease((b - 15.4) / 0.52),
      reply = ease((b - 15.97) / 0.43);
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
  if (b >= 19.52 && b < 20.57) {
    const k = ease((b - 19.52) / 1.05);
    return (
      <>
        <group
          position={[-4.42, -0.56, 0.73 - 1.4 * k]}
          scale={0.57}
          rotation={[-0.11, 0.61, -0.022]}
        >
          {computer(19.98)}
        </group>
        <group
          position={[4.42, -0.56, -0.73 + 1.4 * k]}
          scale={0.57}
          rotation={[-0.1, -0.61, 0.02]}
        >
          {computer(20.86, true)}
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
  const side = [4, 8, 16, 20, 24, 28, 32, 39, 44, 48, 52].includes(a) ? 1 : -1;
  const retreat = (b < 10 ? ease((b - 9.36) / 0.64) : 0) + (b >= 54 ? ease((b - 55.51) / 0.47) : 0);
  const enter = a === 4 || a === 18 || a === 34 || a === 46 ? 1 - ease(elapsed / 0.59) : 0;
  const pull = Math.max(enter, retreat);
  const macro = [8, 24, 30, 39, 44, 50].includes(a);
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
      {computer(b, b >= 20 && b < 52)}
    </group>
  );
}
function Titles({ b, hit }: Scene) {
  const arena = b < 3 || b >= 56 || (b >= 43 && b < 44);
  if (cueShot(b)) return <CueTitles b={b} />;
  const count = proof.count.toLocaleString('en-US');
  if (b >= 3 && b < 4)
    return (
      <AbsoluteFill
        style={{ alignItems: 'center', justifyContent: 'center', backgroundColor: 'black' }}
      >
        <div
          style={{
            fontSize: 375,
            letterSpacing: '-.074em',
            transform: 'scale(' + (1.15 - 0.15 * ease((b - 3) * 5)) + ')',
          }}
        >
          Blackout.
        </div>
      </AbsoluteFill>
    );
  if (b >= 12 && b < 13.14)
    return (
      <AbsoluteFill
        style={{
          justifyContent: 'center',
          paddingLeft: 238,
          fontSize: 219,
          letterSpacing: '-.062em',
          lineHeight: 0.97,
          opacity: 1 - ease((b - 12.39) / 0.42),
        }}
      >
        Same thread.
        <br />
        On mobile.
      </AbsoluteFill>
    );
  if ((b >= 26 && b < 28) || (b >= 36 && b < 39)) {
    const council = b >= 36;
    const titles = council ? ['Claude', 'GPT', 'Gemini'] : ['Mezair Cloud', 'Codex Cloud'];
    const captions = council
      ? ['Order holds.', 'Sender verified?', 'What if it reboots?']
      : ['Replaying cues', 'Tracing the reset'];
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
                opacity: council ? ease((b - 36 - i) * 6) : 1,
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
  const title =
    b < 1
      ? 'One stage.'
      : b < 3
        ? count + ' lights.'
        : b >= 10 && b < 12
          ? 'End-to-end encrypted.'
          : b >= 19.52 && b < 20.57
            ? 'Alex → Maya'
            : b >= 43 && b < 44
              ? '4,096 go dark.'
              : b >= 56 && b < 58
                ? 'The old cue lands.'
                : b >= 60
                  ? count + ' still on.'
                  : '';
  if (!title) return null;
  const origin =
    b < 1 ? 0 : b < 3 ? 1 : b < 12 ? 10 : b < 21 ? 19.52 : b < 44 ? 43 : b < 58 ? 56 : 60;
  const kicker =
    b >= 10 && b < 12
      ? 'Mezair Mesh'
      : b >= 19.52 && b < 20.57
        ? 'Thread handoff'
        : b >= 60
          ? 'Rehearsal passed.'
          : '';
  return (
    <AbsoluteFill
      style={{
        alignItems: 'center',
        background: 'linear-gradient(#020307ed,transparent 41%)',
        paddingTop: arena ? 91 : 125,
      }}
    >
      {kicker && (
        <div style={{ fontSize: 79, color: b >= 19 ? ice : fire, letterSpacing: '-.03em' }}>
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
export function Blackout() {
  const frame = useCurrentFrame(),
    { width, height, fps } = useVideoConfig(),
    b = frame / bar,
    hit = impact(frame);
  const arena = b < 3 || b >= 56 || (b >= 43 && b < 44),
    orbit = (b >= 26 && b < 28) || (b >= 36 && b < 39);
  const backdrop = arena ? '#0a1529' : orbit ? '#141f3c' : b < 20 ? '#291912' : '#102230';
  return (
    <AbsoluteFill
      style={{
        backgroundColor: '#010204',
        fontFamily: '"Helvetica Neue",Arial,sans-serif',
        color: '#fafcff',
        fontWeight: 700,
      }}
    >
      <Audio src={staticFile('blackout.wav')} />
      {b >= 62 ? (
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
              transform: 'scale(' + (1 + 0.055 * (1 - ease((b - 62) * 5))) + ')',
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
              opacity: ease((b - 62.26) * 4),
              color: ice,
            }}
          >
            From incident to encore.
          </div>
        </AbsoluteFill>
      ) : (
        <>
          {(b < 3 || b >= 4) && (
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
                {!arena && <Studio t={frame / fps} />}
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
