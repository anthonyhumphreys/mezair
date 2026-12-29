import type { AgentProvider } from '../../../shared/types';

export const AGENT_PROVIDER_OPTIONS: Array<{
  id: AgentProvider;
  label: string;
  description: string;
}> = [
  {
    id: 'codex',
    label: 'Codex CLI',
    description: 'Local Codex login, tools, skills, and app-server sessions.',
  },
  {
    id: 'cursor',
    label: 'Grok Build',
    description: 'Models and agent tools through Grok Build or the legacy Cursor CLI.',
  },
  {
    id: 'claude',
    label: 'Claude Code',
    description: 'Your local Claude Code CLI, sign-in, and choice of Claude models.',
  },
  {
    id: 'devin',
    label: 'Devin CLI',
    description: 'Devin models and agent tools through the local Devin CLI.',
  },
  {
    id: 'muse',
    label: 'Muse Code',
    description: 'Chat through the local Muse Code CLI with your Meta subscription.',
  },
  {
    id: 'agy',
    label: 'Antigravity',
    description: 'Chat through the local Antigravity CLI.',
  },
  {
    id: 'openai',
    label: 'OpenAI API',
    description: 'Direct API-key route for app utilities and Codex sessions.',
  },
  {
    id: 'azure',
    label: 'Azure AI Foundry',
    description: 'Azure-hosted models registered through your Codex configuration.',
  },
  {
    id: 'llmgateway',
    label: 'LLMGateway',
    description: 'DevPass or pay-as-you-go models through one gateway connection.',
  },
];
