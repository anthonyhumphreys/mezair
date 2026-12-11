import { MODEL_PROVIDER_LABELS } from '../../utils/model-picker';
import type { CloudAgentProviderStatus } from '../../../shared/cloud-agent';
import type { RemoteCredentialChoice } from '../../../shared/remote-chat';
import type { AgentProvider } from '../../../shared/types';

export const HOSTED_CHAT_TARGET = 'mezair-hosted-cloud';
export const LOST_CHAT_TARGET = 'unavailable-remote';

export function invalidateDestination(current: string): string {
  return current === 'local' ? current : LOST_CHAT_TARGET;
}

export interface HostedAvailability {
  maxTtlSeconds: number;
  maxConcurrent: number;
  availableSlots?: number;
}

export function remoteDestinationError(input: {
  target: string;
  trusted: boolean;
  hostedEnabled: boolean;
  limits: HostedAvailability | 'unavailable' | undefined;
  provider: AgentProvider;
  codexAuth?: CloudAgentProviderStatus['codexAuth'];
  credential: RemoteCredentialChoice;
  retry: boolean;
}): string | null {
  if (input.target === 'local') return null;
  if (input.target === LOST_CHAT_TARGET)
    return 'The remote connection changed. Reconnect Sync or choose a destination in Chat setup. Your draft is still here.';
  if (input.target === HOSTED_CHAT_TARGET) {
    if (!input.hostedEnabled)
      return 'Mezair Cloud Agents are unavailable. Choose another destination in Chat setup.';
    if (!input.limits) return 'Checking Mezair Cloud access…';
    if (input.limits === 'unavailable')
      return 'Could not verify Mezair Cloud access. Check your Sync connection or choose another destination.';
    if (!input.retry && input.limits.availableSlots === 0)
      return 'All Mezair Cloud sessions are in use. End a session or wait for an idle worker to pause.';
  } else if (!input.trusted) {
    return 'This destination is no longer in the trusted device list. Check Sync or choose another device.';
  }
  if (input.provider === 'codex') {
    if (input.credential === 'codex-host-auth' && !input.codexAuth?.hostLogin)
      return 'Your Codex login cannot be transferred. Choose sign-in on the destination or a saved API key.';
    if (input.credential === 'openai-api-key' && !input.codexAuth?.savedApiKey)
      return 'Save an OpenAI API key in AI connections or choose another sign-in method.';
  }
  return null;
}

export function workerProviderLabel(
  provider: AgentProvider,
  credential?: RemoteCredentialChoice,
): string {
  if (provider === 'cursor' && credential === 'cloud-provider') return 'Legacy Cursor SDK';
  return MODEL_PROVIDER_LABELS[provider];
}

/** A device's local login and an interactive code never export source credentials. */
export function grantDescription(
  choice: RemoteCredentialChoice,
  providerName: string,
): string | null {
  switch (choice) {
    case 'cloud-provider':
      return 'the saved ' + providerName + ' credential';
    case 'codex-host-auth':
      return 'my Codex login from this device';
    case 'openai-api-key':
      return 'my saved OpenAI API key';
    default:
      return null;
  }
}

export function workerCredential(
  hosted: boolean,
  provider: AgentProvider,
  choice: RemoteCredentialChoice,
): RemoteCredentialChoice {
  if (provider === 'codex') return choice;
  return hosted ? 'cloud-provider' : 'target-local';
}
