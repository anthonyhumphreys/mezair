import type { AgentProvider } from '../../shared/types.js';
import type { ChatDelegationDestination } from '../../shared/chat-delegation.js';
import type { AgentToolSessionContext } from '../agent-tools/dispatch.js';
import { supportsRemoteWorkflowProvider } from '../../shared/workflow-target.js';
import { getSettings } from './settings.service.js';
import { getCodexSessionModel } from './codex-session.service.js';
import { discoverLocalAgentProviders } from './local-agent-providers.service.js';
import { getCloudAgentSettings } from './cloud-agent-settings.service.js';
import { localIOSSimulatorAvailable } from './mesh-device-tools.js';
import {
  getRuntimeStatus,
  meshDiscoveryScopeKey,
  prepareMeshRequest,
  listDevices,
  listCloudEnvironments,
  listCloudProviderConnections,
} from './sync-runtime.service.js';

export interface DelegationCapabilities {
  providers: Array<{
    id: AgentProvider;
    localAvailable: boolean;
    defaultModel: string;
    models: Array<{ id: string; label: string }>;
  }>;
  destinations: ChatDelegationDestination[];
  notices: string[];
}

/** Only returns public capability metadata, never configuration or credentials. */
export async function discoverDelegationCapabilities(
  ctx: AgentToolSessionContext,
  scope: 'local' | 'all' = 'all',
): Promise<DelegationCapabilities> {
  const [discovered, simulator] = await Promise.all([
    discoverLocalAgentProviders(),
    localIOSSimulatorAvailable(),
  ]);
  const providers = discovered.map((provider): DelegationCapabilities['providers'][number] => {
    const defaultModel =
      provider.id === ctx.provider
        ? (getCodexSessionModel(ctx.sessionId) ?? getSettings().openaiModel)
        : provider.defaultModel;
    const models = [...provider.models];
    if (defaultModel && !models.some((m) => m.id === defaultModel))
      models.unshift({ id: defaultModel, label: defaultModel });
    return { ...provider, defaultModel, models };
  });
  const destinations: ChatDelegationDestination[] = [
    {
      id: 'local',
      label: 'This device',
      target: { kind: 'local' },
      os: process.platform,
      arch: process.arch,
      capabilities: ['shared-checkout', ...(simulator ? ['ios-simulator'] : [])],
      providers: providers.filter((p) => p.localAvailable).map((p) => p.id),
      state: 'local',
    },
  ];
  const notices: string[] = [];
  if (scope === 'local') return { providers, destinations, notices };
  const runtime = getRuntimeStatus();
  if (
    runtime.credentialIssue ||
    runtime.sessionExpired ||
    runtime.syncEnabled === false ||
    runtime.recovering ||
    runtime.auth.state !== 'signed-in' ||
    runtime.backendIdentityReviewRequired
  ) {
    if (runtime.credentialIssue === 'locked')
      notices.push('Unlock this device’s vault in Sync & Mesh.');
    notices.push(
      'Fleet and cloud delegation need a connected Mesh account and trusted destinations.',
    );
    return { providers, destinations, notices };
  }
  // An enrolled account can have an expired access token while the refresh
  // service is unavailable. Local providers remain usable throughout.
  const reconnecting = () => ({
    providers,
    destinations,
    notices: ['Sync is reconnecting. Local delegation is available.'],
  });
  try {
    await prepareMeshRequest();
  } catch {
    return reconnecting();
  }
  const key = meshDiscoveryScopeKey();
  if (!key) return reconnecting();
  const [devices, environments] = await Promise.allSettled([
    listDevices(true),
    listCloudEnvironments(false),
  ]);
  if (key !== meshDiscoveryScopeKey()) return reconnecting();
  const remoteProviders = providers.map((p) => p.id).filter(supportsRemoteWorkflowProvider);
  if (devices.status === 'fulfilled') {
    for (const device of devices.value.devices) {
      if (device.revoked || device.enrollmentClass === 'ephemeral') continue;
      if (device.self) {
        if (device.displayName) destinations[0].deviceName = device.displayName;
        continue;
      }
      if (device.trustState !== 'trusted') continue;
      const host = runtime.meshHosts.find((h) => h.enrollmentId === device.enrollmentId);
      const worker = device.worker;
      const capabilities = [
        ...(worker?.capabilities ?? []),
        ...(host?.capabilities.filter((c) => c.startsWith('provider:')) ?? []),
      ];
      destinations.push({
        id: `device:${device.enrollmentId}`,
        label: device.displayName || 'Trusted device',
        deviceName: device.displayName,
        os: worker?.os,
        arch: worker?.arch,
        memoryMb: worker?.memoryMb,
        connectionState: host?.state,
        workerState: worker?.state,
        target: { kind: 'device', enrollmentId: device.enrollmentId },
        capabilities,
        providers: remoteProviders.filter(
          (p) =>
            !capabilities.some((c) => c.startsWith('provider:')) ||
            capabilities.includes(`provider:${p}`),
        ),
        state: worker?.state ?? 'unknown',
      });
    }
  } else notices.push('Could not refresh fleet capabilities. Check your Mesh connection.');
  const cloud = getCloudAgentSettings();
  const cloudProviders = remoteProviders.filter((p) =>
    cloud.providers.some((c) => c.provider === p && c.enabled && (p === 'codex' || c.connected)),
  );
  if (environments.status === 'fulfilled') {
    for (const environment of environments.value.environments) {
      if (
        environment.provider === 'mezair-managed' ||
        !['enrolled', 'running', 'suspended'].includes(environment.state)
      )
        continue;
      destinations.push({
        id: `environment:${environment.environmentId}`,
        label: `${environment.provider} · ${environment.environmentId}`,
        target: { kind: 'existing-environment', environmentId: environment.environmentId },
        capabilities: ['isolated-checkout'],
        providers: cloudProviders,
        state: environment.state,
      });
    }
  } else notices.push('Could not refresh cloud environments. Check your Mesh connection.');
  let connections: ReturnType<typeof listCloudProviderConnections> = [];
  try {
    connections = listCloudProviderConnections();
  } catch {
    notices.push('Cloud provider connections are unavailable.');
  }
  for (const connection of connections) {
    destinations.push({
      id: `cloud:${connection.id}`,
      label: connection.displayName || connection.provider,
      target: {
        kind: 'provisioned-environment',
        provider: connection.provider,
        connectionId: connection.id,
        ttlSeconds: 1800,
      },
      capabilities: ['isolated-checkout', 'temporary-environment'],
      providers: cloudProviders,
      state: 'provision-on-approval',
    });
  }
  notices.push(
    'Keep implementation in this chat. Delegate each requested test or simulator job separately. Match deviceName, including this device. Worker state controls placement. A direct connection alone does not authorize jobs. A worker with unknown status needs a live check at submission.',
    'Remote jobs need the intended clean commit available on the worker. A dependency passes only its report. Never treat results for an earlier commit as testing new edits. Report the tested commit, commands and results. Remote workflows support Codex, OpenAI and Azure.',
  );
  return { providers, destinations, notices };
}
