import { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, ChevronRight, ExternalLink, Search } from 'lucide-react';
import { cx, SegmentedControl } from '../../ui';
import { seriesColor } from './usage-colors';
import {
  DIMENSION_LABELS,
  DIMENSIONS,
  formatCost,
  formatCount,
  formatPercent,
  measureOf,
  MEASURE_LABELS,
  UNKNOWN,
  type UsageDimension,
  type UsageGroup,
  type UsageMeasure,
} from './usage-model';

type SortKey = 'name' | 'share' | 'tokens' | 'cached' | 'cost' | 'turns' | 'last';
const PAGE = 12;

function cacheRate(group: UsageGroup): number | null {
  return group.total.input ? (group.total.cachedInput / group.total.input) * 100 : null;
}

const Missing = () => <span className="text-text-tertiary">Not reported</span>;

export function UsageBreakdown({
  groups,
  dimension,
  measure,
  slots,
  labelFor,
  onDimension,
  onDrill,
  onOpenChat,
}: {
  groups: UsageGroup[];
  dimension: UsageDimension;
  measure: UsageMeasure;
  slots: ReadonlyMap<string, number>;
  labelFor: (key: string) => string;
  onDimension: (dimension: UsageDimension) => void;
  onDrill: (key: string) => void;
  onOpenChat: (threadId: string) => void;
}) {
  const [sort, setSort] = useState<{ key: SortKey; down: boolean }>({ key: 'share', down: true });
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(PAGE);
  useEffect(() => {
    setSearch('');
    setLimit(PAGE);
  }, [dimension]);

  const value = (group: UsageGroup): number | string => {
    switch (sort.key) {
      case 'name':
        return labelFor(group.key).toLowerCase();
      case 'tokens':
        return measureOf(group.total, 'tokens') ?? -1;
      case 'cached':
        return cacheRate(group) ?? -1;
      case 'cost':
        return measureOf(group.total, 'cost') ?? -1;
      case 'turns':
        return group.total.turns;
      case 'last':
        return group.total.lastAt;
      default:
        return measureOf(group.total, measure) ?? -1;
    }
  };
  const needle = search.trim().toLowerCase();
  const matching = groups
    .filter((group) => !needle || labelFor(group.key).toLowerCase().includes(needle))
    .sort((a, b) => {
      const [x, y] = [value(a), value(b)];
      const order = typeof x === 'string' ? x.localeCompare(String(y)) : x - Number(y);
      return sort.down ? -order : order;
    });
  const whole = groups.reduce((sum, group) => sum + (measureOf(group.total, measure) ?? 0), 0);

  const header = (key: SortKey, label: string, className?: string) => {
    const on = sort.key === key;
    const Arrow = sort.down ? ArrowDown : ArrowUp;
    return (
      <th
        scope="col"
        aria-sort={on ? (sort.down ? 'descending' : 'ascending') : 'none'}
        className={cx(
          'px-2 py-2 font-medium',
          key === 'name' ? 'text-left' : 'text-right',
          className,
        )}
      >
        <button
          type="button"
          onClick={() => setSort({ key, down: on ? !sort.down : key !== 'name' })}
          className={cx(
            'inline-flex items-center gap-1 rounded hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
            on && 'text-text-primary',
          )}
        >
          {label}
          {on && <Arrow size={12} aria-hidden="true" />}
        </button>
      </th>
    );
  };

  return (
    <section aria-labelledby="usage-breakdown" className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <h3 id="usage-breakdown" className="text-base font-semibold text-text-primary">
          Breakdown
        </h3>
        <SegmentedControl<UsageDimension>
          label="Group usage by"
          value={dimension}
          onChange={onDimension}
          options={DIMENSIONS.map((item) => ({ value: item, label: DIMENSION_LABELS[item] }))}
        />
        {(groups.length > PAGE || search) && (
          <label className="relative ml-auto">
            <span className="sr-only">Find in breakdown</span>
            <Search
              size={14}
              aria-hidden="true"
              className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-text-tertiary"
            />
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={`Find in ${groups.length}`}
              className="h-8 w-44 rounded-lg border border-border bg-bg-primary pl-8 pr-2 text-sm text-text-primary placeholder:text-text-tertiary focus:border-accent focus:outline-none"
            />
          </label>
        )}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[44rem] text-sm">
          <thead className="border-b border-border text-xs text-text-tertiary">
            <tr>
              {header('name', DIMENSION_LABELS[dimension])}
              {header('share', `Share of ${MEASURE_LABELS[measure].toLowerCase()}`, 'w-44')}
              {header('tokens', 'Tokens')}
              {header('cached', 'Cached input')}
              {header('cost', 'Cost')}
              {header('turns', 'Turns')}
              {header('last', 'Last used')}
            </tr>
          </thead>
          <tbody>
            {matching.slice(0, limit).map((group) => {
              const label = labelFor(group.key);
              const amount = measureOf(group.total, measure);
              const share = whole && amount !== null ? (amount / whole) * 100 : null;
              const cached = cacheRate(group);
              return (
                <tr
                  key={group.key}
                  className="group/row border-b border-border-subtle hover:bg-bg-hover"
                >
                  <th scope="row" className="max-w-64 px-2 py-0 text-left font-normal">
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => onDrill(group.key)}
                        title={label}
                        className="flex min-w-0 flex-1 items-center gap-2 rounded py-2 text-left text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                      >
                        <span
                          aria-hidden="true"
                          className="h-2.5 w-2.5 shrink-0 rounded-sm"
                          style={{ background: seriesColor(slots.get(group.key)) }}
                        />
                        <span className="truncate">{label}</span>
                        <ChevronRight
                          size={14}
                          aria-hidden="true"
                          className="shrink-0 text-text-tertiary opacity-0 group-hover/row:opacity-100"
                        />
                      </button>
                      {dimension === 'chat' && group.key !== UNKNOWN && (
                        <button
                          type="button"
                          onClick={() => onOpenChat(group.key)}
                          aria-label={`Open ${label}`}
                          title="Open chat"
                          className="shrink-0 rounded p-1 text-text-tertiary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                        >
                          <ExternalLink size={14} aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </th>
                  <td className="px-2 py-2">
                    {share === null ? (
                      <span className="block text-right text-text-tertiary">–</span>
                    ) : (
                      <span className="flex items-center gap-2">
                        <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-bg-tertiary">
                          <span
                            className="block h-full rounded-full"
                            style={{
                              width: `${share}%`,
                              background: seriesColor(slots.get(group.key)),
                            }}
                          />
                        </span>
                        <span className="w-9 text-right tabular-nums text-text-secondary">
                          {formatPercent(share)}
                        </span>
                      </span>
                    )}
                  </td>
                  <td className="px-2 py-2 text-right tabular-nums text-text-primary">
                    {group.total.measured ? formatCount(group.total.tokens) : <Missing />}
                  </td>
                  <td className="px-2 py-2 text-right tabular-nums text-text-secondary">
                    {cached === null ? '–' : formatPercent(cached)}
                  </td>
                  <td className="px-2 py-2 text-right tabular-nums text-text-primary">
                    {group.total.costed ? (
                      <span
                        title={
                          group.total.unpricedTokens
                            ? `${formatCount(group.total.unpricedTokens)} tokens have no cost`
                            : undefined
                        }
                      >
                        {group.total.unpricedTokens ? 'From ' : ''}
                        {formatCost(group.total.cost)}
                      </span>
                    ) : (
                      <Missing />
                    )}
                  </td>
                  <td className="px-2 py-2 text-right tabular-nums text-text-secondary">
                    {formatCount(group.total.turns)}
                    {group.total.failedTurns > 0 && (
                      <span className="block text-xs text-text-tertiary">
                        {formatCount(group.total.failedTurns)} failed
                      </span>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-2 py-2 text-right text-text-secondary">
                    {new Date(group.total.lastAt).toLocaleDateString(undefined, {
                      day: 'numeric',
                      month: 'short',
                    })}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {matching.length === 0 && (
          <p className="py-6 text-center text-sm text-text-secondary">Nothing matches.</p>
        )}
      </div>
      {matching.length > limit && (
        <button
          type="button"
          onClick={() => setLimit((current) => current + 50)}
          className="rounded text-sm text-text-secondary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          Show {Math.min(50, matching.length - limit)} more
        </button>
      )}
    </section>
  );
}
