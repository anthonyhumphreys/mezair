import type { MuseAllowance, MuseCliStatus } from '../../../shared/muse';
import { Button } from '../ui';
import { CheckCircle2, ExternalLink, RefreshCw } from 'lucide-react';

function localTime(at: number) {
  return new Date(at).toLocaleString(undefined, {
    weekday: 'short',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function Usage({ label, period }: { label: string; period: MuseAllowance['weekly'] }) {
  return (
    <div className="min-w-0 space-y-1.5">
      <div className="flex items-baseline justify-between gap-2 text-xs text-text-secondary">
        <span>{label}</span>
        <span className="font-medium tabular-nums text-text-primary">
          {period.usedPercent}% used
        </span>
      </div>
      <div aria-hidden className="h-1 overflow-hidden rounded-full bg-text-primary/10">
        <div
          className={`h-full rounded-full ${period.usedPercent >= 100 ? 'bg-warning' : 'bg-accent'}`}
          style={{ width: Math.min(100, period.usedPercent) + '%' }}
        />
      </div>
      <p className="text-xs text-text-tertiary">Resets {localTime(period.resetsAtMs)}</p>
    </div>
  );
}

export function MuseConnection({
  status,
  checking,
  refresh,
}: {
  status: MuseCliStatus | null;
  checking: boolean;
  refresh: () => void;
}) {
  const ready = status?.state === 'ready';
  const allowance = ready ? status.allowance : undefined;
  const duration = allowance?.window.windowDurationMins ?? 0;
  return (
    <section
      aria-label="Muse Code connection"
      className="space-y-3 rounded-md border border-border bg-bg-primary p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <h4 className="flex items-center gap-2 text-sm font-medium text-text-primary">
            Muse Code
            {status?.version && (
              <span className="text-xs font-normal text-text-tertiary">CLI {status.version}</span>
            )}
          </h4>
          <div role="status" className="flex items-center gap-1.5 text-xs text-text-secondary">
            {checking || !status ? (
              'Checking your local Muse Code login…'
            ) : ready ? (
              <>
                <CheckCircle2 size={13} className="shrink-0 text-success" aria-hidden />
                {[
                  status.tierName,
                  'Subscription active',
                  status.models.length === 1 ? '1 model' : status.models.length + ' models',
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </>
            ) : (
              <span className="text-warning">{status.message}</span>
            )}
          </div>
        </div>
        <Button variant="secondary" disabled={checking} onClick={refresh}>
          <RefreshCw size={13} aria-hidden className={checking ? 'animate-spin' : ''} />
          {ready ? 'Refresh usage' : 'Check again'}
        </Button>
      </div>
      {allowance ? (
        <div className="space-y-2 border-y border-border-subtle py-3">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Usage
              label={
                duration % 60 === 0 ? `${duration / 60}-hour window` : `${duration}-minute window`
              }
              period={allowance.window}
            />
            <Usage label="Weekly" period={allowance.weekly} />
          </div>
          <p className="text-xs text-text-tertiary">As of {localTime(allowance.observedAtMs)}</p>
        </div>
      ) : ready ? (
        <p className="text-xs text-text-tertiary">
          Meta hasn’t reported usage for this subscription yet.
        </p>
      ) : null}
      <div className="space-y-1.5 text-xs leading-5 text-text-secondary">
        {status && !ready && (
          <p>
            <a
              href="https://dev.meta.ai/docs/muse-code#install"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-accent hover:underline"
            >
              Install Muse Code <ExternalLink size={11} aria-hidden />
            </a>{' '}
            and run <code>muse login</code> in a terminal. Approve the code in your browser, then
            check again.
          </p>
        )}
        <p>
          Choose Muse Code in the chat model picker for one local repository. Use Build and Ask for
          access. Mezair asks before trusting a checkout and connecting its tools.
        </p>
        <p className="text-text-tertiary">
          Meta processes your prompts. Mezair uses the CLI’s subscription login, turns contributor
          mode off for each run and supplies your persona as the developer prompt. API-key billing
          is disabled.
        </p>
      </div>
    </section>
  );
}
