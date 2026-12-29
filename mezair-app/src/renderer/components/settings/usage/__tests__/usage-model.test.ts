import { describe, expect, it } from 'vitest';
import type { UsageRow } from '../../../../../shared/usage';
import {
  assignSlots,
  axisTicks,
  buildBuckets,
  buildHeatmap,
  bucketTotals,
  buildSeries,
  clipRange,
  DEFAULT_QUERY,
  drillInto,
  filterRows,
  granularityFor,
  groupRows,
  MAX_SERIES,
  measureOf,
  OTHER,
  parseQuery,
  projectLimit,
  resolveWindow,
  serializeQuery,
  sumRows,
  toCsv,
  UNKNOWN,
  withoutFilter,
  type UsageQuery,
} from '../usage-model';

const at = (day: number, hour = 12) => new Date(2026, 8, day, hour).getTime();
const row = (patch: Partial<UsageRow> = {}): UsageRow => ({
  at: at(4),
  provider: 'codex',
  model: 'gpt',
  threadId: 't1',
  workspaceId: 'w1',
  repoId: 'r1',
  input: 100,
  cachedInput: 80,
  output: 10,
  measured: 1,
  reportedCost: 0,
  estimatedCost: 0,
  costed: 0,
  unpricedTokens: 110,
  turns: 1,
  failedTurns: 0,
  ...patch,
});

describe('query state', () => {
  it('round-trips through the URL and leaves defaults out', () => {
    const query: UsageQuery = {
      range: { start: at(1), end: at(3) },
      by: 'chat',
      measure: 'cost',
      filters: { provider: ['claude', 'codex'], hour: ['9'] },
    };
    expect(parseQuery(serializeQuery(query))).toEqual(query);
    expect(serializeQuery(DEFAULT_QUERY).toString()).toBe('');
  });

  it('ignores values it does not know', () => {
    expect(parseQuery(new URLSearchParams('range=5-1&by=nope&measure=__proto__'))).toEqual(
      DEFAULT_QUERY,
    );
  });

  it('drills towards chats, skips a pinned level and undoes one filter at a time', () => {
    const model = drillInto(DEFAULT_QUERY, 'codex');
    expect(model).toMatchObject({ by: 'model', filters: { provider: ['codex'] } });
    const chat = drillInto({ ...model, by: 'provider', filters: { model: ['gpt'] } }, 'codex');
    expect(chat.by).toBe('chat');
    expect(withoutFilter(model, 'provider', 'codex').filters).toEqual({});
  });
});

describe('time', () => {
  it('covers whole local days and compares the same number of days', () => {
    const now = at(10, 15);
    const window = resolveWindow('7d', now, undefined);
    expect(new Date(window.start)).toEqual(new Date(2026, 8, 4));
    expect(new Date(window.previous!.start)).toEqual(new Date(2026, 7, 28));
    expect(new Date(window.previous!.end)).toEqual(new Date(2026, 8, 3, 15));
    expect(buildBuckets(window, granularityFor(window))).toHaveLength(7);
    expect(resolveWindow('all', now, at(1)).previous).toBeNull();
  });

  it('covers the last 24 hours from the first whole half hour, and keeps zooms inside', () => {
    const now = new Date(2026, 8, 5, 12, 15).getTime();
    const window = resolveWindow('24h', now, undefined);
    expect(new Date(window.start)).toEqual(new Date(2026, 8, 4, 12, 30));
    expect(window.previous!.end).toBeLessThanOrEqual(window.start);
    expect(clipRange({ start: at(2, 0), end: at(3, 0) }, { start: at(2), end: at(6) })).toEqual({
      start: at(2),
      end: at(3, 0),
    });
  });

  it('shows a zoomed day by the hour and starts weeks on Monday', () => {
    const day = { start: new Date(2026, 8, 4).getTime(), end: new Date(2026, 8, 5).getTime() };
    expect(granularityFor(day)).toBe('hour');
    expect(buildBuckets(day, 'hour')).toHaveLength(24);
    expect(new Date(buildBuckets(day, 'week')[0].start).getDay()).toBe(1);
  });
});

describe('totals', () => {
  it('distinguishes unreported from zero', () => {
    const silent = sumRows([row({ measured: 0, input: 0, cachedInput: 0, output: 0 })]);
    expect(measureOf(silent, 'tokens')).toBeNull();
    expect(measureOf(silent, 'cost')).toBeNull();
    expect(measureOf(silent, 'turns')).toBe(1);
    expect(measureOf(sumRows([row()]), 'fresh')).toBe(30);
  });

  it('matches any value in a field and every field', () => {
    const rows = [row(), row({ provider: 'claude' }), row({ provider: 'devin', model: null })];
    expect(filterRows(rows, { provider: ['codex', 'claude'] })).toHaveLength(2);
    expect(filterRows(rows, { provider: ['devin'], model: ['gpt'] })).toHaveLength(0);
    expect(filterRows(rows, { model: [UNKNOWN] })).toHaveLength(1);
    expect(
      filterRows(rows, { weekday: [String(new Date(at(4)).getDay())], hour: ['12'] }),
    ).toHaveLength(3);
  });

  it('groups chats without counting one twice', () => {
    const groups = groupRows([row(), row({ model: 'mini' }), row({ threadId: 't2' })], 'provider');
    expect(groups[0].total).toMatchObject({ chats: 2, turns: 3, tokens: 330 });
  });
});

describe('chart', () => {
  const buckets = buildBuckets({ start: at(4, 0), end: at(6, 0) }, 'day');

  it('folds the tail into Other without losing anything', () => {
    const rows = Array.from({ length: 12 }, (_, index) =>
      row({ model: `m${index}`, input: 1000 - index, at: at(4 + (index % 2)) }),
    );
    const series = buildSeries(rows, buckets, 'model', 'tokens');
    expect(series).toHaveLength(MAX_SERIES + 1);
    expect(series.at(-1)?.key).toBe(OTHER);
    expect(series.reduce((sum, item) => sum + item.total, 0)).toBe(sumRows(rows).tokens);
  });

  it('keeps unreported cells apart from empty and zero ones', () => {
    const rows = [row({ at: at(4), costed: 1, reportedCost: 1 }), row({ at: at(5), costed: 0 })];
    expect(bucketTotals(rows, buckets, 'cost')).toEqual([1, null]);
    expect(buildSeries(rows, buckets, 'provider', 'cost')[0].values).toEqual([1, null]);
    expect(bucketTotals([], buckets, 'cost')).toEqual([0, 0]);
    expect(buildHeatmap([rows[1]], 'cost')[new Date(at(5)).getDay()][12]).toBeNull();
  });

  it('keeps colours when other series come and go', () => {
    const first = assignSlots(new Map(), ['a', 'b', 'c'], 8);
    const second = assignSlots(first, ['c', 'd'], 8);
    expect(second.get('c')).toBe(2);
    expect(second.get('d')).toBe(0);
  });

  it('uses round ticks that cover the peak', () => {
    expect(axisTicks(9)).toEqual([0, 2.5, 5, 7.5, 10]);
    expect(axisTicks(3, true)).toEqual([0, 1, 2, 3]);
    expect(axisTicks(0)).toEqual([0]);
    for (const max of [0.004, 7, 123, 99_999, 1.7e9])
      expect(axisTicks(max).at(-1)).toBeGreaterThanOrEqual(max);
  });

  it('places usage on its local weekday and hour', () => {
    expect(buildHeatmap([row()], 'turns')[new Date(at(4)).getDay()][12]).toBe(1);
  });
});

describe('limits and export', () => {
  it('projects the pace only once enough of the window has passed', () => {
    const now = at(4);
    const window = (hoursLeft: number) => ({
      id: 'w',
      label: '5-hour',
      usedPercent: 40,
      durationMins: 300,
      resetsAt: new Date(now + hoursLeft * 3_600_000).toISOString(),
    });
    expect(projectLimit(window(2.5), now)).toBeCloseTo(80);
    expect(projectLimit(window(4.9), now)).toBeNull();
    expect(projectLimit({ ...window(1), resetsAt: null }, now)).toBeNull();
  });

  it('escapes chat titles in CSV', () => {
    const csv = toCsv([row()], {
      generatedAt: '',
      rows: [],
      threads: { t1: '=HYPERLINK("x"), y' },
      workspaces: {},
      repos: {},
      prices: [],
    });
    expect(csv).toContain(`"'=HYPERLINK(""x""), y"`);
  });
});
