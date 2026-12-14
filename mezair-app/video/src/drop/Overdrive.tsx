import { useMemo } from 'react';
import { useLoader } from '@react-three/fiber';
import { staticFile } from 'remotion';
import { Vector2, DoubleSide } from 'three';
import { SVGLoader } from 'three/examples/jsm/loaders/SVGLoader.js';
import { impact } from './overdrive-score';
import { ease } from './transfer';

// Convert the faster cut back to the existing product choreography.
// Two extra bars between the drops are reserved for the driver close-up.
export function productTime(frame: number) {
  return (frame < 1440 ? frame : frame < 1600 ? 1440 : frame - 160) / 50;
}
function Cone({ strike }: { strike: number }) {
  const profile = useMemo(
    () =>
      [
        [0, 0.33],
        [1, 0.33],
        [1.24, 0.28],
        [1.32, 0.22],
        [1.4, 0.03],
        [1.46, 0],
        [2.45, 0.34],
        [3.33, 0.78],
        [3.52, 0.91],
        [3.62, 0.91],
        [3.71, 1.02],
        [3.85, 1.11],
        [3.96, 1.12],
        [4.08, 1.05],
        [4.22, 0.87],
        [4.28, 0.84],
      ].map(([r, z]) => new Vector2(r, z + strike * 0.45 * Math.min(1, (4.28 - r) / 0.7))),
    [strike],
  );
  const mark = useLoader(SVGLoader, staticFile('mezair-mark.svg'));
  const shapes = useMemo(() => mark.paths.flatMap((path) => SVGLoader.createShapes(path)), [mark]);
  return (
    <>
      <mesh rotation-x={Math.PI / 2}>
        <latheGeometry args={[profile, 192]} />
        <meshStandardMaterial side={DoubleSide} color="#1c1b1e" metalness={0.48} roughness={0.35} />
      </mesh>
      <group position-z={0.34 + 0.45 * strike}>
        <mesh rotation-x={Math.PI / 2}>
          <cylinderGeometry args={[1.29, 1.29, 0.23, 160]} />
          <meshStandardMaterial color="#111114" metalness={0.78} roughness={0.32} />
        </mesh>
        <mesh position={[-0.9984, 0.728, 0.133]} scale={[0.0013, -0.0013, 0.0013]}>
          <extrudeGeometry args={[shapes, { depth: 9, bevelEnabled: false }]} />
          <meshStandardMaterial
            color="#ffe4cd"
            metalness={0.45}
            roughness={0.3}
            emissive="#ff6718"
            emissiveIntensity={0.18 + 1.5 * strike}
          />
        </mesh>
      </group>
    </>
  );
}

export function Driver({ frame }: { frame: number }) {
  const hit = impact(frame, 0),
    snare = impact(frame, 1);
  const early = frame < 80;
  const u = early ? ease(frame / 50) : ease((frame - 1460) / 135);
  const strike = hit + 0.22 * snare;
  const angle = early ? 1.07 - 0.92 * u : frame < 1520 ? 0.27 : 0.94 - 0.66 * u;
  const zoom = early ? 2.16 - 1.36 * u : frame < 1520 ? 0.81 + u : 1.63 - 0.53 * u;
  return (
    <group
      scale={zoom + 0.09 * strike}
      rotation={[angle, early ? -0.24 : 0.28, 0.14 + u * 0.37]}
      position={[early ? -0.5 : 0, 0, 0]}
    >
      <Cone strike={strike} />
      {Array.from({ length: 11 }, (_, i) => (
        <mesh key={i} position-z={0.83 - i * 0.042}>
          <torusGeometry args={[4.29 + i * 0.12, i === 0 ? 0.055 : 0.042, 12, 192]} />
          <meshStandardMaterial
            color="#817c78"
            metalness={0.91}
            roughness={0.23}
            emissive="#ff490a"
            emissiveIntensity={
              i === 0
                ? 0.46 + strike * 1.7
                : Math.max(0, 1 - Math.abs(i - 11 * (1 - hit)) * 0.6) * hit * 2
            }
          />
        </mesh>
      ))}
      {Array.from({ length: 22 }, (_, i) => (
        <mesh
          key={i}
          position-z={0.042 + i * 0.036 + strike * 0.45 * Math.min(1, (2.81 - i * 0.095) / 0.7)}
        >
          <torusGeometry args={[1.47 + i * 0.095, 0.018, 8, 160]} />
          <meshStandardMaterial color="#383639" metalness={0.68} roughness={0.32} />
        </mesh>
      ))}
      <pointLight color="#ff6416" intensity={24 + 110 * strike} position={[2.4, -1, 3]} />
    </group>
  );
}
