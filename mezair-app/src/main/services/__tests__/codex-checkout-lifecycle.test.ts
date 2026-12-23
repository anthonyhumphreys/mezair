import { describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ validate: vi.fn(), spawn: vi.fn() }));
vi.mock('../thread-checkout.service.js', () => ({ validateThreadCheckouts: mocks.validate }));
vi.mock('node:child_process', () => ({ spawn: mocks.spawn }));
vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/mezair' },
  BrowserWindow: { getAllWindows: () => [] },
}));
import {
  hasActiveThreadSession,
  invalidateThreadAccess,
  startSession,
} from '../codex-session.service.js';

describe('thread session startup', () => {
  it('rejects a second start while checkout validation is pending, and releases the guard on failure', async () => {
    let rejectValidation!: (reason: Error) => void;
    mocks.validate.mockImplementation(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectValidation = reject;
        }),
    );
    const first = startSession(['/checkout'], ['repo'], 'coder', { threadId: 'thread' });
    expect(hasActiveThreadSession('thread')).toBe(true);
    await expect(
      startSession(['/checkout'], ['repo'], 'coder', { threadId: 'thread' }),
    ).rejects.toThrow('already has an active session');
    const failure = expect(first).rejects.toThrow('Checkout missing');
    rejectValidation(new Error('Checkout missing'));
    await failure;
    expect(hasActiveThreadSession('thread')).toBe(false);
    expect(mocks.spawn).not.toHaveBeenCalled();
  });

  it('waits for a fenced startup to release the thread before completing handoff', async () => {
    const checkout = Promise.withResolvers<void>();
    mocks.validate.mockReturnValueOnce(checkout.promise);
    const starting = startSession(['/checkout'], ['repo'], 'coder', { threadId: 'switch' });
    const failed = expect(starting).rejects.toThrow('Checkout cancelled');
    const handoff = invalidateThreadAccess('switch').then(() => hasActiveThreadSession('switch'));
    await new Promise<void>((resolve) => setImmediate(resolve));
    checkout.reject(new Error('Checkout cancelled'));
    await failed;
    expect(await handoff).toBe(false);
  });

  it('does not look up checkouts for a temporary chat, which has no stored thread', async () => {
    mocks.validate.mockReset();
    // The start fails later for unrelated reasons in this harness; it must not fail on checkouts.
    await startSession([], [], 'coder', { threadId: 'temporary', temporaryChat: true }).catch(
      () => undefined,
    );
    expect(mocks.validate).not.toHaveBeenCalled();
  });
});
