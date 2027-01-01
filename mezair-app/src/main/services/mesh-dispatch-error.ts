import { BackendRpcError } from './sync-backend-client.service.js';

/** Explain a rejected remote dispatch without echoing arbitrary backend text. */
export function describeMeshDispatchError(error: unknown): string {
  if (!(error instanceof BackendRpcError)) {
    return error instanceof Error ? error.message : String(error);
  }
  if (error.code === 'conflict' && error.details?.reason === 'target-not-live')
    return 'The Mesh worker is offline. Open Mezair or start the daemon on the destination and wait for it to connect.';
  if (error.code !== 'forbidden') return error.message;

  switch (error.details?.['reason']) {
    case 'target-not-eligible':
      return 'On the destination, enable the worker in Settings → Sync & Mesh → “Allow this device to run Mesh jobs” or run “mezair-daemon worker on” and restart the daemon. Check that its policy allows jobs from this device.';
    case 'job-source-changed':
      return 'This job no longer matches the original device or its saved key. Check the destination before starting another job.';
    case 'source-not-allowed':
      return 'The target worker does not allow jobs from this device. Check its Mesh worker policy.';
    case 'worker-policy-required':
    case 'jobs-not-allowed':
      return 'The target device has not enabled Mesh jobs. Enable its worker and run the daemon.';
    case 'worker-revoked':
      return 'The target worker has been revoked. Enroll a new device before sending jobs to it.';
    case 'billing-unavailable':
    case 'preview-ended':
    case 'subscription-required':
      return 'This backend still restricts Mesh by subscription. Update the backend to use free Sync and Mesh.';
    case 'device-limit-exceeded':
      return 'This account exceeds its device limit. Review enrolled devices in Sync settings.';
    case 'fair-use-restricted':
      return 'Mesh jobs are temporarily restricted. Check the account notice in Sync settings.';
    case 'account-deleted':
      return 'This account is no longer active on the backend.';
    default:
      return 'The backend refused this Mesh dispatch. Check Hosted access and the target device’s worker status.';
  }
}
