import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { app } from 'electron';
import { cancelDesktopRestart, cancelIfChatStarted, restartDesktop } from '../desktop-restart';

vi.mock('electron', () => ({
  app: Object.assign(new EventEmitter(), { quit: vi.fn(), relaunch: vi.fn() }),
}));

it('rechecks active and queued chats, honours cancellation and relaunches once after quit', () => {
  restartDesktop([{ status: 'busy' }]);
  restartDesktop([{ status: 'starting' }]);
  restartDesktop([{ status: 'ready', queuedSendCount: 1 }]);
  expect(app.quit).not.toHaveBeenCalled();
  restartDesktop([]);
  cancelDesktopRestart();
  expect(app.listenerCount('quit')).toBe(0);
  restartDesktop([]);
  expect(cancelIfChatStarted([{ status: 'busy' }])).toBe(true);
  expect(app.listenerCount('quit')).toBe(0);
  expect(cancelIfChatStarted([{ status: 'busy' }])).toBe(false);
  restartDesktop([{ status: 'ready' }]);
  expect(cancelIfChatStarted([])).toBe(false);
  restartDesktop([]);
  expect(app.quit).toHaveBeenCalledTimes(3);
  expect(app.relaunch).not.toHaveBeenCalled();
  app.emit('quit');
  expect(app.relaunch).toHaveBeenCalledExactlyOnceWith({ args: [] });
});
