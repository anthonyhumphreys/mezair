// MESH-03: observer side of live session observation.
//
// A source device (or any enrolled controller) subscribes to an attempt's
// event stream over the live socket. Subscription interest expires
// server-side after 90s without renewal, so active observers re-subscribe
// on a shorter cadence. `activity` frames are ephemeral — the durable path
// is `event.pull`, used to replay history and recover gaps the socket
// skipped. The service never imports sync-runtime: the runtime injects a
// context provider and routes inbound `activity`/`gap` frames here.
//
// Local replay buffering is in-memory and bounded: event.pull is the
// durable record, the buffer only serves a live listener between durable
// reads.

import { randomUUID } from 'node:crypto';
import { rpc as backendRpc, BackendRpcError } from './sync-backend-client.service.js';
import type {
  ActivityFrame,
  GapFrame,
  SocketErrorFrame,
  SubscribeFrame,
  UnsubscribeFrame,
} from '../../../cloud/contract/socket.js';
import type { DurableEvent, EventPullResult } from '../../../cloud/contract/jobs.js';

interface MeshObserverContext {
  apiUrl: string;
  accessToken: string;
  enrollmentId: string;
  sendFrame?: (frame: unknown) => void;
  /** Whether the live socket is currently up (for resubscribe-on-hello). */
  isLive?: () => boolean;
}

export interface AttemptActivity {
  at: string;
  kind: 'stdout' | 'stderr' | 'status';
  text: string;
  sequence: number;
  /** True when a `gap` frame indicates skipped sequence numbers. */
  gapBefore: boolean;
}

export type AttemptObserver = (activity: AttemptActivity) => void;

interface Subscription {
  id: string;
  /** Local listener key. The wire protocol uses the bare attempt ID. */
  scope: string;
  attemptId: string;
  listeners: Set<AttemptObserver>;
  /**
   * Durable cursor — the position `subscribe.afterSequence` and
   * `event.pull` share (DurableEvent.cursor space).
   */
  lastCursor: number;
  replayOnly: boolean;
  replayComplete?: boolean;
  retryCount?: number;
  resumeTimer?: ReturnType<typeof setTimeout>;
  replaying?: boolean;
  replayPending?: 'gap' | 'live';
  missing?: boolean;
  renewTimer: ReturnType<typeof setInterval> | null;
  /** Bounded recent-activity buffer for late listeners. */
  buffer: AttemptActivity[];
  /** Missing stream positions. A sparse sequence jump must not allocate one entry per number. */
  gapped: Array<{ stream: string; from: number; to: number }>;
  /**
   * Delivered stream positions (`streamId:sequence`). Subscriptions and
   * durable pulls can overlap, so deduplicate across both paths.
   */
  seen: Set<string>;
}

let contextProvider: (() => MeshObserverContext | null) | null = null;
const subscriptions = new Map<string, Subscription>();
// Replies can arrive after the last listener leaves. Forget IDs on socket replacement.
const sentObservations = new Set<string>();
const HISTORY_RETRY_MS = [2_000, 8_000, 32_000];

const OBSERVER_RENEW_MS = 60_000; // < 90s server-side expiry
const BUFFER_LIMIT = 200;
/** Cap across streams, which each have their own sequence space. */
const SEEN_LIMIT = 4000;
/** `event.pull` page budget per replay — bounds a pathological backlog. */
const REPLAY_MAX_PAGES = 10;

export function configureMeshObserverContext(provider: () => MeshObserverContext | null): void {
  contextProvider = provider;
}

function observerContext(): MeshObserverContext | null {
  return contextProvider?.() ?? null;
}

async function observeRpc<T>(operation: string, params: unknown): Promise<T> {
  const ctx = observerContext();
  if (ctx === null) {
    throw new Error('Mesh observer has no active sync session.');
  }
  const { result } = await backendRpc<T>(
    { apiUrl: ctx.apiUrl },
    operation,
    params,
    ctx.accessToken,
  );
  return result;
}

function sendFrame(frame: SubscribeFrame | UnsubscribeFrame): void {
  const ctx = observerContext();
  if (ctx?.sendFrame === undefined || ctx.isLive?.() === false) return;
  try {
    ctx.sendFrame(frame);
    sentObservations.delete(frame.id);
    sentObservations.add(frame.id);
    if (sentObservations.size > 128)
      sentObservations.delete(sentObservations.values().next().value!);
  } catch {
    // Socket mid-reconnect — the next hello re-subscribes everything.
  }
}

/**
 * Registers an observer for an attempt's activity stream. Multiple listeners
 * share one socket subscription; the returned function detaches the listener
 * and drops the subscription when the last listener leaves.
 */
export function observeAttempt(
  attemptId: string,
  listener: AttemptObserver,
  replayOnly = false,
): () => void {
  const scope = replayOnly ? `history:${attemptId}` : `attempt:${attemptId}`;
  let sub = subscriptions.get(scope);
  if (sub === undefined) {
    sub = {
      id: randomUUID(),
      scope,
      attemptId,
      listeners: new Set(),
      lastCursor: 0,
      replayOnly,
      renewTimer: null,
      buffer: [],
      gapped: [],
      seen: new Set(),
    };
    subscriptions.set(scope, sub);
    if (!replayOnly) {
      sendSubscribe(sub);
      sub.renewTimer = setInterval(() => {
        sendSubscribe(sub as Subscription);
      }, OBSERVER_RENEW_MS);
      sub.renewTimer.unref?.();
    }
    // Durable catch-up for anything emitted before the subscription landed.
    void replayEvents(sub).catch(() => undefined);
  }
  sub.listeners.add(listener);
  // Late listeners get the bounded buffer immediately.
  for (const item of sub.buffer) listener(item);
  return () => {
    const current = subscriptions.get(scope);
    if (current !== sub) return;
    current.listeners.delete(listener);
    if (current.listeners.size === 0) {
      if (current.renewTimer !== null) clearInterval(current.renewTimer);
      clearTimeout(current.resumeTimer);
      subscriptions.delete(scope);
      if (replayOnly || current.missing) return;
      sendFrame({
        type: 'unsubscribe',
        version: 1,
        id: randomUUID(),
        subscriptionId: current.id,
      });
    }
  };
}

function sendSubscribe(sub: Subscription): void {
  sendFrame({
    type: 'subscribe',
    version: 1,
    id: sub.id,
    scope: sub.attemptId,
    afterSequence: sub.lastCursor > 0 ? sub.lastCursor : null,
  });
}

/** An error for one observation must not redial the account and replay every subscription. */
export function handleObserverError(frame: SocketErrorFrame): boolean {
  if (!['not-found', 'quota-exceeded', 'throttled', 'unavailable'].includes(frame.code))
    return false;
  for (const sub of subscriptions.values()) {
    if (sub.id !== frame.id || sub.renewTimer === null) continue;
    if (frame.code === 'not-found' && !frame.retryable) {
      clearInterval(sub.renewTimer);
      sub.renewTimer = null;
      sub.missing = true;
    }
    // A temporary refusal will be retried by the existing subscription renewal.
    return true;
  }
  return sentObservations.has(frame.id);
}

/** Re-subscribe every active scope on socket (re)connect; replay the gap. */
export function meshObserverOnLive(): void {
  sentObservations.clear();
  for (const sub of subscriptions.values()) {
    if (sub.missing) continue;
    if (sub.renewTimer !== null) sendSubscribe(sub);
    else if (sub.replayComplete || sub.resumeTimer) continue;
    void replayEvents(sub).catch(() => undefined);
  }
}

/** Tear down on sign-out/backend change: stop timers, keep nothing. */
export function meshObserverOnGone(): void {
  sentObservations.clear();
  for (const sub of subscriptions.values()) {
    clearTimeout(sub.resumeTimer);
    if (sub.renewTimer !== null) clearInterval(sub.renewTimer);
  }
  subscriptions.clear();
}

/**
 * True when the stream has unreconciled gapped sequences at or below `seq`:
 * the durable replay either hasn't delivered them yet or no longer retains
 * them — the UI shows an explicit hole rather than fabricating output.
 */
function hasUnresolvedGap(sub: Subscription, seq: number): boolean {
  return sub.gapped.some((gap) => gap.from <= seq);
}

/**
 * Bounded dedup on `(streamId, sequence)`: returns true when the position
 * was already delivered — whether live, via subscribe replay, or via pull.
 * Keep the most recent deliveries across streams. Sequence numbers
 * from one stream never evict another stream's entire recent history.
 */
function markSeen(sub: Subscription, streamId: string, sequence: number): boolean {
  const key = `${streamId}:${sequence}`;
  if (sub.seen.has(key)) return true;
  sub.seen.add(key);
  if (sub.seen.size > SEEN_LIMIT) sub.seen.delete(sub.seen.values().next().value!);
  if (sub.gapped.length) fillGap(sub, streamId, sequence);
  return false;
}

function activityText(frame: ActivityFrame): string {
  if (frame.streamId !== 'lifecycle' || frame.payload.kind !== 'status') return frame.payload.text;
  // Match the durable activity label. Do not expose the approval envelope.
  try {
    const type: unknown = JSON.parse(frame.payload.text)?.type;
    if (typeof type === 'string' && /^[a-z]+\.[a-z-]+$/.test(type)) return `[${type}]`;
  } catch {
    // Older backends may not send a structured lifecycle event.
  }
  return '[status]';
}

/** Live batches can overlap a pull by only part of their text. Keep one UI
 * update, but deduplicate each stream position separately. */
function unseenActivity(
  sub: Subscription,
  frame: ActivityFrame,
): { text: string; sequence: number } | null {
  const { sequence, streamId, payload, chunkEnds } = frame;
  if (
    payload.kind === 'status' ||
    !Array.isArray(chunkEnds) ||
    !chunkEnds.length ||
    chunkEnds.length >= SEEN_LIMIT ||
    !Number.isSafeInteger(sequence) ||
    sequence <= chunkEnds.length ||
    !chunkEnds.every(
      (end, i) =>
        Number.isSafeInteger(end) && end >= (chunkEnds[i - 1] ?? 0) && end <= payload.text.length,
    )
  ) {
    return markSeen(sub, streamId, sequence) ? null : { text: activityText(frame), sequence };
  }

  let text = '';
  let last: number | undefined;
  for (let i = 0; i <= chunkEnds.length; i++) {
    const position = sequence - chunkEnds.length + i;
    if (markSeen(sub, streamId, position)) continue;
    text += payload.text.slice(chunkEnds[i - 1] ?? 0, chunkEnds[i]);
    last = position;
  }
  return last === undefined ? null : { text, sequence: last };
}

/** Runtime routes inbound `activity` frames here. */
export function handleActivityFrame(frame: ActivityFrame): void {
  const sub = subscriptions.get(`attempt:${frame.attemptId}`);
  if (sub === undefined) return;
  // A renewal can fill a hole and then repeat a row we already displayed.
  // Advance before deduplication, but never skip an unseen journal position.
  if (
    frame.payload.kind === 'status' &&
    frame.cursor === sub.lastCursor + 1 &&
    Number.isSafeInteger(frame.cursor)
  )
    sub.lastCursor = frame.cursor;
  const unseen = unseenActivity(sub, frame);
  if (!unseen) return;
  const item: AttemptActivity = {
    at: new Date().toISOString(),
    kind: frame.payload.kind,
    ...unseen,
    gapBefore: hasUnresolvedGap(sub, unseen.sequence),
  };
  sub.buffer.push(item);
  if (sub.buffer.length > BUFFER_LIMIT) sub.buffer.shift();
  for (const listener of sub.listeners) listener(item);
}

/** Runtime routes inbound `gap` frames here: mark the skipped range. */
export function handleGapFrame(frame: GapFrame): void {
  const sub = subscriptions.get(`attempt:${frame.attemptId}`);
  if (sub === undefined) return;
  if (markGap(sub, frame.streamId, frame.fromSequence, frame.toSequence))
    void replayEvents(sub, 'gap').catch(() => undefined);
}

function fillGap(sub: Subscription, stream: string, sequence: number): void {
  const index = sub.gapped.findIndex(
    (gap) => gap.stream === stream && gap.from <= sequence && sequence <= gap.to,
  );
  if (index < 0) return;
  const { from, to } = sub.gapped[index]!;
  sub.gapped.splice(index, 1);
  if (from < sequence) sub.gapped.push({ stream, from, to: sequence - 1 });
  if (sequence < to) sub.gapped.push({ stream, from: sequence + 1, to });
}

function markGap(sub: Subscription, stream: string, from: number, to: number): boolean {
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || to < from)
    return false;
  // Subtract delivered positions before merging. Work depends on the bounded
  // delivery window, even for widely spaced sequence numbers.
  const delivered: number[] = [];
  if (to - from < sub.seen.size) {
    for (let n = from; n <= to; n++) if (sub.seen.has(`${stream}:${n}`)) delivered.push(n);
  } else {
    for (const key of sub.seen) {
      const split = key.lastIndexOf(':');
      if (key.slice(0, split) !== stream) continue;
      const n = Number(key.slice(split + 1));
      if (n >= from && n <= to) delivered.push(n);
    }
    delivered.sort((a, b) => a - b);
  }
  if (delivered.length === to - from + 1) return false;
  const ranges = sub.gapped.filter((gap) => gap.stream === stream);
  sub.gapped = sub.gapped.filter((gap) => gap.stream !== stream);
  for (const end of [...delivered, to + 1]) {
    if (from < end) ranges.push({ stream, from, to: end - 1 });
    from = end + 1;
  }
  ranges.sort((a, b) => a.from - b.from);
  for (const range of ranges) {
    const last = sub.gapped.at(-1);
    if (last?.stream === stream && last.to + 1 >= range.from) last.to = Math.max(last.to, range.to);
    else sub.gapped.push(range);
  }
  return true;
}

/**
 * Maps a journaled event to an observable activity item, or null when the
 * row isn't stream output. `activity` rows carry the original bounded
 * ActivityPayload; `gap` rows mark stream holes rather than producing
 * output; lifecycle kinds surface as status lines.
 */
function eventToActivity(
  event: DurableEvent,
): { kind: AttemptActivity['kind']; text: string } | null {
  if (event.kind === 'gap') return null;
  if (event.kind === 'activity') {
    const payload = event.payload as { kind?: string; text?: string };
    const kind = payload.kind === 'stdout' || payload.kind === 'stderr' ? payload.kind : 'status';
    return { kind, text: payload.text ?? '' };
  }
  return { kind: 'status', text: `[${event.kind}]` };
}

// Finished transcripts have no live subscription. Yield between page
// batches and bound retries for a transient failure while still visible.
function resumeHistory(sub: Subscription, delay: number): void {
  if (!sub.replayOnly || sub.resumeTimer || subscriptions.get(sub.scope) !== sub) return;
  sub.resumeTimer = setTimeout(
    () => {
      sub.resumeTimer = undefined;
      if (subscriptions.get(sub.scope) === sub) void replayEvents(sub).catch(() => undefined);
    },
    Math.min(delay, 2_147_483_647),
  );
  sub.resumeTimer.unref?.();
}

/**
 * Replays the durable journal after `lastCursor`, delivering events the
 * socket missed (or emitted before subscription). Gap rows and socket gap
 * frames mark stream sequences as holes; events the journal still retains
 * clear them — unretained ones stay marked so the UI shows an explicit
 * hole rather than fabricating output.
 */
async function replayEvents(sub: Subscription, reason: 'live' | 'gap' = 'live'): Promise<void> {
  if (sub.missing || sub.resumeTimer || observerContext() === null) return;
  // A single socket replay can report many gaps. Share the active pull and
  // recheck once from its latest cursor for anything that raced the response.
  if (sub.replaying) {
    if (!sub.replayOnly && sub.replayPending !== 'live') sub.replayPending = reason;
    return;
  }
  sub.replaying = true;
  try {
    for (let page = 0; page < REPLAY_MAX_PAGES; page += 1) {
      const result = await observeRpc<EventPullResult>('event.pull', {
        scope: sub.attemptId,
        afterSequence: sub.lastCursor,
        limit: 200,
      });
      // The account can change while the page is in flight. Never deliver into a
      // replacement subscription or continue with the next account's credentials.
      if (subscriptions.get(sub.scope) !== sub) return;
      const before = sub.lastCursor;
      for (const event of result.events) {
        if (event.cursor <= sub.lastCursor) continue;
        sub.lastCursor = event.cursor;
        if (event.kind === 'gap') {
          const gap = event.payload as { fromSequence?: number; toSequence?: number };
          markGap(sub, event.streamId, gap.fromSequence ?? 0, gap.toSequence ?? 0);
          continue;
        }
        // Socket frames, subscribe replays, and pulls overlap — dedup every
        // row kind on its durable stream position, not just activity.
        if (markSeen(sub, event.streamId, event.sequence)) continue;
        const mapped = eventToActivity(event);
        if (mapped === null) continue;
        const item: AttemptActivity = {
          at: event.createdAt,
          kind: mapped.kind,
          text: mapped.text,
          sequence: event.sequence,
          gapBefore: hasUnresolvedGap(sub, event.sequence),
        };
        sub.buffer.push(item);
        if (sub.buffer.length > BUFFER_LIMIT) sub.buffer.shift();
        for (const listener of sub.listeners) listener(item);
      }
      // An archive page for another attempt can advance the durable
      // cursor without returning a row for this subscription.
      if (Number.isSafeInteger(result.nextCursor) && result.nextCursor > sub.lastCursor)
        sub.lastCursor = result.nextCursor;
      if (!result.hasMore) {
        sub.replayComplete = true;
        return;
      }
      if (subscriptions.get(sub.scope) !== sub || sub.lastCursor === before) return;
      sub.retryCount = 0;
    }
    resumeHistory(sub, 0);
  } catch (error) {
    if (!sub.replayOnly || (error instanceof BackendRpcError && !error.retryable)) return;
    const retry = sub.retryCount ?? 0;
    const delay = HISTORY_RETRY_MS[retry];
    if (delay === undefined) return;
    sub.retryCount = retry + 1;
    const after = error instanceof BackendRpcError ? (error.retryAfterMs ?? 0) : 0;
    resumeHistory(sub, Math.max(delay, after));
  } finally {
    sub.replaying = false;
    const pending = sub.replayPending;
    sub.replayPending = undefined;
    if (
      pending &&
      (pending === 'live' || sub.gapped.length) &&
      subscriptions.get(sub.scope) === sub
    )
      void replayEvents(sub, pending).catch(() => undefined);
  }
}

export function resetMeshObserverForTests(): void {
  meshObserverOnGone();
  contextProvider = null;
}
