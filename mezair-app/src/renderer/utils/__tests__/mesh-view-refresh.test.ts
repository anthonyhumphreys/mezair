import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MeshViewChange } from '../../../shared/sync-runtime';
import { MESH_CONSISTENCY_MS, watchMeshView } from '../mesh-view-refresh';

let notify: (change: MeshViewChange) => void;
let doc: EventTarget & { hidden: boolean };
let dispose: () => void;
const unsubscribe = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  doc = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal('document', doc);
  vi.stubGlobal(
    'window',
    Object.assign(new EventTarget(), {
      mezair: {
        syncRuntime: {
          onMeshViewsChanged(listener: typeof notify) {
            notify = listener;
            return unsubscribe;
          },
        },
      },
    }),
  );
});

afterEach(() => {
  dispose();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function watch(read = vi.fn(async () => 'stable')) {
  const accept = vi.fn();
  const fail = vi.fn();
  const reset = vi.fn();
  const view = watchMeshView({
    area: 'jobs',
    read,
    accept,
    fail,
    reset,
    final: (value) => value === 'complete',
    interval: (_, live) => (live ? MESH_CONSISTENCY_MS : 15_000),
  });
  dispose = view.dispose;
  return { accept, fail, reset, read, view };
}

describe('visible Mesh display reads', () => {
  it('keeps a low consistency rate, suspends hidden windows, and catches up once on return', async () => {
    const { read } = watch();
    notify({ live: true, areas: [] });
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(read).toHaveBeenCalledTimes(5);
    notify({ live: true, areas: ['devices'] });
    expect(read).toHaveBeenCalledTimes(5);
    doc.hidden = true;
    doc.dispatchEvent(new Event('visibilitychange'));
    notify({ live: true, areas: ['jobs'] });
    notify({ live: true, areas: ['jobs'] });
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(read).toHaveBeenCalledTimes(5);
    doc.hidden = false;
    doc.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(1);
    expect(read).toHaveBeenCalledTimes(6);
    notify({ live: false, areas: [] });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(read).toHaveBeenCalledTimes(10);
  });

  it('rejects late replies across sign-out and unmount', async () => {
    const { accept, reset, view } = watch();
    notify({ live: false, areas: ['jobs'], reset: true });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(reset).toHaveBeenCalledOnce();
    expect(accept).not.toHaveBeenCalled();
    notify({ live: true, areas: ['jobs'] });
    view.dispose();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(accept).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('backs off on failures and resumes the normal schedule on success', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const read = vi
      .fn(async () => 'stable')
      .mockRejectedValueOnce(Error('offline'))
      .mockRejectedValueOnce(Error('offline'));
    const { fail } = watch(read);
    await vi.advanceTimersByTimeAsync(14_999);
    expect(fail).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(15_001);
    expect(read).toHaveBeenCalledTimes(4);
  });

  it('stops terminal chat reads even when other jobs change, keeping explicit refresh and reset', async () => {
    const { read, view, reset } = watch(vi.fn(async () => 'complete'));
    await vi.advanceTimersByTimeAsync(90_000);
    notify({ live: true, areas: ['jobs'] });
    window.dispatchEvent(new Event('focus'));
    expect(read).toHaveBeenCalledOnce();
    await view.refresh();
    expect(read).toHaveBeenCalledTimes(2);
    notify({ live: false, areas: [], reset: true });
    expect(reset).toHaveBeenCalledOnce();
  });
});
