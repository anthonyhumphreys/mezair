import type { AgentProvider, AppSettings } from '../../../shared/types';

/**
 * Credential keys owned by each settings panel. Kept in a standalone module so
 * the registry and shell can map dirty keys → category without eagerly loading
 * the (lazy) category components.
 *
 * A panel's Test button saves only its own list before calling the backend
 * (ST2); the "Discard changes?" navigation guard discards only the active
 * category's list (ST5).
 */

export const PROVIDER_CREDENTIAL_KEYS = [
  'openaiApiKey',
  'llmGatewayApiKey',
  'llmGatewayBillingMode',
] as const satisfies ReadonlyArray<keyof AppSettings>;

export function providerTestKeys(provider: AgentProvider): ReadonlyArray<keyof AppSettings> {
  const keys: (keyof AppSettings)[] = [
    'llmProvider',
    'enabledLlmProviders',
    'openaiModel',
    'reasoningLevel',
  ];
  if (provider === 'openai') keys.push('openaiApiKey');
  if (provider === 'llmgateway') keys.push('llmGatewayApiKey', 'llmGatewayBillingMode');
  return keys;
}

export const AZURE_WORKER_CREDENTIAL_KEYS = [
  'foundryEndpoint',
  'foundryDeploymentName',
  'foundryApiVersion',
  'foundryApiKey',
] as const satisfies ReadonlyArray<keyof AppSettings>;

export const WORK_ITEM_CREDENTIAL_KEYS = [
  'workItemProvider',
  'workItemConnections',
  'activeWorkItemConnectionId',
  'adoOrganizationUrl',
  'adoProject',
  'adoTeam',
  'adoPat',
  'linearApiKey',
  'linearTeamId',
  'jiraHost',
  'jiraAuthMode',
  'jiraProject',
  'jiraBoardId',
  'jiraAcceptanceCriteriaField',
  'jiraEmail',
  'jiraApiToken',
  'githubHost',
  'githubOwner',
  'githubRepo',
  'githubToken',
] as const satisfies ReadonlyArray<keyof AppSettings>;

export const DOCS_CREDENTIAL_KEYS = [
  'docsProvider',
  'confluenceBaseUrl',
  'confluenceSpaceKey',
  'confluencePat',
  'notionDatabaseId',
] as const satisfies ReadonlyArray<keyof AppSettings>;

export const GIT_CREDENTIAL_KEYS = [
  'adoOrganizationUrl',
  'adoPat',
] as const satisfies ReadonlyArray<keyof AppSettings>;
