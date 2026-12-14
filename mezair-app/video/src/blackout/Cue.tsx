import { AbsoluteFill } from 'remotion';
import { clamp, ease } from '../drop/transfer';
import { ice, red } from './screens';
import { proof } from './replay';

export const cueShot = (b: number) => (b >= 8 && b < 10) || (b >= 32 && b < 34);
export function Cue({ b, hit }: { b: number; hit: number }) {
  const fixed = b >= 32,
    t = b - (fixed ? 32 : 8);
  const lit = t >= 0.5 && (t < 1.125 || fixed);
  return (
    <>
      <group position={[4.13, -0.25, 0]} rotation={[0.14, -0.76 + 0.59 * ease(t / 1.95), -0.12]}>
        <mesh rotation-x={Math.PI / 2}>
          <cylinderGeometry args={[1.94, 1.56, 2.21, 96]} />
          <meshStandardMaterial color="#383947" metalness={0.88} roughness={0.21} />
        </mesh>
        {Array.from({ length: 11 }, (_, i) => (
          <mesh key={i} position-z={i * 0.2 - 0.95}>
            <torusGeometry args={[1.69 + 0.038 * i, 0.071, 12, 96]} />
            <meshStandardMaterial color="#9095a0" metalness={0.94} roughness={0.21} />
          </mesh>
        ))}
        <mesh position-z={1.14}>
          <circleGeometry args={[2.01, 96]} />
          <meshBasicMaterial color="#060912" />
        </mesh>
        {[0, 1, 2].map((j) =>
          Array.from({ length: 1 + j * 6 }, (_, i) => {
            const a = (i * Math.PI * 2) / (1 + j * 6);
            return (
              <group
                key={j + '-' + i}
                position={[0.68 * j * Math.sin(a), 0.68 * j * Math.cos(a), 1.18]}
              >
                <mesh>
                  <torusGeometry args={[0.293, 0.034, 10, 36]} />
                  <meshStandardMaterial metalness={0.68} roughness={0.14} color="#99acbe" />
                </mesh>
                <mesh scale-z={0.52}>
                  <sphereGeometry args={[0.264, 24, 18]} />
                  <meshStandardMaterial
                    color="#142531"
                    metalness={0.55}
                    roughness={0.14}
                    emissive={ice}
                    emissiveIntensity={lit ? 1.33 + hit : 0}
                  />
                </mesh>
                {lit && (
                  <mesh position-z={0.149}>
                    <circleGeometry args={[0.207, 32]} />
                    <meshBasicMaterial color="white" />
                  </mesh>
                )}
              </group>
            );
          }),
        )}
        {lit && (
          <mesh position-z={1.4}>
            <planeGeometry args={[9, 9]} />
            <shaderMaterial
              transparent
              depthWrite={false}
              blending={2}
              vertexShader="varying vec2 v; void main(){v=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}"
              fragmentShader="varying vec2 v; void main(){gl_FragColor=vec4(.24,.66,1.,1.)*smoothstep(.0,.44,.47-length(v-.5))*.74;}"
            />
          </mesh>
        )}
      </group>
      {[ice, red].map((tint, i) => {
        const p = clamp((t - 0.625 * i) * 2),
          y = i ? -1.23 : 0.67;
        const reject = i === 1 && fixed,
          x = -2.78 + (reject ? 3.73 : 5.17) * p;
        return (
          <group key={tint} position-y={y}>
            <mesh position={[-0.23, 0, -0.6]}>
              <boxGeometry args={[5.25, 0.025, 0.025]} />
              <meshBasicMaterial color="#28415a" />
            </mesh>
            {p > 0 && p < 1 && (
              <group position-x={x}>
                <mesh>
                  <sphereGeometry args={[0.18, 24, 15]} />
                  <meshBasicMaterial color={tint} />
                </mesh>
                {Array.from({ length: 13 }, (_, j) => (
                  <mesh key={j} position-x={-j * 0.086}>
                    <sphereGeometry args={[0.138 - j * 0.009, 10, 8]} />
                    <meshBasicMaterial color={tint} />
                  </mesh>
                ))}
              </group>
            )}
            {reject && (
              <mesh position-x={1.07} rotation-y={1.2}>
                <torusGeometry args={[0.57, 0.069, 12, 48]} />
                <meshBasicMaterial color={p === 1 ? red : ice} />
              </mesh>
            )}
          </group>
        );
      })}
    </>
  );
}
export function CueTitles({ b }: { b: number }) {
  const fixed = b >= 32,
    elapsed = b - (fixed ? 32 : 8);
  return (
    <AbsoluteFill style={{ paddingLeft: 260, paddingTop: 146, letterSpacing: '-.046em' }}>
      <div style={{ fontSize: 190, letterSpacing: '-.064em' }}>
        {fixed ? 'Replay the same cues.' : 'An old cue arrives late.'}
      </div>
      {[proof.live, proof.stale].map((cue, i) => (
        <div key={cue.seq} style={{ position: 'absolute', top: i ? 1240 : 785 }}>
          <div style={{ fontSize: 71, color: i ? red : ice }}>
            {i ? 'Old desk' : 'New desk'} / {fixed ? 'Gen ' + cue.epoch : 'Cue ' + cue.seq}
          </div>
          <div style={{ fontSize: 119, letterSpacing: '-.055em' }}>
            {i ? 'Blackout' : 'Lights on'}
          </div>
        </div>
      ))}
      {elapsed >= 1.125 && (
        <div
          style={{
            position: 'absolute',
            bottom: 165,
            fontSize: 147,
            color: fixed ? ice : red,
            letterSpacing: '-.054em',
          }}
        >
          {fixed ? 'Old cue rejected.' : 'Last arrival wins.'}
        </div>
      )}
    </AbsoluteFill>
  );
}
