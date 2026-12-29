import { isLocalChatOnlyProvider, isAcpAgentProvider, isAgentProvider } from './agent-providers.js';
import { DEFAULT_CODEX_MODEL, isReasoningEffort } from './codex-models.js';
import type { AgentProvider, AppSettings, ReasoningEffort } from './types.js';

/** The model a thread runs on. Threads from before this was recorded only know their provider. */
export interface ThreadModelSelection {
  provider: AgentProvider;
  model?: string;
  reasoningEffort?: ReasoningEffort;
}

type DefaultModelSettings = Pick<AppSettings, 'llmProvider' | 'openaiModel'>;

function usesCodexCatalog(provider: AgentProvider): boolean {
  return provider === 'codex' || provider === 'openai' || provider === 'azure';
}

/** Settings hold one default model, which only means something to the default provider. */
export function defaultModelForProvider(
  provider: AgentProvider,
  settings: DefaultModelSettings,
): string {
  if (
    provider === settings.llmProvider ||
    (usesCodexCatalog(provider) && usesCodexCatalog(settings.llmProvider))
  )
    return settings.openaiModel;
  if (isAcpAgentProvider(provider)) return 'auto';
  // LLMGateway has no safe universal model; its resolver asks for one.
  return provider === 'llmgateway' ? '' : DEFAULT_CODEX_MODEL;
}

export function resolveThreadModelSelection(
  selection: ThreadModelSelection | undefined,
  settings: DefaultModelSettings,
  enabledProviders: readonly AgentProvider[],
): ThreadModelSelection & { model: string } {
  // Keep local interactive threads pinned when disabled. Changing
  // providers would send its next message to a different service and billing account.
  if (
    !selection ||
    (!isLocalChatOnlyProvider(selection.provider) && !enabledProviders.includes(selection.provider))
  )
    return { provider: settings.llmProvider, model: settings.openaiModel };
  return {
    ...selection,
    model: selection.model ?? defaultModelForProvider(selection.provider, settings),
  };
}

export function normaliseThreadModelSelection(value: unknown): ThreadModelSelection | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { provider, model, reasoningEffort } = value as Record<string, unknown>;
  if (!isAgentProvider(provider)) return undefined;
  return {
    provider,
    ...(typeof model === 'string' && model.trim() ? { model: model.trim() } : {}),
    ...(isReasoningEffort(reasoningEffort) ? { reasoningEffort } : {}),
  };
}

export function parseThreadModelSelection(
  json: string | null | undefined,
): ThreadModelSelection | undefined {
  if (!json) return undefined;
  try {
    return normaliseThreadModelSelection(JSON.parse(json));
  } catch {
    return undefined;
  }
}
