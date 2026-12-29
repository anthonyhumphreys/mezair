/**
 * Eight validated categorical hues, in an order that keeps neighbours distinct for
 * colour-blind readers. `light-dark()` follows the active theme's `color-scheme`, so custom
 * themes work too. Series colours never come from the accent or status tokens.
 */
const SERIES = [
  ['#257de0', '#338ced'],
  ['#f47230', '#e76624'],
  ['#00b894', '#00a888'],
  ['#f2a600', '#d28e05'],
  ['#ee7fac', '#e24d8b'],
  ['#008a17', '#0aac23'],
  ['#6a4ce2', '#9887ef'],
  ['#ec4647', '#eb6263'],
].map(([light, dark]) => `light-dark(${light}, ${dark})`);

export const SERIES_COUNT = SERIES.length;
export const OTHER_COLOR = 'var(--color-text-muted)';

export function seriesColor(slot: number | undefined): string {
  return slot === undefined ? OTHER_COLOR : (SERIES[slot] ?? OTHER_COLOR);
}

/** One hue from the surface up to full strength. `share` is 0 to 1. */
export function heatColor(share: number): string {
  if (share <= 0) return 'var(--color-bg-tertiary)';
  return `color-mix(in oklab, ${SERIES[0]} ${Math.round(18 + 82 * share)}%, var(--color-bg-tertiary))`;
}
