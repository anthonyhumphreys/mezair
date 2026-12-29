import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { AgentProvider, AppSettings } from '../../shared/types.js';
import type { ProviderSetup } from '../../shared/provider-setup.js';
import { resolveCursorRuntime } from './cursor-runtime.js';
import { detectClaudeCli } from './claude-bridge.service.js';
import { parseDevinAuthStatus } from './devin-bridge.service.js';
import { resolveMuseExecutable } from './muse-bridge.service.js';
import { detectAgyCli } from './agy-bridge.service.js';
import { cloudCliEnv, isolatedDirectory, removeDirectory } from './provider-cloud/cli.js';
import { usableOpenAiKey } from './remote-api-key.js';

const execute = promisify(execFile);

export function loginStatus(provider: 'codex' | 'devin', output: string): ProviderSetup {
  if (provider === 'devin') {
    const signedIn = parseDevinAuthStatus(output);
    return signedIn === undefined ? 'unknown' : signedIn ? 'signed-in' : 'sign-in';
  }
  if (/^not logged in/im.test(output)) return 'sign-in';
  return /^logged in/im.test(output) ? 'signed-in' : 'unknown';
}

// Avoid starting an agent, opening a session, fetching model lists, or sending
// a model prompt when the user merely focuses a window.
async function cliStatus(provider: 'devin' | 'codex'): Promise<ProviderSetup> {
  const cwd = await isolatedDirectory();
  try {
    const args = provider === 'codex' ? ['login', 'status'] : ['auth', 'status'];
    const { stdout, stderr } = await execute(provider, args, {
      env: cloudCliEnv(provider),
      cwd,
      timeout: 5_000,
      windowsHide: true,
      maxBuffer: 64 * 1024,
    });
    return loginStatus(provider, (stdout + '\n' + stderr).trim());
  } catch (cause) {
    const failure = cause as NodeJS.ErrnoException & { stdout?: string; stderr?: string };
    if (failure.code === 'ENOENT') return 'missing-cli';
    const output = [failure.stdout, failure.stderr].filter(Boolean).join('\n');
    return loginStatus(provider, output) === 'sign-in' ? 'sign-in' : 'unknown';
  } finally {
    await removeDirectory(cwd);
  }
}

export async function checkProviderSetup(
  provider: AgentProvider,
  settings: Partial<Pick<AppSettings, 'openaiApiKey' | 'llmGatewayApiKey' | 'openaiModel'>>,
  storageReady: boolean,
  foundryConfigured: () => boolean,
): Promise<ProviderSetup> {
  switch (provider) {
    case 'claude': {
      const cli = await detectClaudeCli(true);
      if (!cli.installed) return 'missing-cli';
      return cli.authenticated === true
        ? 'signed-in'
        : cli.authenticated === false
          ? 'sign-in'
          : 'unknown';
    }
    case 'muse':
      return (await resolveMuseExecutable()) ? 'installed' : 'missing-cli';
    case 'agy':
      return (await detectAgyCli()).installed ? 'installed' : 'missing-cli';
    case 'cursor':
      return (await resolveCursorRuntime()) ? 'installed' : 'missing-cli';
    case 'codex':
    case 'devin':
      return cliStatus(provider);
    case 'openai':
      if (!storageReady) return 'locked';
      return usableOpenAiKey(settings.openaiApiKey) ? 'configured' : 'missing-key';
    case 'llmgateway':
      if (!storageReady) return 'locked';
      if (!settings.llmGatewayApiKey?.trim()) return 'missing-key';
      return settings.openaiModel?.trim() ? 'configured' : 'needs-model';
    case 'azure':
      return foundryConfigured() ? 'configured' : 'needs-foundry';
  }
}
