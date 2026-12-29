import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Download, Loader2, RefreshCcw, X } from 'lucide-react';
import { AGENT_PROVIDERS } from '../../../../shared/agent-providers';
import type { UsageDataset } from '../../../../shared/usage';
import { useWorkspace } from '../../../contexts/WorkspaceContext';
import { Button, cx, SegmentedControl } from '../../ui';
import { useSettingsContext } from '../SettingsContext';
import { settingsPanelDomId } from '../settings-route';
import { UsageBreakdown } from '../usage/UsageBreakdown';
import { UsageChart } from '../usage/UsageChart';
import { UsageHeatmap } from '../usage/UsageHeatmap';
import { UsageLimits } from '../usage/UsageLimits';
import { UsageRatesDialog } from '../usage/UsageRatesDialog';
import { SERIES_COUNT } from '../usage/usage-colors';
import {
  assignSlots,
  bucketTotals,
  buildBuckets,
  buildSeries,
  byMeasure,
  clipRange,
  DEFAULT_QUERY,
  dimensionLabel,
  drillInto,
  filterLabel,
  filterRows,
  formatCount,
  formatMeasure,
  formatPercent,
  formatRange,
  granularityFor,
  groupRows,
  measureOf,
  MEASURE_LABELS,
  MEASURES,
  OTHER,
  parseQuery,
  RANGES,
  resolveWindow,
  rowsBetween,
  serializeQuery,
  sumRows,
  toCsv,
  withoutFilter,
  type UsageFilterField,
  type UsageMeasure,
  type UsagePreset,
  type UsageQuery,
} from '../usage/usage-model';

const RANGE_LABELS: Record<UsagePreset, string> = {
  '24h': '24 hours',
  '7d': '7 days',
  '30d': '30 days',
  '90d': '90 days',
  all: 'All time',
};

function Change({ now, before }: { now: number | null; before: number | null }) {
  if (now === null || !before) return null;
  const change = ((now - before) / before) * 100;
  if (Math.abs(change) < 0.5) return <>Same as before</>;
  const amount =
    change > 999 ? `${formatCount(Math.round(now / before))}×` : `${Math.abs(Math.round(change))}%`;
  return (
    <>
      {change > 999 ? `${amount} the previous period` : `${amount} ${change > 0 ? 'more' : 'less'}`}
    </>
  );
}

export function UsageCategory() {
  const { draft } = useSettingsContext();
  const { settings } = draft;
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { activeWorkspace, switchWorkspace } = useWorkspace();
  const query = useMemo(() => parseQuery(params), [params]);
  const [data, setData] = useState<UsageDataset | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [ratesOpen, setRatesOpen] = useState(false);
  const slotsRef = useRef<{ by: string; slots: Map<string, number> }>({ by: '', slots: new Map() });

  // Each step is a history entry, so Back undoes a drill-down. Older links can open this page
  // from another address, so always name the path.
  const go = useCallback(
    (next: UsageQuery) =>
      navigate({ pathname: '/settings/usage', search: serializeQuery(next).toString() }),
    [navigate],
  );

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await window.mezair.usage.dataset());
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not read usage.');
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const view = useMemo(() => {
    if (!data) return null;
    const window = resolveWindow(query.range, Date.parse(data.generatedAt), data.rows[0]?.at);
    const matching = filterRows(data.rows, query.filters);
    const rows = rowsBetween(matching, window.start, window.end);
    const previousRows = window.previous
      ? rowsBetween(matching, window.previous.start, window.previous.end)
      : [];
    const granularity = granularityFor(window);
    const buckets = buildBuckets(window, granularity);
    return {
      window,
      rows,
      granularity,
      buckets,
      total: sumRows(rows),
      previous: previousRows.length ? sumRows(previousRows) : null,
      totals: bucketTotals(rows, buckets, query.measure),
      series: buildSeries(rows, buckets, query.by, query.measure),
      groups: groupRows(rows, query.by).sort(byMeasure(query.measure)),
    };
  }, [data, query]);

  const slots = useMemo(() => {
    const keys = (view?.series ?? []).map((item) => item.key).filter((key) => key !== OTHER);
    const previous = slotsRef.current.by === query.by ? slotsRef.current.slots : new Map();
    const next = assignSlots(previous, keys, SERIES_COUNT);
    slotsRef.current = { by: query.by, slots: next };
    return next;
  }, [view, query.by]);

  const providers = useMemo(() => {
    const active = new Set<string>([
      settings.llmProvider ?? 'codex',
      ...(settings.enabledLlmProviders ?? []),
      ...(data?.rows.map((row) => row.provider) ?? []),
    ]);
    return AGENT_PROVIDERS.filter((provider) => active.has(provider));
  }, [data, settings.llmProvider, settings.enabledLlmProviders]);

  const refresh = () => {
    setRefreshKey((key) => key + 1);
    void load();
  };

  const exportCsv = () => {
    if (!data || !view) return;
    const url = URL.createObjectURL(new Blob([toCsv(view.rows, data)], { type: 'text/csv' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `mezair-usage-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const filters = (Object.entries(query.filters) as Array<[UsageFilterField, string[]]>).flatMap(
    ([field, values]) => values.map((value) => ({ field, value })),
  );
  const custom = typeof query.range !== 'string' ? query.range : null;
  const labelFor = (key: string) => (data ? dimensionLabel(data, query.by, key) : key);
  const drill = (key: string) => go(drillInto(query, key));
  // Usage covers every workspace, but a chat only opens in its own.
  const openChat = async (threadId: string) => {
    const workspaceId = data?.rows.find((row) => row.threadId === threadId)?.workspaceId;
    if (workspaceId && workspaceId !== activeWorkspace?.id) {
      try {
        await switchWorkspace(workspaceId);
      } catch {
        setError('Could not open the workspace for that chat.');
        return;
      }
    }
    navigate(`/chat?thread=${encodeURIComponent(threadId)}`);
  };
  const hourSelection =
    query.filters.weekday?.length === 1 && query.filters.hour?.length === 1
      ? { weekday: Number(query.filters.weekday[0]), hour: Number(query.filters.hour[0]) }
      : null;

  const measureNote = (measure: UsageMeasure) => {
    if (!view) return null;
    if (measure === 'cost' && view.total.unpricedTokens > 0) {
      const share = (view.total.unpricedTokens / view.total.tokens) * 100;
      return `Missing for ${formatPercent(share)} of tokens`;
    }
    return (
      <Change
        now={measureOf(view.total, measure)}
        before={view.previous && measureOf(view.previous, measure)}
      />
    );
  };

  return (
    <div id={settingsPanelDomId('usage')} className="space-y-8 pt-2">
      <UsageLimits providers={providers} refreshKey={refreshKey} />

      <section aria-labelledby="usage-activity" className="space-y-4">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <h3 id="usage-activity" className="text-base font-semibold text-text-primary">
            Activity in Mezair
          </h3>
          <SegmentedControl<UsagePreset | 'custom'>
            label="Time range"
            value={custom ? 'custom' : (query.range as UsagePreset)}
            onChange={(range) => range !== 'custom' && go({ ...query, range })}
            options={RANGES.map((range) => ({ value: range, label: RANGE_LABELS[range] }))}
          />
          <div className="ml-auto flex items-center gap-2">
            <Button variant="ghost" size="sm" onClick={exportCsv} disabled={!view?.rows.length}>
              <Download size={14} aria-hidden="true" />
              Export CSV
            </Button>
            <Button variant="secondary" size="sm" onClick={refresh} disabled={loading}>
              {loading ? (
                <Loader2 size={14} className="animate-spin motion-reduce:animate-none" />
              ) : (
                <RefreshCcw size={14} aria-hidden="true" />
              )}
              Refresh
            </Button>
          </div>
        </div>

        {(custom || filters.length > 0) && data && (
          <ul className="flex flex-wrap items-center gap-2" aria-label="Active filters">
            {[
              ...(custom
                ? [
                    {
                      id: 'range',
                      label: formatRange(custom),
                      remove: () => go({ ...query, range: DEFAULT_QUERY.range }),
                    },
                  ]
                : []),
              ...filters.map(({ field, value }) => ({
                id: `${field}:${value}`,
                label: filterLabel(data, field, value),
                remove: () => go(withoutFilter(query, field, value)),
              })),
            ].map((chip) => (
              <li key={chip.id}>
                <button
                  type="button"
                  onClick={chip.remove}
                  aria-label={`Remove filter: ${chip.label}`}
                  className="inline-flex max-w-72 items-center gap-1.5 rounded-lg bg-bg-tertiary px-2.5 py-1 text-xs text-text-primary hover:bg-bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  <span className="truncate">{chip.label}</span>
                  <X size={12} aria-hidden="true" className="shrink-0 text-text-tertiary" />
                </button>
              </li>
            ))}
            <li>
              <button
                type="button"
                onClick={() =>
                  go({ ...query, range: custom ? DEFAULT_QUERY.range : query.range, filters: {} })
                }
                className="rounded px-1 text-xs text-text-secondary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                Clear all
              </button>
            </li>
          </ul>
        )}

        {error && (
          <p role="alert" className="text-sm text-error">
            {error}
          </p>
        )}
        {!data && loading && (
          <p role="status" className="text-sm text-text-secondary">
            Reading your usage…
          </p>
        )}
        {data && !data.rows.length && (
          <p className="py-8 text-sm text-text-secondary">
            No usage yet. Start a chat with any agent and it will show up here.
          </p>
        )}

        {view && data && data.rows.length > 0 && (
          <>
            <div
              role="radiogroup"
              aria-label="Measure"
              className="grid grid-cols-2 gap-1 @min-[40rem]:grid-cols-5"
            >
              {MEASURES.map((measure) => {
                const on = measure === query.measure;
                return (
                  <button
                    key={measure}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    onClick={() => go({ ...query, measure })}
                    className={cx(
                      'min-w-0 rounded-lg px-3 py-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
                      on ? 'bg-accent/10' : 'hover:bg-bg-hover',
                    )}
                  >
                    <span className="block text-xs text-text-secondary">
                      {MEASURE_LABELS[measure]}
                    </span>
                    <span
                      className={cx(
                        'mt-0.5 block truncate font-semibold tabular-nums text-text-primary',
                        measureOf(view.total, measure) === null ? 'text-sm leading-7' : 'text-xl',
                      )}
                    >
                      {formatMeasure(measureOf(view.total, measure), measure)}
                    </span>
                    <span className="block min-h-4 text-xs text-text-tertiary">
                      {measureNote(measure)}
                    </span>
                  </button>
                );
              })}
            </div>

            <p className="text-sm text-text-secondary">
              {formatCount(view.total.chats)} {view.total.chats === 1 ? 'chat' : 'chats'}
              {view.total.input > 0 &&
                `. ${formatPercent((view.total.cachedInput / view.total.input) * 100)} of input came from cache`}
              {view.total.estimatedCost > 0 &&
                `. ${formatMeasure(view.total.estimatedCost, 'cost')} of the cost is estimated from your rates`}
              .{' '}
              {(view.total.unpricedTokens > 0 || data.prices.length > 0) && (
                <button
                  type="button"
                  onClick={() => setRatesOpen(true)}
                  className="rounded text-accent underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  {data.prices.length ? 'Edit rates' : 'Add rates to estimate the missing cost'}
                </button>
              )}
            </p>

            {view.series.length ? (
              <UsageChart
                buckets={view.buckets}
                series={view.series}
                totals={view.totals}
                slots={slots}
                granularity={view.granularity}
                measure={query.measure}
                labelFor={labelFor}
                onPick={drill}
                onZoom={
                  view.granularity === 'hour'
                    ? null
                    : (start, end) =>
                        go({
                          ...query,
                          range: custom ? clipRange({ start, end }, custom) : { start, end },
                        })
                }
              />
            ) : (
              <p className="py-8 text-sm text-text-secondary">
                {!view.rows.length
                  ? 'Nothing recorded for this selection.'
                  : measureOf(view.total, query.measure) === null
                    ? `${MEASURE_LABELS[query.measure]} isn't reported for this selection.`
                    : `${MEASURE_LABELS[query.measure]} is zero for this selection.`}
              </p>
            )}
          </>
        )}
      </section>

      {view && data && view.rows.length > 0 && (
        <>
          <UsageBreakdown
            groups={view.groups}
            dimension={query.by}
            measure={query.measure}
            slots={slots}
            labelFor={labelFor}
            onDimension={(by) => go({ ...query, by })}
            onDrill={drill}
            onOpenChat={(threadId) => void openChat(threadId)}
          />
          <UsageHeatmap
            rows={view.rows}
            measure={query.measure}
            selected={hourSelection}
            onSelect={(weekday, hour) => {
              const on = hourSelection?.weekday === weekday && hourSelection.hour === hour;
              const rest = { ...query.filters };
              delete rest.weekday;
              delete rest.hour;
              go({
                ...query,
                filters: on ? rest : { ...rest, weekday: [String(weekday)], hour: [String(hour)] },
              });
            }}
          />
        </>
      )}

      <details className="text-sm">
        <summary className="cursor-pointer rounded text-text-secondary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
          Where these numbers come from
        </summary>
        <ul className="mt-3 max-w-prose list-disc space-y-1.5 pl-5 text-text-secondary">
          <li>Activity covers saved chats and agent runs in Mezair on this computer.</li>
          <li>
            Codex, OpenAI API, Azure, LLMGateway and Muse Code report tokens. Claude Code reports
            tokens and its own cost estimate.
          </li>
          <li>
            Grok Build, Devin and Antigravity connect through the Agent Client Protocol, which has
            no token counts. Mezair counts their turns and includes cost in US dollars when the
            agent sends it.
          </li>
          <li>
            Plan limits come from each provider&apos;s own CLI or SDK. Claude&apos;s is marked
            experimental, so it may stop working after an update.
          </li>
          <li>Checking limits never sends a prompt.</li>
        </ul>
      </details>

      {data && (
        <UsageRatesDialog
          open={ratesOpen}
          onClose={() => setRatesOpen(false)}
          rows={data.rows}
          prices={data.prices}
          onSaved={load}
        />
      )}
    </div>
  );
}
