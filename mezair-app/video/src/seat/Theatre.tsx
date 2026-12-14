import { useMemo, useEffect } from 'react';
import * as T from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { surface, hot } from '../drop/screens';
import { ease } from '../drop/transfer';
import { kick } from './score';

// Raked rows, split armrests, upholstered backs, cushions and steel supports.
function Rows() {
  const group = useMemo(() => {
    const seats = new T.Group();
    function part(
      w: number,
      h: number,
      d: number,
      x: number,
      y: number,
      z: number,
      r: number,
      tilt: number,
      fabric: boolean,
    ) {
      const geo = new RoundedBoxGeometry(w, h, d, 4, r);
      const mat = new T.MeshStandardMaterial({
        metalness: fabric ? 0.1 : 0.78,
        roughness: fabric ? 0.64 : 0.25,
      });
      const mesh = new T.InstancedMesh(geo, mat, 9 * 7);
      const pose = new T.Object3D();
      for (let i = 0; i < 63; i++) {
        const row = Math.floor(i / 9) - 3,
          col = (i % 9) - 4;
        pose.position.set(col * 2.05 + x, y - row * 0.41, z + row * 2.38);
        pose.rotation.x = tilt;
        pose.updateMatrix();
        mesh.setMatrixAt(i, pose.matrix);
        mesh.setColorAt(i, new T.Color(fabric ? (i === 31 ? '#ff651a' : '#232432') : '#393944'));
      }
      seats.add(mesh);
    }
    part(1.76, 2.28, 0.43, 0, 0.19, -0.68, 0.2, -0.14, true);
    part(1.66, 0.37, 1.35, 0, -0.47, 0.13, 0.18, -0.04, true);
    part(1.51, 0.11, 1.31, 0, -0.71, 0.13, 0.05, 0, false);
    for (const side of [-1, 1]) {
      part(0.16, 0.19, 1.42, side * 0.913, -0.026, 0.1, 0.08, 0, false);
      part(0.12, 1.38, 0.26, side * 0.913, -0.77, 0.29, 0.05, 0, false);
    }
    return seats;
  }, []);
  useEffect(
    () => () =>
      group.children.forEach((child) => {
        const m = child as T.Mesh<T.BufferGeometry, T.Material>;
        m.geometry.dispose();
        m.material.dispose();
      }),
    [group],
  );
  return <primitive object={group} />;
}
export function Theatre({ f }: { f: number }) {
  const v = ease((f - 6) / 124);
  return (
    <group
      position={[0, -0.51, 0]}
      scale={0.86 + 1.27 * v + 0.035 * kick(f)}
      rotation={[1.19 - 0.86 * v, -0.39 + 0.55 * v, -0.13 + 0.14 * v]}
    >
      <Rows />
      <pointLight
        color="#ff8736"
        position={[0, 0.8, 0.33]}
        intensity={2.2 + kick(f) * 1.25}
        distance={2}
      />
    </group>
  );
}
export function Ticket({ blue = false }: { blue?: boolean }) {
  const tex = useMemo(() => {
    const { tex, box, type, c } = surface(1350, 660);
    const ink = '#100f16',
      paper = blue ? '#97deff' : hot;
    box(0, 0, 1350, 660, paper, 58);
    box(973, 0, 377, 660, '#f3eee7', 53);
    box(973, 0, 82, 660, '#f3eee7');
    for (let i = 0; i < 23; i++) box(967, 12 + i * 29, 8, 14, ink, 4);
    type('NIGHT SHIFT', 68, 133, 99, ink, 800);
    type('LIVE    /    LONDON', 72, 212, 49, ink, 600, true);
    box(71, 271, 815, 5, ink);
    type('ORDER', 71, 381, 48, ink, 600, true);
    type(blue ? '#9042' : '#9041', 65, 513, 121, ink, 700);
    type('ADMIT ONE', 75, 602, 41, ink, 600, true);
    type('SEAT', 1082, 129, 61, ink, 700);
    type('7A', 1015, 370, 224, ink, 800);
    for (let i = 0; i < 61; i++) box(1035 + 4.2 * i, 445, (i * 13) % 7 < 3 ? 1.2 : 3.7, 132, ink);
    c.globalCompositeOperation = 'destination-out';
    for (const y of [0, 660]) box(933, y - 40, 80, 80, 'black', 40);
    return tex;
  }, [blue]);
  useEffect(() => () => tex.dispose(), [tex]);
  return (
    <mesh>
      <planeGeometry args={[6.75, 3.3]} />
      <meshBasicMaterial map={tex} alphaTest={0.5} side={T.DoubleSide} />
    </mesh>
  );
}
export function Tickets({ f }: { f: number }) {
  const open = ease((f - 175) / 61),
    hit = kick(f);
  return (
    <group rotation-z={0.05 - 0.08 * open} scale={1.27 - 0.37 * open + 0.021 * hit}>
      {[-1, 1].map((i) => (
        <group
          key={i}
          position={[i * 3.87 * open, -0.5 + i * 0.21 * open, i * 0.25]}
          rotation={[-0.09, i * 0.22 * open, i * 0.084 * open]}
        >
          <Ticket blue={i > 0} />
        </group>
      ))}
    </group>
  );
}
