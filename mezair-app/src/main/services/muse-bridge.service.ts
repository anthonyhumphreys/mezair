import type { MuseClient } from '@muse-code/sdk';
import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { isReasoningEffort } from '../../shared/codex-models.js';
import type { MuseAllowance, MuseCliStatus, MuseModel } from '../../shared/muse.js';
import { cliLoginEnv } from './agent-spawn-env.js';
import { isolatedDirectory, removeDirectory } from './agent-probe-directory.js';

export const MUSE_LOGIN = 'Sign in with muse login in a terminal, then check Muse Code again.';
const UPGRADE = 'Update Muse Code to version 1.5.5 or later with session MCP and sandbox support.';
const CHECK =
  'Could not verify your Muse Code subscription. Check muse usage in a terminal and try again.';

/** Only messages constructed by the adapter may cross IPC. A host error may include credentials. */
export class MuseError extends Error {
  constructor(
    message: string,
    readonly state: MuseCliStatus['state'] = 'unavailable',
  ) {
    super(message);
  }
}

/** Bound control requests, never model output or the time a person takes to answer. */
export async function museResponse<T>(request: Promise<T>, timeoutMs = 12000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      request,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new MuseError('Muse Code stopped responding. Reopen the chat.')),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function museSpawnEnv(): Record<string, string> {
  const env = cliLoginEnv();
  const paths = (env.PATH ?? '').split(delimiter).filter(isAbsolute);
  if (process.platform === 'win32' && process.env.USERPROFILE)
    env.USERPROFILE = process.env.USERPROFILE;
  paths.push(join(homedir(), '.local', 'bin'));
  if (process.platform !== 'win32') paths.push('/usr/bin', '/bin');
  return { ...env, PATH: [...new Set(paths)].join(delimiter), MUSE_NO_AUTO_UPDATE: '1' };
}

/** Use exactly the same absolute executable for detection, model discovery and chat. */
export async function resolveMuseExecutable(env = museSpawnEnv()): Promise<string | undefined> {
  for (const dir of env.PATH.split(delimiter).filter(isAbsolute)) {
    const file = join(dir, process.platform === 'win32' ? 'muse.exe' : 'muse');
    try {
      await access(file, constants.X_OK);
      if ((await stat(file)).isFile()) return file;
    } catch {
      /* Continue to the native install directory. */
    }
  }
  return undefined;
}

export async function launchMuse(options: {
  cwd: string;
  version: string;
  signal: AbortSignal;
  /** Only checkout launches opt in to trust and must revalidate it at the spawn boundary. */
  assertTrusted?: () => void;
}): Promise<MuseClient> {
  const env = museSpawnEnv();
  const museBin = await resolveMuseExecutable(env);
  if (!museBin)
    throw new MuseError('Install Muse Code, then run muse login in a terminal.', 'missing');
  const { MuseClient } = await import('@muse-code/sdk');
  options.signal.throwIfAborted();
  options.assertTrusted?.();
  // The SDK can yield again after receiving the resolved binary. Recheck the
  // trusted checkout synchronously in its child-process hook, with no intervening await.
  const spawnFn = ((...args: Parameters<typeof spawn>) => {
    options.signal.throwIfAborted();
    options.assertTrusted?.();
    return spawn(...args);
  }) as typeof spawn;
  const client = await MuseClient.spawn({
    museBin,
    ...(options.assertTrusted ? { spawnFn } : {}),
    env,
    cwd: options.cwd,
    args: [
      'serve',
      '--provider',
      'meta',
      '--contributor-mode',
      'off',
      '-c',
      'telemetry.enabled=false',
      options.assertTrusted ? '--trust-workspace' : '--no-session-log',
    ],
    clientInfo: { name: 'mezair', version: options.version },
    // account/read, usage/refresh and the actual permissionState require this handshake.
    capabilities: {
      experimentalApi: true,
      userInputDialogs: true,
      requestedCapabilities: ['sessionMcp'],
    },
    refuseDeclaredBreakingSchema: true,
    signal: options.signal,
    shutdownTimeoutMs: 1500,
  }).catch((cause: unknown) => {
    if (cause instanceof MuseError) throw cause;
    throw new MuseError('Could not start muse serve. ' + UPGRADE, 'incompatible');
  });
  const init = client.initializeResult;
  if (
    !init.experimentalApi ||
    init.sandboxAvailability !== 'available' ||
    !init.grantedCapabilities?.includes('sessionMcp')
  ) {
    await client.close();
    throw new MuseError(UPGRADE, 'incompatible');
  }
  return client;
}

async function withMuseProbe<T>(
  version: string,
  signal: AbortSignal,
  read: (client: MuseClient, cwd: string) => Promise<T>,
): Promise<T> {
  const cwd = await isolatedDirectory();
  let client: MuseClient | undefined;
  try {
    client = await launchMuse({ cwd, version, signal });
    signal.throwIfAborted();
    return await read(client, cwd);
  } finally {
    await client?.close().catch(() => undefined);
    await removeDirectory(cwd);
  }
}

/** Resume preserves the retained model. Resolve Auto in memory with no repo,
 * MCP credentials or model turn. A catalogue default can differ from the CLI setting. */
export function resolveMuseDefaultModel(signal: AbortSignal): Promise<string> {
  return withMuseProbe(
    'desktop',
    AbortSignal.any([signal, AbortSignal.timeout(5000)]),
    async (client, cwd) => {
      if (client.initializeResult.sessionDurability === 'ephemeral') {
        const session = await museResponse(client.startSession({ workspaceRoot: cwd }), 5000);
        const active = session.opening?.result.session;
        if (active?.providerId === 'meta' && active.modelId) return active.modelId;
      }
      throw new MuseError('Muse Code could not resolve Auto. Choose a specific model.');
    },
  );
}

export async function verifyMuseLogin(client: MuseClient): Promise<void> {
  const account = await client.request('account/read');
  if (account.state === 'loggedOut') throw new MuseError(MUSE_LOGIN, 'signed-out');
  if (account.state === 'apiKey' || account.state === 'envKey')
    throw new MuseError(
      'Muse Code selected an API key. Switch the CLI to a subscription login before using Mezair. No prompt was sent.',
      'api-key',
    );
  if (account.state !== 'accountLogin' || account.credentialRequired !== true)
    throw new MuseError(CHECK);
}

function allowanceFrom(value: unknown): MuseAllowance | undefined {
  const data = value as MuseAllowance | undefined;
  if (!data?.window || !data.weekly) return;
  const { observedAtMs, window, weekly } = data;
  if (
    ![
      observedAtMs,
      window.usedPercent,
      window.resetsAtMs,
      window.windowDurationMins,
      weekly.usedPercent,
      weekly.resetsAtMs,
    ].every((n) => Number.isSafeInteger(n) && n >= 0) ||
    !window.windowDurationMins
  )
    return;
  // Pick the documented fields only. Over-quota percentages can legitimately exceed 100.
  return {
    observedAtMs,
    window: {
      usedPercent: window.usedPercent,
      resetsAtMs: window.resetsAtMs,
      windowDurationMins: window.windowDurationMins,
    },
    weekly: { usedPercent: weekly.usedPercent, resetsAtMs: weekly.resetsAtMs },
  };
}

/** A browser login alone also admits pay-as-you-go accounts. Require an explicit subscription. */
export async function verifyMuseSubscription(client: MuseClient) {
  await verifyMuseLogin(client);
  const data = await client.request('usage/refresh').catch(() => {
    throw new MuseError(CHECK);
  });
  if (data.subscriptionActive === false)
    throw new MuseError(
      'Muse Code needs an active subscription. Check your plan with muse usage.',
      'no-subscription',
    );
  if (data.subscriptionActive !== true) throw new MuseError(CHECK);
  return {
    tierName: typeof data.tierName === 'string' ? data.tierName.slice(0, 80) : undefined,
    allowance: allowanceFrom(data.usage),
  };
}

type Catalogue = Awaited<ReturnType<MuseClient['listModels']>>;

/** variants is the complete list. reasoningEffortVariants only contains tiers with descriptions. */
export function museModels(catalogue: Catalogue): MuseModel[] {
  return catalogue.models
    .filter((row) => row.providerId === 'meta' && row.modelId && row.modelId !== 'auto')
    .map((row) => {
      const efforts = Array.isArray(row.variants)
        ? row.variants.filter((v: unknown) => isReasoningEffort(v) && v !== 'persistent')
        : [];
      return {
        id: row.modelId,
        label: row.displayLabel || row.modelId,
        description: row.description || undefined,
        supportedReasoningEfforts: efforts,
        defaultReasoningEffort:
          row.defaultReasoningEffort && efforts.includes(row.defaultReasoningEffort)
            ? row.defaultReasoningEffort
            : undefined,
      };
    });
}

let cached: { at: number; status: MuseCliStatus } | undefined;
let pending: Promise<MuseCliStatus> | undefined;

/** Discovery is isolated from repositories and creates neither a session nor a model turn. */
export async function getMuseCliStatus(version: string, force = false): Promise<MuseCliStatus> {
  if (!force && cached && Date.now() - cached.at < 60_000) return cached.status;
  pending ??= discover(version)
    .then((status) => {
      cached = { status, at: Date.now() };
      return status;
    })
    .finally(() => {
      pending = undefined;
    });
  return pending;
}

async function discover(version: string): Promise<MuseCliStatus> {
  let cliVersion: string | undefined;
  try {
    return await withMuseProbe<MuseCliStatus>(
      version,
      AbortSignal.timeout(6000),
      async (client) => {
        cliVersion = client.initializeResult.serverInfo.version;
        const [subscription, catalogue] = await museResponse(
          Promise.all([verifyMuseSubscription(client), client.listModels()]),
          10000,
        );
        return {
          state: 'ready',
          version: cliVersion,
          models: museModels(catalogue),
          ...subscription,
        };
      },
    );
  } catch (error) {
    const failure = error instanceof MuseError ? error : new MuseError(CHECK);
    return { state: failure.state, message: failure.message, version: cliVersion, models: [] };
  }
}
