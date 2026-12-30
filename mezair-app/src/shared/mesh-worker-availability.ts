import type { MeshWorkerPresence } from '../../cloud/contract/companion.js';

// Direct Companion connectivity and permission to execute work are independent.
// Older servers have no worker view. Leave their availability to job placement.
export function workerUnavailableReason(
  state: MeshWorkerPresence['state'] | undefined,
): string | null {
  switch (state) {
    case 'disabled':
      return 'On the destination, open Settings → Sync & Mesh and allow this device to run Mesh jobs. Check that this computer is allowed as a source.';
    case 'offline':
      return 'The Mesh worker is offline. Open Mezair on the destination and unlock its vault if prompted.';
    case 'starting':
      return 'The Mesh worker is connecting. Give it a moment, then refresh.';
    default:
      return null;
  }
}

export function workerStatusLabel(worker: MeshWorkerPresence): string {
  if (worker.state === 'disabled') return 'Jobs off';
  if (worker.state === 'offline') return 'Worker offline';
  if (worker.state === 'starting') return 'Connecting';
  const os = worker.os && { darwin: 'macOS', win32: 'Windows', linux: 'Linux' }[worker.os];
  return os ? `Ready · ${os}` : 'Ready';
}
