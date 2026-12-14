import { app, BrowserWindow, ipcMain, session } from 'electron';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';

// Run with Electron, not Node. Measures the built onboarding renderer with fixed IPC fixtures.
// It deliberately does not start application services or read real settings/credentials.
// Usage: pnpm exec electron scripts/profile-renderer.mjs [out-directory]
// Set PROFILE_LAUNCH=open or PROFILE_LAUNCH=pickup to exercise a late startup event.
const launch = process.env.PROFILE_LAUNCH;
if (launch && !['open', 'pickup'].includes(launch)) throw new Error('Invalid launch fixture');
const output = resolve(process.argv[2] ?? 'out');
const profile = mkdtempSync(join(tmpdir(), 'mezair-renderer-profile-'));
app.setPath('userData', profile);
const brand = {
  id: 'mezair',
  appName: 'Mezair',
  defaultTheme: 'dark',
  accentColor: '#d58b48',
  accentGlow: '#d58b4833',
  accentGradientEnd: '#b66b34',
};
const settings = {
  theme: 'dark',
  llmProvider: 'openai',
  cloudFeaturesEnabled: false,
  workItemConnections: [],
  userRole: launch ? 'developer' : undefined,
};
const ready = Promise.withResolvers();
let pending = false;
// Renderer telemetry reads settings before React mounts.
let bootstrapped = false;
ipcMain.handle('settings:get', () => {
  if (launch && bootstrapped) return ready.promise;
  bootstrapped = true;
  return settings;
});
ipcMain.handle('brand:get', () => brand);
ipcMain.handle('settings:provider-setup', () => 'unknown');
ipcMain.handle('metrics:track', () => null);
ipcMain.handle('launch:get-pending-intent', () => null);
ipcMain.handle('shares:pickup-pending', () => false);
if (launch) {
  for (const name of [
    'workspace:list',
    'workspace:activity-feed',
    'chat:get-personas',
    'repo:index-jobs',
  ])
    ipcMain.handle(name, () => []);
  ipcMain.handle('app-window:get-version', () => 'test');
  ipcMain.handle('app-window:get-chrome-state', () => ({}));
  ipcMain.handle('settings:codex-status', () => ({}));
  ipcMain.handle('simulator-preview:get-status', () => ({}));
  const intent = {
    repos: [],
    workspaceName: 'Example',
    sourceUrl: 'mezair://open',
    receivedAt: new Date().toISOString(),
  };
  const pickup = launch === 'pickup';
  // Deliver after both pending reads returned empty, while settings are still outstanding.
  const channel = pickup ? 'shares:pickup-pending' : 'launch:get-pending-intent';
  ipcMain.removeHandler(channel);
  ipcMain.handle(channel, ({ sender }) => {
    if (pending) return pickup ? true : intent;
    setImmediate(() => {
      pending = true;
      sender.send(pickup ? 'shares:pickup-requested' : 'launch:intent', intent);
      ready.resolve(settings);
    });
    return pickup ? false : null;
  });
}

void app
  .whenReady()
  .then(async () => {
    // Keep external font requests and other network variability out of this local fixture.
    session.defaultSession.webRequest.onBeforeRequest(
      { urls: ['http://*/*', 'https://*/*'] },
      (_details, callback) => callback({ cancel: true }),
    );
    const window = new BrowserWindow({
      show: false,
      width: 1400,
      height: 900,
      webPreferences: {
        preload: join(output, 'preload/index.js'),
        contextIsolation: true,
        sandbox: true,
      },
    });
    const errors = [];
    window.webContents.on('console-message', ({ level, message }) => {
      if (level === 'error' && !message.includes('ERR_BLOCKED_BY_CLIENT')) errors.push(message);
    });
    const started = performance.now();
    try {
      await window.loadFile(join(output, 'renderer/index.html'));
      await window.webContents.executeJavaScript(`new Promise((resolve, reject) => {
    const timeout = setTimeout(() => { observer.disconnect(); reject(new Error('Startup destination did not appear')); }, 10000);
    const check = () => {
      if (document.body.textContent.includes(${JSON.stringify(launch === 'open' ? 'Open in Mezair' : launch === 'pickup' ? 'Create your first workspace' : 'Welcome to Mezair')})) {
        clearTimeout(timeout); observer.disconnect(); resolve();
      }
    };
    const observer = new MutationObserver(check);
    observer.observe(document.body, {subtree: true, childList: true}); check();
  })`);
      const readyMs = performance.now() - started;
      await new Promise((resolve) => setTimeout(resolve, 2000));
      if (launch) {
        const expected = launch === 'pickup' ? '#/pick-up-thread' : '#/open';
        const actual = await window.webContents.executeJavaScript('location.hash');
        if (actual !== expected) throw new Error(`Expected ${expected}, received ${actual}`);
      }
      const heap = await window.webContents.executeJavaScript('performance.memory.usedJSHeapSize');
      console.log(
        JSON.stringify({
          output,
          readyMs,
          rendererHeapBytes: heap,
          processes: app.getAppMetrics(),
          errors,
        }),
      );
      if (errors.length) process.exitCode = 1;
    } catch (error) {
      console.error(error);
      process.exitCode = 1;
    } finally {
      window.destroy();
      await session.defaultSession.closeAllConnections();
      rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
      app.exit(process.exitCode ?? 0);
    }
  })
  .catch((error) => {
    console.error(error);
    app.exit(1);
  });
