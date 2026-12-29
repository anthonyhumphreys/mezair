import { agentProviderLabel, isAgentProvider } from '../../../../shared/agent-providers';
import {
  USAGE_BUCKET_MS,
  type UsageDataset,
  type UsageLimitWindow,
  type UsageRow,
} from '../../../../shared/usage';

/**
 * Pure analysis for the Usage page. The whole dataset is already in memory, so every filter,
 * grouping and time range is a cheap recompute and the page state lives in the URL.
 */

export const UNKNOWN = '~';
export const OTHER = '~other';
const DAY_MS = 86_400_000;

export const DIMENSIONS = ['provider', 'model', 'workspace', 'repo', 'chat'] as const;
export type UsageDimension = (typeof DIMENSIONS)[number];
export type UsageFilterField = UsageDimension | 'weekday' | 'hour';
export type UsageFilters = Partial<Record<UsageFilterField, string[]>>;

export const DIMENSION_LABELS: Record<UsageDimension, string> = {
  provider: 'Provider',
  model: 'Model',
  workspace: 'Workspace',
  repo: 'Repository',
  chat: 'Chat',
};

/** Where opening a row goes next: always towards the chats that did the spending. */
const NEXT_DIMENSION: Record<UsageDimension, UsageDimension> = {
  provider: 'model',
  model: 'chat',
  workspace: 'repo',
  repo: 'chat',
  chat: 'model',
};

export const MEASURES = ['tokens', 'fresh', 'output', 'cost', 'turns'] as const;
export type UsageMeasure = (typeof MEASURES)[number];

export const MEASURE_LABELS: Record<UsageMeasure, string> = {
  tokens: 'Total tokens',
  fresh: 'Uncached tokens',
  output: 'Output tokens',
  cost: 'Cost',
  turns: 'Turns',
};

export const RANGES = ['24h', '7d', '30d', '90d', 'all'] as const;
export type UsagePreset = (typeof RANGES)[number];

export interface UsageQuery {
  /** A preset, or an exact window from zooming the chart. */
  range: UsagePreset | { start: number; end: number };
  by: UsageDimension;
  measure: UsageMeasure;
  filters: UsageFilters;
}

export const DEFAULT_QUERY: UsageQuery = {
  range: '30d',
  by: 'provider',
  measure: 'tokens',
  filters: {},
};

const FILTER_FIELDS: UsageFilterField[] = [...DIMENSIONS, 'weekday', 'hour'];

function oneOf<T extends string>(value: string | null, options: readonly T[], fallback: T): T {
  return options.includes(value as T) ? (value as T) : fallback;
}

export function parseQuery(params: URLSearchParams): UsageQuery {
  const custom = /^(\d{12,14})-(\d{12,14})$/.exec(params.get('range') ?? '');
  const start = Number(custom?.[1]);
  const end = Number(custom?.[2]);
  const filters: UsageFilters = {};
  for (const field of FILTER_FIELDS) {
    const values = [...new Set(params.getAll(field))].filter(Boolean);
    if (values.length) filters[field] = values;
  }
  return {
    range:
      custom && end > start
        ? { start, end }
        : oneOf(params.get('range'), RANGES, DEFAULT_QUERY.range as UsagePreset),
    by: oneOf(params.get('by'), DIMENSIONS, DEFAULT_QUERY.by),
    measure: oneOf(params.get('measure'), MEASURES, DEFAULT_QUERY.measure),
    filters,
  };
}

export function serializeQuery(query: UsageQuery): URLSearchParams {
  const params = new URLSearchParams();
  if (typeof query.range !== 'string')
    params.set('range', `${query.range.start}-${query.range.end}`);
  else if (query.range !== DEFAULT_QUERY.range) params.set('range', query.range);
  if (query.by !== DEFAULT_QUERY.by) params.set('by', query.by);
  if (query.measure !== DEFAULT_QUERY.measure) params.set('measure', query.measure);
  for (const field of FILTER_FIELDS)
    for (const value of query.filters[field] ?? []) params.append(field, value);
  return params;
}

export function drillInto(query: UsageQuery, key: string): UsageQuery {
  // Skip levels that are already pinned to one value.
  let by = NEXT_DIMENSION[query.by];
  if (by !== 'chat' && query.filters[by]?.length === 1) by = NEXT_DIMENSION[by];
  return { ...query, by, filters: { ...query.filters, [query.by]: [key] } };
}

export function withoutFilter(
  query: UsageQuery,
  field: UsageFilterField,
  value: string,
): UsageQuery {
  const filters = { ...query.filters };
  const left = (filters[field] ?? []).filter((item) => item !== value);
  if (left.length) filters[field] = left;
  else delete filters[field];
  return { ...query, filters };
}

// --- Time -----------------------------------------------------------------------------------

export interface UsageWindow {
  start: number;
  end: number;
  /** The equally long period before this one, when there is something to compare with. */
  previous: { start: number; end: number } | null;
}

function startOfDay(time: number, offsetDays = 0): number {
  const date = new Date(time);
  date.setHours(0, 0, 0, 0);
  date.setDate(date.getDate() + offsetDays);
  return date.getTime();
}

function shiftDays(time: number, days: number): number {
  const date = new Date(time);
  date.setDate(date.getDate() + days);
  return date.getTime();
}

export function resolveWindow(
  range: UsageQuery['range'],
  now: number,
  firstAt: number | undefined,
): UsageWindow {
  if (typeof range !== 'string') {
    const length = range.end - range.start;
    return { ...range, previous: { start: range.start - length, end: range.start } };
  }
  if (range === 'all') return { start: startOfDay(firstAt ?? now), end: now, previous: null };
  if (range === '24h') {
    // The first half hour that lies wholly inside the last 24 hours.
    const start = Math.ceil((now - DAY_MS) / USAGE_BUCKET_MS) * USAGE_BUCKET_MS;
    return { start, end: now, previous: { start: start - DAY_MS, end: now - DAY_MS } };
  }
  const days = Number.parseInt(range, 10);
  const start = startOfDay(now, 1 - days);
  return {
    start,
    end: now,
    previous: { start: shiftDays(start, -days), end: shiftDays(now, -days) },
  };
}

export type UsageGranularity = 'hour' | 'day' | 'week';

export interface UsageBucket {
  start: number;
  end: number;
}

export function granularityFor(window: { start: number; end: number }): UsageGranularity {
  const days = (window.end - window.start) / DAY_MS;
  return days <= 2.1 ? 'hour' : days <= 100 ? 'day' : 'week';
}

/** Local-time buckets, so a daylight-saving day is 23 or 25 hours rather than off by one. */
export function buildBuckets(
  window: { start: number; end: number },
  granularity: UsageGranularity,
): UsageBucket[] {
  const cursor = new Date(window.start);
  if (granularity === 'hour') cursor.setMinutes(0, 0, 0);
  else cursor.setHours(0, 0, 0, 0);
  if (granularity === 'week') cursor.setDate(cursor.getDate() - ((cursor.getDay() + 6) % 7));
  const buckets: UsageBucket[] = [];
  while (cursor.getTime() < window.end) {
    const start = cursor.getTime();
    if (granularity === 'hour') cursor.setTime(start + 3_600_000);
    else cursor.setDate(cursor.getDate() + (granularity === 'day' ? 1 : 7));
    buckets.push({ start, end: cursor.getTime() });
  }
  return buckets;
}

// --- Filtering and totals ---------------------------------------------------------------------

export function dimensionKey(row: UsageRow, dimension: UsageDimension): string {
  switch (dimension) {
    case 'provider':
      return row.provider;
    case 'model':
      return row.model ?? UNKNOWN;
    case 'workspace':
      return row.workspaceId ?? UNKNOWN;
    case 'repo':
      return row.repoId ?? UNKNOWN;
    case 'chat':
      return row.threadId ?? UNKNOWN;
  }
}

export function filterRows(rows: UsageRow[], filters: UsageFilters): UsageRow[] {
  const active = FILTER_FIELDS.flatMap((field) => {
    const values = filters[field];
    return values?.length ? [{ field, values: new Set(values) }] : [];
  });
  if (!active.length) return rows;
  return rows.filter((row) =>
    active.every(({ field, values }) => {
      if (field === 'weekday') return values.has(String(new Date(row.at).getDay()));
      if (field === 'hour') return values.has(String(new Date(row.at).getHours()));
      return values.has(dimensionKey(row, field));
    }),
  );
}

export function rowsBetween(rows: UsageRow[], start: number, end: number): UsageRow[] {
  return rows.filter((row) => row.at >= start && row.at < end);
}

export interface UsageTotals {
  input: number;
  cachedInput: number;
  output: number;
  tokens: number;
  fresh: number;
  measured: number;
  cost: number;
  reportedCost: number;
  estimatedCost: number;
  costed: number;
  unpricedTokens: number;
  turns: number;
  failedTurns: number;
  chats: number;
  lastAt: number;
}

export function sumRows(rows: UsageRow[]): UsageTotals {
  const total: UsageTotals = {
    input: 0,
    cachedInput: 0,
    output: 0,
    tokens: 0,
    fresh: 0,
    measured: 0,
    cost: 0,
    reportedCost: 0,
    estimatedCost: 0,
    costed: 0,
    unpricedTokens: 0,
    turns: 0,
    failedTurns: 0,
    chats: 0,
    lastAt: 0,
  };
  const chats = new Set<string>();
  for (const row of rows) {
    total.input += row.input;
    total.cachedInput += row.cachedInput;
    total.output += row.output;
    total.measured += row.measured;
    total.reportedCost += row.reportedCost;
    total.estimatedCost += row.estimatedCost;
    total.costed += row.costed;
    total.unpricedTokens += row.unpricedTokens;
    total.turns += row.turns;
    total.failedTurns += row.failedTurns;
    total.lastAt = Math.max(total.lastAt, row.at);
    if (row.threadId) chats.add(row.threadId);
  }
  total.tokens = total.input + total.output;
  total.fresh = total.input - total.cachedInput + total.output;
  total.cost = total.reportedCost + total.estimatedCost;
  total.chats = chats.size;
  return total;
}

/** Null means nobody reported it, which is different from zero. */
export function measureOf(total: UsageTotals, measure: UsageMeasure): number | null {
  if (measure === 'turns') return total.turns;
  if (measure === 'cost') return total.costed ? total.cost : null;
  return total.measured ? total[measure] : null;
}

/** Like `measureOf`, except that nothing happening counts as a real zero. */
function cellValue(rows: UsageRow[], measure: UsageMeasure): number | null {
  return rows.length ? measureOf(sumRows(rows), measure) : 0;
}

/** Null when something in the list was not reported and nothing else adds up to anything. */
export function sumReported(values: Array<number | null>): number | null {
  const sum = values.reduce<number>((total, value) => total + (value ?? 0), 0);
  return sum === 0 && values.includes(null) ? null : sum;
}

export interface UsageGroup {
  key: string;
  total: UsageTotals;
}

export function groupRows(rows: UsageRow[], dimension: UsageDimension): UsageGroup[] {
  const groups = new Map<string, UsageRow[]>();
  for (const row of rows) {
    const key = dimensionKey(row, dimension);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return [...groups].map(([key, items]) => ({ key, total: sumRows(items) }));
}

export function byMeasure(measure: UsageMeasure) {
  return (a: UsageGroup, b: UsageGroup) =>
    (measureOf(b.total, measure) ?? -1) - (measureOf(a.total, measure) ?? -1) ||
    b.total.turns - a.total.turns ||
    a.key.localeCompare(b.key);
}

// --- Chart ------------------------------------------------------------------------------------

export const MAX_SERIES = 7;

export interface UsageSeries {
  key: string;
  /** Null where there was activity but the measure was not reported. */
  values: Array<number | null>;
  total: number;
}

function rowsByBucket(rows: UsageRow[], buckets: UsageBucket[]): UsageRow[][] {
  const cells = buckets.map((): UsageRow[] => []);
  let index = 0;
  for (const row of [...rows].sort((a, b) => a.at - b.at)) {
    while (index < buckets.length && row.at >= buckets[index].end) index++;
    if (index >= buckets.length) break;
    if (row.at >= buckets[index].start) cells[index].push(row);
  }
  return cells;
}

export function bucketTotals(
  rows: UsageRow[],
  buckets: UsageBucket[],
  measure: UsageMeasure,
): Array<number | null> {
  return rowsByBucket(rows, buckets).map((items) => cellValue(items, measure));
}

/** Keeps a clicked column inside the exact window on screen, which it can overhang. */
export function clipRange(
  range: { start: number; end: number },
  window: { start: number; end: number },
): { start: number; end: number } {
  return {
    start: Math.max(range.start, window.start),
    end: Math.min(range.end, window.end),
  };
}

export function buildSeries(
  rows: UsageRow[],
  buckets: UsageBucket[],
  dimension: UsageDimension,
  measure: UsageMeasure,
): UsageSeries[] {
  const ranked = groupRows(rows, dimension)
    .filter((group) => (measureOf(group.total, measure) ?? 0) > 0)
    .sort(byMeasure(measure));
  // One leftover reads better as itself than as "Other".
  const shown = ranked.length <= MAX_SERIES + 1 ? ranked.length : MAX_SERIES;
  const keep = new Set(ranked.slice(0, shown).map((group) => group.key));
  const members = new Map<string, UsageRow[]>();
  for (const row of rows) {
    const raw = dimensionKey(row, dimension);
    const key = keep.has(raw) ? raw : OTHER;
    const items = members.get(key);
    if (items) items.push(row);
    else members.set(key, [row]);
  }
  const order = [...keep, OTHER];
  return order.flatMap((key) => {
    const items = members.get(key);
    if (!items) return [];
    const values = bucketTotals(items, buckets, measure);
    const total = sumReported(values) ?? 0;
    return total > 0 ? [{ key, values, total }] : [];
  });
}

/**
 * Keeps a series on the colour it already has while filters and ranges change. A newcomer
 * takes the lowest slot nobody visible is using.
 */
export function assignSlots(
  previous: ReadonlyMap<string, number>,
  keys: string[],
  slots: number,
): Map<string, number> {
  const next = new Map<string, number>();
  const used = new Set<number>();
  for (const key of keys) {
    const slot = previous.get(key);
    if (slot === undefined || used.has(slot)) continue;
    next.set(key, slot);
    used.add(slot);
  }
  for (const key of keys) {
    if (next.has(key)) continue;
    let slot = 0;
    while (used.has(slot) && slot < slots - 1) slot++;
    next.set(key, slot);
    used.add(slot);
  }
  return next;
}

/** A round axis maximum and its ticks. */
export function axisTicks(max: number, whole = false): number[] {
  if (max <= 0) return [0];
  const rough = max / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  const factor = [1, 2, 2.5, 5, 10].find((step) => step * power >= rough) ?? 10;
  const step = whole ? Math.max(1, Math.ceil(factor * power)) : factor * power;
  const count = Math.ceil(max / step - 1e-9);
  return Array.from({ length: count + 1 }, (_, index) => index * step);
}

/** Totals by local weekday (0 is Sunday) and hour. Null means active but not reported. */
export function buildHeatmap(rows: UsageRow[], measure: UsageMeasure): Array<Array<number | null>> {
  const cells = Array.from({ length: 7 }, () => Array.from({ length: 24 }, (): UsageRow[] => []));
  for (const row of rows) {
    const date = new Date(row.at);
    cells[date.getDay()][date.getHours()].push(row);
  }
  return cells.map((day) => day.map((items) => cellValue(items, measure)));
}

// --- Plan limits ------------------------------------------------------------------------------

/** Projected use at reset if the current pace holds. Null when it is too early to say. */
export function projectLimit(window: UsageLimitWindow, now: number): number | null {
  if (!window.resetsAt || !window.durationMins) return null;
  const length = window.durationMins * 60_000;
  const elapsed = (now - (Date.parse(window.resetsAt) - length)) / length;
  if (!(elapsed >= 0.1 && elapsed <= 1)) return null;
  return window.usedPercent / elapsed;
}

// --- Labels and formatting --------------------------------------------------------------------

const PROVIDER_LABELS: Record<string, string> = {
  codex: 'Codex',
  openai: 'OpenAI API',
  azure: 'Azure AI Foundry',
  llmgateway: 'LLMGateway',
};

export function providerLabel(provider: string): string {
  return (
    PROVIDER_LABELS[provider] ??
    (isAgentProvider(provider) ? agentProviderLabel(provider) : null) ??
    'Unknown provider'
  );
}

export function dimensionLabel(
  data: Pick<UsageDataset, 'threads' | 'workspaces' | 'repos'>,
  dimension: UsageDimension,
  key: string,
): string {
  if (key === OTHER) return 'Other';
  switch (dimension) {
    case 'provider':
      return providerLabel(key);
    case 'model':
      return key === UNKNOWN ? 'Model not reported' : key;
    case 'workspace':
      return data.workspaces[key] ?? 'No workspace';
    case 'repo':
      return data.repos[key] ?? 'No repository';
    case 'chat':
      return data.threads[key] ?? 'Deleted chat';
  }
}

export const WEEKDAYS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
];

export function hourLabel(hour: number): string {
  return new Date(2000, 0, 1, hour).toLocaleTimeString(undefined, { hour: 'numeric' });
}

export function filterLabel(data: UsageDataset, field: UsageFilterField, value: string): string {
  if (field === 'weekday') return `${WEEKDAYS[Number(value)] ?? value}s`;
  if (field === 'hour') return `${hourLabel(Number(value))} to ${hourLabel(Number(value) + 1)}`;
  return dimensionLabel(data, field, value);
}

export function formatCount(value: number): string {
  return new Intl.NumberFormat(undefined, {
    notation: value >= 10_000 ? 'compact' : 'standard',
    maximumFractionDigits: value >= 10_000 ? 1 : 0,
  }).format(value);
}

export function formatCost(value: number): string {
  return new Intl.NumberFormat(undefined, {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: value > 0 && value < 0.01 ? 4 : 2,
  }).format(value);
}

export function formatMeasure(value: number | null, measure: UsageMeasure): string {
  if (value === null) return 'Not reported';
  return measure === 'cost' ? formatCost(value) : formatCount(value);
}

export function formatPercent(value: number): string {
  return value > 0 && value < 1 ? '<1%' : `${Math.round(value)}%`;
}

export function formatBucket(bucket: UsageBucket, granularity: UsageGranularity): string {
  const start = new Date(bucket.start);
  if (granularity === 'hour')
    return start.toLocaleString(undefined, {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: 'numeric',
      minute: '2-digit',
    });
  const day = start.toLocaleDateString(undefined, {
    weekday: granularity === 'day' ? 'short' : undefined,
    day: 'numeric',
    month: 'short',
  });
  return granularity === 'week' ? `Week of ${day}` : day;
}

export function formatRange(window: { start: number; end: number }): string {
  const short = window.end - window.start < 2 * DAY_MS;
  const format = (time: number) =>
    new Date(time).toLocaleString(undefined, {
      day: 'numeric',
      month: 'short',
      ...(short ? { hour: 'numeric', minute: '2-digit' } : {}),
    });
  const from = format(window.start);
  const to = format(window.end - 1);
  return from === to ? from : `${from} to ${to}`;
}

export function formatUntil(iso: string, now: number): string {
  const mins = Math.round((Date.parse(iso) - now) / 60_000);
  if (!Number.isFinite(mins)) return '';
  if (mins <= 0) return 'Resetting now';
  if (mins < 60) return `Resets in ${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `Resets in ${hours}h ${mins % 60}m`;
  return `Resets in ${Math.floor(hours / 24)}d ${hours % 24}h`;
}

export function toCsv(rows: UsageRow[], data: UsageDataset): string {
  const cell = (value: string | number) => {
    if (typeof value === 'number') return String(value);
    // A spreadsheet would run a chat title that starts like a formula.
    const text = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
    return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  const header = [
    'time',
    'provider',
    'model',
    'workspace',
    'repository',
    'chat',
    'input_tokens',
    'cached_input_tokens',
    'output_tokens',
    'tokens_reported',
    'reported_cost_usd',
    'estimated_cost_usd',
    'cost_known',
    'turns',
    'failed_turns',
  ];
  const lines = rows.map((row) =>
    [
      new Date(row.at).toISOString(),
      ...DIMENSIONS.map((dimension) =>
        dimensionLabel(data, dimension, dimensionKey(row, dimension)),
      ),
      row.input,
      row.cachedInput,
      row.output,
      row.measured ? 'yes' : 'no',
      row.reportedCost,
      row.estimatedCost,
      row.costed ? 'yes' : 'no',
      row.turns,
      row.failedTurns,
    ]
      .map(cell)
      .join(','),
  );
  return [header.join(','), ...lines].join('\n');
}
