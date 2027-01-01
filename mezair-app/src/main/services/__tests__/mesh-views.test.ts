import { describe, expect, it, vi } from 'vitest';
import { WORKER_LEASE_MS } from '../../../../cloud/contract/version';
import { MeshViews } from '../mesh-views';

describe('Mesh view coordinator', () => {
  it('shares current reads across windows and retains one trailing read when invalidated', async () => {
    const views = new MeshViews();
    const load = vi.fn(async () => load.mock.calls.length);
    const read = () => views.read('devices', 'scope-a:devices', load, 30_000);
    const requests = [read(), read(), read()];
    views.invalidate(['devices']);
    views.invalidate(['devices']);
    requests.push(read());
    expect(await Promise.all(requests)).toEqual([2, 2, 2, 2]);
    views.invalidate(['jobs']);
    expect(await read()).toBe(2);
    expect(await views.read('devices', 'scope-b:devices', load, 30_000)).toBe(3);
    expect(load).toHaveBeenCalledTimes(3);
  });

  it('leaves a change during the trailing read for the next visible reader', async () => {
    const views = new MeshViews();
    let calls = 0;
    const load = vi.fn(async () => {
      calls++;
      if (calls === 2) views.invalidate(['jobs']);
      return calls;
    });
    const read = () => views.read('jobs', 'job', load, 60_000);
    const seen: Promise<number>[] = [];
    const unsubscribe = views.subscribe(() => seen.push(read()));
    const initial = read();
    views.invalidate(['jobs']);
    await initial;
    expect(calls).toBe(2);
    // A separate window can populate the cache before the original listeners wake.
    expect(await read()).toBe(3);
    await new Promise((resolve) => setTimeout(resolve, 5));
    unsubscribe();
    expect(await Promise.all(seen)).toEqual([2, 2, 3]);
    expect(await read()).toBe(3);
    expect(load).toHaveBeenCalledTimes(3);
  });

  it('never serves a late or cached reply after a scope reset, or caches errors', async () => {
    const views = new MeshViews();
    const read = () => views.read('jobs', 'scope:job', async () => 'late', 60_000);
    const pending = read();
    views.reset();
    await expect(pending).rejects.toThrow('superseded');
    await expect(
      views.read(
        'jobs',
        'scope:job',
        async () => {
          throw Error('offline');
        },
        60_000,
      ),
    ).rejects.toThrow('offline');
    await expect(read()).resolves.toBe('late');
    views.reset();
    expect(await views.read('jobs', 'scope:job', async () => 'current', 60_000)).toBe('current');
  });

  it('honors a server retry delay across windows and hints without caching an error', async () => {
    vi.useFakeTimers();
    try {
      const views = new MeshViews();
      const load = vi
        .fn(async () => 'ready')
        .mockRejectedValueOnce(Object.assign(Error('busy'), { retryAfterMs: 60_000 }));
      const read = () => views.read('jobs', 'a', load);
      await expect(read()).rejects.toThrow('busy');
      views.invalidate(['jobs']);
      vi.advanceTimersByTime(59_999);
      await expect(read()).rejects.toThrow('retry');
      expect(load).toHaveBeenCalledOnce();
      await expect(views.read('jobs', 'b', load)).resolves.toBe('ready');
      vi.advanceTimersByTime(1);
      await expect(read()).resolves.toBe('ready');
      expect(load).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reuses a matching disconnected revision only for the same offline catch-up', () => {
    const views = new MeshViews();
    const notify = vi.fn();
    views.subscribe(notify);
    const cursor = { streamId: 'same', revision: 4 };
    views.connected(cursor);
    views.disconnected();
    expect(views.connected(cursor, true)).toBe(true);
    expect(notify).toHaveBeenLastCalledWith({ live: true, areas: [] });
    views.disconnected();
    expect(views.connected({ ...cursor, revision: 5 }, true)).toBe(false);
    views.disconnected();
    views.reset();
    expect(views.connected({ ...cursor, revision: 5 }, true)).toBe(false);
    views.disconnected();
    views.clearPresentation();
    expect(views.connected({ ...cursor, revision: 5 }, true)).toBe(false);
  });

  it('honors replacement gaps, timeouts, a legacy reply, and a subsequent real reconnect', () => {
    vi.useFakeTimers();
    try {
      const views = new MeshViews();
      const notify = vi.fn();
      views.subscribe(notify);
      const cursor = { streamId: 'after-wake', revision: 1 };
      views.connected(cursor);
      notify.mockClear();
      views.rotating();
      expect(views.connected(cursor)).toBe(true);
      expect(notify).not.toHaveBeenCalled();
      views.rotating();
      expect(views.connected({ ...cursor, revision: 2 })).toBe(false);
      expect(notify).toHaveBeenLastCalledWith({
        live: true,
        areas: ['jobs', 'handoffs', 'devices'],
      });
      views.rotating();
      vi.advanceTimersByTime(2_001);
      expect(notify).toHaveBeenLastCalledWith({ live: false, areas: [] });
      expect(views.connected({ ...cursor, revision: 2 })).toBe(false);
      views.rotating();
      expect(views.connected()).toBe(false);
      expect(views.live).toBe(false);
      views.connected(cursor);
      views.disconnected();
      expect(views.connected(cursor)).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('clears a locked display without losing a live subscription or trusting late results', async () => {
    const views = new MeshViews();
    views.connected({ streamId: 'active', revision: 1 });
    const notify = vi.fn();
    views.subscribe(notify);
    const load = vi.fn(async () => 'sensitive');
    const read = () => views.read('devices', 'devices', load, 15_000);
    await read();
    const pending = views.read('jobs', 'job', load);
    views.clearPresentation();
    await expect(pending).rejects.toThrow('superseded');
    expect(notify).toHaveBeenCalledWith({
      live: true,
      reset: true,
      areas: ['jobs', 'handoffs', 'devices'],
    });
    await read();
    expect(load).toHaveBeenCalledTimes(3);
  });

  it('covers a later worker expiry on hello without extending it for unrelated revisions', () => {
    vi.useFakeTimers();
    try {
      const views = new MeshViews();
      const seen = vi.fn();
      views.subscribe(seen);
      const first = {
        streamId: 'account',
        revision: 1,
        workerDisconnected: true as const,
        disconnectedLeaseUntil: Date.now() + WORKER_LEASE_MS,
      };
      views.connected(first);
      vi.advanceTimersByTime(WORKER_LEASE_MS - 1);
      const next = { ...first, revision: 2, disconnectedLeaseUntil: Date.now() + WORKER_LEASE_MS };
      views.rotating();
      views.connected(next);
      seen.mockClear();
      vi.advanceTimersByTime(WORKER_LEASE_MS - 1);
      expect(seen).not.toHaveBeenCalled();
      views.rotating();
      const otherRevision = { ...next, revision: 3 };
      views.connected(otherRevision);
      seen.mockClear();
      vi.advanceTimersByTime(1);
      expect(seen).toHaveBeenCalledExactlyOnceWith({ areas: ['devices'], live: true });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('rechecks a disconnect included in the replacement hello once without postponement', () => {
    vi.useFakeTimers();
    try {
      const views = new MeshViews();
      const seen = vi.fn();
      views.subscribe(seen);
      const cursor = { streamId: 'first', revision: 1, workerDisconnected: true as const };
      views.connected(cursor);
      vi.advanceTimersByTime(WORKER_LEASE_MS - 1);
      views.rotating();
      views.connected(cursor);
      seen.mockClear();
      vi.advanceTimersByTime(1);
      expect(seen).toHaveBeenCalledExactlyOnceWith({ areas: ['devices'], live: true });
      expect(vi.getTimerCount()).toBe(0);
      views.connected({ ...cursor, revision: 2 });
      views.reset();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('checks availability once after a disconnected worker can expire, never across reset', () => {
    vi.useFakeTimers();
    try {
      const views = new MeshViews();
      const seen = vi.fn();
      views.subscribe(seen);
      views.connected({ streamId: 'first', revision: 1 });
      const disconnect = (revision: number) =>
        views.changed({
          type: 'mesh.views-changed',
          version: 1,
          id: 'hint',
          areas: ['devices'],
          streamId: 'first',
          revision,
          workerDisconnected: true,
        });
      disconnect(2);
      disconnect(3);
      seen.mockClear();
      vi.advanceTimersByTime(WORKER_LEASE_MS - 1);
      expect(seen).not.toHaveBeenCalled();
      vi.advanceTimersByTime(WORKER_LEASE_MS);
      expect(seen).toHaveBeenCalledExactlyOnceWith({ areas: ['devices'], live: true });
      disconnect(4);
      views.reset();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('repairs stream gaps and hibernation while ignoring duplicates and legacy sockets', () => {
    const views = new MeshViews();
    const seen = vi.fn();
    views.subscribe(seen);
    const emit = (revision: number, streamId = 'first') =>
      views.changed({
        type: 'mesh.views-changed',
        version: 1,
        id: 'hint',
        areas: ['jobs'],
        streamId,
        revision,
      });
    views.connected({ streamId: 'first', revision: 5 });
    seen.mockClear();
    emit(6);
    emit(6);
    expect(seen).toHaveBeenCalledTimes(1);
    expect(seen).toHaveBeenLastCalledWith({ areas: ['jobs'], live: true });
    emit(9);
    emit(1, 'second');
    expect(seen.mock.calls.slice(1)).toEqual(
      Array(2).fill([{ live: true, areas: ['jobs', 'handoffs', 'devices'] }]),
    );
    views.disconnected();
    expect(views.live).toBe(false);
    seen.mockClear();
    emit(2, 'second');
    expect(seen).not.toHaveBeenCalled();
  });
});
