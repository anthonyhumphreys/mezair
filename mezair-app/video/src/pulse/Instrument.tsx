import { Block } from '../drop/Rig';
import { ease } from '../drop/transfer';
import type { Cut } from './score';
import { stories } from './stories';

function Wheel({ x, angle, tint }: { x: number; angle: number; tint: string }) {
  return (
    <group position={[x, 0.37, 0.28]} rotation-z={angle}>
      {[1.72, 1.58, 1.43].map((radius, i) => (
        <mesh key={i} rotation-x={Math.PI / 2} position-z={i * 0.145}>
          <cylinderGeometry args={[radius, radius, 0.25, 96]} />
          <meshStandardMaterial
            color={['#0a0b11', '#ced1d9', '#31323b'][i]}
            metalness={0.91}
            roughness={0.23}
          />
        </mesh>
      ))}
      {Array.from({ length: 32 }, (_, i) => (
        <group key={i} rotation-z={(i * Math.PI) / 16}>
          <mesh position={[0, 1.28, 0.429]}>
            <boxGeometry args={[i === 0 ? 0.115 : 0.04, i === 0 ? 0.6 : 0.19, 0.015]} />
            <meshBasicMaterial color={i === 0 ? tint : '#858990'} />
          </mesh>
        </group>
      ))}
      <mesh position-z={0.43}>
        <torusGeometry args={[0.78, 0.029, 8, 72]} />
        <meshBasicMaterial color={tint} />
      </mesh>
    </group>
  );
}
function Lock({ closed, tint }: { closed: boolean; tint: string }) {
  return (
    <group position={[0, -0.1, 0.64]}>
      <group position-y={closed ? 0.14 : 0.66}>
        <mesh position-y={1.03}>
          <torusGeometry args={[0.96, 0.19, 20, 80, Math.PI]} />
          <meshStandardMaterial metalness={0.9} roughness={0.24} />
        </mesh>
        {[-1, 1].map((i) => (
          <mesh key={i} position={[i * 0.96, 0.5, 0]}>
            <cylinderGeometry args={[0.19, 0.19, 1.06, 32]} />
            <meshStandardMaterial metalness={0.9} roughness={0.24} />
          </mesh>
        ))}
      </group>
      <Block
        size={[3.1, 2.11, 0.75]}
        radius={0.24}
        color={closed ? '#61f6d0' : tint}
        metal={0.55}
        at={[0, -0.65, 0]}
      />
      <mesh position={[0, -0.53, 0.38]}>
        <circleGeometry args={[0.23, 32]} />
        <meshBasicMaterial color="#0b0b10" />
      </mesh>
      <Block size={[0.18, 0.55, 0.03]} at={[0, -0.87, 0.38]} color="#0b0b10" />
    </group>
  );
}
export function Instrument({ cut, b, hit }: { cut: Cut; b: number; hit: number }) {
  const { tint } = stories[cut.id];
  const done = b >= 22,
    t = done ? b - 22 : b,
    k = ease(t / 1.82),
    turn = b * 2 * Math.PI;
  const drift = cut.id === 'Drift',
    split = cut.id === 'Split',
    factory = cut.id === 'Assembly';
  const tick = Math.floor(b * 16) % 16;
  return (
    <group
      position={[0, -0.93, 0]}
      rotation={[-0.59 + 0.38 * k, (done ? -1 : 1) * (0.69 - 0.91 * k), 0.19 - 0.24 * k]}
      scale={(done ? 1.04 : 1.29) - k * 0.29 + hit * 0.023}
    >
      <Block size={[12, 5.17, 0.51]} radius={0.23} color="#b7b8c3" />
      <Block size={[11.91, 5.09, 0.16]} at={[0, 0, 0.22]} radius={0.078} color="#252631" />
      {Array.from({ length: 16 }, (_, i) => (
        <mesh key={i} position={[(i - 7.5) * 0.67, -2.06, 0.31]}>
          <boxGeometry args={[0.52, 0.096, 0.025]} />
          <meshBasicMaterial color={i === tick ? 'white' : i < tick ? tint : '#454750'} />
        </mesh>
      ))}
      {drift ? (
        <>
          <Wheel x={-2.63} angle={-turn / 2} tint="#fff" />
          <Wheel x={2.63} angle={-turn / 2 - (done ? 0 : 1.9 * k)} tint={tint} />
        </>
      ) : factory ? (
        Array.from({ length: 8 }, (_, i) => {
          const on = done || t >= i / 4;
          return (
            <group key={i} position={[(i - 3.5) * 1.34, 0.25, on ? 0.39 : 0.23]}>
              <Block size={[1.13, 3.4, 0.3]} radius={0.14} color="#161922" />
              <Block
                size={[0.85, 2.98, 0.18]}
                radius={0.089}
                color={on ? tint : '#414552'}
                at={[0, 0, 0.17]}
                metal={0.36}
              />
              <mesh position={[0, 0.94, 0.271]}>
                <circleGeometry args={[0.12, 24]} />
                <meshBasicMaterial color={on ? '#fff' : '#252633'} />
              </mesh>
            </group>
          );
        })
      ) : (
        <>
          {Array.from({ length: 16 }, (_, i) => {
            const lit = i === tick || i === (tick + 6) % 16;
            const key = split && (done ? i % 8 > 3 : t >= 1);
            if (key && i >= 8) return null;
            return (
              <group
                key={i}
                position={[
                  ((i % 8) - 3.5) * 1.36,
                  key ? 0.25 : i < 8 ? 1.19 : -0.67,
                  lit ? 0.36 : 0.47,
                ]}
              >
                <Block
                  size={[1.26, key ? 3.55 : 1.69, 0.34]}
                  radius={0.13}
                  metal={0.32}
                  color={lit ? tint : key ? '#f4eeef' : i % 3 === 0 ? '#535766' : '#282d38'}
                />
                {key && i % 4 !== 0 && (
                  <Block size={[0.64, 2, 0.21]} at={[-0.65, 0.8, 0.29]} color="#10111a" />
                )}
                {!key && (
                  <mesh position={[0, 0.51, 0.18]}>
                    <boxGeometry args={[0.69, 0.055, 0.02]} />
                    <meshBasicMaterial color={lit ? '#fff' : tint} />
                  </mesh>
                )}
              </group>
            );
          })}
          {cut.id === 'Private' && (
            <group position-z={0.68}>
              <Lock closed={done} tint={tint} />
            </group>
          )}
        </>
      )}
    </group>
  );
}
