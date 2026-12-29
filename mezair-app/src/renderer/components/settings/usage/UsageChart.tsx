import { useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent } from 'react';
import { seriesColor } from './usage-colors';
import {
  axisTicks,
  formatBucket,
  formatMeasure,
  MEASURE_LABELS,
  OTHER,
  sumReported,
  type UsageBucket,
  type UsageGranularity,
  type UsageMeasure,
  type UsageSeries,
} from './usage-model';

const HEIGHT = 240;
const TOP = 8;
const AXIS = 24;
const PLOT = HEIGHT - TOP - AXIS;
const GAP = 2;

/** Rounds only the top corners, so columns stay flat on the baseline. */
function columnPath(x: number, y: number, width: number, height: number, rounded: boolean) {
  const r = rounded ? Math.min(4, width / 2, height) : 0;
  return `M${x},${y + height}V${y + r}Q${x},${y} ${x + r},${y}H${x + width - r}Q${x + width},${y} ${x + width},${y + r}V${y + height}Z`;
}

function tickLabel(bucket: UsageBucket, granularity: UsageGranularity): string {
  const date = new Date(bucket.start);
  return granularity === 'hour'
    ? date.toLocaleTimeString(undefined, { hour: 'numeric' })
    : date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

export function UsageChart({
  buckets,
  series,
  totals,
  slots,
  granularity,
  measure,
  labelFor,
  onZoom,
  onPick,
}: {
  buckets: UsageBucket[];
  series: UsageSeries[];
  /** Per bucket, across everything. Null where there was activity but no report. */
  totals: Array<number | null>;
  slots: ReadonlyMap<string, number>;
  granularity: UsageGranularity;
  measure: UsageMeasure;
  labelFor: (key: string) => string;
  /** Null when the buckets are already as fine as they get. */
  onZoom: ((start: number, end: number) => void) | null;
  onPick: (key: string) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const hint = useId();
  const [width, setWidth] = useState(0);
  const [active, setActive] = useState<number | null>(null);
  const [anchor, setAnchor] = useState<number | null>(null);

  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setWidth(element.clientWidth));
    observer.observe(element);
    setWidth(element.clientWidth);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    setActive(null);
    setAnchor(null);
  }, [buckets]);

  const ticks = axisTicks(Math.max(0, ...totals.map((value) => value ?? 0)), measure !== 'cost');
  const top = ticks[ticks.length - 1] || 1;
  const left = 56;
  const band = Math.max(0, width - left) / Math.max(1, buckets.length);
  const bar = Math.max(1, Math.min(24, band - GAP));
  const y = (value: number) => TOP + PLOT - (value / top) * PLOT;
  const every = Math.max(1, Math.ceil(64 / Math.max(band, 1)));
  const low = active === null || anchor === null ? null : Math.min(active, anchor);
  const high = active === null || anchor === null ? null : Math.max(active, anchor);
  const selecting = low !== null && high !== null && low !== high;

  const indexAt = (event: PointerEvent) => {
    const rect = box.current?.getBoundingClientRect();
    if (!rect || !band) return null;
    const index = Math.floor((event.clientX - rect.left - left) / band);
    return Math.min(buckets.length - 1, Math.max(0, index));
  };
  const zoom = (from: number, to: number) => {
    setAnchor(null);
    onZoom?.(buckets[from].start, buckets[to].end);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (step) {
      event.preventDefault();
      const current = active ?? (step > 0 ? -1 : buckets.length);
      const next = Math.min(buckets.length - 1, Math.max(0, current + step));
      if (event.shiftKey && onZoom) setAnchor((value) => value ?? active ?? next);
      else setAnchor(null);
      setActive(next);
    } else if (event.key === 'Enter' && active !== null && onZoom) {
      event.preventDefault();
      zoom(low ?? active, high ?? active);
    } else if (event.key === 'Escape' && active !== null) {
      event.stopPropagation();
      setActive(null);
      setAnchor(null);
    }
  };

  const tip =
    active === null || !buckets[active]
      ? null
      : {
          title: formatBucket(buckets[active], granularity),
          total: totals[active],
          items: series.filter((item) => item.values[active] !== 0),
          x: left + band * (active + 0.5),
        };

  return (
    <div className="space-y-3">
      {series.length > 1 && (
        <ul className="flex flex-wrap gap-x-4 gap-y-1.5" aria-label="Legend">
          {series.map((item) => {
            const content = (
              <>
                <span
                  aria-hidden="true"
                  className="h-2.5 w-2.5 shrink-0 rounded-sm"
                  style={{ background: seriesColor(slots.get(item.key)) }}
                />
                <span className="max-w-48 truncate">{labelFor(item.key)}</span>
              </>
            );
            return (
              <li key={item.key} className="text-xs text-text-secondary">
                {item.key === OTHER ? (
                  <span className="flex items-center gap-1.5">{content}</span>
                ) : (
                  <button
                    type="button"
                    title={`Show only ${labelFor(item.key)}`}
                    onClick={() => onPick(item.key)}
                    className="flex items-center gap-1.5 rounded hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                  >
                    {content}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <div
        ref={box}
        role="group"
        tabIndex={0}
        aria-label={`${MEASURE_LABELS[measure]} over time`}
        aria-describedby={hint}
        onKeyDown={onKeyDown}
        onBlur={() => {
          setActive(null);
          setAnchor(null);
        }}
        className="relative rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        <svg
          width={width}
          height={HEIGHT}
          aria-hidden="true"
          className={onZoom ? 'block cursor-pointer touch-none select-none' : 'block'}
          onPointerDown={(event) => {
            if (!onZoom || event.button !== 0) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            const index = indexAt(event);
            setAnchor(index);
            setActive(index);
          }}
          onPointerMove={(event) => setActive(indexAt(event))}
          onPointerUp={() => {
            if (low !== null && high !== null) zoom(low, high);
          }}
          onPointerCancel={() => setAnchor(null)}
          onPointerLeave={() => {
            if (anchor === null) setActive(null);
          }}
        >
          {ticks.map((tick) => (
            <g key={tick}>
              <line
                x1={left}
                x2={width}
                y1={y(tick)}
                y2={y(tick)}
                stroke="var(--color-border-subtle)"
              />
              <text
                x={left - 8}
                y={y(tick)}
                dy="0.32em"
                textAnchor="end"
                className="fill-text-tertiary text-xs tabular-nums"
              >
                {formatMeasure(tick, measure)}
              </text>
            </g>
          ))}
          {active !== null && (
            <rect
              x={left + band * (selecting ? low : active)}
              y={TOP}
              width={band * (selecting ? high - low + 1 : 1)}
              height={PLOT}
              fill="var(--color-bg-hover)"
            />
          )}
          {buckets.map((bucket, index) => {
            const x = left + band * index + (band - bar) / 2;
            const visible = series.filter((item) => (item.values[index] ?? 0) > 0);
            let base = 0;
            return (
              <g key={bucket.start}>
                {visible.map((item, position) => {
                  const from = y(base);
                  base += item.values[index] ?? 0;
                  const last = position === visible.length - 1;
                  const height = Math.max(last ? 1 : 0.5, from - y(base) - (last ? 0 : GAP));
                  return (
                    <path
                      key={item.key}
                      d={columnPath(x, from - height, bar, height, last)}
                      fill={seriesColor(slots.get(item.key))}
                    />
                  );
                })}
                {index % every === 0 && left + band * (index + 0.5) < width - 16 && (
                  <text
                    x={left + band * (index + 0.5)}
                    y={HEIGHT - 6}
                    textAnchor="middle"
                    className="fill-text-tertiary text-xs"
                  >
                    {tickLabel(bucket, granularity)}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
        {tip && (
          <div
            role="status"
            className="pointer-events-none absolute top-2 z-10 w-60 rounded-lg border border-border bg-bg-elevated p-3 text-xs shadow-lg"
            style={
              tip.x > width / 2
                ? { right: Math.max(0, width - tip.x + band / 2 + 8) }
                : { left: tip.x + band / 2 + 8 }
            }
          >
            <p className="flex justify-between gap-3 font-medium text-text-primary">
              <span>
                {selecting
                  ? `${formatBucket(buckets[low], granularity)} to ${formatBucket(buckets[high], granularity)}`
                  : tip.title}
              </span>
              <span className="tabular-nums">
                {formatMeasure(
                  selecting ? sumReported(totals.slice(low, high + 1)) : tip.total,
                  measure,
                )}
              </span>
            </p>
            {!selecting && tip.items.length > 0 && (
              <ul className="mt-2 space-y-1">
                {[...tip.items]
                  .sort((a, b) => (b.values[active!] ?? 0) - (a.values[active!] ?? 0))
                  .map((item) => (
                    <li key={item.key} className="flex items-center gap-2 text-text-secondary">
                      <span
                        aria-hidden="true"
                        className="h-2 w-2 shrink-0 rounded-sm"
                        style={{ background: seriesColor(slots.get(item.key)) }}
                      />
                      <span className="min-w-0 flex-1 truncate">{labelFor(item.key)}</span>
                      <span className="tabular-nums text-text-primary">
                        {formatMeasure(item.values[active!], measure)}
                      </span>
                    </li>
                  ))}
              </ul>
            )}
          </div>
        )}
      </div>
      <p id={hint} className="text-xs text-text-tertiary">
        {onZoom
          ? 'Click a column to zoom in, or drag across several. With the keyboard, use the arrow keys, Shift to select and Enter to zoom.'
          : 'Use the arrow keys to read each hour.'}
      </p>
    </div>
  );
}
