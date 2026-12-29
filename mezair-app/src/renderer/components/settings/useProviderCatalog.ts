import { useCallback, useEffect, useState } from 'react';
import type {
  AgentProvider,
  AppSettings,
  ClaudeCliStatus,
  CodexCliStatus,
  CursorCliStatus,
  DevinCliStatus,
  LlmGatewayStatus,
  LocalLlmCapabilities,
} from '../../../shared/types';
import type { MuseCliStatus } from '../../../shared/muse';
import { codexChatDefault, DEFAULT_CODEX_MODEL } from '../../../shared/codex-models';
import { buildChatModelOptions, buildProviderModelOptions } from '../../utils/chat-model-options';
import { CODEX_SELECTION_CHANGED_EVENT } from '../../utils/codex-selection';

/** Detected provider CLIs and their models, shared by the Providers and Chat sections. */
export function useProviderCatalog(settings: Partial<AppSettings>) {
  const [codexStatus, setCodexStatus] = useState<CodexCliStatus | null>(null);
  const [cursorStatus, setCursorStatus] = useState<CursorCliStatus | null>(null);
  const [claudeStatus, setClaudeStatus] = useState<ClaudeCliStatus | null>(null);
  const [devinStatus, setDevinStatus] = useState<DevinCliStatus | null>(null);
  const [museStatus, setMuseStatus] = useState<MuseCliStatus | null>(null);
  const [museChecking, setMuseChecking] = useState(false);
  const [llmGatewayStatus, setLlmGatewayStatus] = useState<LlmGatewayStatus | null>(null);
  const [localLlmCapabilities, setLocalLlmCapabilities] = useState<LocalLlmCapabilities | null>(
    null,
  );

  useEffect(() => {
    window.mezair.settings.getCodexStatus().then(setCodexStatus).catch(console.warn);
    window.mezair.settings.getClaudeStatus().then(setClaudeStatus).catch(console.warn);
    window.mezair.settings.getCursorStatus().then(setCursorStatus).catch(console.warn);
    window.mezair.settings.getDevinStatus().then(setDevinStatus).catch(console.warn);
    window.mezair.settings.getLlmGatewayStatus().then(setLlmGatewayStatus).catch(console.warn);
    window.mezair.settings
      .getLocalLlmCapabilities()
      .then(setLocalLlmCapabilities)
      .catch(console.warn);
  }, []);

  const provider = settings.llmProvider ?? 'codex';
  const enabledProviders = [
    ...new Set<AgentProvider>([provider, ...(settings.enabledLlmProviders ?? [])]),
  ];
  const museEnabled = enabledProviders.includes('muse');
  const refreshMuse = useCallback(async (force = false) => {
    setMuseChecking(true);
    try {
      setMuseStatus(await window.mezair.settings.getMuseStatus(force));
      if (force) window.dispatchEvent(new Event(CODEX_SELECTION_CHANGED_EVENT));
    } catch {
      setMuseStatus({
        state: 'unavailable',
        models: [],
        message: 'Could not check Muse Code. Try again.',
      });
    } finally {
      setMuseChecking(false);
    }
  }, []);
  useEffect(() => {
    if (museEnabled) void refreshMuse();
  }, [museEnabled, refreshMuse]);

  const selectedModelId =
    provider === 'codex'
      ? codexChatDefault(settings.openaiModel ?? DEFAULT_CODEX_MODEL, codexStatus?.models)
      : (settings.openaiModel ?? (provider === 'llmgateway' ? '' : DEFAULT_CODEX_MODEL));
  const modelOptions = buildChatModelOptions(
    enabledProviders,
    provider,
    selectedModelId,
    codexStatus,
    cursorStatus,
    llmGatewayStatus,
    devinStatus,
    claudeStatus,
    museStatus,
  );
  const modelsFor = (agent: AgentProvider, model: string | null) =>
    buildProviderModelOptions(
      agent,
      model,
      codexStatus,
      cursorStatus,
      llmGatewayStatus,
      devinStatus,
      claudeStatus,
      museStatus,
    );

  return {
    provider,
    enabledProviders,
    selectedModelId,
    modelOptions,
    modelsFor,
    codexStatus,
    setCodexStatus,
    cursorStatus,
    claudeStatus,
    setClaudeStatus,
    devinStatus,
    setDevinStatus,
    museStatus,
    museChecking,
    museEnabled,
    refreshMuse,
    llmGatewayStatus,
    setLlmGatewayStatus,
    localLlmCapabilities,
    setLocalLlmCapabilities,
  };
}
