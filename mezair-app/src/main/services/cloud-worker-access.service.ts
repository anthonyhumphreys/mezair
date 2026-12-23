import type { DeviceSummary } from '../../../cloud/contract/auth.js';
import {
  isCustomerEnvironmentProvider,
  type EnvironmentGetResult,
} from '../../../cloud/contract/environment.js';
import type { SyncScope } from '../../shared/sync-mesh.js';
import { getDb } from '../db/database.js';
import { rpc } from './sync-backend-client.service.js';

/**
 * Execution-only authority. An ephemeral enrollment cannot become a trusted
 * Sync device. Only the desktop that issued its code and actually created
 * the sandbox can offer it for interactive work. Never promote its key.
 */
export function customerWorkerReceipt(
  scope: SyncScope,
  device: DeviceSummary,
  now = Date.now(),
): boolean {
  if (
    device.enrollmentClass !== 'ephemeral' ||
    device.revoked ||
    device.issuedBySelf !== true ||
    !isCustomerEnvironmentProvider(device.provider) ||
    !device.environmentId ||
    !(Date.parse(device.enrollmentExpiresAt ?? '') > now)
  )
    return false;
  const receipt = getDb()
    .prepare(
      `SELECT expires_at FROM cloud_environments
    WHERE backend_id=? AND account_id=? AND environment_id=? AND provider=?
    AND connection_id IS NOT NULL AND handle_json IS NOT NULL
    AND state IN ('provisioning','enrolled','running')`,
    )
    .get(scope.backendId, scope.accountId, device.environmentId, device.provider) as
    { expires_at: string } | undefined;
  return !!receipt && Date.parse(receipt.expires_at) > now;
}

export async function verifyCustomerWorker(
  scope: SyncScope,
  device: DeviceSummary,
  ctx: { apiUrl: string; accessToken: string },
): Promise<boolean> {
  if (!customerWorkerReceipt(scope, device)) return false;
  const {
    result: { environment },
  } = await rpc<EnvironmentGetResult>(
    { apiUrl: ctx.apiUrl },
    'environment.get',
    { environmentId: device.environmentId },
    ctx.accessToken,
  );
  return (
    environment?.environmentId === device.environmentId &&
    environment.provider === device.provider &&
    environment.enrollmentId === device.enrollmentId &&
    ['enrolled', 'running'].includes(environment.state) &&
    !environment.reapRequestedAt &&
    !environment.reapedAt &&
    Date.parse(environment.expiresAt ?? '') > Date.now() &&
    customerWorkerReceipt(scope, device)
  );
}
