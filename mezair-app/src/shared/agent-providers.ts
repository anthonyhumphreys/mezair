import type { AgentProvider } from './types.js';

export const AGENT_PROVIDERS = [
  'codex',
  'openai',
  'azure',
  'cursor',
  'devin',
  'claude',
  'agy',
  'llmgateway',
] as const satisfies readonly AgentProvider[];

/** Providers eligible to run a delegated worker. */
export const WORKER_AGENT_PROVIDERS: readonly AgentProvider[] = AGENT_PROVIDERS.filter(
  (provider) => provider !== 'agy',
);

export function isAgentProvider(value: unknown): value is AgentProvider {
  return typeof value === 'string' && AGENT_PROVIDERS.some((provider) => provider === value);
}

/** Providers using the agent-client control path (Claude uses an internal SDK adapter). */
export const ACP_AGENT_PROVIDERS = ['cursor', 'devin', 'claude', 'agy'] as const;
export type AcpAgentProvider = (typeof ACP_AGENT_PROVIDERS)[number];

export function isAcpAgentProvider(
  provider: AgentProvider | undefined,
): provider is AcpAgentProvider {
  return ACP_AGENT_PROVIDERS.includes(provider as AcpAgentProvider);
}

/** User-facing agent name for a session provider (desktop and companion share it). */
export function agentProviderLabel(provider: AgentProvider | undefined): string | null {
  if (!provider) return null;
  if (provider === 'claude') return 'Claude Code';
  if (provider === 'cursor') return 'Grok Build';
  if (provider === 'devin') return 'Devin';
  if (provider === 'agy') return 'Antigravity';
  return 'Codex';
}
