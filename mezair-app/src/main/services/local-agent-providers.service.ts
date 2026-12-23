import type { AgentProvider, MobileProviderOption } from '../../shared/types.js';
import {
  AGENT_PROVIDERS,
  WORKER_AGENT_PROVIDERS,
  isAcpAgentProvider,
} from '../../shared/agent-providers.js';
import {
  CODEX_MODEL_OPTIONS,
  CODEX_REASONING_EFFORTS,
  DEFAULT_CODEX_MODEL,
} from '../../shared/codex-models.js';
import { CLAUDE_MODEL_OPTIONS } from '../../shared/claude-models.js';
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
  defaultModel: string;
  models: Array<{ id: string; label: string }>;
}

/** The overview is polled, so a long provider catalogue must not dominate it. */
const MAX_COMPANION_MODELS = 40;
const REFRESH_AFTER_MS = 5 * 60_000;

/** Every enabled provider except Antigravity, which only runs in local Desktop chat. */
export function enabledWorkerProviders(settings: Settings = getSettings()): AgentProvider[] {
  const enabled = settings.enabledLlmProviders?.length
    ? settings.enabledLlmProviders
    : [settings.llmProvider];
  return enabled.filter((provider) => WORKER_AGENT_PROVIDERS.includes(provider));
}

/** Probe installed agents. Returns public metadata only, never configuration or credentials. */
export async function discoverLocalAgentProviders(): Promise<LocalAgentProvider[]> {
  const settings = getSettings();
  const enabled = enabledWorkerProviders(settings);
  const [codex, cursor, devin, gateway, claude] = await Promise.all([
    enabled.some((p) => p !== 'cursor' && p !== 'devin' && p !== 'claude')
      ? detectCodexCli().catch(() => null)
      : null,
    enabled.includes('cursor') ? detectCursorCli().catch(() => null) : null,
    enabled.includes('devin') ? detectDevinCli().catch(() => null) : null,
    enabled.includes('llmgateway') ? getLlmGatewayStatus().catch(() => null) : null,
    enabled.includes('claude') ? getClaudeCliStatus().catch(() => null) : null,
  ]);
  return enabled.map((id) => {
    const models =
      id === 'claude'
        ? (claude?.models ?? []).map((m) => ({ id: m.id, label: m.label }))
        : id === 'cursor'
          ? (cursor?.models.map((m) => ({ id: m.id, label: m.label })) ?? [])
          : id === 'devin'
            ? (devin?.models.map((m) => ({ id: m.id, label: m.label })) ?? [])
            : id === 'llmgateway'
              ? (gateway?.models
                  .filter((m) => !m.hidden)
                  .map((m) => ({ id: m.id, label: m.displayName })) ?? [])
              : (codex?.models
                  ?.filter((m) => !m.hidden)
                  .map((m) => ({ id: m.id, label: m.displayName })) ?? []);
    const defaultModel = isAcpAgentProvider(id)
      ? 'auto'
      : id === 'llmgateway'
        ? (models[0]?.id ?? '')
        : settings.llmProvider === id || models.some((model) => model.id === settings.openaiModel)
          ? settings.openaiModel
          : (codex?.configuredModel ?? DEFAULT_CODEX_MODEL);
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
let refreshing: Promise<void> | null = null;

function settingsKey(settings: Settings): string {
  return JSON.stringify([
    enabledWorkerProviders(settings),
    settings.llmProvider,
    settings.openaiModel,
    Boolean(settings.openaiApiKey),
    Boolean(settings.llmGatewayApiKey),
    Boolean(settings.foundryApiKey && settings.foundryEndpoint),
  ]);
}

/**
 * Providers a companion may start or hand work to. Synchronous because the overview is:
 * until the first probe finishes, enabled providers are listed from built-in catalogues
 * and the start request itself reports anything that is not installed.
 */
export function listCompanionProviders(): MobileProviderOption[] {
  const settings = getSettings();
  const key = settingsKey(settings);
  if (cache?.key !== key || Date.now() - cache.at > REFRESH_AFTER_MS) void refresh(key);
  const known = cache?.key === key ? cache.providers : null;
  const providers =
    known ??
    enabledWorkerProviders(settings).map((id) => ({
      id,
      localAvailable: true,
      defaultModel: isAcpAgentProvider(id)
        ? 'auto'
        : id === 'llmgateway'
          ? ''
          : (settings.openaiModel ?? DEFAULT_CODEX_MODEL),
      models: [],
    }));
  return providers.map(toCompanionProvider);
}

/** Resolve the provider for a companion start; Antigravity never leaves local Desktop chat. */
export function resolveCompanionProvider(requested?: unknown): AgentProvider {
  const settings = getSettings();
  const enabled = enabledWorkerProviders(settings);
  if (requested === undefined) {
    if (settings.llmProvider !== 'agy') return settings.llmProvider;
    if (enabled[0]) return enabled[0];
    throw new Error('Antigravity supports local Desktop chat only. Enable another provider.');
  }
  if (requested === 'agy') throw new Error('Antigravity supports local Desktop chat only.');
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
    throw new Error(`${label} is not ready. ${unavailableReason(provider)}`);
  }
  return provider;
}

function refresh(key: string): Promise<void> {
  refreshing ??= discoverLocalAgentProviders()
    .then((providers) => {
      const changed =
        cache?.key !== key || JSON.stringify(cache.providers) !== JSON.stringify(providers);
      cache = { key, at: Date.now(), providers };
      if (changed) emitCompanionEvent('sessions');
    })
    .catch((error: unknown) => {
      console.warn('[Companion] Could not refresh agent providers:', error);
    })
    .finally(() => {
      refreshing = null;
    });
  return refreshing;
}

function toCompanionProvider(provider: LocalAgentProvider): MobileProviderOption {
  const { id, defaultModel } = provider;
  const catalogue = provider.models.length
    ? provider.models
    : id === 'claude'
      ? CLAUDE_MODEL_OPTIONS.map(({ id: modelId, label }) => ({ id: modelId, label }))
      : isAcpAgentProvider(id)
        ? [{ id: 'auto', label: 'Use CLI default' }]
        : id === 'llmgateway'
          ? []
          : CODEX_MODEL_OPTIONS.map(({ id: modelId, label }) => ({ id: modelId, label }));
  const models = catalogue.slice(0, MAX_COMPANION_MODELS);
  if (defaultModel && !models.some((model) => model.id === defaultModel)) {
    const known = catalogue.find((model) => model.id === defaultModel);
    models.unshift(known ?? { id: defaultModel, label: defaultModel });
  }
  return {
    id,
    label: companionProviderLabel(id),
    available: provider.localAvailable,
    ...(provider.localAvailable ? {} : { unavailableReason: unavailableReason(id) }),
    defaultModel,
    models,
    // Only Codex runtimes accept an effort per turn; others use their own configuration.
    reasoningEfforts: isAcpAgentProvider(id) ? [] : CODEX_REASONING_EFFORTS,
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
      return 'Antigravity';
    default:
      return 'Codex';
  }
}

function unavailableReason(id: AgentProvider): string {
  return id === 'openai' || id === 'azure'
    ? 'Add its key in Settings on your computer.'
    : id === 'llmgateway'
      ? 'Connect it in Settings on your computer.'
      : 'Install it and sign in on your computer.';
}
