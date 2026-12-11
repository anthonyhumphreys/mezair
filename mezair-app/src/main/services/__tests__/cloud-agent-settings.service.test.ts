import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SCHEMA_SQL } from '../../db/schema.js';

vi.mock('node:os', () => ({
  default: { homedir: () => '/tmp/mezair-cloud-auth-test-no-user-home' },
}));
const db = new Database(':memory:');
db.exec(SCHEMA_SQL);
const { login } = vi.hoisted(() => ({ login: vi.fn() }));
const secretStorage = vi.hoisted(() => ({ state: 'ready' }));
const settings = vi.hoisted(() => ({
  llmGatewayBillingMode: 'devpass',
  llmProvider: 'codex',
  enabledLlmProviders: ['codex'],
  localLlmMode: 'off',
  localLlmProvider: 'apple',
  localLlmEndpoint: '',
  localLlmModel: '',
  ollamaEndpoint: '',
  ollamaModel: '',
  lmStudioEndpoint: '',
  lmStudioModel: '',
  threadAssistProvider: 'off',
  foundryEndpoint: '',
  foundryDeploymentName: '',
  foundryApiVersion: '2024-10-21',
  foundryApiKey: undefined as string | undefined,
  openaiApiKey: undefined as string | undefined,
  llmGatewayApiKey: undefined as string | undefined,
}));
vi.mock('../../db/database.js', () => ({ getDb: () => db }));
vi.mock('../settings.service.js', () => ({ getSettings: () => settings }));
vi.mock('../auth.service.js', () => ({
  encryptSecret: (value: string) => Buffer.from(`encrypted:${value}`),
  decryptSecret: (value: Buffer | null) =>
    value?.toString().replace(/^encrypted:/, '') ?? undefined,
  getSecretStorageStatus: () => secretStorage,
}));
vi.mock('electron', () => ({ shell: { openExternal: vi.fn() } }));
vi.mock('@cursor/sdk', () => ({ Cursor: { auth: { login } } }));

import {
  connectCloudAgentProvider,
  disconnectCloudAgentProvider,
  getCloudAgentSettings,
  isCloudAgentProviderEnabled,
  readCloudAgentCredential,
  setCloudAgentProviderEnabled,
  validateDevinCredentialsToml,
  validateCloudAgentProvider,
} from '../cloud-agent-settings.service.js';

beforeEach(() => {
  vi.stubEnv('CODEX_HOME', '/tmp/mezair-cloud-auth-test-no-user-home/codex');
  vi.stubEnv('XDG_DATA_HOME', '/tmp/mezair-cloud-auth-test-no-user-home/data');
  vi.stubEnv('MEZAIR_CLOUD_AGENTS_ENABLED', 'false');
  db.exec('DELETE FROM cloud_agent_provider_settings');
  settings.openaiApiKey = undefined;
  settings.foundryApiKey = undefined;
  settings.foundryEndpoint = '';
  settings.foundryDeploymentName = '';
  settings.llmGatewayApiKey = undefined;
  login.mockReset();
  secretStorage.state = 'ready';
});

afterEach(() => vi.unstubAllEnvs());

describe('cloud agent provider settings', () => {
  it('does not start browser login when credentials cannot be saved', async () => {
    secretStorage.state = 'locked';
    const result = await connectCloudAgentProvider('cursor');
    expect(result.error).toMatch(/credential storage/);
    expect(login).not.toHaveBeenCalled();
  });

  it('defaults only Codex to enabled and never returns credentials in status', () => {
    const snapshot = getCloudAgentSettings();
    expect(snapshot.mezairCloudAgentsEnabled).toBe(false);
    expect(
      snapshot.providers.filter(({ enabled }) => enabled).map(({ provider }) => provider),
    ).toEqual(['codex']);
    expect(
      snapshot.providers.every((status) => !('secret' in status) && !('apiKey' in status)),
    ).toBe(true);
  });

  it('shows portable Codex credentials separately from ambient keys and device sign-in', () => {
    vi.stubEnv('OPENAI_API_KEY', 'not-for-a-worker');
    vi.stubEnv('CODEX_API_KEY', 'other-ambient-key');
    const status = () => getCloudAgentSettings().providers.find((row) => row.provider === 'codex');
    expect(status()).toMatchObject({
      connected: false,
      codexAuth: { hostLogin: false, savedApiKey: false },
    });
    expect(readCloudAgentCredential('codex')).toEqual({ env: {} });
    settings.openaiApiKey = 'sk-placeholder';
    expect(status()?.connected).toBe(false);
    settings.openaiApiKey = 'sk-test-usable';
    expect(status()?.codexAuth).toEqual({ hostLogin: false, savedApiKey: true });
    expect(JSON.stringify(status())).not.toContain('sk-test-usable');
  });

  it('enables Mezair Cloud Agents only when the explicit flag is true', () => {
    vi.stubEnv('MEZAIR_CLOUD_AGENTS_ENABLED', '1');
    expect(getCloudAgentSettings().mezairCloudAgentsEnabled).toBe(false);

    vi.stubEnv('MEZAIR_CLOUD_AGENTS_ENABLED', 'true');
    expect(getCloudAgentSettings().mezairCloudAgentsEnabled).toBe(true);
  });

  it('keeps the local Antigravity provider outside cloud credentials', () => {
    expect(getCloudAgentSettings().providers.map(({ provider }) => provider)).not.toContain('agy');
    expect(() => setCloudAgentProviderEnabled('agy', true)).toThrow('Invalid cloud agent provider');
    expect(() => readCloudAgentCredential('agy')).toThrow('Invalid cloud agent provider');
  });

  it('persists enablement, validates readiness, and maps saved API credentials to worker env', () => {
    settings.openaiApiKey = 'private-openai-key';
    setCloudAgentProviderEnabled('openai', true);
    expect(isCloudAgentProviderEnabled('openai')).toBe(true);
    validateCloudAgentProvider('openai');
    expect(readCloudAgentCredential('openai')).toEqual({
      env: { OPENAI_API_KEY: 'private-openai-key' },
    });
    expect(() => validateCloudAgentProvider('cursor')).toThrow('disabled');
  });

  it('stores the Cursor SDK returned key encrypted and only exposes it to the main process', async () => {
    login.mockResolvedValue({
      apiKey: 'cursor-private-key',
      apiKeyExpiresAtMs: Date.now() + 60000,
    });
    const result = await connectCloudAgentProvider('cursor');
    const stored = db
      .prepare('SELECT credential_blob FROM cloud_agent_provider_settings WHERE provider = ?')
      .get('cursor') as { credential_blob: Buffer };
    expect(stored.credential_blob.toString()).toContain('encrypted:');
    expect(result.snapshot.providers.find(({ provider }) => provider === 'cursor')).toMatchObject({
      connected: true,
    });
    expect(
      result.snapshot.providers.find(({ provider }) => provider === 'cursor'),
    ).not.toHaveProperty('apiKey');
    setCloudAgentProviderEnabled('cursor', true);
    expect(readCloudAgentCredential('cursor').env).toEqual({
      CURSOR_API_KEY: 'cursor-private-key',
    });
  });

  it('removes a provider credential on disconnect', async () => {
    login.mockResolvedValue({
      apiKey: 'cursor-private-key',
      apiKeyExpiresAtMs: Date.now() + 60000,
    });
    await connectCloudAgentProvider('cursor');
    disconnectCloudAgentProvider('cursor');
    expect(
      db
        .prepare(
          'SELECT credential_blob, enabled FROM cloud_agent_provider_settings WHERE provider = ?',
        )
        .get('cursor'),
    ).toEqual({
      credential_blob: null,
      enabled: 0,
    });
  });

  it('accepts only bounded Devin TOML containing the documented api_token field', () => {
    expect(validateDevinCredentialsToml('api_token = "synthetic-devin-api-token"')).toBe(true);
    expect(validateDevinCredentialsToml('access_token = "synthetic-devin-api-token"')).toBe(false);
    expect(validateDevinCredentialsToml('api_token = "short"')).toBe(false);
    expect(validateDevinCredentialsToml('api_token = [invalid')).toBe(false);
    expect(validateDevinCredentialsToml(`api_token = "${'x'.repeat(65 * 1024)}"`)).toBe(false);
  });
  it('keeps selected gateway billing mode and its key together for the worker', () => {
    settings.llmGatewayApiKey = 'fixture-gateway-key';
    setCloudAgentProviderEnabled('llmgateway', true);
    expect(readCloudAgentCredential('llmgateway')).toEqual({
      env: { LLMGATEWAY_API_KEY: 'fixture-gateway-key', LLMGATEWAY_BILLING_MODE: 'devpass' },
    });
  });

  it('does not persist a key returned after login cancellation', async () => {
    const controller = new AbortController();
    login.mockImplementation(async () => {
      controller.abort();
      return { apiKey: 'cancelled-fixture-key', apiKeyExpiresAtMs: Date.now() + 60_000 };
    });
    const result = await connectCloudAgentProvider('cursor', controller.signal);
    expect(result.error).toMatch(/cancelled/);
    expect(result.snapshot.providers.find(({ provider }) => provider === 'cursor')?.connected).toBe(
      false,
    );
    expect(
      db
        .prepare(
          "SELECT credential_blob FROM cloud_agent_provider_settings WHERE provider='cursor'",
        )
        .get(),
    ).toBeUndefined();
  });

  it('rejects expired keys and stops grants after the provider is disabled', async () => {
    login.mockResolvedValueOnce({
      apiKey: 'expired-fixture-key',
      apiKeyExpiresAtMs: Date.now() - 1,
    });
    expect((await connectCloudAgentProvider('cursor')).error).toBeDefined();
    login.mockResolvedValue({
      apiKey: 'valid-fixture-key',
      apiKeyExpiresAtMs: Date.now() + 60_000,
    });
    await connectCloudAgentProvider('cursor');
    setCloudAgentProviderEnabled('cursor', true);
    setCloudAgentProviderEnabled('cursor', false);
    expect(() => readCloudAgentCredential('cursor')).toThrow(/disabled/);
  });
});

it('allows a validated Azure v1 credential and never reports missing or malformed grants as ready', () => {
  setCloudAgentProviderEnabled('azure', true);
  settings.foundryApiKey = 'synthetic-key';
  settings.foundryDeploymentName = 'worker';
  for (const url of [
    '',
    'http://example.test',
    'https://user:pass@example.test',
    'https://example.test/path',
    'https://example.test/openai/v1?key=redacted',
  ]) {
    settings.foundryEndpoint = url;
    expect(() => validateCloudAgentProvider('azure')).toThrow();
  }
  settings.foundryEndpoint = 'https://example.test/openai/v1/';
  expect(readCloudAgentCredential('azure').env).toEqual({
    AZURE_OPENAI_API_KEY: 'synthetic-key',
    AZURE_OPENAI_ENDPOINT: settings.foundryEndpoint,
    AZURE_OPENAI_DEPLOYMENT: 'worker',
    AZURE_OPENAI_API_VERSION: 'v1',
  });
  expect(JSON.stringify(getCloudAgentSettings())).not.toContain('synthetic-key');
  secretStorage.state = 'locked';
  expect(() => readCloudAgentCredential('azure')).toThrow(/Unlock/);
});
