import { LOST_CHAT_TARGET } from './remote-launch';
import { Cloud, Monitor } from 'lucide-react';
import { workerStatusLabel } from '../../../shared/mesh-worker-availability';
import { HOSTED_CHAT_TARGET, type useChatRunTarget } from './useChatRunTarget';

export function ChatRunTargetSelect({
  run,
  disabled,
}: {
  run: Pick<
    ReturnType<typeof useChatRunTarget>,
    | 'target'
    | 'setTarget'
    | 'hosted'
    | 'busy'
    | 'record'
    | 'hostedAgentsEnabled'
    | 'devices'
    | 'meshHosts'
  > & { localOnly: string | null; terminalPilot?: boolean; checkDestinations?: () => void };
  disabled: boolean;
}) {
  const worker = run.devices.some(
    (device) => device.enrollmentId === run.target && device.enrollmentClass === 'ephemeral',
  );
  const Icon = run.hosted || worker ? Cloud : Monitor;
  return (
    <label className="flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2 text-xs text-text-secondary hover:bg-bg-tertiary focus-within:ring-2 focus-within:ring-accent/70">
      <Icon size={14} aria-hidden="true" className="shrink-0" />
      <span className="shrink-0">Run on</span>
      <select
        aria-label="Run on"
        className="chat-run-target min-w-0 max-w-60 cursor-pointer rounded-md bg-bg-elevated px-1.5 py-1 text-text-primary focus:outline-none disabled:cursor-default"
        value={run.target}
        disabled={disabled || run.busy || run.record !== undefined}
        onFocus={run.checkDestinations}
        onPointerDown={(event) => {
          if (event.currentTarget === document.activeElement) run.checkDestinations?.();
        }}
        onChange={(event) => run.setTarget(event.target.value)}
        title={
          run.record
            ? 'This chat stays on its destination. Start a new chat to change where it runs.'
            : run.devices.length > 0
              ? 'Choose where this chat runs. For a single job, keep This device and ask for the other computer by name.'
              : undefined
        }
      >
        <option value="local">
          {run.localOnly && !run.terminalPilot ? 'This device only' : 'This device'}
        </option>
        {(run.hostedAgentsEnabled || run.hosted) && (
          <option
            value={HOSTED_CHAT_TARGET}
            disabled={!run.hostedAgentsEnabled || (!!run.localOnly && !run.terminalPilot)}
          >
            {run.hostedAgentsEnabled ? 'Mezair Cloud Agents' : 'Mezair Cloud Agents (unavailable)'}
          </option>
        )}
        {run.devices.length > 0 && (
          <optgroup label="Your devices and workers">
            {run.devices.map((device) => {
              const host = run.meshHosts.find((row) => row.enrollmentId === device.enrollmentId);
              return (
                <option
                  disabled={
                    !!run.localOnly &&
                    !(run.terminalPilot && device.enrollmentClass === 'ephemeral')
                  }
                  key={device.enrollmentId}
                  value={device.enrollmentId}
                >
                  {device.enrollmentClass === 'ephemeral' && 'Your worker · '}
                  {device.displayName ?? 'Remote device'}
                  {device.worker
                    ? ` · ${workerStatusLabel(device.worker)}`
                    : host
                      ? ` · link ${host.state}`
                      : ' · status unknown'}
                </option>
              );
            })}
          </optgroup>
        )}
        {run.target !== 'local' &&
          !run.hosted &&
          !run.devices.some((device) => device.enrollmentId === run.target) && (
            <option value={run.target} disabled>
              {run.target === LOST_CHAT_TARGET
                ? run.busy
                  ? 'Remote chat disconnected'
                  : 'Choose destination'
                : 'Remote device unavailable'}
            </option>
          )}
      </select>
    </label>
  );
}
