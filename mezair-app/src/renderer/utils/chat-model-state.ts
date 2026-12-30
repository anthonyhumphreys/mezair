import { isAcpAgentProvider } from '../../shared/agent-providers';
import {
  codexChatDefault,
  DEFAULT_CODEX_MODEL,
  DEFAULT_CODEX_REASONING_EFFORT,
  resolveModelReasoningEffort,
} from '../../shared/codex-models';
import {
  DEFAULT_MODEL_PICKER_PREFERENCES,
  type ModelPickerPreferences,
} from '../../shared/model-picker';
import {
  resolveThreadModelSelection,
  type ThreadModelSelection,
} from '../../shared/model-selection';
import type {
  AgentProvider,
  AgyCliStatus,
  ClaudeCliStatus,
  CodexCliStatus,
  CursorCliStatus,
  DevinCliStatus,
  LlmGatewayStatus,
  ReasoningEffort,
} from '../../shared/types';
import { buildChatModelOptions, type ChatModelOption } from './chat-model-options';

/** The app-wide selection from Settings, plus the catalogues needed to describe any thread's own. */
export interface ChatModelDefaults {
  provider: AgentProvider;
  model: string;
  reasoningEffort: ReasoningEffort;
  enabledProviders: AgentProvider[];
  pickerPreferences: ModelPickerPreferences;
  codexStatus: CodexCliStatus | null;
  cursorStatus: CursorCliStatus | null;
  devinStatus: DevinCliStatus | null;
  llmGatewayStatus: LlmGatewayStatus | null;
  claudeStatus: ClaudeCliStatus | null;
  agyStatus?: AgyCliStatus | null;
  museStatus?: import('../../shared/muse').MuseCliStatus | null;
}

export const INITIAL_CHAT_MODEL_DEFAULTS: ChatModelDefaults = {
  provider: 'codex',
  model: DEFAULT_CODEX_MODEL,
  reasoningEffort: DEFAULT_CODEX_REASONING_EFFORT,
  enabledProviders: ['codex'],
  pickerPreferences: DEFAULT_MODEL_PICKER_PREFERENCES,
  codexStatus: null,
  cursorStatus: null,
  devinStatus: null,
  llmGatewayStatus: null,
  claudeStatus: null,
  museStatus: null,
  agyStatus: null,
};

export interface ChatModelState {
  provider: AgentProvider;
  model: string;
  reasoningEffort: ReasoningEffort;
  reasoningOptions: ReasoningEffort[];
  options: ChatModelOption[];
}

/** A thread's own selection wins; threads without one follow the default. */
export function resolveChatModelState(
  selection: ThreadModelSelection | undefined,
  defaults: ChatModelDefaults,
): ChatModelState {
  const resolved = resolveThreadModelSelection(
    selection,
    { llmProvider: defaults.provider, openaiModel: defaults.model },
    defaults.enabledProviders,
  );
  const { provider } = resolved;
  const model =
    provider === 'codex' && !(selection?.provider === provider && selection.model)
      ? codexChatDefault(resolved.model, defaults.codexStatus?.models)
      : resolved.model;
  const options = buildChatModelOptions(
    defaults.enabledProviders,
    provider,
    model,
    defaults.codexStatus,
    defaults.cursorStatus,
    defaults.llmGatewayStatus,
    defaults.devinStatus,
    defaults.claudeStatus,
    defaults.museStatus,
    defaults.agyStatus,
  );
  const option = options.find((item) => item.provider === provider && item.id === model);
  const effort =
    resolved.reasoningEffort ??
    (provider === 'muse' ? option?.defaultReasoningEffort : undefined) ??
    defaults.reasoningEffort;
  // Discovery can hide an existing Codex model. Keep the thread's saved effort in that case too.
  const catalogue = provider === 'llmgateway' ? defaults.llmGatewayStatus : defaults.codexStatus;
  const keepEffort =
    provider === 'muse'
      ? !option?.supportedReasoningEfforts.length
      : isAcpAgentProvider(provider) ||
        (resolved.reasoningEffort !== undefined &&
          (!catalogue || (provider === 'codex' && !option)));
  return {
    provider,
    model,
    options,
    reasoningOptions: option?.supportedReasoningEfforts ?? [],
    reasoningEffort: keepEffort ? effort : resolveModelReasoningEffort(option, effort),
  };
}
