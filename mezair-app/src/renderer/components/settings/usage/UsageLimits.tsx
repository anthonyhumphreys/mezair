import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import type { AgentProvider } from '../../../../shared/types';
import {
  supportsUsageLimits,
  type ProviderUsageLimits,
  type UsageLimitWindow,
} from '../../../../shared/usage';
import { cx } from '../../ui';
import {
  formatCount,
  formatPercent,
  formatUntil,
  projectLimit,
  providerLabel,
} from './usage-model';

function LimitMeter({ window, now }: { window: UsageLimitWindow; now: number }) {
  const projected = projectLimit(window, now);
  const reached = window.usedPercent >= 100;
  const willRunOut = !reached && projected !== null && projected >= 100;
  const tone = window.usedPercent >= 90 ? 'error' : window.usedPercent >= 75 ? 'warning' : 'normal';
  const fill =
    tone === 'error' ? 'bg-error' : tone === 'warning' ? 'bg-warning' : 'bg-text-secondary';
  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="min-w-0 truncate text-text-secondary">{window.label}</span>
        <span className="shrink-0 font-medium tabular-nums text-text-primary">
          {formatPercent(window.usedPercent)} used
        </span>
      </div>
      <div
        role="meter"
        aria-label={`${window.label} limit`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.min(100, Math.round(window.usedPercent))}
        className="h-1.5 overflow-hidden rounded-full bg-bg-tertiary"
      >
        <div
          className={cx('h-full rounded-full', fill)}
          style={{ width: `${Math.min(100, window.usedPercent)}%` }}
        />
      </div>
      <p className="flex flex-wrap items-center gap-x-2 text-xs text-text-tertiary">
        {window.resetsAt && (
          <span title={new Date(window.resetsAt).toLocaleString()}>
            {formatUntil(window.resetsAt, now)}
          </span>
        )}
        {reached ? (
          <span className="inline-flex items-center gap-1 text-text-primary">
            <AlertTriangle size={12} className="text-error" aria-hidden="true" /> Limit reached
          </span>
        ) : willRunOut ? (
          <span className="inline-flex items-center gap-1 text-text-primary">
            <AlertTriangle size={12} className="text-warning" aria-hidden="true" /> Likely to run
            out before reset
          </span>
        ) : (
          projected !== null && <span>On pace for {formatPercent(projected)}</span>
        )}
      </p>
    </div>
  );
}

function AccountHistory({ account }: { account: NonNullable<ProviderUsageLimits['account']> }) {
  const facts = [
    account.lifetimeTokens !== null && ['Lifetime', formatCount(account.lifetimeTokens)],
    account.peakDailyTokens !== null && ['Busiest day', formatCount(account.peakDailyTokens)],
    account.currentStreakDays !== null && ['Streak', `${account.currentStreakDays} days`],
  ].filter((fact): fact is [string, string] => Boolean(fact));
  const peak = Math.max(1, ...account.recentDailyBuckets.map((bucket) => bucket.tokens));
  if (!facts.length && !account.recentDailyBuckets.length) return null;
  return (
    <details className="text-xs">
      <summary className="cursor-pointer rounded text-text-secondary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
        Whole account, including outside Mezair
      </summary>
      <div className="mt-2 space-y-2">
        <dl className="flex flex-wrap gap-x-4 gap-y-1">
          {facts.map(([label, value]) => (
            <div key={label} className="flex gap-1.5">
              <dt className="text-text-tertiary">{label}</dt>
              <dd className="font-medium tabular-nums text-text-primary">{value}</dd>
            </div>
          ))}
        </dl>
        {account.recentDailyBuckets.length > 1 && (
          <div className="flex h-10 items-end gap-0.5" role="img" aria-label="Recent daily tokens">
            {account.recentDailyBuckets.map((bucket) => (
              <div
                key={bucket.startDate}
                title={`${new Date(`${bucket.startDate}T00:00:00`).toLocaleDateString()}: ${formatCount(bucket.tokens)} tokens`}
                className="flex h-full max-w-4 flex-1 items-end"
              >
                <div
                  className="w-full rounded-t-sm bg-text-muted"
                  style={{ height: `${Math.max(3, (bucket.tokens / peak) * 100)}%` }}
                />
              </div>
            ))}
          </div>
        )}
      </div>
    </details>
  );
}

export function UsageLimits({
  providers,
  refreshKey,
}: {
  providers: AgentProvider[];
  /** Increment to bypass the cache. */
  refreshKey: number;
}) {
  const [limits, setLimits] = useState<Partial<Record<AgentProvider, ProviderUsageLimits>>>({});
  const [now, setNow] = useState(Date.now);
  const supported = providers.filter((provider) => supportsUsageLimits(provider));
  const unsupported = providers.filter((provider) => !supportsUsageLimits(provider));
  const requested = supported.join(',');

  const load = useCallback(async (provider: AgentProvider, force: boolean) => {
    const result = await window.mezair.usage
      .limits(provider, force)
      .catch((error: unknown): ProviderUsageLimits => ({
        provider,
        state: 'unavailable',
        checkedAt: new Date().toISOString(),
        windows: [],
        message: error instanceof Error ? error.message : 'Could not read plan limits.',
      }));
    setLimits((current) => ({ ...current, [provider]: result }));
    setNow(Date.now());
  }, []);

  useEffect(() => {
    // Each provider answers in its own time, so a slow CLI never holds up the others.
    for (const provider of requested.split(',').filter(Boolean))
      void load(provider as AgentProvider, refreshKey > 0);
  }, [requested, refreshKey, load]);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  if (!providers.length) return null;
  return (
    <section aria-labelledby="usage-limits" className="space-y-3">
      <h3 id="usage-limits" className="text-base font-semibold text-text-primary">
        Plan limits
      </h3>
      {supported.length > 0 && (
        <div className="grid gap-x-8 gap-y-5 @min-[40rem]:grid-cols-2 @min-[64rem]:grid-cols-3">
          {supported.map((provider) => {
            const value = limits[provider];
            return (
              <div key={provider} className="min-w-0 space-y-3" aria-busy={!value}>
                <div className="flex items-baseline gap-2 border-b border-border-subtle pb-1.5">
                  <h4 className="text-sm font-medium text-text-primary">
                    {providerLabel(provider)}
                  </h4>
                  {value?.plan && (
                    <span className="text-xs capitalize text-text-tertiary">{value.plan}</span>
                  )}
                  {value?.credits && (
                    <span className="ml-auto text-xs text-text-tertiary">{value.credits}</span>
                  )}
                </div>
                {!value ? (
                  <p className="text-sm text-text-tertiary">Checking…</p>
                ) : value.state === 'available' ? (
                  value.windows.map((window) => (
                    <LimitMeter key={window.id} window={window} now={now} />
                  ))
                ) : (
                  <p className="break-words text-sm text-text-secondary">
                    {value.message ?? 'No plan limits apply to this account.'}
                  </p>
                )}
                {value?.account && <AccountHistory account={value.account} />}
              </div>
            );
          })}
        </div>
      )}
      {unsupported.length > 0 && (
        <p className="text-xs text-text-tertiary">
          {new Intl.ListFormat(undefined).format(unsupported.map(providerLabel))}{' '}
          {unsupported.length === 1 ? "doesn't" : "don't"} share plan limits with other apps.
        </p>
      )}
    </section>
  );
}
