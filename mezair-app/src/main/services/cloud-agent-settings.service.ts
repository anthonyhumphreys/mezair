import { azureEndpoint, azureGrantReady } from '../../shared/azure-endpoint.js';
import { usableOpenAiKey } from './remote-api-key.js';
import { readCodexHostAuthJson } from './codex-host-auth.js';
import { getDb } from '../db/database.js';
import type { AgentProvider, AppSettings } from '../../shared/types.js';
import type {
  CloudAgentConnectionProvider,
  CloudAgentConnectionResult,
  CloudAgentProviderStatus,
  CloudAgentSettingsSnapshot,
} from '../../shared/cloud-agent.js';
import { decryptSecret, encryptSecret, getSecretStorageStatus } from './auth.service.js';
import { isMezairCloudAgentsEnabled } from './mezair-cloud-agents-availability.service.js';
import { getSettings } from './settings.service.js';
import { LLM_GATEWAY_KEY_ENV } from '../../shared/llm-gateway.js';
import { shell } from 'electron';

const PROVIDERS = [
  'codex',
  'openai',
  'azure',
  'llmgateway',
  'cursor',
  'claude',
] as const satisfies readonly AgentProvider[];
type CloudAgentProvider = (typeof PROVIDERS)[number];
const CONNECTABLE: readonly CloudAgentConnectionProvider[] = ['cursor'];
const SDK_LOGIN_TIMEOUT_MS = 5 * 60 * 1000;
const DEFAULT_ENABLED: readonly AgentProvider[] = ['codex'];
const CURSOR_KEY_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const connectingProviders = new Set<CloudAgentConnectionProvider>();
const DIRECT_GROK_KEY = 'grok-cloud-api';

export function hasDirectGrokCloudKey(): boolean {
  return Boolean(
    getDb()
      .prepare('SELECT credential_blob FROM cloud_agent_provider_settings WHERE provider = ?')
      .get(DIRECT_GROK_KEY),
  );
}

export function saveDirectGrokCloudKey(value: unknown): void {
  if (typeof value !== 'string' || !/^[!-~]{8,4096}$/.test(value.trim())) {
    throw new Error('Enter a valid Grok Build Cloud API key.');
  }
  const blob = encryptSecret(value.trim());
  getDb()
    .prepare(
      `INSERT INTO cloud_agent_provider_settings (provider, enabled, credential_blob)
     VALUES (?, 0, ?) ON CONFLICT(provider) DO UPDATE SET credential_blob = excluded.credential_blob,
       updated_at = datetime('now')`,
    )
    .run(DIRECT_GROK_KEY, blob);
}

export function removeDirectGrokCloudKey(): void {
  getDb()
    .prepare('DELETE FROM cloud_agent_provider_settings WHERE provider = ?')
    .run(DIRECT_GROK_KEY);
}

/** Main-process only. An explicitly configured Cloud key never falls back to a worker key. */
export function getDirectGrokCloudKey(): string {
  const direct = getDb()
    .prepare('SELECT credential_blob FROM cloud_agent_provider_settings WHERE provider = ?')
    .get(DIRECT_GROK_KEY) as Pick<ProviderRow, 'credential_blob'> | undefined;
  if (direct) {
    const key = direct.credential_blob && decryptSecret(direct.credential_blob, 'Grok Build Cloud');
    if (key) return key;
    throw new Error('Unlock saved credentials or replace the Grok Build Cloud key.');
  }
  throw new Error('Save a separate Grok Build Cloud API key for provider-hosted sessions.');
}

interface ProviderRow {
  provider: string;
  enabled: number;
  credential_blob: Buffer | null;
  expires_at_ms: number | null;
}

interface CredentialRecord {
  secret: string;
  expiresAtMs?: number;
}

function validProvider(provider: string): provider is CloudAgentProvider {
  if (provider === 'claude' && process.env.MEZAIR_CLAUDE_TERMINAL_ENABLED !== 'true') return false;
  return PROVIDERS.some((candidate) => candidate === provider);
}

function validConnectable(provider: string): provider is CloudAgentConnectionProvider {
  return CONNECTABLE.includes(provider as CloudAgentConnectionProvider);
}

function row(provider: AgentProvider): ProviderRow | undefined {
  return getDb()
    .prepare('SELECT * FROM cloud_agent_provider_settings WHERE provider = ?')
    .get(provider) as ProviderRow | undefined;
}

function enabled(provider: AgentProvider): boolean {
  const saved = row(provider);
  return saved ? saved.enabled === 1 : DEFAULT_ENABLED.includes(provider);
}

function decryptCredential(provider: AgentProvider): CredentialRecord | undefined {
  const saved = row(provider);
  if (!saved?.credential_blob) return undefined;
  const raw = decryptSecret(saved.credential_blob, `cloud agent ${provider}`);
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as CredentialRecord;
    if (typeof parsed.secret !== 'string' || parsed.secret.length === 0) return undefined;
    return parsed;
  } catch {
    return undefined;
  }
}

function saveCredential(
  provider: CloudAgentConnectionProvider,
  secret: string,
  expiresAtMs?: number,
): void {
  const blob = encryptSecret(JSON.stringify({ secret, expiresAtMs } satisfies CredentialRecord));
  getDb()
    .prepare(
      `INSERT INTO cloud_agent_provider_settings (provider, enabled, credential_blob, expires_at_ms)
     VALUES (?, COALESCE((SELECT enabled FROM cloud_agent_provider_settings WHERE provider = ?), 0), ?, ?)
     ON CONFLICT(provider) DO UPDATE SET credential_blob = excluded.credential_blob,
       expires_at_ms = excluded.expires_at_ms, updated_at = datetime('now')`,
    )
    .run(provider, provider, blob, expiresAtMs ?? null);
}

function cursorExpiration(): number | undefined {
  return row('cursor')?.expires_at_ms ?? decryptCredential('cursor')?.expiresAtMs;
}

function settingsHaveKey(settings: AppSettings, provider: AgentProvider): boolean {
  switch (provider) {
    case 'openai':
      return usableOpenAiKey(settings.openaiApiKey);
    case 'azure':
      return azureGrantReady(settings);
    case 'llmgateway':
      return Boolean(settings.llmGatewayApiKey?.trim());
    default:
      return false;
  }
}

function localReadiness(
  provider: AgentProvider,
  settings: AppSettings,
): Pick<CloudAgentProviderStatus, 'connected' | 'detail' | 'codexAuth'> {
  if (provider === 'codex') {
    let hostLogin = false;
    try {
      readCodexHostAuthJson();
      hostLogin = true;
    } catch {
      // A keyring-only CLI login is valid for local chat but cannot be exported.
    }
    const savedApiKey = usableOpenAiKey(settings.openaiApiKey);
    return {
      connected: hostLogin || savedApiKey,
      codexAuth: { hostLogin, savedApiKey },
      detail: hostLogin
        ? 'Sign in on the worker. A reusable login copy is available only for your trusted targets.'
        : savedApiKey
          ? 'Choose the saved OpenAI API key or sign in on the worker.'
          : 'Sign in on the worker when starting a session.',
    };
  }
  if (provider === 'openai' || provider === 'azure' || provider === 'llmgateway') {
    return settingsHaveKey(settings, provider)
      ? { connected: true }
      : {
          connected: false,
          detail:
            provider === 'azure'
              ? 'Add a Foundry key, endpoint, and deployment in provider settings.'
              : 'Add an API key in provider settings.',
        };
  }
  return { connected: false };
}

function providerStatus(provider: AgentProvider, settings: AppSettings): CloudAgentProviderStatus {
  const isEnabled = enabled(provider);
  if (provider === 'claude')
    return {
      provider,
      enabled: isEnabled,
      connected: false,
      connectionState: 'disconnected',
      detail: 'Interactive terminal only. Sign in inside Claude Code on each new worker.',
    };
  if (validConnectable(provider) && connectingProviders.has(provider)) {
    return { provider, enabled: isEnabled, connected: false, connectionState: 'connecting' };
  }
  const secretStatus = getSecretStorageStatus();
  if (provider === 'cursor') {
    const expiration = cursorExpiration();
    if (expiration !== undefined && expiration <= Date.now()) {
      return {
        provider,
        enabled: isEnabled,
        connected: false,
        connectionState: 'expired',
        detail: 'Grok Build SDK key expired. Connect again.',
      };
    }
    const key = decryptCredential('cursor');
    if (key) return { provider, enabled: isEnabled, connected: true, connectionState: 'connected' };
    if (row('cursor')?.credential_blob && secretStatus.state !== 'ready') {
      return {
        provider,
        enabled: isEnabled,
        connected: false,
        connectionState: 'locked',
        detail: 'Unlock credential storage to use Grok Build.',
      };
    }
    return { provider, enabled: isEnabled, connected: false, connectionState: 'disconnected' };
  }
  if (provider !== 'codex' && secretStatus.state !== 'ready') {
    return {
      provider,
      enabled: isEnabled,
      connected: false,
      connectionState: 'locked',
      detail: 'Unlock credential storage to use this provider.',
    };
  }
  const ready = localReadiness(provider, settings);
  return {
    provider,
    enabled: isEnabled,
    ...ready,
    connectionState: ready.connected ? 'connected' : 'disconnected',
  };
}

export function getCloudAgentSettings(): CloudAgentSettingsSnapshot {
  const settings = getSettings();
  return {
    mezairCloudAgentsEnabled: isMezairCloudAgentsEnabled(),
    providers: PROVIDERS.filter(validProvider).map((provider) =>
      providerStatus(provider, settings),
    ),
  };
}

export function isCloudAgentProviderEnabled(provider: AgentProvider): boolean {
  if (!validProvider(provider)) throw new Error('Invalid cloud agent provider.');
  return enabled(provider);
}

export function setCloudAgentProviderEnabled(
  provider: AgentProvider,
  isEnabled: boolean,
): CloudAgentSettingsSnapshot {
  if (!validProvider(provider)) throw new Error('Invalid cloud agent provider.');
  if (typeof isEnabled !== 'boolean') throw new Error('Enabled must be a boolean.');
  getDb()
    .prepare(
      `INSERT INTO cloud_agent_provider_settings (provider, enabled)
     VALUES (?, ?) ON CONFLICT(provider) DO UPDATE SET enabled = excluded.enabled, updated_at = datetime('now')`,
    )
    .run(provider, isEnabled ? 1 : 0);
  return getCloudAgentSettings();
}

export function setCloudAgentProviderConnecting(
  provider: CloudAgentConnectionProvider,
  isConnecting: boolean,
): void {
  if (!validConnectable(provider)) throw new Error('Provider cannot be connected here.');
  if (isConnecting) connectingProviders.add(provider);
  else connectingProviders.delete(provider);
}

export async function connectCloudAgentProvider(
  provider: CloudAgentConnectionProvider,
  signal?: AbortSignal,
): Promise<CloudAgentConnectionResult> {
  if (!validConnectable(provider)) throw new Error('Provider cannot be connected here.');
  if (getSecretStorageStatus().state !== 'ready') {
    return {
      snapshot: getCloudAgentSettings(),
      error:
        'Unlock or set up credential storage in Privacy settings before connecting a cloud provider.',
    };
  }
  setCloudAgentProviderConnecting(provider, true);
  const abortController = new AbortController();
  if (signal?.aborted) abortController.abort();
  const onAbort = () => abortController.abort();
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    abortController.abort();
  }, SDK_LOGIN_TIMEOUT_MS);
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const { Cursor } = await import('@cursor/sdk');
    const result = await Cursor.auth.login({
      store: null,
      apiKeyTtlMs: CURSOR_KEY_TTL_MS,
      apiKeyName: 'Mezair Cloud Agents',
      signal: abortController.signal,
      openBrowser: async (loginUrl: string) => {
        const url = new URL(loginUrl);
        if (
          url.protocol !== 'https:' ||
          url.username ||
          url.password ||
          url.port ||
          !['cursor.com', 'www.cursor.com'].includes(url.hostname)
        )
          throw new Error('Grok Build returned an unexpected sign-in URL.');
        await shell.openExternal(url.toString());
      },
    });
    if (abortController.signal.aborted) throw new Error('Grok Build connection cancelled.');
    if (!result.apiKey?.trim() || result.apiKey.length > 16_384)
      throw new Error('Grok Build login returned an invalid API key.');
    if (!Number.isFinite(result.apiKeyExpiresAtMs) || result.apiKeyExpiresAtMs <= Date.now())
      throw new Error('Grok Build login returned an expired API key.');
    saveCredential(provider, result.apiKey, result.apiKeyExpiresAtMs);
    setCloudAgentProviderConnecting(provider, false);
    return { snapshot: getCloudAgentSettings() };
  } catch {
    const message = abortController.signal.aborted
      ? timedOut
        ? 'Grok Build connection timed out.'
        : 'Grok Build connection cancelled.'
      : 'Grok Build sign-in could not be completed. Check the browser flow and try again.';
    setCloudAgentProviderConnecting(provider, false);
    return { snapshot: getCloudAgentSettings(), error: message };
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', onAbort);
    setCloudAgentProviderConnecting(provider, false);
  }
}

export function disconnectCloudAgentProvider(
  provider: CloudAgentConnectionProvider,
): CloudAgentSettingsSnapshot {
  if (!validConnectable(provider)) throw new Error('Provider cannot be disconnected here.');
  getDb()
    .prepare(
      `INSERT INTO cloud_agent_provider_settings (provider, enabled, credential_blob, expires_at_ms)
     VALUES (?, ?, NULL, NULL) ON CONFLICT(provider) DO UPDATE SET credential_blob = NULL,
       expires_at_ms = NULL, updated_at = datetime('now')`,
    )
    .run(provider, enabled(provider) ? 1 : 0);
  return getCloudAgentSettings();
}

export function readCloudAgentCredential(provider: AgentProvider): {
  env: Record<string, string>;
} {
  validateCloudAgentProvider(provider);
  const settings = getSettings();
  switch (provider) {
    case 'claude':
      throw new Error('Claude Code uses native terminal sign-in only.');
    case 'codex': {
      const token = settings.openaiApiKey?.trim();
      return { env: usableOpenAiKey(token) ? { OPENAI_API_KEY: token } : {} };
    }
    case 'openai':
      return { env: { OPENAI_API_KEY: settings.openaiApiKey! } };
    case 'azure':
      return {
        env: {
          AZURE_OPENAI_API_KEY: settings.foundryApiKey!.trim(),
          AZURE_OPENAI_ENDPOINT: settings.foundryEndpoint.trim(),
          // Existing grant readers require a nonempty version. The v1
          // driver omits the api-version query parameter entirely.
          AZURE_OPENAI_API_VERSION: azureEndpoint(settings.foundryEndpoint)?.v1
            ? 'v1'
            : settings.foundryApiVersion.trim(),
          AZURE_OPENAI_DEPLOYMENT: settings.foundryDeploymentName.trim(),
        },
      };
    case 'llmgateway':
      return {
        env: {
          [LLM_GATEWAY_KEY_ENV]: settings.llmGatewayApiKey!,
          LLMGATEWAY_BILLING_MODE: settings.llmGatewayBillingMode,
        },
      };
    case 'cursor':
      return { env: { CURSOR_API_KEY: decryptCredential('cursor')!.secret } };
  }
}

export function validateCloudAgentProvider(
  provider: AgentProvider,
): asserts provider is CloudAgentProvider {
  if (!validProvider(provider)) throw new Error('Invalid cloud agent provider.');
  if (!enabled(provider)) throw new Error(`${provider} is disabled for cloud agents.`);
  const status = providerStatus(provider, getSettings());
  // Device sign-in is an explicit option even without a portable account cache.
  if (provider === 'codex') return;
  if (!status.connected) throw new Error(status.detail ?? `${provider} is not connected.`);
}
