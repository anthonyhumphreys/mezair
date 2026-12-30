import type {
  ChatDelegationDestination,
  ChatDelegationTaskInput,
} from '../../shared/chat-delegation.js';
import { workerUnavailableReason } from '../../shared/mesh-worker-availability.js';
import { AgentToolError } from '../agent-tools/dispatch.js';

function deviceWords(value: string): string {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\.local\.?$/, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Only match a name inside the trusted, discovered roster. Prefer complete
 * names and permit a unique multi-word suffix such as "MacBook Air". Never
 * resolve an ID which disappeared to a new enrollment with a similar name. */
function namedDevice(
  destinations: ChatDelegationDestination[],
  requested: string,
): ChatDelegationDestination | undefined {
  if (requested.includes(':')) return undefined;
  const name = deviceWords(requested);
  if (!name) return undefined;
  if (name === 'this device') return destinations.find((d) => d.target.kind === 'local');
  const devices = destinations.filter(
    (d) => (d.target.kind === 'device' || d.target.kind === 'local') && d.deviceName,
  );
  let matches = devices.filter((d) => deviceWords(d.deviceName!) === name);
  if (!matches.length && name.includes(' '))
    matches = devices.filter((d) => deviceWords(d.deviceName!).endsWith(' ' + name));
  if (matches.length > 1)
    throw new AgentToolError(
      'More than one device matches this name. Ask which device to use and select its discovered ID.',
      'invalid-params',
    );
  return matches[0];
}

export function resolveDelegationDestination(
  destinations: ChatDelegationDestination[],
  task: Pick<ChatDelegationTaskInput, 'destinationId' | 'workload' | 'name'>,
): ChatDelegationDestination {
  const destination =
    destinations.find((d) => d.id === task.destinationId) ??
    namedDevice(destinations, task.destinationId);
  if (!destination)
    throw new AgentToolError(
      `No trusted destination matches ${task.name}. Discover devices again and check Sync & Mesh.`,
      'unavailable',
    );
  const { target, capabilities, workerState } = destination;
  if (target.kind === 'device') {
    const reason = workerUnavailableReason(workerState);
    if (reason) throw new AgentToolError(`${destination.label} — ${reason}`, 'unavailable');
    if (workerState === 'ready' && !capabilities.includes('workflow-node'))
      throw new AgentToolError(
        `${destination.label} cannot run delegated tasks. Update Mezair on that device.`,
        'unavailable',
      );
  }
  if (task.workload === 'ios-simulator') {
    if (
      (target.kind !== 'local' && target.kind !== 'device') ||
      destination.os !== 'darwin' ||
      !capabilities.includes('ios-simulator')
    )
      throw new AgentToolError(
        `${destination.label} has no confirmed iOS Simulator. Check Xcode and an installed iOS runtime, then reconnect the worker.`,
        'unavailable',
      );
    if (target.kind === 'device')
      return {
        ...destination,
        target: {
          ...target,
          requirements: { os: 'darwin', capabilities: ['workflow-node', 'ios-simulator'] },
        },
      };
  }
  return destination;
}
