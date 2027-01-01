import type { JobGetResult } from '../../../cloud/contract/jobs.js';
import type { SyncScope } from '../../shared/sync-mesh.js';
import { taskKeyFor, unsealTaskResult } from './sync-keyring.service.js';

export function openAttemptResult(
  scope: SyncScope,
  { job, attempts }: JobGetResult,
): Record<string, unknown> | undefined {
  const attempt = [...attempts]
    .reverse()
    .find(
      (item) => item.state === job.state && (item.jobId === undefined || item.jobId === job.id),
    );
  if (!attempt?.sealedResult) return;
  const key = taskKeyFor(scope, job.id) ?? taskKeyFor(scope, `req:${job.requestId}`);
  if (!key) return;
  const opened = unsealTaskResult(scope, job.id, attempt.id, key, attempt.sealedResult);
  if (typeof opened === 'object' && opened !== null && !Array.isArray(opened))
    return opened as Record<string, unknown>;
}

// Older saved turns collapsed unknown outcomes into failed with this exact notice.
export const UNKNOWN_TURN_FAILURE =
  'The worker stopped reporting. Check the remote workspace before repeating this task.';

export const UNREADABLE_TURN_FAILURE =
  'The worker finished, but this device could not open the encrypted reply. Check Sync and the remote workspace before repeating the task.';

// Never interpolate worker logs or coordinator text. Paths, prompts and
// provider diagnostics can be embedded in either, including legacy reports.
export function remoteFailure(
  scope: SyncScope | undefined,
  result: JobGetResult,
  kind: 'prepare' | 'turn' | 'task' = 'turn',
): string {
  if (result.job.state === 'unknown-outcome') return UNKNOWN_TURN_FAILURE;
  if (result.job.stateReason === 'queue-deadline')
    return 'No worker picked up the task in time. Reconnect the worker and check that it accepts jobs.';
  let reason: unknown;
  try {
    if (scope) reason = openAttemptResult(scope, result)?.['error'];
  } catch {
    // The failure itself is still known when private detail cannot be opened.
  }
  if (typeof reason === 'string') {
    if (reason.startsWith('ios-simulator-unavailable'))
      return 'The selected Mac no longer has an available iOS Simulator. Check Xcode and reconnect the worker.';
    if (
      reason.startsWith('mapped-checkout-diverged') ||
      reason.startsWith('provider-session-checkout-')
    )
      return 'The worker checkout changed. Check its mapping and commit before starting a new chat.';
    if (
      reason.startsWith('Could not transfer the reviewed checkout') ||
      reason.startsWith('managed-checkout-pin-mismatch')
    )
      return 'The worker could not verify the selected commits. Keep the original desktop online through setup and start a new chat.';
    if (reason.startsWith('clone failed for ') || reason.startsWith('workspace-not-prepared'))
      return 'The worker could not open the pinned commit. On the destination, check Git access and the checkout under Settings → Sync & Mesh. Make sure the source commit is available on its origin.';
    if (
      reason.startsWith('definition-not-converged') ||
      reason.startsWith('task-workspace-definition-conflicts') ||
      reason.startsWith('workspace not replicated')
    )
      return 'The workspace has not finished syncing. Check Sync on both devices and try again.';
    if (reason.startsWith('bootstrap-approval'))
      return 'Workspace setup needed approval. Start a new chat when you can review the request.';
    if (reason.startsWith('bootstrap-'))
      return 'Workspace setup stopped. Check the bootstrap steps and worker permissions before trying again.';
    if (reason.startsWith('provider-cli-unavailable') || reason.startsWith('provider-spawn-failed'))
      return 'The worker could not start the provider CLI. Check its installation on the worker.';
    if (reason.startsWith('provider-') && reason.includes('grant-'))
      return 'The worker could not use the selected credential. Check the connection and review credentials in Chat setup.';
    if (reason === 'provider-turn-failed')
      return 'The provider stopped before returning an answer. Check its sign-in and usage limits on the worker.';
  }
  if (kind === 'task')
    return 'The remote task failed. Check the worker in Settings → Sync & Mesh → Mesh jobs before trying again.';
  return kind === 'prepare'
    ? 'The worker could not prepare this workspace. Check the repository mapping and worker settings.'
    : 'The remote turn failed. Check worker activity before trying again.';
}
