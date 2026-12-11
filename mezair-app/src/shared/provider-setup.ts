import type { AgentProvider } from './types';

/** Local evidence only. Never present a detected CLI or key as a paid live test. */
export type ProviderSetup =
  | 'installed'
  | 'signed-in'
  | 'configured'
  | 'missing-cli'
  | 'sign-in'
  | 'missing-key'
  | 'needs-model'
  | 'needs-foundry'
  | 'locked'
  | 'unknown';

export function providerSetupHint(provider: AgentProvider, status: ProviderSetup): string | null {
  switch (status) {
    case 'missing-cli':
      if (provider === 'cursor') return 'Install Grok Build CLI or the legacy Cursor CLI.';
      return 'Install the CLI, then check again.';
    case 'sign-in':
      if (provider === 'codex') return 'Run codex login in a terminal, then check again.';
      if (provider === 'devin') return 'Sign in with Devin or run devin auth login.';
      return 'Sign in with Claude Code or run claude auth login.';
    case 'missing-key':
      return provider === 'llmgateway'
        ? 'Connect LLMGateway or add an API key.'
        : 'Add your OpenAI API key.';
    case 'needs-model':
      return 'Select a model in Model & reasoning.';
    case 'needs-foundry':
      return 'Check your Codex configuration and Azure API key.';
    case 'locked':
      return 'Unlock credential storage on this device.';
    case 'unknown':
      return 'Could not check setup. Check the provider in AI connections.';
    default:
      return null;
  }
}

/** Never send a raw CLI error, response body or environment value to the UI or logs. */
export function providerTestFailure(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  if (/quota|insufficient[_ -]credits|usage limit/i.test(message))
    return 'The provider reported a usage limit. Check your plan before testing again.';
  if (/rate.limit|429/i.test(message)) return 'Too many requests. Wait before testing again.';
  if (/ENOENT|not installed|command not found/i.test(message))
    return 'Install the provider CLI and check its path.';
  if (/unauthorized|authentication|login|sign.in|api.key|401|403/i.test(message))
    return 'Check the provider sign-in or API key, then test again.';
  if (/timeout|timed out|network|ENOTFOUND|ECONN/i.test(message))
    return 'The provider did not respond. Check your connection and try again.';
  return 'The provider test failed. Check the selected model and account access.';
}
