import { app, ipcMain } from 'electron';
import { supportsUsageLimits } from '../../shared/usage.js';
import { getUsageDataset } from '../services/usage.service.js';
import { getUsageLimits } from '../services/usage-limits.service.js';

export function registerUsageHandlers(): void {
  ipcMain.handle('usage:dataset', () => getUsageDataset());
  ipcMain.handle('usage:limits', (_event, provider: unknown, force: unknown) => {
    if (typeof provider !== 'string' || !supportsUsageLimits(provider))
      throw new Error('This provider does not report plan limits.');
    return getUsageLimits(provider, app.getVersion(), force === true);
  });
}
