import type { AgentProvider, CodexUsageTokenSummary } from './types.js';
import type { DojoPrice } from './dojo-types.js';

/** Usage is bucketed by half hour so local days and hours stay exact in :30 time zones. */
export const USAGE_BUCKET_MS = 1_800_000;

/** One cell of the usage cube: everything a chat spent on one model in one half hour. */
export interface UsageRow {
  at: number;
  provider: string;
  /** Null when the provider did not name the model. */
  model: string | null;
  threadId: string | null;
  workspaceId: string | null;
  repoId: string | null;
  input: number;
  /** Subset of `input` served from the provider's cache. */
  cachedInput: number;
  output: number;
  /** Usage records with token counts. Zero means the provider did not report tokens. */
  measured: number;
  /** USD reported by the provider. */
  reportedCost: number;
  /** USD worked out from the user's saved rates. */
  estimatedCost: number;
  /** Records or updates carrying either kind of cost. */
  costed: number;
  /** Tokens with neither a reported cost nor a saved rate. */
  unpricedTokens: number;
  turns: number;
  failedTurns: number;
}

export interface UsageDataset {
  generatedAt: string;
  rows: UsageRow[];
  threads: Record<string, string>;
  workspaces: Record<string, string>;
  repos: Record<string, string>;
  prices: DojoPrice[];
}

export interface UsageLimitWindow {
  id: string;
  label: string;
  usedPercent: number;
  resetsAt: string | null;
  durationMins: number | null;
}

export interface ProviderUsageLimits {
  provider: AgentProvider;
  /**
   * `unsupported`: the provider has no supported way to read plan limits.
   * `not-applicable`: it does, but this account (for example an API key) has none.
   */
  state: 'available' | 'not-applicable' | 'unavailable' | 'unsupported';
  checkedAt: string;
  plan?: string;
  windows: UsageLimitWindow[];
  credits?: string;
  /** Account-wide history, including work done outside Mezair. */
  account?: CodexUsageTokenSummary;
  message?: string;
}

/** Providers whose CLI or SDK exposes plan limits. ACP itself has no method for them. */
export const USAGE_LIMIT_PROVIDERS = ['codex', 'claude', 'muse'] as const;

export function supportsUsageLimits(
  provider: string,
): provider is (typeof USAGE_LIMIT_PROVIDERS)[number] {
  return (USAGE_LIMIT_PROVIDERS as readonly string[]).includes(provider);
}
