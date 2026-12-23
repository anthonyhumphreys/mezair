import { MESH_MACHINE_PROTOCOL_VERSION } from '../../cloud/contract/machine';
import type { DeviceSummary } from '../../cloud/contract/auth';
import type { DevicePresenceEntry } from '../../cloud/contract/companion';
import { isLinkLocalIPv4 } from '../../cloud/contract/machine-route-policy';
import { listMeshMachineHosts, type AccountConnection } from './mezair-account';
import { saveAccountConnection } from './mezair-api';
import {
  getMeshMachineSession,
  meshMachineRouteCandidates,
  MeshMachineRequestError,
} from './mesh-session';

export type DialOutcome =
  | 'offline'
  | 'ready'
  | 'approval-required'
  | 'denied'
  | 'protocol-mismatch'
  | 'companion-update-required'
  | 'socket-unavailable'
  | 'save-failed'
  | 'route-unavailable'
  | 'authorization-unavailable';

export interface DialedHost {
  enrollmentId: string;
  displayName: string;
  outcome: DialOutcome;
}

export function isTemporaryPairing(baseUrl: string): boolean {
  try {
    return isLinkLocalIPv4(new URL(baseUrl).hostname);
  } catch {
    return false;
  }
}

/** Informational only. The roster cannot grant access or supply a dial target. */
export function otherAccountDevices(
  self: string,
  devices: DeviceSummary[],
  presence: DevicePresenceEntry[] = [],
) {
  const status = new Map(presence.map((entry) => [entry.enrollmentId, entry]));
  return devices
    .filter(
      (device) =>
        !device.self &&
        device.enrollmentId !== self &&
        !status.get(device.enrollmentId)?.self &&
        !device.revoked &&
        device.trustState !== 'revoked' &&
        device.enrollmentClass !== 'ephemeral',
    )
    .map(({ enrollmentId, displayName, trustState }) => ({
      enrollmentId,
      displayName: displayName?.trim() || undefined,
      detail:
        trustState === 'pending'
          ? 'Waiting for device trust'
          : status.get(enrollmentId)?.online
            ? 'Online in Sync · Mesh unavailable'
            : status.has(enrollmentId)
              ? 'Offline in Sync'
              : 'Registered · Mesh unavailable',
    }));
}

export function needsDiscoveryRetry(hosts: DialedHost[]): boolean {
  return (
    hosts.length === 0 ||
    hosts.some((host) => host.outcome === 'approval-required') ||
    (!hosts.some((host) => host.outcome === 'ready') &&
      hosts.some(
        (host) =>
          host.outcome === 'offline' ||
          host.outcome === 'route-unavailable' ||
          host.outcome === 'socket-unavailable',
      ))
  );
}

/**
 * Discovers hosts through the HTTPS broker, then verifies a ticket-bound direct
 * session. It deliberately never probes a companion REST endpoint with the
 * account bearer; account credentials are used only for broker discovery and
 * admission-ticket issuance.
 */
export async function dialAccountHosts(
  account: AccountConnection,
  signal: AbortSignal,
): Promise<DialedHost[]> {
  const hosts = await listMeshMachineHosts(signal);
  const results: DialedHost[] = [];
  for (const host of hosts) {
    if (signal.aborted) break;
    if (host.enrollmentId === account.session.enrollmentId) continue;
    const displayName = `Mezair host ${host.machineId.slice(0, 8)}`;
    // "online" tracks the Sync socket. Direct Mesh routes have their own expiry.
    if (
      host.protocolVersion !== MESH_MACHINE_PROTOCOL_VERSION ||
      !host.capabilities.includes('machine.session/2') ||
      !host.capabilities.includes('machine.stream/1') ||
      !host.operations.includes('read.snapshot')
    ) {
      results.push({
        enrollmentId: host.enrollmentId,
        displayName,
        outcome: 'protocol-mismatch',
      });
      continue;
    }
    if (meshMachineRouteCandidates(host).length === 0) {
      results.push({
        enrollmentId: host.enrollmentId,
        displayName,
        outcome: host.online ? 'route-unavailable' : 'offline',
      });
      continue;
    }
    let routeUrl: string;
    try {
      const session = await getMeshMachineSession(host.enrollmentId);
      if (signal.aborted) break;
      routeUrl = session.route.url;
    } catch (error) {
      if (signal.aborted) break;
      const code =
        error instanceof MeshMachineRequestError ? error.code : 'machine-route-unavailable';
      results.push({ enrollmentId: host.enrollmentId, displayName, outcome: dialFailure(code) });
      continue;
    }
    try {
      await saveAccountConnection(
        {
          id: `acct:${host.enrollmentId}`,
          baseUrl: routeUrl,
          deviceName: displayName,
          enrollmentId: host.enrollmentId,
          requiresHostApproval: false,
        },
        signal,
      );
      if (signal.aborted) break;
      results.push({ enrollmentId: host.enrollmentId, displayName, outcome: 'ready' });
    } catch {
      if (signal.aborted) break;
      results.push({ enrollmentId: host.enrollmentId, displayName, outcome: 'save-failed' });
    }
  }
  return results;
}

function dialFailure(code: string): DialOutcome {
  switch (code) {
    case 'approval-required':
      return 'approval-required';
    case 'device-denied':
      return 'denied';
    case 'companion-update-required':
      return 'companion-update-required';
    case 'machine-socket-error':
    case 'machine-session-closed':
    case 'machine-session-timeout':
    case 'machine-send-failed':
      return 'socket-unavailable';
    case 'machine-protocol-upgrade-required':
    case 'machine-protocol-mismatch':
      return 'protocol-mismatch';
    case 'machine-route-unavailable':
    case 'route-unavailable':
    case 'machine-route-timeout':
    case 'Network request failed':
      return 'route-unavailable';
    default:
      return 'authorization-unavailable';
  }
}

export function hostGuidance(outcome: DialOutcome): string {
  switch (outcome) {
    case 'approval-required':
      return 'On your Mac, open Settings → Devices & local setup → Account device access. Choose View, Approve or Control for this phone. Stay signed in and tap Refresh devices.';
    case 'offline':
      return 'Open Mezair on this Mac, then refresh devices.';
    case 'denied':
      return 'Access denied. On your Mac, open Settings → Devices & local setup → Account device access to change it.';
    case 'protocol-mismatch':
      return 'Update Mezair on this Mac to connect over Mesh.';
    case 'companion-update-required':
      return 'Update Mezair Companion on this device to connect. You can stay signed in.';
    case 'socket-unavailable':
      return 'Mac found, but the live connection failed. Stay signed in and tap Refresh devices to retry.';
    case 'save-failed':
      return 'Companion reached this Mac but couldn’t save the connection securely. Unlock this device and tap Refresh devices.';
    case 'route-unavailable':
      return 'Mac unreachable. Check your network and allow local network access for Mezair.';
    case 'authorization-unavailable':
      return 'Mezair couldn’t verify the connection to this Mac. Check Sync & Mesh on the Mac, then tap Refresh devices.';
    case 'ready':
      return 'Encrypted Mesh connection ready';
  }
}

export const noHostsMessage =
  'Waiting for a Mac to share a Mesh connection. On your Mac, check device trust in Sync & Mesh, then refresh devices here.';
