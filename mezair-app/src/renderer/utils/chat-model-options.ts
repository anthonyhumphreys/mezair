import {
  CODEX_MODEL_OPTIONS,
  visibleCodexModels,
  retiredCodexModel,
  CODEX_REASONING_EFFORTS,
  providerReasoning,
} from '../../shared/codex-models';
import type { MuseCliStatus } from '../../shared/muse';
import { CLAUDE_MODEL_OPTIONS } from '../../shared/claude-models';
import { isAcpAgentProvider, isLocalChatOnlyProvider } from '../../shared/agent-providers';
import type {
  AgentProvider,
  AgyCliStatus,
  CodexCliStatus,
  CursorCliStatus,
  DevinCliStatus,
  ClaudeCliStatus,
  LlmGatewayStatus,
  ReasoningEffort,
} from '../../shared/types';

export interface ChatModelOption {
  provider: AgentProvider;
  id: string;
  label: string;
  description: string;
  supportedReasoningEfforts: ReasoningEffort[];
  defaultReasoningEffort: ReasoningEffort;
  serviceTiers: Array<{ id: string; name: string; description?: string }>;
}

export function cursorCatalogName(runtime: CursorCliStatus['runtime']): string {
  return runtime === 'legacy' ? 'Cursor' : 'Grok Build';
}

export function buildProviderModelOptions(
  provider: AgentProvider,
  selectedModel: string | null,
  codexStatus: CodexCliStatus | null,
  cursorStatus: CursorCliStatus | null,
  llmGatewayStatus?: LlmGatewayStatus | null,
  devinStatus?: DevinCliStatus | null,
  claudeStatus?: ClaudeCliStatus | null,
  museStatus?: MuseCliStatus | null,
  agyStatus?: AgyCliStatus | null,
): ChatModelOption[] {
  if (provider === 'muse') {
    return [
      {
        provider,
        id: 'auto',
        label: 'Auto (Muse Code default)',
        description: museStatus?.message ?? 'Use the local Muse Code model and reasoning settings.',
        supportedReasoningEfforts: [],
        defaultReasoningEffort: 'medium',
        serviceTiers: [],
      },
      ...(museStatus?.models ?? []).map((model): ChatModelOption => ({
        provider,
        id: model.id,
        label: model.label,
        description: model.description ?? 'Use your Muse Code subscription.',
        supportedReasoningEfforts: model.supportedReasoningEfforts,
        defaultReasoningEffort:
          model.defaultReasoningEffort ?? model.supportedReasoningEfforts[0] ?? 'medium',
        serviceTiers: [],
      })),
    ];
  }
  if (provider === 'agy') {
    return [
      {
        provider,
        id: 'auto',
        label: 'Auto (Antigravity default)',
        description: 'Use the model Antigravity chose when this session opened.',
        supportedReasoningEfforts: [],
        defaultReasoningEffort: 'medium',
        serviceTiers: [],
      },
      ...(agyStatus?.models ?? []).map(({ id, label }): ChatModelOption => ({
        provider,
        id,
        label,
        description: 'Detected by the local Antigravity CLI.',
        supportedReasoningEfforts: [],
        defaultReasoningEffort: 'medium',
        serviceTiers: [],
      })),
    ];
  }
  if (provider === 'claude') {
    const models = claudeStatus?.models.length ? claudeStatus.models : CLAUDE_MODEL_OPTIONS;
    const options: ChatModelOption[] = models.map((model) => ({
      provider,
      id: model.id,
      label: model.label,
      description:
        model.id === 'auto'
          ? 'Use the model configured in Claude Code.'
          : 'Run this model through your local Claude Code login.',
      supportedReasoningEfforts: [],
      defaultReasoningEffort: 'medium',
      serviceTiers: [],
    }));
    if (selectedModel && !options.some((option) => option.id === selectedModel))
      options.unshift({
        provider,
        id: selectedModel,
        label: selectedModel,
        description: 'Custom Claude Code model.',
        supportedReasoningEfforts: [],
        defaultReasoningEffort: 'medium',
        serviceTiers: [],
      });
    return options;
  }
  const catalogModels = provider === 'llmgateway' ? llmGatewayStatus?.models : codexStatus?.models;
  const detectedCodexOptions = (
    provider !== 'llmgateway' && catalogModels ? visibleCodexModels(catalogModels) : catalogModels
  )
    ?.filter((model) => !model.hidden)
    .map((model) => ({
      provider,
      id: model.id,
      label: model.displayName ?? model.id,
      description:
        model.description ??
        (provider === 'llmgateway'
          ? 'Available through the LLMGateway model catalog.'
          : 'Detected from the local Codex CLI model catalog.'),
      ...providerReasoning(provider, model),
      serviceTiers: model.serviceTiers,
    }));
  // The picker supplies its own Auto row even when the provider includes it.
  const acpModels = (
    provider === 'cursor'
      ? cursorStatus?.models
      : provider === 'devin'
        ? devinStatus?.models
        : undefined
  )?.filter((model) => model.id !== 'auto');
  const cursorName = cursorCatalogName(cursorStatus?.runtime);
  const acpName = provider === 'devin' ? 'Devin' : cursorName;
  const options =
    provider === 'cursor' || provider === 'devin'
      ? acpModels?.length
        ? [
            {
              provider,
              id: 'auto',
              label:
                provider === 'devin'
                  ? `Auto (${devinStatus?.defaultModel ?? 'Devin'} default)`
                  : `Auto (${cursorName} default)`,
              description:
                provider === 'devin'
                  ? 'Let Devin pick the model for each session.'
                  : `Use the default model from ${cursorName}.`,
              supportedReasoningEfforts: [],
              defaultReasoningEffort: 'medium' as ReasoningEffort,
              serviceTiers: [],
            },
            ...acpModels.map((model) => ({
              provider,
              id: model.id,
              label: model.label,
              description: `Detected from the local ${acpName} CLI model catalog.`,
              supportedReasoningEfforts: [],
              defaultReasoningEffort: 'medium' as ReasoningEffort,
              serviceTiers: [],
            })),
          ]
        : [
            {
              provider,
              id: 'auto',
              label: `Auto (${acpName} default)`,
              description:
                provider === 'devin'
                  ? 'Devin model catalog unavailable. Use the Devin default model, or sign in to list specific models.'
                  : `${cursorName} model catalog unavailable. Use its default model, or sign in to list specific models.`,
              supportedReasoningEfforts: [],
              defaultReasoningEffort: 'medium' as ReasoningEffort,
              serviceTiers: [],
            },
          ]
      : detectedCodexOptions?.length
        ? detectedCodexOptions
        : provider === 'llmgateway' || (provider === 'codex' && catalogModels?.length)
          ? []
          : CODEX_MODEL_OPTIONS.map((model) => ({
              provider,
              id: model.id,
              label: model.label,
              description: model.description,
              ...providerReasoning(provider, model),
              serviceTiers: [],
            }));

  if (
    provider === 'codex' &&
    selectedModel &&
    (retiredCodexModel(selectedModel) ||
      catalogModels?.some((m) => m.id === selectedModel && m.hidden))
  )
    return options;
  if (!selectedModel || options.some((option) => option.id === selectedModel)) return options;
  return [
    {
      provider,
      id: selectedModel,
      label: selectedModel,
      // Plain-text descriptions (rendered inside option labels, no links) —
      // name the owning panel: Settings → Providers & models.
      description: isAcpAgentProvider(provider)
        ? `Custom ${acpName} model selected under Settings → Providers & models.`
        : provider === 'llmgateway'
          ? 'Selected model is unavailable in the LLMGateway catalog. Refresh models under Settings → Providers & models.'
          : 'Custom model or deployment selected under Settings → Providers & models.',
      supportedReasoningEfforts:
        isAcpAgentProvider(provider) || provider === 'llmgateway' ? [] : CODEX_REASONING_EFFORTS,
      defaultReasoningEffort: 'medium',
      serviceTiers: [],
    },
    ...options,
  ];
}

export function buildChatModelOptions(
  enabledProviders: AgentProvider[],
  selectedProvider: AgentProvider,
  selectedModel: string,
  codexStatus: CodexCliStatus | null,
  cursorStatus: CursorCliStatus | null,
  llmGatewayStatus?: LlmGatewayStatus | null,
  devinStatus?: DevinCliStatus | null,
  claudeStatus?: ClaudeCliStatus | null,
  museStatus?: MuseCliStatus | null,
  agyStatus?: AgyCliStatus | null,
): ChatModelOption[] {
  const providers =
    isLocalChatOnlyProvider(selectedProvider) && !enabledProviders.includes(selectedProvider)
      ? enabledProviders
      : [selectedProvider, ...enabledProviders];
  return [...new Set(providers)].flatMap((provider) =>
    buildProviderModelOptions(
      provider,
      provider === selectedProvider ? selectedModel : null,
      codexStatus,
      cursorStatus,
      llmGatewayStatus,
      devinStatus,
      claudeStatus,
      museStatus,
      agyStatus,
    ),
  );
}
