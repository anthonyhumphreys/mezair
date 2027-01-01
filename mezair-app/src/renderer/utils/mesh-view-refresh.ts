import type { MeshViewArea } from '../../shared/sync-runtime';

export const MESH_CONSISTENCY_MS = 15 * 60_000;
export interface MeshViewWatch {
  refresh: (minAgeMs?: number) => Promise<void>;
  afterDecision: () => void;
  dispose: () => void;
}

/**
 * A visible snapshot, updated by narrow socket hints. Main shares outstanding
 * reads across windows and rechecks if a hint crosses the snapshot. A renderer
 * request sequence also fences responses already in transit over IPC.
 */
export function watchMeshView<T>(options: {
  area: MeshViewArea;
  read: () => Promise<T>;
  accept: (value: T) => void;
  reset: () => void;
  fail: (error: unknown) => void;
  interval: (value: T, live: boolean) => number | null;
  focusAgeMs?: number;
  /** A terminal job cannot change again. Keep reset and manual reads available. */
  final?: (value: T) => boolean;
}): MeshViewWatch {
  let active = true;
  let live = false;
  let sequence = 0;
  let loading = false;
  let snapshot: { value: T; at: number } | undefined;
  let failures = 0;
  let dirty = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let decisionCheck: ReturnType<typeof setTimeout> | undefined;

  function clearDecisionCheck(): void {
    clearTimeout(decisionCheck);
    decisionCheck = undefined;
  }

  function isFinal(): boolean {
    return snapshot !== undefined && options.final?.(snapshot.value) === true;
  }

  function schedule(): void {
    clearTimeout(timer);
    if (!active || loading || document.hidden || isFinal()) return;
    if (failures > 0) {
      const delay = Math.min(60_000, 5_000 * 2 ** Math.min(failures - 1, 4));
      timer = setTimeout(refresh, delay * (1 + Math.random() * 0.2));
      return;
    }
    if (!snapshot) return;
    const delay = options.interval(snapshot.value, live);
    if (delay !== null) {
      timer = setTimeout(refresh, Math.max(0, delay - (performance.now() - snapshot.at)));
    }
  }

  async function refresh(minAgeMs = 0): Promise<void> {
    if (
      minAgeMs &&
      (loading || isFinal() || (snapshot && performance.now() - snapshot.at < minAgeMs))
    )
      return;
    clearDecisionCheck();
    clearTimeout(timer);
    if (!active || document.hidden) {
      dirty = true;
      return;
    }
    const request = ++sequence;
    loading = true;
    dirty = false;
    try {
      const value = await options.read();
      if (request !== sequence) return;
      snapshot = { value, at: performance.now() };
      if (isFinal()) clearDecisionCheck();
      failures = 0;
      options.accept(value);
    } catch (error) {
      if (request !== sequence) return;
      failures++;
      options.fail(error);
    } finally {
      if (request === sequence) {
        loading = false;
        schedule();
      }
    }
  }

  function resume(): void {
    if (document.hidden) {
      clearTimeout(timer);
      return;
    }
    if (isFinal() || (loading && !dirty)) return;
    if (
      dirty ||
      !snapshot ||
      failures ||
      performance.now() - snapshot.at >= (options.focusAgeMs ?? 15_000)
    ) {
      void refresh();
    } else schedule();
  }

  const unsubscribe = window.mezair.syncRuntime.onMeshViewsChanged((change) => {
    if (!active) return;
    const changed = live !== change.live;
    live = change.live;
    if (change.reset) {
      sequence++;
      loading = false;
      dirty = true;
      failures = 0;
      snapshot = undefined;
      clearTimeout(timer);
      clearDecisionCheck();
      options.reset();
    } else if (
      !isFinal() &&
      (change.areas.includes(options.area) || (!live && decisionCheck !== undefined))
    ) {
      void refresh();
    } else if (changed) schedule();
  });
  document.addEventListener('visibilitychange', resume);
  window.addEventListener('focus', resume);
  window.addEventListener('online', resume);
  void refresh();
  return {
    refresh,
    // The decision is already acknowledged and displayed. Give the server's
    // 150 ms batch a chance to refresh the job, then cover a missed notice.
    afterDecision: () => {
      if (!active || !snapshot || isFinal()) return;
      if (!live || document.hidden) void refresh();
      else decisionCheck ??= setTimeout(refresh, 400);
    },
    dispose: () => {
      active = false;
      sequence++;
      clearTimeout(timer);
      clearDecisionCheck();
      unsubscribe();
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('focus', resume);
      window.removeEventListener('online', resume);
    },
  };
}
