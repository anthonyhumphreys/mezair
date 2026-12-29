import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  codex: vi.fn(),
  muse: vi.fn(),
  detect: vi.fn(),
  query: vi.fn(),
}));
vi.mock('../codex-usage.service.js', () => ({ getCodexUsageSnapshot: mocks.codex }));
vi.mock('../muse-bridge.service.js', () => ({ getMuseCliStatus: mocks.muse }));
vi.mock('../claude-bridge.service.js', () => ({ detectClaudeCli: mocks.detect }));
vi.mock('@anthropic-ai/claude-agent-sdk', () => ({ query: mocks.query }));

import { claudeLimits, getUsageLimits, windowLabel } from '../usage-limits.service.js';

const METHOD = 'usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET';

beforeEach(() => {
  vi.resetAllMocks();
  mocks.detect.mockResolvedValue({ installed: true, path: '/bin/claude', authenticated: true });
});

describe('plan limits', () => {
  it('names windows by their length', () => {
    expect([300, 10_080, 1440, 45, null].map(windowLabel)).toEqual([
      '5-hour',
      'Weekly',
      '1-day',
      '45-minute',
      'Current window',
    ]);
  });

  it('reads Claude limits without sending a prompt and closes the session', async () => {
    const close = vi.fn();
    const prompts: unknown[] = [];
    mocks.query.mockImplementation(({ prompt }) => {
      void (async () => {
        for await (const message of prompt) prompts.push(message);
      })();
      return {
        close,
        [METHOD]: vi.fn().mockResolvedValue({
          subscription_type: 'max',
          rate_limits_available: true,
          rate_limits: {
            five_hour: { utilization: 12.5, resets_at: '2026-09-05T12:00:00Z' },
            seven_day: { utilization: null, resets_at: null },
            model_scoped: [{ display_name: 'Fable', utilization: 3, resets_at: null }],
          },
        }),
      };
    });
    const result = await getUsageLimits('claude', '1.0.0', true);
    expect(result).toMatchObject({ state: 'available', plan: 'max' });
    expect(result.windows.map((window) => [window.label, window.usedPercent])).toEqual([
      ['5-hour', 12.5],
      ['Fable · Weekly', 3],
    ]);
    expect(prompts).toEqual([]);
    expect(close).toHaveBeenCalledOnce();
  });

  it('degrades when the experimental SDK method is gone', async () => {
    mocks.query.mockReturnValue({ close: vi.fn() });
    await expect(getUsageLimits('claude', '1.0.0', true)).resolves.toMatchObject({
      state: 'unavailable',
      windows: [],
    });
  });

  it('separates an API key from a failure', () => {
    expect(claudeLimits({ rate_limits_available: false, rate_limits: null }).state).toBe(
      'not-applicable',
    );
    expect(claudeLimits({ rate_limits_available: true, rate_limits: null }).state).toBe(
      'unavailable',
    );
  });

  it('shares a cached answer until a refresh is forced', async () => {
    mocks.muse.mockResolvedValue({
      state: 'ready',
      models: [],
      tierName: 'Plus',
      allowance: {
        observedAtMs: 1,
        window: { windowDurationMins: 300, usedPercent: 120, resetsAtMs: 1_800_000_000_000 },
        weekly: { usedPercent: 5, resetsAtMs: 1_800_000_000_000 },
      },
    });
    const first = await getUsageLimits('muse', '1.0.0', true);
    await getUsageLimits('muse', '1.0.0');
    expect(mocks.muse).toHaveBeenCalledTimes(1);
    expect(first.windows[0].usedPercent).toBe(120);
    await getUsageLimits('muse', '1.0.0', true);
    expect(mocks.muse).toHaveBeenCalledTimes(2);
  });

  it('labels Codex model limits and passes failures through', async () => {
    const window = {
      usedPercent: 10,
      remainingPercent: 90,
      windowDurationMins: 300,
      resetsAt: null,
    };
    const limit = {
      id: 'codex',
      label: 'Codex',
      planType: 'pro',
      primary: window,
      secondary: null,
    };
    mocks.codex.mockResolvedValueOnce({
      status: 'available',
      defaultLimit: limit,
      limits: [limit, { ...limit, id: 'spark', label: 'Spark' }],
      tokenUsage: null,
    });
    const result = await getUsageLimits('codex', '1.0.0', true);
    expect(result.windows.map((item) => item.label)).toEqual(['5-hour', 'Spark · 5-hour']);
    mocks.codex.mockResolvedValueOnce({ status: 'unavailable', error: 'Sign in', limits: [] });
    await expect(getUsageLimits('codex', '1.0.0', true)).resolves.toMatchObject({
      state: 'unavailable',
      message: 'Sign in',
    });
  });
});
