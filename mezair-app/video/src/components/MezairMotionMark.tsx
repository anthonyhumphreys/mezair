import React, { useId } from 'react';
import { Easing, interpolate, useCurrentFrame, useVideoConfig } from 'remotion';
import { local, type MarkPath, type Point, useMezairMarkGeometry } from './mezair-mark-geometry';

type EasingFn = (t: number) => number;
type Key = readonly [seconds: number, value: number, easing?: EasingFn];

const hold = Easing.inOut(Easing.sin);
const form = Easing.bezier(0.65, 0, 0.35, 1);
const rise = Easing.bezier(0.45, 0, 0.25, 1);
const land = Easing.bezier(0.55, 0, 0.6, 1);
const settle = Easing.bezier(0.33, 0, 0.2, 1);

// Keys are [seconds, value, easing into this key]. Every track ends on its identity value, so the
// final hold renders the untouched canonical artwork.
const REVEAL = {
  ribbon: [0.05, 0.75],
  body: [0.2, 0.95],
  foreleg: [0.6, 1.15],
} as const;

// Forehand rotation around the planted hind foot, in degrees (negative lifts the head).
const FOREHAND: readonly Key[] = [
  [0, 2],
  [1.1, 2.6, hold],
  [1.7, -7.5, rise],
  [1.9, -7, hold],
  [2.4, 0.8, land],
  [2.55, 1, hold],
  [3.05, -4.8, rise],
  [3.2, -4.5, hold],
  [3.6, 0.5, land],
  [3.95, 0, settle],
];

// Forward travel in mark units: two measured advances, one per landing.
const ADVANCE: readonly Key[] = [
  [0, -48],
  [1.65, -48],
  [2.4, -24, hold],
  [3.05, -24],
  [3.8, 0, settle],
];

// Foreleg rotation around the elbow, relative to the forehand. Negative folds the knee up and
// forward; it trails the forehand slightly so the leg reads as carried, not attached.
const FORELEG: readonly Key[] = [
  [0, 6],
  [1.1, 6],
  [1.95, -13, rise],
  [2.15, -11.5, hold],
  [2.65, 4, land],
  [2.8, 3, hold],
  [3.35, -8, rise],
  [3.5, -7.5, hold],
  [3.9, 1, land],
  [4.2, 0, settle],
];

export const MEZAIR_MOTION_MARK_SETTLED_SECONDS = 4.2;

const track = (t: number, keys: readonly Key[]): number => {
  for (let i = 1; i < keys.length; i++) {
    const [end, to, easing = hold] = keys[i];
    if (t < end) {
      const [start, from] = keys[i - 1];
      return interpolate(t, [start, end], [from, to], {
        easing,
        extrapolateLeft: 'clamp',
        extrapolateRight: 'clamp',
      });
    }
  }
  return keys[keys.length - 1][1];
};

const progress = (t: number, [start, end]: readonly [number, number]): number =>
  interpolate(t, [start, end], [0, 1], {
    easing: form,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

const rotate = (degrees: number, pivot: Point): string | undefined =>
  degrees === 0 ? undefined : `rotate(${degrees} ${pivot.x} ${pivot.y})`;

const EXTEND = 0.25;
const EDGE = 0.04;
const AXIS_START = EXTEND / (1 + 2 * EXTEND);
const AXIS_END = (1 + EXTEND) / (1 + 2 * EXTEND);
const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

interface PieceProps {
  id: string;
  path: MarkPath;
  reveal: number;
  from: Point;
  to: Point;
}

// Reveals a canonical path with a soft linear wipe from `from` to `to`. Once fully revealed the mask
// is removed entirely so the path renders exactly as authored.
const Piece: React.FC<PieceProps> = ({ id, path, reveal, from, to }) => {
  if (reveal <= 0) return null;
  const shape = <path d={path.d} transform={path.transform} fill="currentColor" />;
  if (reveal >= 1) return shape;

  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const front = interpolate(reveal, [0, 1], [AXIS_START - EDGE - 0.03, AXIS_END + 0.08]);
  return (
    <>
      <defs>
        <linearGradient
          id={`${id}-wipe`}
          gradientUnits="userSpaceOnUse"
          x1={from.x - dx * EXTEND}
          y1={from.y - dy * EXTEND}
          x2={to.x + dx * EXTEND}
          y2={to.y + dy * EXTEND}
        >
          <stop offset={clamp01(front)} stopColor="#fff" />
          <stop offset={clamp01(front + EDGE)} stopColor="#000" />
        </linearGradient>
        <mask
          id={`${id}-mask`}
          maskUnits="userSpaceOnUse"
          x={-400}
          y={-400}
          width={2400}
          height={1800}
        >
          <rect x={-400} y={-400} width={2400} height={1800} fill={`url(#${id}-wipe)`} />
        </mask>
      </defs>
      <g mask={`url(#${id}-mask)`}>{shape}</g>
    </>
  );
};

interface MezairMotionMarkProps {
  size?: number;
}

export const MezairMotionMark: React.FC<MezairMotionMarkProps> = ({ size = 390 }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const geometry = useMezairMarkGeometry();
  const id = `mezair-motion-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const height = Math.round((size * 800) / 1216);

  if (!geometry) return <div style={{ width: size, height }} />;

  const { viewBox, body, ribbon, foreleg } = geometry;
  const t = frame / fps;
  const hind = local(body, -425, 626);
  const elbow = local(foreleg, -44, -4);
  const advance = track(t, ADVANCE);

  return (
    <svg
      viewBox={viewBox}
      width={size}
      height={height}
      style={{ overflow: 'visible', display: 'block' }}
      aria-label="Mezair"
      role="img"
    >
      <g transform={advance === 0 ? undefined : `translate(${advance} 0)`}>
        <g transform={rotate(track(t, FOREHAND), hind)}>
          <Piece
            id={`${id}-ribbon`}
            path={ribbon}
            reveal={progress(t, REVEAL.ribbon)}
            from={local(ribbon, 16, 8)}
            to={local(ribbon, -569, 408)}
          />
          <Piece
            id={`${id}-body`}
            path={body}
            reveal={progress(t, REVEAL.body)}
            from={local(body, -450, 630)}
            to={local(body, 0, 0)}
          />
          <g transform={rotate(track(t, FORELEG), elbow)}>
            <Piece
              id={`${id}-foreleg`}
              path={foreleg}
              reveal={progress(t, REVEAL.foreleg)}
              from={local(foreleg, -48, -12)}
              to={local(foreleg, 30, 246)}
            />
          </g>
        </g>
      </g>
    </svg>
  );
};
