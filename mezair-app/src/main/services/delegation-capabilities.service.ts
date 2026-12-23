import type { AgentProvider } from '../../shared/types.js';
import type { ChatDelegationDestination } from '../../shared/chat-delegation.js';
import type { AgentToolSessionContext } from '../agent-tools/dispatch.js';
import { supportsRemoteWorkflowProvider } from '../../shared/workflow-target.js';
import { getSettings } from './settings.service.js';
import { getCodexSessionModel } from './codex-session.service.js';
import { discoverLocalAgentProviders } from './local-agent-providers.service.js';
import { getCloudAgentSettings } from './cloud-agent-settings.service.js';
import {
  getRuntimeStatus,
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
): Promise<DelegationCapabilities> {
  const discovered = await discoverLocalAgentProviders();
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
      capabilities: ['shared-checkout'],
      providers: providers.filter((p) => p.localAvailable).map((p) => p.id),
      state: 'local',
    },
  ];
  const notices: string[] = [];
  const runtime = getRuntimeStatus();
  if (runtime.auth.state !== 'signed-in' || runtime.backendIdentityReviewRequired) {
    notices.push(
      'Fleet and cloud delegation need a connected Mesh account and trusted destinations.',
    );
    return { providers, destinations, notices };
  }
  const [devices, environments] = await Promise.allSettled([
    listDevices(),
    listCloudEnvironments(false),
  ]);
  const remoteProviders = providers.map((p) => p.id).filter(supportsRemoteWorkflowProvider);
  if (devices.status === 'fulfilled') {
    for (const device of devices.value.devices) {
      if (device.self || device.revoked || device.trustState !== 'trusted') continue;
      const host = runtime.meshHosts.find((h) => h.enrollmentId === device.enrollmentId);
      const capabilities = host?.capabilities ?? [];
      destinations.push({
        id: `device:${device.enrollmentId}`,
        label: device.displayName || 'Trusted device',
        target: { kind: 'device', enrollmentId: device.enrollmentId },
        capabilities,
        providers: remoteProviders.filter(
          (p) =>
            !capabilities.some((c) => c.startsWith('provider:')) ||
            capabilities.includes(`provider:${p}`),
        ),
        state: host?.state ?? 'unknown',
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
  for (const connection of listCloudProviderConnections()) {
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
    'Remote jobs use committed snapshots. Dependencies pass reports, not code changes. Remote workflow providers: Codex, OpenAI and Azure.',
  );
  return { providers, destinations, notices };
}
