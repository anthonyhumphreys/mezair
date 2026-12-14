import { useMemo, useEffect } from 'react';
import * as T from 'three';
import { ease } from '../drop/transfer';
import { fire, ice, iris } from './screens';

const tau = Math.PI * 2;
// Machined rings on independent axes surround a faceted luminous core.
function Core({ t, color, hit }: { t: number; color: string; hit: number }) {
  return (
    <group rotation={[t * 0.76, 0.67 * t, 0.27 * t]}>
      {[0, 1, 2, 3].map((i) => (
        <group key={i} rotation={[i * 0.83 + t * (i % 2 ? 0.7 : -0.6), i + 0.6 * t, i * 0.27]}>
          <mesh>
            <torusGeometry args={[1.09 + 0.21 * i, 0.054 + 0.017 * i, 12, 96]} />
            <meshStandardMaterial color="#ebedf5" metalness={0.94} roughness={0.19} />
          </mesh>
          <mesh position-z={0.081}>
            <torusGeometry args={[1.09 + 0.21 * i, 0.018, 8, 96]} />
            <meshBasicMaterial color={color} />
          </mesh>
        </group>
      ))}
      <mesh scale={0.72 + 0.11 * hit}>
        <icosahedronGeometry args={[1, 1]} />
        <meshStandardMaterial
          flatShading
          color={color}
          metalness={0.58}
          roughness={0.17}
          emissive={color}
          emissiveIntensity={0.26 + 0.4 * hit}
        />
      </mesh>
      <mesh scale={0.85 + 0.11 * hit}>
        <icosahedronGeometry args={[1, 1]} />
        <meshBasicMaterial wireframe color={color} />
      </mesh>
      <pointLight color={color} intensity={24} distance={5} />
    </group>
  );
}

function Dust({ t, color }: { t: number; color: string }) {
  const mesh = useMemo(() => {
    const m = new T.InstancedMesh(
      new T.BoxGeometry(0.024, 0.024, 0.15),
      new T.MeshBasicMaterial({ color }),
      360,
    );
    for (let i = 0; i < 360; i++) {
      const angle = i * 2.39996,
        r = 1.92 + 1.17 * (1 + Math.sin(42.22 * i));
      const pose = new T.Object3D();
      pose.position.set(r * Math.cos(angle), r * Math.sin(angle), 2 * Math.sin(i * 234.3));
      pose.rotation.set(0, Math.PI / 2, angle);
      pose.scale.z = 0.25 + 0.8 * (0.5 + 0.5 * Math.cos(52 * i));
      pose.updateMatrix();
      m.setMatrixAt(i, pose.matrix);
    }
    return m;
  }, [color]);
  useEffect(
    () => () => {
      mesh.geometry.dispose();
      mesh.material.dispose();
      mesh.dispose();
    },
    [mesh],
  );
  return <primitive object={mesh} rotation={[0.53, 0.09, t * 0.32]} />;
}

export function Orbits({ b, hit }: { b: number; hit: number }) {
  const council = b >= 36;
  const t = b - (council ? 36 : 26);
  const palette = council ? [fire, ice, iris] : [ice, iris];
  return (
    <group position-y={council ? 0.32 : 0.08}>
      {palette.map((color, i) => {
        const enter = ease((t - (council ? i : 0)) / 0.33),
          active = council ? Math.floor(t) === i : true;
        const x = (i - (palette.length - 1) * 0.5) * (council ? 4.89 : 7.35);
        return (
          <group
            key={i}
            position={[x * (council ? 1 : 0.89 + 0.11 * enter), 0, active ? 1 : -1]}
            scale={(council ? 0.83 : 1.09) * (active ? 1 : 0.77) * (0.08 + 0.92 * enter)}
          >
            <Core color={color} hit={hit} t={t * 1.55 + (i * tau) / 3} />
            <Dust color={color} t={t * (i % 2 === 0 ? -1 : 1)} />
          </group>
        );
      })}
    </group>
  );
}
