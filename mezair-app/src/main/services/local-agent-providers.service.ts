import { app } from 'electron';
import type {
  AgentProvider,
  CodexDetectedModel,
  MobileProviderOption,
} from '../../shared/types.js';
import {
  AGENT_PROVIDERS,
  isLocalChatOnlyProvider,
  agentProviderLabel,
  WORKER_AGENT_PROVIDERS,
  isAcpAgentProvider,
} from '../../shared/agent-providers.js';
import { defaultModelForProvider } from '../../shared/model-selection.js';
import {
  codexChatDefault,
  visibleCodexModels,
  providerReasoning,
  CODEX_MODEL_OPTIONS,
  NO_CODEX_MODELS,
} from '../../shared/codex-models.js';
import { hasDesktopReportedAccess } from './chat-persistence.service.js';
import { isAutomationDaemonMode } from './automation-daemon.service.js';
import { getAgyCliStatus } from './agy-bridge.service.js';
import { getMuseCliStatus } from './muse-bridge.service.js';
import { getSettings } from './settings.service.js';
import { detectCodexCli } from './codex-bridge.service.js';
import { detectCursorCli } from './cursor-bridge.service.js';
import { getClaudeCliStatus } from './claude-bridge.service.js';
import { detectDevinCli } from './devin-bridge.service.js';
import { getLlmGatewayStatus } from './llm-gateway.service.js';
import { emitCompanionEvent } from './companion-events.service.js';

type Settings = ReturnType<typeof getSettings>;

export interface LocalAgentProvider {
  id: AgentProvider;
  localAvailable: boolean;
  unavailableReason?: string;
  defaultModel: string;
  models: MobileProviderOption['models'];
}

/** The overview is polled, so a long provider catalogue must not dominate it. */
const MAX_COMPANION_MODELS = 40;
const REFRESH_AFTER_MS = 5 * 60_000;

function enabledProviders(settings: Settings): AgentProvider[] {
  return settings.enabledLlmProviders?.length
    ? settings.enabledLlmProviders
    : [settings.llmProvider];
}

export function enabledWorkerProviders(settings: Settings = getSettings()): AgentProvider[] {
  return enabledProviders(settings).filter((provider) => WORKER_AGENT_PROVIDERS.includes(provider));
}

/** A paired phone steers an interactive Desktop session. A headless worker cannot host one. */
function enabledCompanionProviders(settings: Settings): AgentProvider[] {
  return hasDesktopReportedAccess() && !isAutomationDaemonMode()
    ? enabledProviders(settings)
    : enabledWorkerProviders(settings);
}

function companionModel(provider: AgentProvider, model: CodexDetectedModel) {
  return {
    id: model.id,
    label: model.displayName,
    ...providerReasoning(provider, model),
  };
}

/** Probe installed agents. Returns public metadata only, never configuration or credentials. */
export async function discoverLocalAgentProviders(force = false): Promise<LocalAgentProvider[]> {
  const settings = getSettings();
  return discoverProviders(enabledWorkerProviders(settings), settings, force);
}

async function discoverProviders(
  enabled: AgentProvider[],
  settings: Settings,
  force: boolean,
): Promise<LocalAgentProvider[]> {
  const [codex, cursor, devin, gateway, claude, agy, muse] = await Promise.all([
    enabled.some((p) => !isAcpAgentProvider(p)) ? detectCodexCli(force).catch(() => null) : null,
    enabled.includes('cursor') ? detectCursorCli(force).catch(() => null) : null,
    enabled.includes('devin') ? detectDevinCli(force).catch(() => null) : null,
    enabled.includes('llmgateway') ? getLlmGatewayStatus(force).catch(() => null) : null,
    enabled.includes('claude') ? getClaudeCliStatus(force).catch(() => null) : null,
    enabled.includes('agy') ? getAgyCliStatus(force).catch(() => null) : null,
    enabled.includes('muse') ? getMuseCliStatus(app.getVersion(), force).catch(() => null) : null,
  ]);
  return enabled.map((id) => {
    // Only copy model metadata. Account details, allowances and CLI diagnostics stay on Desktop.
    if (id === 'muse') {
      return {
        id,
        defaultModel: 'auto',
        localAvailable: muse?.state === 'ready',
        models: (muse?.models ?? []).map(
          ({ id, label, supportedReasoningEfforts, defaultReasoningEffort }) => ({
            id,
            label,
            supportedReasoningEfforts,
            defaultReasoningEffort,
          }),
        ),
        unavailableReason:
          muse?.state === 'no-subscription'
            ? 'An active Muse Code subscription is required on your computer.'
            : muse?.state === 'api-key' || muse?.state === 'signed-out'
              ? 'Run muse login on your computer with your subscribed account.'
              : 'Check Muse Code in AI connections on your computer.',
      };
    }
    if (id === 'agy') {
      return {
        id,
        defaultModel: 'auto',
        localAvailable: agy?.installed === true,
        models: (agy?.models ?? []).map(({ id, label }) => ({ id, label })),
      };
    }
    const models: MobileProviderOption['models'] =
      id === 'claude'
        ? (claude?.models ?? []).map((m) => ({ id: m.id, label: m.label }))
        : id === 'cursor'
          ? (cursor?.models.map((m) => ({ id: m.id, label: m.label })) ?? [])
          : id === 'devin'
            ? (devin?.models.map((m) => ({ id: m.id, label: m.label })) ?? [])
            : id === 'llmgateway'
              ? (gateway?.models ?? [])
                  .filter((m) => !m.hidden)
                  .map((model) => companionModel(id, model))
              : id === 'codex' && !codex?.models?.length
                ? CODEX_MODEL_OPTIONS.map(
                    ({ id, label, supportedReasoningEfforts, defaultReasoningEffort }) => ({
                      id,
                      label,
                      supportedReasoningEfforts,
                      defaultReasoningEffort,
                    }),
                  )
                : visibleCodexModels(codex?.models ?? []).map((model) => companionModel(id, model));
    const preferred = defaultModelForProvider(id, settings);
    const defaultModel =
      id === 'codex'
        ? codexChatDefault(preferred, codex?.models)
        : id === 'llmgateway'
          ? (models.find((m) => m.id === preferred)?.id ?? models[0]?.id ?? '')
          : preferred;
    if (
      id === 'codex' &&
      !codex?.models?.length &&
      defaultModel &&
      !models.some((m) => m.id === defaultModel)
    ) {
      models.unshift({ id: defaultModel, label: defaultModel });
    }
    const localAvailable =
      id === 'claude'
        ? claude?.installed === true && claude.authenticated === true
        : id === 'cursor'
          ? cursor?.installed === true
          : id === 'devin'
            ? devin?.installed === true && devin.authenticated !== false
            : id === 'llmgateway'
              ? codex?.installed === true && gateway?.connected === true
              : id === 'openai'
                ? codex?.installed === true && Boolean(settings.openaiApiKey)
                : id === 'azure'
                  ? codex?.installed === true &&
                    Boolean(settings.foundryApiKey && settings.foundryEndpoint)
                  : codex?.installed === true;
    return { id, localAvailable, defaultModel, models };
  });
}

let cache: { key: string; at: number; providers: LocalAgentProvider[] } | null = null;
let refreshing: { key: string; task: Promise<void> } | null = null;

function settingsKey(settings: Settings): string {
  return JSON.stringify([
    enabledCompanionProviders(settings),
    settings.llmProvider,
    settings.openaiModel,
    Boolean(settings.openaiApiKey),
    Boolean(settings.llmGatewayApiKey),
    Boolean(settings.foundryApiKey && settings.foundryEndpoint),
  ]);
}

/**
 * Providers a companion may start or hand work to. Synchronous because the overview is:
 * show enabled agents as pending until discovery reports their availability.
 */
export function listCompanionProviders(): MobileProviderOption[] {
  const settings = getSettings();
  const key = settingsKey(settings);
  if (cache?.key !== key || Date.now() - cache.at > REFRESH_AFTER_MS) void refresh(key);
  const known = cache?.key === key ? cache.providers : null;
  if (known) return known.map((provider) => toCompanionProvider(provider, settings));
  return enabledCompanionProviders(settings).map((id) => ({
    id,
    label: companionProviderLabel(id),
    available: false,
    unavailableReason: 'Checking availability…',
    defaultModel: '',
    models: [],
    reasoningEfforts: [],
  }));
}

/** Resolve the provider for a companion start. */
export function resolveCompanionProvider(requested?: unknown): AgentProvider {
  const settings = getSettings();
  const enabled = enabledCompanionProviders(settings);
  // Quick actions have no picker. Keep their default on a worker-capable provider.
  if (requested === undefined) {
    if (!isLocalChatOnlyProvider(settings.llmProvider)) return settings.llmProvider;
    const fallback = enabledWorkerProviders(settings)[0];
    if (fallback) return fallback;
    throw new Error('Enable another provider for quick actions.');
  }
  if (
    isLocalChatOnlyProvider(requested) &&
    !enabled.includes(requested) &&
    enabledProviders(settings).includes(requested)
  )
    throw new Error(`Open Mezair Desktop to use ${agentProviderLabel(requested)} from Companion.`);
  const provider = AGENT_PROVIDERS.find((candidate) => candidate === requested);
  if (!provider) throw new Error('Choose a supported provider.');
  const label = companionProviderLabel(provider);
  if (!enabled.includes(provider))
    throw new Error(`${label} is not enabled. Turn it on in Mezair Settings on your computer.`);
  const known =
    cache?.key === settingsKey(settings)
      ? cache.providers.find((candidate) => candidate.id === provider)
      : undefined;
  if (known && !known.localAvailable) {
    // It may have been installed since the last probe; the next overview will say so.
    void refresh(settingsKey(settings));
    throw new Error(
      `${label} is not ready. ${known.unavailableReason ?? unavailableReason(provider)}`,
    );
  }
  return provider;
}

/** Explicit picker reads bypass the poll cache. Slow probes still publish a sessions event. */
export async function refreshCompanionProviders(): Promise<void> {
  const key = settingsKey(getSettings());
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      refresh(key, true),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, 8000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function refresh(key: string, force = false): Promise<void> {
  if (refreshing?.key === key) return refreshing.task;
  const settings = getSettings();
  const task = discoverProviders(enabledCompanionProviders(settings), settings, force)
    .then((providers) => {
      if (refreshing?.task !== task) return;
      const changed =
        cache?.key !== key || JSON.stringify(cache.providers) !== JSON.stringify(providers);
      cache = { key, at: Date.now(), providers };
      if (changed) emitCompanionEvent('sessions');
    })
    .catch((error: unknown) => {
      console.warn('[Companion] Could not refresh agent providers:', error);
    })
    .finally(() => {
      if (refreshing?.task === task) refreshing = null;
    });
  refreshing = { key, task };
  return task;
}

function toCompanionProvider(
  provider: LocalAgentProvider,
  settings: Settings,
): MobileProviderOption {
  const { id, defaultModel } = provider;
  const catalogue = provider.localAvailable ? provider.models : [];
  const models = catalogue.slice(0, MAX_COMPANION_MODELS);
  // Keep a real default beyond the snapshot limit, but never resurrect a hidden model.
  const known = catalogue.find((model) => model.id === defaultModel);
  if (known && !models.includes(known)) models.unshift(known);
  if (provider.localAvailable && isAcpAgentProvider(id) && !models.some((m) => m.id === 'auto')) {
    models.unshift({ id: 'auto', label: 'Use CLI default' });
  }
  const reason = !provider.localAvailable
    ? (provider.unavailableReason ?? unavailableReason(id))
    : id === 'codex' && !models.length
      ? NO_CODEX_MODELS
      : undefined;
  return {
    id,
    label: companionProviderLabel(id),
    available: !reason,
    ...(provider.localAvailable && reason ? { existingThreadsOnly: true } : {}),
    ...(reason ? { unavailableReason: reason } : {}),
    defaultModel,
    models,
    // Older clients only understand provider-wide levels. Limit them to the default.
    reasoningEfforts: known?.supportedReasoningEfforts ?? [],
    ...(!isAcpAgentProvider(id) ? { defaultReasoningEffort: settings.reasoningLevel } : {}),
  };
}

/** Codex runtimes share an agent name, so the companion names the account instead. */
function companionProviderLabel(id: AgentProvider): string {
  switch (id) {
    case 'claude':
      return 'Claude Code';
    case 'cursor':
      return 'Grok Build';
    case 'devin':
      return 'Devin';
    case 'openai':
      return 'OpenAI API';
    case 'azure':
      return 'Azure AI';
    case 'llmgateway':
      return 'LLM Gateway';
    case 'agy':
    case 'muse':
      return agentProviderLabel(id)!;
    default:
      return 'Codex';
  }
}

function unavailableReason(id: AgentProvider): string {
  if (id === 'agy') return 'Install Antigravity and run agy acp --login on your computer.';
  return id === 'openai' || id === 'azure'
    ? 'Add its key in Settings on your computer.'
    : id === 'llmgateway'
      ? 'Connect it in Settings on your computer.'
      : 'Install it and sign in on your computer.';
}
