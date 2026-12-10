import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: never, ...args: unknown[]) => unknown>(),
  getKey: vi.fn(),
  saveKey: vi.fn(),
  removeKey: vi.fn(),
}));

vi.mock('electron', () => ({
  ipcMain: { handle: (name: string, handler: never) => mocks.handlers.set(name, handler) },
}));
vi.mock('../../services/cloud-agent-settings.service.js', () => ({
  connectCloudAgentProvider: vi.fn(),
  disconnectCloudAgentProvider: vi.fn(),
  getCloudAgentSettings: vi.fn(),
  setCloudAgentProviderEnabled: vi.fn(),
  getDirectGrokCloudKey: mocks.getKey,
  hasDirectGrokCloudKey: () => true,
  saveDirectGrokCloudKey: mocks.saveKey,
  removeDirectGrokCloudKey: mocks.removeKey,
}));

import { registerCloudAgentSettingsHandlers } from '../cloud-agent-settings.ipc.js';

const providerFetch = vi.fn<typeof fetch>();
const eventFor = (sender = {}) => ({ sender }) as never;
function call(channel: string, event: never, ...args: unknown[]): Promise<unknown> {
  return Promise.resolve().then(() => mocks.handlers.get(channel)!(event, ...args));
}

describe('Grok Build Cloud Desktop IPC', () => {
  beforeEach(() => {
    mocks.handlers.clear();
    mocks.getKey.mockReturnValue('account-A');
    providerFetch.mockReset();
    vi.stubGlobal('fetch', providerFetch);
    registerCloudAgentSettingsHandlers();
  });

  afterEach(() => vi.unstubAllGlobals());

  it('requires that this renderer loaded agents with the current credential', async () => {
    const event = eventFor();
    providerFetch.mockResolvedValue(Response.json({ items: [] }));
    await expect(call('grok-cloud:runs', event, 'bc-scratch')).rejects.toThrow('Load agents again');
    await expect(call('grok-cloud:list', event, undefined)).resolves.toEqual({ agents: [] });
    await expect(
      call('grok-cloud:send', eventFor(), 'bc-scratch', 'benign task', 'steer'),
    ).rejects.toThrow('Load agents again');
    mocks.getKey.mockReturnValue('account-B');
    await expect(call('grok-cloud:cancel', event, 'bc-scratch', 'run-scratch')).rejects.toThrow(
      'Load agents again',
    );
    expect(providerFetch).toHaveBeenCalledTimes(1);
  });

  it('invalidates access upon explicit removal without cancelling or refreshing anything', async () => {
    const event = eventFor();
    providerFetch.mockResolvedValue(Response.json({ items: [] }));
    await expect(call('grok-cloud:list', event, undefined)).resolves.toEqual({ agents: [] });
    await call('grok-cloud:clear-key', event);
    expect(mocks.removeKey).toHaveBeenCalledOnce();
    await expect(call('grok-cloud:runs', event, 'bc-scratch')).rejects.toThrow('Load agents again');
    expect(providerFetch).toHaveBeenCalledTimes(1);
  });
});
