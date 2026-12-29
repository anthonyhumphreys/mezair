import { USAGE_LIMIT_PROVIDERS, type ProviderUsageLimits } from '../../shared/usage.js';
import type { UsageLimitWindow } from '../../shared/usage.js';
import type { CodexUsageRateLimitWindow } from '../../shared/types.js';
import { isolatedDirectory, removeDirectory } from './agent-probe-directory.js';
import { claudeSpawnEnv } from './agent-spawn-env.js';
import { detectClaudeCli } from './claude-bridge.service.js';
import { getCodexUsageSnapshot } from './codex-usage.service.js';
import { getMuseCliStatus } from './muse-bridge.service.js';

type LimitProvider = (typeof USAGE_LIMIT_PROVIDERS)[number];
type Result = Omit<ProviderUsageLimits, 'provider' | 'checkedAt'>;

const CACHE_MS = 60_000;
const CLAUDE_TIMEOUT_MS = 15_000;
const HOUR_MINS = 60;
const WEEK_MINS = 10_080;

const cache = new Map<LimitProvider, { at: number; value: ProviderUsageLimits }>();
const pending = new Map<LimitProvider, Promise<ProviderUsageLimits>>();

/** Reads plan limits through each provider's own CLI or SDK. Never sends a prompt. */
export async function getUsageLimits(
  provider: LimitProvider,
  version: string,
  force = false,
): Promise<ProviderUsageLimits> {
  const hit = cache.get(provider);
  if (!force && hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  const running = pending.get(provider);
  if (running) return running;
  const request = read(provider, version, force)
    .catch((error: unknown): Result => ({
      state: 'unavailable',
      windows: [],
      message: error instanceof Error ? error.message : 'Could not read plan limits.',
    }))
    .then((result) => {
      const value = { provider, checkedAt: new Date().toISOString(), ...result };
      cache.set(provider, { at: Date.now(), value });
      return value;
    })
    .finally(() => pending.delete(provider));
  pending.set(provider, request);
  return request;
}

function read(provider: LimitProvider, version: string, force: boolean): Promise<Result> {
  if (provider === 'codex') return readCodex();
  if (provider === 'claude') return readClaude();
  return readMuse(version, force);
}

export function windowLabel(mins: number | null): string {
  if (!mins) return 'Current window';
  if (mins === WEEK_MINS) return 'Weekly';
  if (mins % 1440 === 0) return `${mins / 1440}-day`;
  if (mins % HOUR_MINS === 0) return `${mins / HOUR_MINS}-hour`;
  return `${mins}-minute`;
}

async function readCodex(): Promise<Result> {
  const snapshot = await getCodexUsageSnapshot();
  if (snapshot.status === 'unavailable')
    return { state: 'unavailable', windows: [], message: snapshot.error };
  const windows = snapshot.limits.flatMap((limit) => {
    const prefix = limit.id === snapshot.defaultLimit?.id ? '' : `${limit.label} · `;
    return (
      [
        ['primary', limit.primary],
        ['secondary', limit.secondary],
      ] as Array<[string, CodexUsageRateLimitWindow | null]>
    ).flatMap(([slot, window]): UsageLimitWindow[] =>
      window
        ? [
            {
              id: `${limit.id}:${slot}`,
              label: prefix + windowLabel(window.windowDurationMins),
              usedPercent: window.usedPercent,
              resetsAt: window.resetsAt,
              durationMins: window.windowDurationMins,
            },
          ]
        : [],
    );
  });
  const credits = snapshot.defaultLimit?.credits;
  return {
    state: windows.length ? 'available' : 'not-applicable',
    plan: snapshot.defaultLimit?.planType ?? undefined,
    windows,
    credits: credits?.unlimited
      ? 'Unlimited credits'
      : credits?.hasCredits && credits.balance
        ? `${credits.balance} credits`
        : undefined,
    account: snapshot.tokenUsage ?? undefined,
  };
}

interface ClaudeWindow {
  utilization: number | null;
  resets_at: string | null;
}

interface ClaudeUsage {
  subscription_type?: string | null;
  rate_limits_available?: boolean;
  rate_limits?: {
    five_hour?: ClaudeWindow | null;
    seven_day?: ClaudeWindow | null;
    seven_day_opus?: ClaudeWindow | null;
    seven_day_sonnet?: ClaudeWindow | null;
    model_scoped?: Array<ClaudeWindow & { display_name: string }>;
  } | null;
}

export function claudeLimits(usage: ClaudeUsage): Result {
  const plan = usage.subscription_type ?? undefined;
  const limits = usage.rate_limits;
  if (usage.rate_limits_available && !limits)
    return {
      state: 'unavailable',
      plan,
      windows: [],
      message: 'Claude did not return your limits. Refresh to try again.',
    };
  if (!limits || !usage.rate_limits_available)
    return {
      state: 'not-applicable',
      plan,
      windows: [],
      message: 'Plan limits only apply to a Claude subscription sign-in.',
    };
  const window = (
    id: string,
    label: string,
    durationMins: number,
    value: ClaudeWindow | null | undefined,
  ): UsageLimitWindow[] =>
    typeof value?.utilization === 'number' && Number.isFinite(value.utilization)
      ? [{ id, label, durationMins, usedPercent: value.utilization, resetsAt: value.resets_at }]
      : [];
  const windows = [
    ...window('five_hour', '5-hour', 5 * HOUR_MINS, limits.five_hour),
    ...window('seven_day', 'Weekly', WEEK_MINS, limits.seven_day),
    ...window('opus', 'Opus · Weekly', WEEK_MINS, limits.seven_day_opus),
    ...window('sonnet', 'Sonnet · Weekly', WEEK_MINS, limits.seven_day_sonnet),
    ...(limits.model_scoped ?? []).flatMap((entry) =>
      window(`model:${entry.display_name}`, `${entry.display_name} · Weekly`, WEEK_MINS, entry),
    ),
  ];
  return { state: windows.length ? 'available' : 'not-applicable', plan, windows };
}

/**
 * The Agent SDK publishes this control but marks it experimental, so a missing or renamed
 * method must degrade to "unavailable" rather than fail.
 */
async function readClaude(): Promise<Result> {
  const status = await detectClaudeCli();
  if (!status.path)
    return { state: 'unavailable', windows: [], message: 'Claude Code is not installed.' };
  if (status.authenticated === false)
    return { state: 'unavailable', windows: [], message: 'Sign in to Claude Code to see limits.' };
  const { query } = await import('@anthropic-ai/claude-agent-sdk');
  const cwd = await isolatedDirectory();
  let release: () => void = () => undefined;
  const closed = new Promise<void>((resolve) => {
    release = resolve;
  });
  const abortController = new AbortController();
  const timeout = setTimeout(() => abortController.abort(), CLAUDE_TIMEOUT_MS);
  let session: ReturnType<typeof query> | undefined;
  try {
    session = query({
      // Controls need an open input stream. It never yields, so no model turn can start.
      // eslint-disable-next-line require-yield
      prompt: (async function* () {
        await closed;
      })(),
      options: {
        pathToClaudeCodeExecutable: status.path,
        env: claudeSpawnEnv(),
        cwd,
        settingSources: ['user'],
        settings: { disableAllHooks: true },
        tools: [],
        mcpServers: {},
        strictMcpConfig: true,
        persistSession: false,
        abortController,
      },
    });
    if (typeof session.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET !== 'function')
      throw new Error('This Claude Code version does not report plan limits.');
    const aborted = new Promise<never>((_, reject) =>
      abortController.signal.addEventListener('abort', () =>
        reject(new Error('Claude Code took too long to report plan limits.')),
      ),
    );
    return claudeLimits(
      await Promise.race([
        session.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true }),
        aborted,
      ]),
    );
  } finally {
    clearTimeout(timeout);
    release();
    session?.close();
    await removeDirectory(cwd);
  }
}

async function readMuse(version: string, force: boolean): Promise<Result> {
  const status = await getMuseCliStatus(version, force);
  if (status.state === 'api-key' || status.state === 'no-subscription')
    return { state: 'not-applicable', windows: [], message: status.message };
  if (status.state !== 'ready')
    return {
      state: 'unavailable',
      windows: [],
      message:
        status.message ??
        (status.state === 'missing' ? 'Muse Code is not installed.' : 'Could not check Muse Code.'),
    };
  const { allowance } = status;
  if (!allowance)
    return {
      state: 'unavailable',
      plan: status.tierName,
      windows: [],
      message: 'Muse Code did not return an allowance.',
    };
  return {
    state: 'available',
    plan: status.tierName,
    windows: [
      {
        id: 'window',
        label: windowLabel(allowance.window.windowDurationMins),
        usedPercent: allowance.window.usedPercent,
        resetsAt: new Date(allowance.window.resetsAtMs).toISOString(),
        durationMins: allowance.window.windowDurationMins,
      },
      {
        id: 'weekly',
        label: 'Weekly',
        usedPercent: allowance.weekly.usedPercent,
        resetsAt: new Date(allowance.weekly.resetsAtMs).toISOString(),
        durationMins: WEEK_MINS,
      },
    ],
  };
}
