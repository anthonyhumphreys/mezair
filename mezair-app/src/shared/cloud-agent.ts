import type { AgentProvider } from './types.js';

export type CloudAgentConnectionProvider = 'cursor' | 'devin';
export type CloudAgentConnectionState =
  'connected' | 'disconnected' | 'locked' | 'expired' | 'connecting';

export interface CloudAgentProviderStatus {
  provider: AgentProvider;
  enabled: boolean;
  connected: boolean;
  connectionState: CloudAgentConnectionState;
  detail?: string;
  /** Main has validated the actual source options for Codex credential grants. */
  codexAuth?: { hostLogin: boolean; savedApiKey: boolean };
}

export interface CloudAgentSettingsSnapshot {
  /** Whether Mezair-operated Cloud Agents are currently available on this install. */
  mezairCloudAgentsEnabled: boolean;
  providers: CloudAgentProviderStatus[];
}

export interface CloudAgentConnectionResult {
  snapshot: CloudAgentSettingsSnapshot;
  error?: string;
}
