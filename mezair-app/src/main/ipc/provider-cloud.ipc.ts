import { ipcMain, type IpcMainInvokeEvent, type WebContents } from 'electron';
import { ProviderCloudService } from '../services/provider-cloud.service.js';
import { getWorkspace } from '../services/workspace.service.js';

function workspace(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 128)
    throw new Error('Choose a workspace first.');
  return getWorkspace(value).id;
}

export function registerProviderCloudHandlers(): void {
  const services = new WeakMap<WebContents, ProviderCloudService>();
  function service({ sender }: IpcMainInvokeEvent) {
    const existing = services.get(sender);
    if (existing) return existing;
    const changed = new Set<string>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const instance = new ProviderCloudService((id) => {
      changed.add(id);
      timer ??= setTimeout(() => {
        if (!sender.isDestroyed())
          for (const workspaceId of changed) sender.send('provider-cloud:changed', workspaceId);
        timer = undefined;
        changed.clear();
      }, 180);
    });
    services.set(sender, instance);
    sender.once('destroyed', () => {
      clearTimeout(timer);
      instance.dispose();
      services.delete(sender);
    });
    return instance;
  }

  ipcMain.handle('provider-cloud:check', (event, provider: unknown) =>
    service(event).check(provider),
  );
  ipcMain.handle('provider-cloud:list-devin', (event) => service(event).listDevinSessions());
  ipcMain.handle('provider-cloud:review', (event, id: unknown, task: unknown) =>
    service(event).review(workspace(id), task),
  );
  ipcMain.handle('provider-cloud:discard', (event, review: unknown) =>
    service(event).discard(review),
  );
  ipcMain.handle('provider-cloud:confirm', (event, id: unknown, review: unknown) =>
    service(event).confirm(workspace(id), review),
  );
  ipcMain.handle('provider-cloud:runs', (event, id: unknown) => service(event).list(workspace(id)));
  ipcMain.handle('provider-cloud:stop', (event, id: unknown, run: unknown) =>
    service(event).stop(workspace(id), run),
  );
}
