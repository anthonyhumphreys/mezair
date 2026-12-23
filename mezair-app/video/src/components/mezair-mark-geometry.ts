import { useEffect, useState } from 'react';
import { staticFile, useDelayRender } from 'remotion';

export interface Point {
  x: number;
  y: number;
}

export interface MarkPath {
  d: string;
  transform: string;
  offset: Point;
}

export interface MezairMarkGeometry {
  viewBox: string;
  body: MarkPath;
  ribbon: MarkPath;
  foreleg: MarkPath;
}

const TRANSLATE = /^\s*translate\(\s*(-?\d*\.?\d+)[\s,]+(-?\d*\.?\d+)\s*\)\s*$/;

const parsePath = (path: Element): MarkPath => {
  const d = path.getAttribute('d');
  const transform = path.getAttribute('transform') ?? '';
  const match = TRANSLATE.exec(transform);
  if (!d || !match) {
    throw new Error('Mezair mark paths must have path data and a single translate transform');
  }
  return { d, transform, offset: { x: Number(match[1]), y: Number(match[2]) } };
};

export const parseMezairMark = (source: string): MezairMarkGeometry => {
  const doc = new DOMParser().parseFromString(source, 'image/svg+xml');
  const viewBox = doc.documentElement.getAttribute('viewBox');
  const paths = Array.from(doc.getElementsByTagName('path'));
  if (!viewBox || paths.length !== 3) {
    throw new Error('The canonical Mezair mark must have a viewBox and exactly three paths');
  }
  const [body, ribbon, foreleg] = paths.map(parsePath);
  return { viewBox, body, ribbon, foreleg };
};

let markRequest: Promise<MezairMarkGeometry> | null = null;

const loadMezairMark = (): Promise<MezairMarkGeometry> => {
  markRequest ??= fetch(staticFile('mezair-mark.svg'))
    .then((response) => {
      if (!response.ok) throw new Error(`Could not load mezair-mark.svg (${response.status})`);
      return response.text();
    })
    .then(parseMezairMark);
  return markRequest;
};

// The approved artwork is read verbatim from public/mezair-mark.svg so the motion mark can never
// drift from the canonical geometry. Rendering waits until the three paths are available.
export const useMezairMarkGeometry = (): MezairMarkGeometry | null => {
  const { delayRender, continueRender, cancelRender } = useDelayRender();
  const [handle] = useState(() => delayRender('Loading Mezair mark geometry'));
  const [geometry, setGeometry] = useState<MezairMarkGeometry | null>(null);

  useEffect(() => {
    let active = true;
    loadMezairMark()
      .then((loaded) => {
        if (!active) return;
        setGeometry(loaded);
        continueRender(handle);
      })
      .catch((error: unknown) => cancelRender(error));
    return () => {
      active = false;
    };
    // The delay handle is created once; the loader must not re-run when hook identities change.
  }, [handle]);

  return geometry;
};

export const local = (path: MarkPath, x: number, y: number): Point => ({
  x: path.offset.x + x,
  y: path.offset.y + y,
});
