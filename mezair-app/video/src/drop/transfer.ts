import { Euler, Vector3 } from 'three';

export const clamp = (x: number) => Math.max(0, Math.min(x, 1));
export const ease = (x: number) => clamp(x) ** 2 * (3 - 2 * clamp(x));
type XYZ = [number, number, number];
type Pose = { position: XYZ; rotation: XYZ; scale: number };

export function transferDevices(t: number): { mac: Pose; phone: Pose } {
  const slide = ease((t - 13.12) / 0.88) * (1 - ease((t - 17.35) / 0.7));
  return {
    mac: { position: [-14.5 + 8.9 * slide, 0.35, -2], rotation: [-0.08, 0.96, 0.015], scale: 0.72 },
    phone: { position: [11 - 5.3 * slide, 0, 0.2], rotation: [0.02, -0.98, -0.04], scale: 0.9 },
  };
}

function onDisplay(pose: Pose, x: number, y: number, z: number) {
  return new Vector3(x, y, z)
    .multiplyScalar(pose.scale)
    .applyEuler(new Euler(...pose.rotation))
    .add(new Vector3(...pose.position));
}

// The ribbon follows both devices, narrowing to a point just above each bezel.
// Its cross-section only displaces Y and Z, so pieces never travel past the ends.
export function ribbon(t: number) {
  const { mac, phone } = transferDevices(t);
  const from = onDisplay(mac, 5.98, -0.55, 0.22);
  const to = onDisplay(phone, -1.76, 0.43, 0.32);
  const blend = ease((t - 12.7) / 0.42) * (1 - ease((t - 18.05) / 0.4));
  const point = new Vector3();
  return {
    blend,
    from,
    to,
    at(u: number, seed: number) {
      const envelope = Math.sin(Math.PI * u);
      const phase = 12 * u - 4 * t + seed * 8;
      const radius = envelope * (0.75 + 0.35 * seed) * (0.82 + 0.26 * Math.cos(15 * u - t * 3));
      point.lerpVectors(from, to, u);
      point.y += envelope * (0.75 * Math.sin(u * 10 - 3 * t) - 0.3) + radius * Math.sin(phase);
      point.z += envelope * 2.3 + radius * Math.cos(phase);
      return point;
    },
  };
}
