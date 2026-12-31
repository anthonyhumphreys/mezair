import { app, BrowserWindow, ipcMain } from 'electron';
import { designTheme } from '../services/theme-design.service.js';
import { getThemeDesignOptions } from '../services/theme-design-models.js';
import { clearOverviewCaches } from '../services/overview.service.js';
import type { SecretStorageProvider, SecretVaultSetup } from '../../shared/secret-storage.js';
import {
  configureSecretVault,
  unlockSecretVault,
  lockSecretVault,
  selectSecretStorageProvider,
} from '../services/auth.service.js';
import {
  getCredentialStorageStatus,
  maskSavedSettings,
  migrateSavedCredentials,
} from '../services/credential-storage.service.js';
import type { AppSettings, LlmGatewayBillingMode } from '../../shared/types.js';
import {
  getSettings,
  updateSettings,
  testFoundryConnection,
  testDocsProviderConnection,
  testGitConnection,
  resetOnboardingState,
} from '../services/settings.service.js';
import { resetLlmClient, foundryConfigured } from '../services/llm.service.js';
import { checkProviderSetup } from '../services/provider-setup.service.js';
import { isAgentProvider } from '../../shared/agent-providers.js';
import { providerTestFailure } from '../../shared/provider-setup.js';
import { emitCompanionEvent } from '../services/companion-events.service.js';
import {
  getLocalLlmCapabilities,
  invalidateAppleLocalModelStatus,
  testPreferredLocalModel,
} from '../services/local-llm.service.js';
import { getActiveProvider } from '../services/workitem-provider.js';
import {
  readCodexAgentsFile,
  writeCodexAgentsFile,
} from '../services/codex-agents-file.service.js';
import { detectCodexCli, setCodexAgentMaxThreads } from '../services/codex-bridge.service.js';
import { getClaudeCliStatus, startClaudeAuthLogin } from '../services/claude-bridge.service.js';
import { detectCursorCli } from '../services/cursor-bridge.service.js';
import { getMuseCliStatus } from '../services/muse-bridge.service.js';
import { detectAgyCli } from '../services/agy-bridge.service.js';
import { detectDevinCli, startDevinAuthLogin } from '../services/devin-bridge.service.js';
import { getCodexRuntimeStatus, installCodexRuntime } from '../services/codex-runtime.service.js';
import {
  disconnectLlmGateway,
  getLlmGatewayStatus,
  startLlmGatewayLogin,
} from '../services/llm-gateway.service.js';
import {
  isNotionMcpInstalled,
  installNotionMcp,
  startNotionOAuthFlow,
  exchangeNotionOAuthCode,
} from '../services/notion.service.js';
import {
  onMeshCredentialStorageChanged,
  resumeSyncAfterCredentialStorageReady,
} from '../services/sync-runtime.service.js';

let themeSettingsRevision = 0;
const pendingCliChecks = new Map<string, ReturnType<typeof checkProviderSetup>>();

export function registerSettingsHandlers(): void {
  ipcMain.handle('settings:theme-design-options', (_event, force: unknown) => {
    if (force !== undefined && typeof force !== 'boolean')
      throw new Error('Invalid model refresh request.');
    return getThemeDesignOptions(force === true);
  });
  ipcMain.handle('settings:design-theme', (event, input: unknown) =>
    designTheme(input, event.sender.id),
  );
  const storageChanged = (): ReturnType<typeof getCredentialStorageStatus> => {
    resetLlmClient();
    onMeshCredentialStorageChanged();
    emitCompanionEvent('settings');
    const status = getCredentialStorageStatus();
    if (status.state === 'ready') void resumeSyncAfterCredentialStorageReady();
    return status;
  };
  ipcMain.handle('settings:secret-storage-status', () => getCredentialStorageStatus());
  ipcMain.handle('settings:secret-vault-setup', async (_event, input: SecretVaultSetup) => {
    if (
      input === null ||
      typeof input !== 'object' ||
      !['passphrase', 'key-file'].includes(input.mode)
    )
      throw new Error('Choose passphrase or key-file storage.');
    await configureSecretVault(input);
    migrateSavedCredentials();
    return storageChanged();
  });
  ipcMain.handle('settings:secret-vault-unlock', async (_event, passphrase?: string) => {
    if (passphrase !== undefined && typeof passphrase !== 'string')
      throw new Error('Invalid vault passphrase.');
    await unlockSecretVault(passphrase);
    if (getCredentialStorageStatus().state === 'ready') migrateSavedCredentials();
    return storageChanged();
  });
  ipcMain.handle('settings:secret-vault-lock', () => {
    lockSecretVault();
    return storageChanged();
  });
  ipcMain.handle('settings:secret-storage-select', (_event, provider: SecretStorageProvider) => {
    selectSecretStorageProvider(provider);
    if (getCredentialStorageStatus().state === 'ready') migrateSavedCredentials();
    return storageChanged();
  });
  ipcMain.handle('settings:secret-storage-migrate', () => {
    const result = migrateSavedCredentials();
    storageChanged();
    return result;
  });
  ipcMain.handle('settings:codex-runtime-status', () => getCodexRuntimeStatus());
  ipcMain.handle('settings:codex-runtime-install', () => installCodexRuntime());

  ipcMain.handle('settings:get', () => {
    try {
      const settings = getSettings();
      // Strip secrets from the response — renderer gets masked values
      return maskSavedSettings(settings);
    } catch (err) {
      console.error('[Settings IPC] Error getting settings:', err);
      throw err;
    }
  });

  ipcMain.handle('settings:update', (event, partial: Partial<AppSettings>) => {
    try {
      // Don't update secrets if the masked placeholder was sent back
      const cleaned = { ...partial };
      if (cleaned.foundryApiKey === '••••••••') delete cleaned.foundryApiKey;
      if (cleaned.openaiApiKey === '••••••••') delete cleaned.openaiApiKey;
      if (cleaned.llmGatewayApiKey === '••••••••') delete cleaned.llmGatewayApiKey;
      if (cleaned.adoPat === '••••••••') delete cleaned.adoPat;
      if (cleaned.linearApiKey === '••••••••') delete cleaned.linearApiKey;
      if (cleaned.jiraApiToken === '••••••••') delete cleaned.jiraApiToken;
      if (cleaned.confluencePat === '••••••••') delete cleaned.confluencePat;
      if (cleaned.githubPat === '••••••••') delete cleaned.githubPat;
      if (cleaned.notionOauthToken === '••••••••') delete cleaned.notionOauthToken;

      updateSettings(cleaned);
      if (cleaned.theme !== undefined || cleaned.customThemes !== undefined) {
        const current = getSettings();
        const themeUpdate = {
          theme: current.theme,
          customThemes: current.customThemes ?? [],
          revision: ++themeSettingsRevision,
        };
        for (const win of BrowserWindow.getAllWindows()) {
          if (win.webContents.id === event.sender.id) continue;
          try {
            if (win.isDestroyed() || win.webContents.isDestroyed()) continue;
            win.webContents.send('settings:theme-changed', themeUpdate);
          } catch {
            console.warn('[Settings IPC] Could not notify a window about saved theme settings.');
          }
        }
      }
      clearOverviewCaches();
      resetLlmClient();
      invalidateAppleLocalModelStatus();
      emitCompanionEvent('settings');
    } catch (err) {
      console.error('[Settings IPC] Error updating settings:', err);
      throw err;
    }
  });

  ipcMain.handle('settings:codex-status', async () => {
    try {
      return await detectCodexCli();
    } catch (err) {
      console.error('[Settings IPC] Error detecting Codex CLI:', err);
      throw err;
    }
  });

  ipcMain.handle('settings:muse-status', (_event, force?: boolean) =>
    getMuseCliStatus(app.getVersion(), force === true),
  );
  ipcMain.handle('settings:agy-status', () => detectAgyCli());

  ipcMain.handle('settings:cursor-status', async () => {
    try {
      return await detectCursorCli();
    } catch (err) {
      console.error('[Settings IPC] Error detecting Cursor CLI:', err);
      throw err;
    }
  });

  ipcMain.handle('settings:claude-status', (_event, force?: boolean) =>
    getClaudeCliStatus(force === true),
  );
  ipcMain.handle('settings:claude-login', () => startClaudeAuthLogin());

  ipcMain.handle('settings:devin-status', async () => {
    try {
      return await detectDevinCli();
    } catch (err) {
      console.error('[Settings IPC] Error detecting Devin CLI:', err);
      throw err;
    }
  });

  ipcMain.handle('settings:devin-login', async () => {
    try {
      return await startDevinAuthLogin();
    } catch (err) {
      console.error('[Settings IPC] Error starting Devin login:', err);
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle(
    'settings:llmgateway-status',
    (_event, forceModels?: boolean, billingMode?: LlmGatewayBillingMode) =>
      getLlmGatewayStatus(forceModels, billingMode),
  );

  ipcMain.handle(
    'settings:llmgateway-connect',
    async (_event, billingMode: LlmGatewayBillingMode) => {
      const status = await startLlmGatewayLogin(billingMode);
      resetLlmClient();
      emitCompanionEvent('settings');
      return status;
    },
  );

  ipcMain.handle('settings:llmgateway-disconnect', async () => {
    const status = await disconnectLlmGateway();
    resetLlmClient();
    emitCompanionEvent('settings');
    return status;
  });

  ipcMain.handle('settings:codex-agent-max-threads', async (_event, maxThreads: number) => {
    setCodexAgentMaxThreads(maxThreads);
    return detectCodexCli();
  });

  ipcMain.handle('settings:provider-setup', async (_event, provider: unknown) => {
    if (!isAgentProvider(provider)) throw new Error('Unknown AI connection.');
    try {
      if (provider === 'openai' || provider === 'llmgateway') {
        const ready = getCredentialStorageStatus().state === 'ready';
        return await checkProviderSetup(
          provider,
          ready ? getSettings() : {},
          ready,
          foundryConfigured,
        );
      }
      // The status bar and setup cards can focus at the same time. Share
      // only the pending local probe, and never cache account or key data.
      const pending = pendingCliChecks.get(provider);
      if (pending) return await pending;
      const probe = checkProviderSetup(provider, {}, true, foundryConfigured).finally(() =>
        pendingCliChecks.delete(provider),
      );
      pendingCliChecks.set(provider, probe);
      return await probe;
    } catch {
      return 'unknown';
    }
  });

  ipcMain.handle('settings:test-foundry', async (_event, provider: unknown) => {
    try {
      if (!isAgentProvider(provider) || provider !== getSettings().llmProvider)
        return {
          ok: false,
          error: 'The primary agent changed. Check your selection before sending a test.',
        };
      return await testFoundryConnection();
    } catch (err) {
      return { ok: false, error: providerTestFailure(err) };
    }
  });

  ipcMain.handle('settings:local-llm-capabilities', () => getLocalLlmCapabilities());

  ipcMain.handle('settings:test-local-llm', async () => {
    try {
      return await testPreferredLocalModel();
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle('settings:test-workitem-provider', async () => {
    try {
      const settings = getSettings();
      console.log('[Settings IPC] Testing work item provider:', settings.workItemProvider);
      const provider = getActiveProvider();
      if (!provider) return { ok: false, error: 'No work item provider selected' };
      const result = await provider.testConnection();
      console.log('[Settings IPC] Test result:', result);
      return result;
    } catch (err) {
      console.error('[Settings IPC] Test error:', err);
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle('settings:linear-teams', async () => {
    try {
      const { listLinearTeams } = await import('../services/linear.service.js');
      return await listLinearTeams();
    } catch (err) {
      console.error('[Settings IPC] Error listing Linear teams:', err);
      return [];
    }
  });

  ipcMain.handle('settings:test-confluence', async () => {
    try {
      const { confluenceProvider } = await import('../services/confluence.service.js');
      return confluenceProvider.testConnection();
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle('settings:test-docs-provider', async () => {
    try {
      return await testDocsProviderConnection();
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle('settings:test-git', async () => {
    try {
      return await testGitConnection();
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle('settings:notion-mcp-status', async () => {
    try {
      const installed = await isNotionMcpInstalled();
      return { installed };
    } catch (err) {
      return { installed: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle('settings:notion-mcp-install', async () => {
    try {
      return await installNotionMcp();
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle('settings:notion-oauth-start', async () => {
    try {
      return await startNotionOAuthFlow();
    } catch (err) {
      return { authUrl: '', state: '', error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle('settings:notion-oauth-exchange', async (_event, code: string) => {
    try {
      return await exchangeNotionOAuthCode(code);
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle('settings:codex-agents:get', async () => {
    try {
      return await readCodexAgentsFile();
    } catch (err) {
      console.error('[Settings IPC] Error reading Codex AGENTS.md:', err);
      throw err;
    }
  });

  ipcMain.handle('settings:codex-agents:save', async (_event, content: string) => {
    try {
      return await writeCodexAgentsFile(content);
    } catch (err) {
      console.error('[Settings IPC] Error saving Codex AGENTS.md:', err);
      throw err;
    }
  });

  ipcMain.handle('settings:reset-onboarding', async () => {
    try {
      resetOnboardingState();
      return { success: true };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : String(err) };
    }
  });
}
