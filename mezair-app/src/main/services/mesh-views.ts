import {
  MESH_VIEW_AREAS,
  type MeshViewArea,
  type MeshViewCursor,
  type MeshViewsChangedFrame,
} from '../../../cloud/contract/socket.js';
import { WORKER_LEASE_MS } from '../../../cloud/contract/version.js';
import type { MeshViewChange } from '../../shared/sync-runtime.js';

interface ViewEntry {
  area: MeshViewArea;
  pending?: Promise<unknown>;
  dirty: boolean;
  cached?: { value: unknown; at: number };
}

/** Coordinates display reads only. Decisions, dispatch and leases always use live authority. */
export class MeshViews {
  private cursor?: MeshViewCursor;
  private disconnectedCursor?: MeshViewCursor;
  private rotation?: ReturnType<typeof setTimeout>;
  private generation = 0;
  private leaseRecheck?: { timer: ReturnType<typeof setTimeout>; hint: MeshViewCursor };
  private readonly entries = new Map<string, ViewEntry>();
  // Only a monotonic deadline survives a throttled read. No failure payload or credentials.
  private readonly retryAt = new Map<string, number>();
  private readonly listeners = new Set<(event: MeshViewChange) => void>();

  get live(): boolean {
    return this.cursor !== undefined;
  }

  subscribe(listener: (event: MeshViewChange) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Keep a healthy display through routine reauthentication only. A slow or failed
   * replacement promptly switches all readers back to disconnected catch-up. */
  rotating(): void {
    if (!this.cursor || this.rotation) return;
    this.rotation = setTimeout(() => this.disconnected(), 2_000);
    this.rotation.unref?.();
  }

  connected(cursor?: MeshViewCursor, caughtUpOffline = false): boolean {
    // A reconnect normally requires a fresh read. The exception is a
    // replacement whose offline fallback already woke every display.
    const previous = this.cursor ?? (caughtUpOffline ? this.disconnectedCursor : undefined);
    const wasLive = this.live;
    const unchanged =
      (this.rotation !== undefined || caughtUpOffline) &&
      cursor !== undefined &&
      cursor.streamId === previous?.streamId &&
      cursor.revision === previous.revision;
    this.disconnectedCursor = undefined;
    clearTimeout(this.rotation);
    this.rotation = undefined;
    this.cursor = cursor;
    if (cursor?.workerDisconnected === true) this.recheckAfterLease(cursor);
    if (!unchanged) this.invalidate(MESH_VIEW_AREAS);
    else if (!wasLive) this.invalidate([]);
    return unchanged;
  }

  disconnected(): void {
    clearTimeout(this.rotation);
    this.rotation = undefined;
    if (!this.cursor) return;
    this.disconnectedCursor = this.cursor;
    this.cursor = undefined;
    this.invalidate([]);
  }

  reset(reason?: 'session-expired'): void {
    clearTimeout(this.rotation);
    this.rotation = undefined;
    this.cursor = undefined;
    this.clearPresentation(reason);
  }

  clearPresentation(reason?: 'session-expired'): void {
    this.disconnectedCursor = undefined;
    clearTimeout(this.rotation);
    this.rotation = undefined;
    clearTimeout(this.leaseRecheck?.timer);
    this.leaseRecheck = undefined;
    this.generation++;
    this.entries.clear();
    this.retryAt.clear();
    for (const listener of this.listeners)
      listener({
        areas: MESH_VIEW_AREAS,
        live: this.live,
        reset: true,
        ...(reason === 'session-expired' && { sessionExpired: true }),
      });
  }

  private recheckAfterLease(hint: MeshViewCursor): void {
    const previous = this.leaseRecheck?.hint;
    if (previous?.streamId === hint.streamId) {
      // Compare server deadlines with each other, never with the desktop
      // clock. A repeated hello or unrelated revision cannot postpone expiry.
      const next = hint.disconnectedLeaseUntil;
      const prior = previous.disconnectedLeaseUntil;
      if (previous.revision >= hint.revision) return;
      if (typeof next === 'number' && typeof prior === 'number' && next <= prior) return;
    }
    clearTimeout(this.leaseRecheck?.timer);
    const timer = setTimeout(() => {
      this.leaseRecheck = undefined;
      this.invalidate(['devices']);
    }, WORKER_LEASE_MS);
    timer.unref?.();
    this.leaseRecheck = { timer, hint };
  }

  changed(frame: MeshViewsChangedFrame): void {
    const previous = this.cursor;
    if (!previous) return;
    const sameStream = previous.streamId === frame.streamId;
    if (sameStream && previous.revision >= frame.revision) return;
    this.cursor = { streamId: frame.streamId, revision: frame.revision };
    if (frame.workerDisconnected === true) this.recheckAfterLease(frame);
    this.invalidate(
      sameStream && previous.revision + 1 === frame.revision ? frame.areas : MESH_VIEW_AREAS,
    );
  }

  invalidate(areas: readonly MeshViewArea[]): void {
    for (const [key, entry] of this.entries) {
      if (!areas.includes(entry.area)) continue;
      if (entry.pending) entry.dirty = true;
      else this.entries.delete(key);
    }
    for (const listener of this.listeners) listener({ areas, live: this.live });
  }

  /** Keys include the authenticated scope. Never cache errors or unsealed execution details. */
  async read<T>(
    area: MeshViewArea,
    key: string,
    load: () => Promise<T>,
    maxAgeMs = 0,
    retain?: (value: T) => boolean,
    fresh = false,
  ): Promise<T> {
    const entry = this.entries.get(key) ?? { area, dirty: false };
    if (entry.pending) return entry.pending as Promise<T>;
    if (!fresh && entry.cached && performance.now() - entry.cached.at < maxAgeMs)
      return entry.cached.value as T;
    const after = this.retryAt.get(key);
    if (after !== undefined) {
      if (performance.now() < after) throw new Error('Mesh is busy. Waiting to retry.');
      this.retryAt.delete(key);
    }
    this.entries.set(key, entry);
    let completed = false;
    const refresh = async (): Promise<T> => {
      // If hints raced an outstanding snapshot, share one trailing read across all listeners.
      for (let attempt = 0; ; attempt++) {
        entry.dirty = false;
        const value = await load();
        if (this.entries.get(key) !== entry) throw new Error('Mesh view was superseded.');
        if (entry.dirty && attempt === 0) continue;
        if (maxAgeMs > 0 && !entry.dirty && (!retain || retain(value)))
          entry.cached = { value, at: performance.now() };
        completed = true;
        return value;
      }
    };
    entry.cached = undefined;
    entry.pending = refresh()
      .catch((error: unknown) => {
        if (this.entries.get(key) === entry && error instanceof Error && 'retryAfterMs' in error) {
          const delay = error.retryAfterMs;
          if (typeof delay === 'number' && Number.isFinite(delay) && delay > 0) {
            this.retryAt.set(key, performance.now() + Math.min(delay, 86_400_000));
            if (this.retryAt.size > 128) this.retryAt.delete(this.retryAt.keys().next().value!);
          }
        }
        throw error;
      })
      .finally(() => {
        entry.pending = undefined;
        if (this.entries.get(key) !== entry) return;
        if (!entry.cached || entry.dirty) this.entries.delete(key);
        // A change can also cross the trailing read. Wake interested readers after
        // detaching the old promise. Don't refetch without demand or dirty sibling keys.
        if (entry.dirty && completed) {
          const generation = this.generation;
          // Let this snapshot reach IPC before scheduling a newer one, so a
          // continuous stream of changes cannot starve the visible result.
          setTimeout(() => {
            // An intervening read can serve this wake, but cannot update
            // listeners still displaying the older snapshot on its own.
            if (generation !== this.generation) return;
            for (const listener of this.listeners) listener({ areas: [area], live: this.live });
          }, 0).unref?.();
        }
        if (this.entries.size > 128) {
          for (const [id, other] of this.entries) {
            if (!other.pending) this.entries.delete(id);
            if (this.entries.size <= 128) break;
          }
        }
      });
    return entry.pending as Promise<T>;
  }
}
