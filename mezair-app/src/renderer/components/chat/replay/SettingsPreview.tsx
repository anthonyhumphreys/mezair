import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import type { AgentProvider, AppSettings } from '../../../../shared/types';
import {
  USAGE_BUCKET_MS,
  type ProviderUsageLimits,
  type UsageDataset,
  type UsageRow,
} from '../../../../shared/usage';
import type { DojoPrice } from '../../../../shared/dojo-types';
import { applyAppTheme } from '../../../utils/app-theme';
import { WorkspaceProvider } from '../../../contexts/WorkspaceContext';
import { SettingsView } from '../../settings/SettingsView';

/*
 * The production Settings view over an in-memory profile. Usage, limits and settings are
 * generated here; nothing reads a CLI, provider, account or the local database.
 */

const DAY = 86_400_000;

/** Small deterministic generator, so screenshots are repeatable. */
function random(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    return state / 4_294_967_296;
  };
}

const MIX: Array<{ provider: AgentProvider; model: string; weight: number; rate: number | null }> =
  [
    { provider: 'codex', model: 'gpt-6.3-astra', weight: 1, rate: null },
    { provider: 'codex', model: 'gpt-6.2-sol', weight: 0.4, rate: null },
    { provider: 'claude', model: 'claude-opus-5-6', weight: 0.6, rate: 0.9 },
    { provider: 'claude', model: 'claude-haiku-5-5', weight: 0.15, rate: 0.1 },
    { provider: 'muse', model: 'muse-large', weight: 0.3, rate: null },
    { provider: 'devin', model: 'swe-2', weight: 0, rate: null },
  ];

function buildDataset(): UsageDataset {
  const next = random(7);
  const rows: UsageRow[] = [];
  const threads: Record<string, string> = {};
  const topics = ['Checkout retries', 'Flaky login test', 'Docs search', 'Invoice export', 'Theme'];
  for (let day = 75; day >= 0; day--) {
    const date = new Date(Date.now() - day * DAY);
    const weekend = date.getDay() % 6 === 0;
    for (let index = 0; index < (weekend ? 2 : 9); index++) {
      const source = MIX[Math.floor(next() * MIX.length)];
      date.setHours(8 + Math.floor(next() * 11), 0, 0, 0);
      if (date.getTime() > Date.now()) continue;
      const topic = Math.floor(next() * topics.length);
      const threadId = `thread-${topic}-${Math.floor(day / 5)}`;
      threads[threadId] = `${topics[topic]} ${Math.floor(day / 5) + 1}`;
      const input = Math.round(source.weight * next() * 9_000_000);
      const output = Math.round(input * 0.012);
      rows.push({
        at: Math.floor(date.getTime() / USAGE_BUCKET_MS) * USAGE_BUCKET_MS,
        provider: source.provider,
        model: source.model,
        threadId,
        workspaceId: topic < 3 ? 'ws-shop' : 'ws-tools',
        repoId: ['storefront', 'docs', 'infra'][topic % 3],
        input,
        cachedInput: Math.round(input * (0.8 + next() * 0.18)),
        output,
        measured: input ? 4 : 0,
        reportedCost: source.rate ? (input * source.rate) / 1_000_000 : 0,
        estimatedCost: 0,
        costed: source.rate ? 1 : 0,
        unpricedTokens: source.rate ? 0 : input + output,
        turns: 1 + Math.floor(next() * 5),
        failedTurns: next() > 0.93 ? 1 : 0,
      });
    }
  }
  return {
    generatedAt: new Date().toISOString(),
    rows: rows.sort((a, b) => a.at - b.at),
    threads,
    workspaces: { 'ws-shop': 'Shop', 'ws-tools': 'Internal tools' },
    repos: { storefront: 'storefront', docs: 'docs', infra: 'infra' },
    prices: [],
  };
}

const ahead = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();

const limits: Partial<Record<AgentProvider, Omit<ProviderUsageLimits, 'provider' | 'checkedAt'>>> =
  {
    codex: {
      state: 'available',
      plan: 'pro',
      windows: [
        { id: 'a', label: '5-hour', usedPercent: 38, resetsAt: ahead(2.4), durationMins: 300 },
        { id: 'b', label: 'Weekly', usedPercent: 81, resetsAt: ahead(61), durationMins: 10_080 },
      ],
      account: {
        lifetimeTokens: 2_410_000_000,
        peakDailyTokens: 190_000_000,
        longestRunningTurnSec: 5400,
        currentStreakDays: 12,
        longestStreakDays: 31,
        recentDailyBuckets: Array.from({ length: 30 }, (_, index) => ({
          startDate: new Date(Date.now() - (29 - index) * DAY).toISOString().slice(0, 10),
          tokens: 40_000_000 + Math.round(Math.abs(Math.sin(index)) * 90_000_000),
        })),
      },
    },
    claude: {
      state: 'available',
      plan: 'max',
      windows: [
        { id: 'a', label: '5-hour', usedPercent: 96, resetsAt: ahead(0.7), durationMins: 300 },
        { id: 'b', label: 'Weekly', usedPercent: 22, resetsAt: ahead(90), durationMins: 10_080 },
      ],
    },
    muse: { state: 'unavailable', windows: [], message: 'Sign in with muse login in a terminal.' },
  };

/** Applies saved rates the way the main process does. */
function priced({ rows, prices }: UsageDataset): UsageRow[] {
  return rows.map((row) => {
    const rate = prices.find((item) => item.provider === row.provider && item.model === row.model);
    if (!rate || row.costed || !row.measured) return row;
    const estimatedCost =
      ((row.input - row.cachedInput) * rate.input +
        row.cachedInput * rate.cachedInput +
        row.output * rate.output) /
      1_000_000;
    return { ...row, estimatedCost, costed: 1, unpricedTokens: 0 };
  });
}

export function installSettingsPreviewBridge(): void {
  const empty = new URLSearchParams(window.location.search).has('empty');
  const bridge = window.mezair as unknown as Record<string, unknown>;
  let settings: Partial<AppSettings> = {
    llmProvider: 'codex',
    enabledLlmProviders: ['codex', 'claude', 'muse', 'cursor', 'devin'],
    userRole: 'developer',
    showAllTools: true,
    theme: 'dark',
  };
  // Calls a panel makes that the fixture does not model stay pending, like a slow CLI.
  const pending = (known: Record<string, unknown>) =>
    new Proxy(known, {
      get: (target, key: string) =>
        target[key] ??
        (key.startsWith('on') ? () => () => undefined : () => new Promise(() => undefined)),
    });
  const dataset = buildDataset();
  const known: Record<string, unknown> = {
    settings: pending({
      get: async () => settings,
      update: async (patch: Partial<AppSettings>) => {
        settings = { ...settings, ...patch };
        return settings;
      },
      getClaudeStatus: async () => ({ installed: true, authenticated: true, models: [] }),
      getCursorStatus: async () => ({ installed: true, runtime: 'unified', models: [] }),
      getDevinStatus: async () => ({ installed: true, authenticated: false, models: [] }),
      getAgyStatus: async () => ({ installed: true, models: [] }),
      getMuseStatus: async () => ({ state: 'ready', models: [], version: '1.5.5' }),
      getCodexStatus: async () => ({ installed: true, version: '1.0.0', models: [] }),
      getCodexAgentsFile: async () => ({
        path: '~/.codex/AGENTS.md',
        content: '# Synthetic instructions\n',
        exists: true,
      }),
    }),
    usage: {
      dataset: async () => ({ ...dataset, rows: empty ? [] : priced(dataset) }),
      limits: async (provider: AgentProvider) => ({
        provider,
        checkedAt: new Date().toISOString(),
        ...limits[provider],
      }),
    },
    dojo: pending({
      savePrice: async (price: Omit<DojoPrice, 'updatedAt'>) => {
        dataset.prices = [
          ...dataset.prices.filter(
            (item) => item.provider !== price.provider || item.model !== price.model,
          ),
          { ...price, updatedAt: '' },
        ];
        return dataset.prices;
      },
    }),
  };
  window.mezair = new Proxy(bridge, {
    get: (target, key: string) => known[key] ?? pending((target[key] ?? {}) as never),
  }) as unknown as typeof window.mezair;
  applyAppTheme(new URLSearchParams(window.location.search).has('light') ? 'light' : 'dark');
}

export function SettingsPreview({ path }: { path: string }) {
  const router = createMemoryRouter(
    [
      { path: '/settings/:category?', element: <SettingsView userRole="developer" /> },
      { path: '*', element: <p className="p-6 text-sm">Left Settings (synthetic preview).</p> },
    ],
    { initialEntries: [`/settings/${path}`] },
  );
  return (
    <div className="h-screen bg-bg-primary text-text-primary">
      <WorkspaceProvider>
        <RouterProvider router={router} />
      </WorkspaceProvider>
    </div>
  );
}
