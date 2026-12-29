import { generateKeyPairSync, sign } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { NsisUpdater } from 'electron-updater/out/NsisUpdater.js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { updateConfig } from '../desktop-update-feed.js';

const mocks = vi.hoisted(() => ({
  app: { isPackaged: true },
  send: vi.fn(),
  client: undefined as NsisUpdater | undefined,
  native: undefined as EventEmitter | undefined,
}));

vi.mock('electron', () => ({
  app: mocks.app,
  BrowserWindow: {
    getAllWindows: () => [{ webContents: { isDestroyed: () => false, send: mocks.send } }],
  },
  get autoUpdater() {
    return mocks.native;
  },
}));
vi.mock('electron-updater', async () => ({
  default: {
    Provider: (await import('electron-updater/out/providers/Provider.js')).Provider,
    get autoUpdater() {
      return mocks.client;
    },
  },
}));

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const spki = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
const origin = 'https://updates.example.com';
const fetchFeed = vi.fn<typeof fetch>();
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
const arch = Object.getOwnPropertyDescriptor(process, 'arch')!;
let client: NsisUpdater;
let directory: string;

function feed(version: string, target = 'macos/arm64') {
  const payload = JSON.stringify({
    kind: 'mezair.desktop.update.v1',
    target,
    version,
    size: 15,
    sha512: Buffer.alloc(64).toString('base64'),
    releaseDate: '2026-12-01T00:00:00Z',
    url: 'https://other.example/ignored',
  });
  return JSON.stringify({
    payload,
    signature: sign(null, Buffer.from(payload), privateKey).toString('base64'),
  });
}

function host(os: string, cpu: string) {
  Object.defineProperty(process, 'platform', { configurable: true, value: os });
  Object.defineProperty(process, 'arch', { configurable: true, value: cpu });
}

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.stubEnv('MEZAIR_UPDATE_ORIGIN', origin);
  vi.stubEnv('MEZAIR_UPDATE_PUBLIC_KEY', spki);
  vi.stubEnv('APPIMAGE', undefined);
  vi.stubEnv('PORTABLE_EXECUTABLE_FILE', undefined);
  vi.stubGlobal('fetch', fetchFeed);
  directory = mkdtempSync(join(tmpdir(), 'mezair-updater-'));
  mocks.app.isPackaged = true;
  mocks.native = new EventEmitter();
  // Use the real provider factory, version comparisons and events. Stop before any installation.
  client = mocks.client = new NsisUpdater(null, {
    isPackaged: true,
    name: 'Mezair',
    version: '1.2.3',
    userDataPath: directory,
    baseCachePath: directory,
    appUpdateConfigPath: '',
    whenReady: async () => {},
    quit: vi.fn(),
    relaunch: vi.fn(),
    onQuit: vi.fn(),
  });
  client.logger = null;
  vi.spyOn(client, 'downloadUpdate').mockResolvedValue([]);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  host('darwin', 'arm64');
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Object.defineProperty(process, 'platform', platform);
  Object.defineProperty(process, 'arch', arch);
  rmSync(directory, { recursive: true, force: true });
});

it('checks once after startup and every four hours without parallel downloads', async () => {
  vi.useFakeTimers();
  const { initializeAppUpdater, checkForUpdates } = await import('../app-updater.service.js');
  const check = vi.spyOn(client, 'checkForUpdates').mockResolvedValue(null);
  initializeAppUpdater();
  initializeAppUpdater();
  expect(check).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(15_000);
  await vi.waitFor(() => expect(check).toHaveBeenCalledTimes(1));
  await vi.advanceTimersByTimeAsync(4 * 60 * 60 * 1000 - 15_000);
  expect(check).toHaveBeenCalledTimes(2);
  await Promise.all([checkForUpdates(), checkForUpdates()]);
  expect(check).toHaveBeenCalledTimes(3);
});

it('waits for native Mac verification and leaves the update pending until normal quit', async () => {
  fetchFeed.mockResolvedValueOnce(new Response(feed('1.2.4')));
  const { initializeAppUpdater, checkForUpdates, getUpdateState } =
    await import('../app-updater.service.js');
  initializeAppUpdater();
  await checkForUpdates();
  expect(fetchFeed).toHaveBeenCalledWith(origin + '/v1/macos/arm64/feed.json', expect.any(Object));
  expect(client.downloadUpdate).toHaveBeenCalledOnce();
  expect(client.autoInstallOnAppQuit).toBe(true);
  expect(getUpdateState().phase).toBe('downloading');
  mocks.native!.emit('update-downloaded');
  expect(getUpdateState()).toEqual({ phase: 'ready', version: '1.2.4' });
  expect(mocks.send).toHaveBeenLastCalledWith('app-window:update-state', getUpdateState());
  await checkForUpdates();
  expect(fetchFeed).toHaveBeenCalledOnce();
});

it.each([
  ['win32', 'windows/x64', 'Mezair.Setup.1.2.4.exe'],
  ['linux', 'linux/x64', 'Mezair-1.2.4.AppImage'],
])('binds %s downloads to the signed target, version and digest', async (os, target, asset) => {
  host(os, 'x64');
  vi.stubEnv('APPIMAGE', '/opt/Mezair.AppImage');
  vi.stubEnv('APPDIR', dirname(process.execPath));
  fetchFeed.mockResolvedValueOnce(new Response(feed('1.2.4', target)));
  const available = vi.fn();
  client.on('update-available', available);
  const { initializeAppUpdater, checkForUpdates, getUpdateState } =
    await import('../app-updater.service.js');
  initializeAppUpdater();
  await checkForUpdates();
  expect(available.mock.calls[0][0].files).toEqual([
    {
      url: `${origin}/v1/${target}/releases/1.2.4/${asset}`,
      size: 15,
      sha512: Buffer.alloc(64).toString('base64'),
    },
  ]);
  client.emit('update-downloaded', available.mock.calls[0][0]);
  expect(getUpdateState().phase).toBe('ready');
});

it('recovers from a bad feed without downloading unsigned, cross-target, preview or older releases', async () => {
  const { initializeAppUpdater, checkForUpdates, getUpdateState } =
    await import('../app-updater.service.js');
  initializeAppUpdater();
  for (const body of [
    '{}',
    ' '.repeat(16_384) + feed('1.2.4'),
    feed('1.2.4').replace('1.2.4', '1.2.5'),
    feed('1.2.4', 'windows/x64'),
    feed('1.2.4-rc.1'),
  ]) {
    fetchFeed.mockResolvedValueOnce(new Response(body));
    await checkForUpdates();
    expect(getUpdateState().phase).toBe('error');
  }
  for (const version of ['1.2.2', '1.2.3']) {
    fetchFeed.mockResolvedValueOnce(new Response(feed(version)));
    await checkForUpdates();
    expect(getUpdateState().phase).toBe('current');
  }
  expect(client.downloadUpdate).not.toHaveBeenCalled();
});

it('rejects incomplete or unsafe build settings', () => {
  expect(updateConfig()).toBeNull();
  for (const value of [
    '',
    'http://updates.example.com',
    origin + '/path',
    origin + '?x',
    'https://u:p@updates.example.com',
  ]) {
    expect(() => updateConfig(value, spki)).toThrow();
  }
  expect(() => updateConfig(origin)).toThrow();
});

it.each([
  'unpackaged',
  'unconfigured',
  'misconfigured',
  'portable',
  'deb',
  'inherited AppImage',
  'unsupported arch',
])('skips %s builds', async (kind) => {
  if (kind === 'unpackaged') mocks.app.isPackaged = false;
  if (kind === 'misconfigured') vi.stubEnv('MEZAIR_UPDATE_PUBLIC_KEY', 'invalid');
  if (kind === 'unconfigured') {
    vi.stubEnv('MEZAIR_UPDATE_ORIGIN', '');
    vi.stubEnv('MEZAIR_UPDATE_PUBLIC_KEY', '');
  }
  if (kind === 'portable') {
    host('win32', 'x64');
    vi.stubEnv('PORTABLE_EXECUTABLE_FILE', 'Mezair.exe');
  }
  if (kind === 'inherited AppImage') {
    host('linux', 'x64');
    vi.stubEnv('APPIMAGE', '/opt/Other.AppImage');
    vi.stubEnv('APPDIR', '/tmp/other');
  }
  if (kind === 'deb') host('linux', 'x64');
  if (kind === 'unsupported arch') host('darwin', 'x64');
  const { initializeAppUpdater, checkForUpdates, getUpdateState } =
    await import('../app-updater.service.js');
  initializeAppUpdater();
  await checkForUpdates();
  expect(getUpdateState().phase).toBe('disabled');
  expect(fetchFeed).not.toHaveBeenCalled();
});
