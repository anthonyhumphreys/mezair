import { useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { cx } from '../../ui';
import { heatColor } from './usage-colors';
import {
  buildHeatmap,
  formatMeasure,
  hourLabel,
  MEASURE_LABELS,
  WEEKDAYS,
  type UsageMeasure,
} from './usage-model';
import type { UsageRow } from '../../../../shared/usage';

/** Monday first. */
const ORDER = [1, 2, 3, 4, 5, 6, 0];

export function UsageHeatmap({
  rows,
  measure,
  selected,
  onSelect,
}: {
  rows: UsageRow[];
  measure: UsageMeasure;
  selected: { weekday: number; hour: number } | null;
  onSelect: (weekday: number, hour: number) => void;
}) {
  const cells = useMemo(() => buildHeatmap(rows, measure), [rows, measure]);
  const peak = Math.max(...cells.flat().map((value) => value ?? 0));
  const grid = useRef<HTMLDivElement>(null);
  const [focus, setFocus] = useState({ row: 0, hour: 9 });
  const [hover, setHover] = useState<{ weekday: number; hour: number } | null>(null);
  const shown = hover ?? selected;

  const onKeyDown = (event: KeyboardEvent) => {
    const move = {
      ArrowUp: [-1, 0],
      ArrowDown: [1, 0],
      ArrowLeft: [0, -1],
      ArrowRight: [0, 1],
    }[event.key];
    if (!move) return;
    event.preventDefault();
    const row = Math.min(6, Math.max(0, focus.row + move[0]));
    const hour = Math.min(23, Math.max(0, focus.hour + move[1]));
    setFocus({ row, hour });
    grid.current?.querySelector<HTMLElement>(`[data-cell="${row}-${hour}"]`)?.focus();
  };

  return (
    <section aria-labelledby="usage-heatmap" className="space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 id="usage-heatmap" className="text-base font-semibold text-text-primary">
          When you use it
        </h3>
        <p role="status" className="text-xs tabular-nums text-text-secondary">
          {shown
            ? `${WEEKDAYS[shown.weekday]} ${hourLabel(shown.hour)}: ${formatMeasure(cells[shown.weekday][shown.hour], measure)}`
            : 'Select an hour to filter by it'}
        </p>
      </div>
      <div
        ref={grid}
        role="group"
        aria-label={`${MEASURE_LABELS[measure]} by weekday and hour`}
        onKeyDown={onKeyDown}
        onPointerLeave={() => setHover(null)}
        className="grid grid-cols-[2.5rem_repeat(24,minmax(0,1fr))] gap-0.5"
      >
        {ORDER.map((weekday, row) => (
          <div key={weekday} className="contents">
            <span className="self-center text-xs text-text-tertiary">
              {WEEKDAYS[weekday].slice(0, 3)}
            </span>
            {cells[weekday].map((value, hour) => {
              const on = selected?.weekday === weekday && selected.hour === hour;
              return (
                <button
                  key={hour}
                  type="button"
                  data-cell={`${row}-${hour}`}
                  tabIndex={focus.row === row && focus.hour === hour ? 0 : -1}
                  aria-pressed={on}
                  aria-label={`${WEEKDAYS[weekday]} ${hourLabel(hour)}, ${formatMeasure(value, measure)}`}
                  onPointerEnter={() => setHover({ weekday, hour })}
                  onFocus={() => {
                    setFocus({ row, hour });
                    setHover({ weekday, hour });
                  }}
                  onBlur={() => setHover(null)}
                  onClick={() => onSelect(weekday, hour)}
                  className={cx(
                    'h-5 rounded-sm hover:ring-1 hover:ring-text-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
                    on && 'ring-2 ring-text-primary',
                  )}
                  style={{ background: heatColor(peak ? Math.sqrt((value ?? 0) / peak) : 0) }}
                />
              );
            })}
          </div>
        ))}
        <span />
        {Array.from({ length: 24 }, (_, hour) => (
          <span
            key={hour}
            className="overflow-visible whitespace-nowrap text-xs text-text-tertiary"
          >
            {hour % 6 === 0 ? hourLabel(hour) : ''}
          </span>
        ))}
      </div>
    </section>
  );
}
