import { app, autoUpdater, BrowserWindow } from 'electron';
import { dirname, isAbsolute } from 'node:path';
import type { AppUpdater, UpdateInfo } from 'electron-updater';
import type { ProviderRuntimeOptions } from 'electron-updater/out/providers/Provider.js';
import {
  updateAssetKey,
  type DesktopUpdateState,
  type UpdateTarget,
} from '../../shared/desktop-update.js';
import { updateConfig, verifyDesktopFeed } from './desktop-update-feed.js';

const UPDATE_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;
const INITIAL_UPDATE_CHECK_DELAY_MS = 15 * 1000;
const MAX_FEED_BYTES = 16 * 1024;

let state: DesktopUpdateState = { phase: 'disabled' };
let createUpdater: (() => Promise<AppUpdater>) | undefined;
let updater: AppUpdater | undefined;

function installedTarget(): UpdateTarget | null {
  if (process.platform === 'darwin' && process.arch === 'arm64') return 'macos/arm64';
  if (process.arch !== 'x64') return null;
  if (process.platform === 'win32' && !process.env.PORTABLE_EXECUTABLE_FILE) return 'windows/x64';
  // APPIMAGE can be inherited by child processes. Only update our own mounted image.
  if (
    process.platform === 'linux' &&
    isAbsolute(process.env.APPIMAGE ?? '') &&
    process.env.APPDIR === dirname(process.execPath)
  )
    return 'linux/x64';
  return null;
}

export function getUpdateState(): DesktopUpdateState {
  return state;
}

function setState(next: DesktopUpdateState): void {
  state = next;
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.webContents.isDestroyed()) win.webContents.send('app-window:update-state', state);
  }
}

function updateFailed(error: unknown) {
  console.error('[Updater] Update failed:', error);
  setState({ phase: 'error' });
}

async function readFeed(response: Response): Promise<string> {
  if (response.status !== 200 || !response.body) {
    throw new Error(`Update feed returned ${response.status}.`);
  }
  // Bound the untrusted response before trying to parse or authenticate it.
  const reader = response.body.getReader();
  const bytes = Buffer.alloc(MAX_FEED_BYTES);
  let size = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) return bytes.toString('utf8', 0, size);
    if (size + value.length > bytes.length) {
      await reader.cancel();
      throw new Error('Desktop update feed too large.');
    }
    bytes.set(value, size);
    size += value.length;
  }
}

async function configureUpdater(
  target: UpdateTarget,
  config: NonNullable<ReturnType<typeof updateConfig>>,
) {
  const { default: library } = await import('electron-updater');
  class SignedProvider extends library.Provider<UpdateInfo> {
    constructor(_options: unknown, _updater: AppUpdater, runtime: ProviderRuntimeOptions) {
      super(runtime);
    }

    async getLatestVersion(): Promise<UpdateInfo> {
      const response = await fetch(`${config.origin}/v1/${target}/feed.json`, {
        redirect: 'error',
        signal: AbortSignal.timeout(30_000),
      });
      const { version, sha512, size, releaseDate } = verifyDesktopFeed(
        await readFeed(response),
        target,
        config.key,
      );
      const key = updateAssetKey(target, version);
      if (!key) throw new Error('Invalid update version.');
      const url = `${config.origin}/v1/${key}`;
      return { version, files: [{ url, sha512, size }], path: url, sha512, releaseDate };
    }

    resolveFiles(info: UpdateInfo) {
      return info.files.map((file) => ({ url: new URL(file.url), info: file }));
    }
  }

  const client = library.autoUpdater;
  client.setFeedURL({ provider: 'custom', updateProvider: SignedProvider });
  client.allowDowngrade = false;
  client.allowPrerelease = false;
  client.disableWebInstaller = true;
  client.disableDifferentialDownload = true;
  client.autoInstallOnAppQuit = true;
  client.on('error', updateFailed);
  client.on('update-not-available', () => setState({ phase: 'current' }));
  client.on('update-available', ({ version }) => setState({ phase: 'downloading', version }));
  if (target === 'macos/arm64') {
    // electron-updater's own event fires before Squirrel has checked the app signature.
    autoUpdater.on('update-downloaded', () => {
      if (state.phase === 'downloading') setState({ phase: 'ready', version: state.version });
    });
  } else {
    client.on('update-downloaded', ({ version }) => setState({ phase: 'ready', version }));
  }
  return client;
}

export async function checkForUpdates(): Promise<void> {
  if (!createUpdater || !['idle', 'current', 'error'].includes(state.phase)) return;
  setState({ phase: 'checking' });
  try {
    updater ??= await createUpdater();
    const result = await updater.checkForUpdates();
    if (!result) throw new Error('Desktop updater is inactive.');
    await result.downloadPromise;
  } catch (error) {
    if (getUpdateState().phase !== 'error') updateFailed(error);
  }
}

export function initializeAppUpdater(): void {
  if (createUpdater || !app.isPackaged) return;
  const target = installedTarget();
  if (!target) return;
  try {
    const config = updateConfig(
      process.env.MEZAIR_UPDATE_ORIGIN,
      process.env.MEZAIR_UPDATE_PUBLIC_KEY,
    );
    if (!config) return;
    createUpdater = () => configureUpdater(target, config);
  } catch (error) {
    console.error('[Updater] Disabled due to invalid build settings:', error);
    return;
  }
  state = { phase: 'idle' };
  setTimeout(() => {
    if (state.phase === 'idle') void checkForUpdates();
  }, INITIAL_UPDATE_CHECK_DELAY_MS).unref();
  setInterval(() => void checkForUpdates(), UPDATE_CHECK_INTERVAL_MS).unref();
}
