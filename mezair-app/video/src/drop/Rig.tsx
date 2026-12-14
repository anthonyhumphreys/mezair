import { impact } from './overdrive-score';
import { useEffect, useMemo } from 'react';
import { useLoader } from '@react-three/fiber';
import { staticFile } from 'remotion';
import * as T from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { desktop, phone, energy, padFace, surface, hot } from './screens';

import { clamp, ease, ribbon } from './transfer';
type XYZ = [number, number, number];

export function Block({
  size,
  at = [0, 0, 0],
  color = '#68686d',
  radius = 0.04,
  metal = 0.86,
}: {
  size: XYZ;
  at?: XYZ;
  color?: string;
  radius?: number;
  metal?: number;
}) {
  const [x, y, z] = size;
  const geometry = useMemo(() => new RoundedBoxGeometry(x, y, z, 4, radius), [x, y, z, radius]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  return (
    <mesh geometry={geometry} position={at}>
      <meshStandardMaterial color={color} metalness={metal} roughness={0.23} />
    </mesh>
  );
}
function Display({ w, h, z, map }: { w: number; h: number; z: number; map: T.Texture }) {
  return (
    <mesh position-z={z}>
      <planeGeometry args={[w, h]} />
      <meshBasicMaterial transparent map={map} toneMapped={false} />
    </mesh>
  );
}
function useSurface(w: number, h: number) {
  const panel = useMemo(() => surface(w, h), [w, h]);
  useEffect(() => () => panel.tex.dispose(), [panel]);
  return panel;
}
export function Laptop({
  t,
  paint,
  monitor = false,
}: {
  t: number;
  paint?: (panel: ReturnType<typeof surface>) => void;
  monitor?: boolean;
}) {
  const shell = useLoader(T.TextureLoader, staticFile('drop-shell.webp'));
  const panel = useSurface(2400, 1500);
  if (paint) {
    panel.c.drawImage(shell.image, 0, 0, 2400, 1500);
    paint(panel);
    panel.tex.needsUpdate = true;
  } else desktop(panel, t, shell.image);
  return (
    <>
      <Block size={[12.39, 7.95, 0.19]} radius={0.09} color="#dadbe0" />
      <Block size={[12.32, 7.88, 0.08]} at={[0, 0, 0.09]} color="#050506" />
      <Display w={12} h={7.5} z={0.14} map={panel.tex} />
      {monitor ? (
        <group>
          <Block size={[1.9, 2.6, 0.36]} at={[0, -4.1, -0.45]} color="#bdbec3" />
          <Block size={[4.4, 0.14, 2.9]} at={[0, -5.39, -0.26]} color="#cacacf" />
        </group>
      ) : (
        <group position={[0, -4.24, 2.96]} rotation-x={0.062}>
          {/* A single unibody deck avoids coplanar faces at grazing angles. */}
          <Block size={[12.48, 0.21, 5.94]} color="#c0c0c4" radius={0.09} metal={0.76} />
          <Block size={[10.4, 0.04, 3.22]} at={[0, 0.093, -1.13]} color="#111114" />
          <Block size={[4.47, 0.018, 2.04]} at={[0, 0.104, 1.7]} color="#aaaab0" metal={0.72} />
          <Block size={[2.3, 0.07, 0.055]} at={[0, 0.078, 2.975]} color="#303034" />
          <Keys />
        </group>
      )}
    </>
  );
}
function Keys() {
  const keys = useMemo(() => {
    const mesh = new T.InstancedMesh(
      new RoundedBoxGeometry(0.61, 0.07, 0.55, 2, 0.03),
      new T.MeshStandardMaterial({ color: '#303039' }),
      75,
    );
    for (let i = 0; i < 75; i++)
      mesh.setMatrixAt(
        i,
        new T.Matrix4().makeTranslation(
          ((i % 15) - 7) * 0.68,
          0.144,
          Math.floor(i / 15) * 0.61 - 2.35,
        ),
      );
    return mesh;
  }, []);
  return <primitive object={keys} />;
}
function rim(w: number, h: number, r: number, depth: number) {
  const x = w / 2,
    y = h / 2;
  const s = new T.Shape();
  s.moveTo(-x + r, -y);
  s.lineTo(x - r, -y);
  s.absarc(x - r, -y + r, r, -Math.PI / 2, 0, false);
  s.lineTo(x, y - r);
  s.absarc(x - r, y - r, r, 0, Math.PI / 2, false);
  s.lineTo(-x + r, y);
  s.absarc(-x + r, y - r, r, Math.PI / 2, Math.PI, false);
  s.lineTo(-x, -y + r);
  s.absarc(-x + r, -y + r, r, Math.PI, Math.PI * 1.5, false);
  return new T.ExtrudeGeometry(s, {
    depth,
    bevelSize: 0.035,
    bevelThickness: 0.038,
    bevelSegments: 6,
    curveSegments: 16,
  });
}
export function Phone({
  t,
  paint,
}: {
  t: number;
  paint?: (panel: ReturnType<typeof surface>) => void;
}) {
  const panel = useSurface(1170, 2532);
  phone(panel, t);
  if (paint) {
    paint(panel);
    panel.tex.needsUpdate = true;
  }
  const rail = useMemo(() => rim(3.73, 7.85, 0.55, 0.29), []);
  const glass = useMemo(() => rim(3.66, 7.8, 0.54, 0.044), []);
  return (
    <>
      <mesh geometry={rail} position-z={-0.19}>
        <meshStandardMaterial color="#dbd9d7" roughness={0.19} metalness={0.93} />
      </mesh>
      <mesh geometry={glass} position-z={0.135}>
        <meshStandardMaterial color="#070708" roughness={0.15} />
      </mesh>
      <Display w={3.53} h={7.64} z={0.232} map={panel.tex} />
      {[-1, 1].map((side) => (
        <group key={side} position-x={side * 1.89}>
          <Block size={[0.07, 0.88, 0.14]} at={[0, 0.91, 0]} color="#eeeeef" />
          {side < 0 && <Block size={[0.07, 0.71, 0.14]} at={[0, 1.91, 0]} />}
          {[-3, 3].map((y) => (
            <Block key={y} size={[0.034, 0.06, 0.29]} at={[0, y, -0.036]} color="#77767a" />
          ))}
        </group>
      ))}
    </>
  );
}

export function Pads({ t, frame }: { t: number; frame?: number }) {
  const heavy = frame !== undefined;
  const caps = useMemo(() => Array.from({ length: 16 }, (_, i) => padFace(i, heavy)), [heavy]);
  useEffect(() => () => caps.forEach((map) => map.dispose()), [caps]);
  return (
    <group>
      <Block size={[9.25, 9.25, 0.54]} at={[0, 0, -0.31]} radius={0.25} color="#aeafb3" />
      <Block size={[8.92, 8.92, 0.18]} at={[0, 0, -0.045]} radius={0.08} color="#0a0a0b" />
      {caps.map((tex, i) => {
        const e = frame === undefined ? energy(t, i) : impact(frame, i);
        return (
          <group
            key={i}
            position={[((i % 4) - 1.5) * 2.18, (1.5 - Math.floor(i / 4)) * 2.18, 0.26 - 0.14 * e]}
          >
            <Block size={[2.06, 2.06, 0.41]} color="#373739" radius={0.17} />
            <mesh position-z={0.209}>
              <planeGeometry args={[1.88, 1.88]} />
              <meshStandardMaterial
                map={tex}
                metalness={0.22}
                roughness={0.28}
                emissive={hot}
                emissiveIntensity={e * 1.65}
              />
            </mesh>
            <mesh position-z={0.148}>
              <boxGeometry args={[2, 2, 0.044]} />
              <meshBasicMaterial color={hot} transparent opacity={0.1 + e * 0.9} />
            </mesh>
            {e > 0.32 && (
              <pointLight position={[0, 0, 0.66]} intensity={3 * e} distance={3} color={hot} />
            )}
          </group>
        );
      })}
    </group>
  );
}

// The command is sampled as a point cloud. Each piece has a fixed trajectory.
export function MeshTransfer({ t }: { t: number }) {
  const { mesh, points } = useMemo(() => {
    const { c, type, tex } = surface(460, 96);
    type('pnpm dev', 8, 71, 88, 'white', 700, true);
    const pixels = c.getImageData(0, 0, 460, 96).data;
    const points: XYZ[] = [];
    for (let i = 0; i < 460 * 96; i += 2)
      if (pixels[4 * i + 3] > 128)
        points.push([
          ((i % 460) - 220) * 0.03,
          (46 - Math.floor(i / 460)) * 0.03,
          Math.sin(i * 136.71),
        ]);
    tex.dispose();
    const mesh = new T.InstancedMesh(
      new T.BoxGeometry(1, 1, 1),
      new T.MeshStandardMaterial({ roughness: 0.22, metalness: 0.65 }),
      points.length,
    );
    mesh.frustumCulled = false;
    points.forEach((_, i) => mesh.setColorAt(i, new T.Color(i % 6 === 0 ? hot : '#eceef3')));
    return { mesh, points };
  }, []);
  const obj = new T.Object3D();
  const k = ease((t - 11.6) / 1.33) * (1 - ease((t - 17.66) / 1.54));
  const u = clamp((t - 11.6) / 7.6);
  const path = ribbon(t);
  const flight = Math.sin(Math.PI * clamp((t - 12.14) / 1.02));
  const tilt = -0.11 * Math.sin(Math.PI * u) * (1 - path.blend);
  points.forEach(([x, y, r], i) => {
    const phase = x * 0.86 + 9 * r + t * 3.5;
    const radius = (0.84 + 0.54 * Math.cos(x * 0.92 - t * 3)) * (0.72 + 0.43 * r);

    obj.position.set(
      x * (1 - 0.03 * k) + k * 1.85 * r,
      y * (1 - k) + k * (radius * Math.sin(phase) + 0.85 * Math.sin(x + t * 2) - 0.51),
      k * (radius * Math.cos(phase) + flight * (14 + r * 9)),
    );
    // Distribute the glyphs continuously across the span, including the space in the command.
    const along = (i + 0.5) / points.length;
    obj.position.lerp(path.at(along, r), path.blend);
    obj.rotation.set(k * (i + t * 5), k * phase, k * (x + t));
    obj.scale.set(0.062 + k * (0.11 + 0.075 * r), 0.032 + 0.014 * k, 0.04 + k * 0.04);
    const taper = Math.sin(Math.PI * along);
    obj.scale.multiplyScalar(1 - path.blend * (0.86 - 0.68 * taper));
    obj.updateMatrix();
    mesh.setMatrixAt(i, obj.matrix);
  });
  mesh.instanceMatrix.needsUpdate = true;
  return (
    <group rotation-z={tilt}>
      <primitive object={mesh} />
    </group>
  );
}
