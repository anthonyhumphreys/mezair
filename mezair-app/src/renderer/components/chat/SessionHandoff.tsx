import {
  ArrowRight,
  Check,
  CircleDashed,
  Cloud,
  Laptop,
  Loader2,
  Monitor,
  ShieldCheck,
  TriangleAlert,
} from 'lucide-react';
import type {
  HandoffActivationOutcome,
  HandoffState,
  SyncDevice,
} from '../../../shared/sync-runtime';
import type { AgentProvider } from '../../../shared/types';

const steps = {
  requested: 'Requesting handoff',
  'target-prepared-without-execution': 'Destination prepared',
  'source-quiescing': 'Pausing session',
  'source-relinquished-and-checkpointed': 'Session saved',
  'ownership-transferred': 'Control transferred',
  'target-activating': 'Resuming session',
  completed: 'Session moved',
  cancelled: 'Move cancelled',
  failed: 'Move failed',
} satisfies Record<HandoffState, string>;

export function handoffLabel(state: HandoffState, outcome?: HandoffActivationOutcome) {
  switch (outcome) {
    case 'retry':
      return 'Send a message to retry on the destination device.';
    case 'uncertain':
      return 'Check the destination device before repeating this task.';
    case 'cancelled':
      return 'Turn cancelled on the destination device.';
    case 'completed':
      return 'Turn finished on the destination device.';
    default:
      return steps[state];
  }
}

export function handoffTargets(devices: SyncDevice[], provider: AgentProvider) {
  return devices.filter(
    (d) =>
      !d.self &&
      !d.revoked &&
      (d.enrollmentClass === 'ephemeral'
        ? d.customerWorker === true && provider !== 'devin' && provider !== 'claude'
        : d.trustState === 'trusted'),
  );
}

export function deviceLabel(device: SyncDevice, devices: SyncDevice[]): string {
  const name = device.displayName?.trim();
  const id = device.enrollmentId;
  if (!name)
    return (
      'Device ' +
      (devices.some((d) => d.enrollmentId !== id && d.enrollmentId.slice(-8) === id.slice(-8))
        ? id
        : id.slice(-8))
    );
  if (!devices.some((d) => d.enrollmentId !== id && d.displayName?.trim() === name)) return name;
  return (
    name +
    ' · ' +
    (devices.some((d) => d.enrollmentId !== id && d.enrollmentId.slice(-6) === id.slice(-6))
      ? id
      : id.slice(-6))
  );
}

type Endpoint = { name: string; worker?: boolean };

function Station({ name, worker, source }: Endpoint & { source?: boolean }) {
  const Icon = source ? Laptop : worker ? Cloud : Monitor;
  return (
    <div className="flex min-w-0 flex-col items-center gap-1">
      <div
        className={`mb-1 flex size-11 items-center justify-center rounded-2xl border ${source ? 'border-border bg-bg-elevated text-text-secondary shadow-sm' : 'border-accent/50 bg-accent/10 text-accent shadow-[0_0_24px_var(--color-accent-glow)]'}`}
      >
        <Icon size={23} strokeWidth={1.6} aria-hidden="true" />
      </div>
      <span
        title={name}
        className="max-w-full text-center wrap-anywhere text-sm leading-tight font-semibold text-text-primary"
      >
        {name}
      </span>
      <span className="text-xs text-text-tertiary">{source ? 'Source' : 'Destination'}</span>
    </div>
  );
}

export function HandoffRoute({
  source,
  destination,
  status,
  stopped = false,
}: {
  source: string;
  destination?: Endpoint;
  status?: string;
  stopped?: boolean;
}) {
  return (
    <div className="rounded-xl border border-border-subtle bg-linear-to-r from-bg-tertiary via-bg-primary to-accent/8 p-3">
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(3rem,0.7fr)_minmax(0,1fr)] items-start">
        <Station source name={source} />
        <div aria-hidden="true" className="mt-2 flex items-center">
          <div className="relative h-px flex-1 bg-linear-to-r from-border to-accent/80 before:absolute before:-top-px before:right-1/2 before:size-1 before:rounded-full before:bg-accent/75" />
          <div className="relative grid size-7 place-items-center rounded-full border border-accent/40 bg-bg-secondary text-accent">
            {stopped ? (
              <TriangleAlert size={15} className="text-warning" />
            ) : status ? (
              <Loader2 size={15} className="animate-spin motion-reduce:animate-none" />
            ) : (
              <ArrowRight size={15} />
            )}
          </div>
          <div className="relative h-px flex-1 bg-linear-to-r from-accent/80 to-accent/25 before:absolute before:-top-px before:left-1/2 before:size-1 before:rounded-full before:bg-accent/75" />
        </div>
        {destination ? (
          <Station {...destination} />
        ) : (
          <div className="flex flex-col items-center gap-1 text-text-tertiary">
            <div className="mb-1 grid size-11 place-items-center rounded-2xl border border-dashed border-border">
              <CircleDashed size={21} aria-hidden="true" />
            </div>
            <span className="text-center text-sm leading-tight font-medium">Choose device</span>
            <span className="text-xs">Destination</span>
          </div>
        )}
      </div>
      {status && (
        <p
          role="status"
          className="mt-3 border-t border-border-subtle pt-2 text-center text-xs font-medium text-accent"
        >
          {status}
        </p>
      )}
    </div>
  );
}

export function HandoffTargets({
  devices,
  targets,
  selected,
  workerReady,
  checking,
  onSelect,
}: {
  devices: SyncDevice[];
  targets: SyncDevice[];
  selected?: SyncDevice;
  workerReady: boolean;
  checking: boolean;
  onSelect: (device: SyncDevice) => void;
}) {
  return (
    <ul
      aria-label="Move to"
      className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,12rem),1fr))] gap-2"
    >
      {targets.map((device) => {
        const worker = device.enrollmentClass === 'ephemeral';
        const chosen = selected?.enrollmentId === device.enrollmentId;
        const Icon = worker ? Cloud : Monitor;
        const name = deviceLabel(device, devices);
        return (
          <li key={device.enrollmentId} className="min-w-0">
            <button
              type="button"
              aria-pressed={chosen}
              disabled={worker && !workerReady}
              title={name + ' · ' + device.enrollmentId}
              onClick={() => onSelect(device)}
              className={`flex w-full items-center gap-2 rounded-xl border p-2.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent disabled:opacity-60 ${chosen ? 'border-accent bg-accent/10' : 'border-border bg-bg-primary hover:border-text-tertiary hover:bg-bg-hover'}`}
            >
              <Icon
                aria-hidden="true"
                size={17}
                className={chosen ? 'shrink-0 text-accent' : 'shrink-0 text-text-secondary'}
              />
              <span className="min-w-0 grow">
                <span className="block wrap-anywhere text-sm leading-tight font-medium text-text-primary">
                  {name}
                </span>
                <span className="mt-1 flex items-center gap-1 text-xs text-text-tertiary">
                  {worker ? (
                    checking ? (
                      'Checking access'
                    ) : workerReady ? (
                      'Your worker'
                    ) : (
                      'Access required'
                    )
                  ) : (
                    <>
                      <ShieldCheck aria-hidden="true" size={12} className="text-success" /> Trusted
                      device
                    </>
                  )}
                </span>
              </span>
              <span
                className={`grid size-4 shrink-0 place-items-center rounded-full border ${chosen ? 'border-accent bg-accent text-accent-foreground' : 'border-border'}`}
              >
                {chosen && <Check aria-hidden="true" size={12} strokeWidth={3} />}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
