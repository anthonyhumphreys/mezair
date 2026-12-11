import { ipcMain } from 'electron';
import type { IpcMainInvokeEvent } from 'electron';
import {
  createGrokCloudClient,
  grokCloudCredentialFingerprint,
  watchGrokCloudRun,
} from '../services/grok-cloud.service.js';
import {
  getDirectGrokCloudKey,
  hasDirectGrokCloudKey,
  removeDirectGrokCloudKey,
  saveDirectGrokCloudKey,
} from '../services/cloud-agent-settings.service.js';

import type { AgentProvider } from '../../shared/types.js';
import type { CloudAgentConnectionProvider } from '../../shared/cloud-agent.js';
import {
  connectCloudAgentProvider,
  disconnectCloudAgentProvider,
  getCloudAgentSettings,
  setCloudAgentProviderEnabled,
} from '../services/cloud-agent-settings.service.js';

const activeConnections = new Map<CloudAgentConnectionProvider, AbortController>();

const CONNECTABLE = new Set<CloudAgentConnectionProvider>(['cursor', 'devin']);

function requireConnectable(value: unknown): CloudAgentConnectionProvider {
  if (typeof value !== 'string' || !CONNECTABLE.has(value as CloudAgentConnectionProvider))
    throw new Error('Unsupported cloud agent provider connection.');
  return value as CloudAgentConnectionProvider;
}

export function registerCloudAgentSettingsHandlers(): void {
  // A renderer that listed with account A may never act on the same IDs as account B.
  const checked = new WeakMap<IpcMainInvokeEvent['sender'], string>();
  function client(event: IpcMainInvokeEvent, requireChecked = true) {
    const key = getDirectGrokCloudKey();
    const fingerprint = grokCloudCredentialFingerprint(key);
    if (requireChecked && checked.get(event.sender) !== fingerprint) {
      throw new Error('The Grok Build connection changed. Load agents again.');
    }
    return { key, fingerprint, api: createGrokCloudClient(key) };
  }
  const watches = new WeakMap<
    IpcMainInvokeEvent['sender'],
    { id: string; controller: AbortController }
  >();
  ipcMain.handle('grok-cloud:watch', (event, agent: unknown, run: unknown, id: unknown) => {
    if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id)) throw new Error('Invalid watch.');
    const request = client(event);
    const { sender } = event;
    watches.get(sender)?.controller.abort();
    const controller = new AbortController();
    watches.set(sender, { id, controller });
    const close = () => controller.abort();
    sender.once('destroyed', close);
    void watchGrokCloudRun(
      request.key,
      agent,
      run,
      (update) => {
        if (sender.isDestroyed() || controller.signal.aborted) return;
        try {
          if (grokCloudCredentialFingerprint(getDirectGrokCloudKey()) === request.fingerprint) {
            sender.send('grok-cloud:update', { watchId: id, ...update });
            return;
          }
        } catch {
          // Store was locked or the key removed while this stream was running.
        }
        sender.send('grok-cloud:update', {
          watchId: id,
          error: 'The Grok Build connection changed. Load agents again.',
          finished: true,
        });
        controller.abort();
      },
      controller.signal,
    )
      .catch(() => {
        if (!sender.isDestroyed() && !controller.signal.aborted) {
          sender.send('grok-cloud:update', {
            watchId: id,
            error: 'Could not watch this run.',
            finished: true,
          });
        }
      })
      .finally(() => {
        sender.off('destroyed', close);
        if (watches.get(sender)?.controller === controller) watches.delete(sender);
      });
  });
  ipcMain.handle('grok-cloud:unwatch', (event, id: unknown) => {
    const current = watches.get(event.sender);
    if (current && current.id === id) current.controller.abort();
  });
  ipcMain.handle('grok-cloud:has-key', () => hasDirectGrokCloudKey());
  ipcMain.handle('grok-cloud:save-key', (event, key: unknown) => {
    watches.get(event.sender)?.controller.abort();
    checked.delete(event.sender);
    saveDirectGrokCloudKey(key);
  });
  ipcMain.handle('grok-cloud:clear-key', (event) => {
    watches.get(event.sender)?.controller.abort();
    checked.delete(event.sender);
    removeDirectGrokCloudKey();
  });
  ipcMain.handle('grok-cloud:list', async (event, cursor: unknown) => {
    const request = client(event, cursor !== undefined);
    const result = await request.api.list(cursor);
    if (grokCloudCredentialFingerprint(getDirectGrokCloudKey()) !== request.fingerprint) {
      throw new Error('The Grok Build connection changed. Load agents again.');
    }
    checked.set(event.sender, request.fingerprint);
    return result;
  });
  ipcMain.handle(
    'grok-cloud:launch',
    (event, repository: unknown, task: unknown, requestId: unknown) =>
      client(event).api.launch(repository, task, requestId),
  );
  ipcMain.handle('grok-cloud:runs', (event, agent: unknown) => client(event).api.runs(agent));
  ipcMain.handle('grok-cloud:send', (event, agent: unknown, prompt: unknown, mode: unknown) =>
    client(event).api.send(agent, prompt, mode),
  );
  ipcMain.handle('grok-cloud:cancel', (event, agent: unknown, run: unknown) =>
    client(event).api.cancel(agent, run),
  );

  ipcMain.handle('cloud-agent-settings:get', () => getCloudAgentSettings());
  ipcMain.handle(
    'cloud-agent-settings:set-enabled',
    (_event, provider: AgentProvider, enabled: boolean) =>
      setCloudAgentProviderEnabled(provider, enabled),
  );
  ipcMain.handle('cloud-agent-settings:connect', async (_event, rawProvider: unknown) => {
    const provider = requireConnectable(rawProvider);
    if (activeConnections.has(provider))
      throw new Error(`${provider} connection is already in progress.`);
    const controller = new AbortController();
    activeConnections.set(provider, controller);
    try {
      return await connectCloudAgentProvider(provider, controller.signal);
    } finally {
      if (activeConnections.get(provider) === controller) activeConnections.delete(provider);
    }
  });
  ipcMain.handle('cloud-agent-settings:disconnect', (_event, rawProvider: unknown) => {
    const provider = requireConnectable(rawProvider);
    activeConnections.get(provider)?.abort();
    return disconnectCloudAgentProvider(provider);
  });
  ipcMain.handle('cloud-agent-settings:cancel', (_event, rawProvider: unknown) => {
    const provider = requireConnectable(rawProvider);
    activeConnections.get(provider)?.abort();
  });
}
