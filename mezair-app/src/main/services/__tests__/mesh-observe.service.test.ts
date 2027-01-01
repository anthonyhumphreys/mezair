import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActivityFrame, GapFrame } from '../../../../cloud/contract/socket';
import type { AttemptActivity } from '../mesh-observe.service';
import { BackendRpcError } from '../sync-backend-client.service.js';

interface RpcCall {
  operation: string;
  params: unknown;
}

const rpcCalls: RpcCall[] = [];
let rpcHandler: (operation: string, params: unknown) => unknown = () => ({});

vi.mock('../sync-backend-client.service.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../sync-backend-client.service.js')>();
  return {
    ...original,
    rpc: async (
      _connection: unknown,
      operation: string,
      params: unknown,
    ): Promise<{ result: unknown; serverTime: string }> => {
      rpcCalls.push({ operation, params });
      return { result: await rpcHandler(operation, params), serverTime: '' };
    },
  };
});

import {
  configureMeshObserverContext,
  handleActivityFrame,
  handleGapFrame,
  handleObserverError,
  meshObserverOnGone,
  meshObserverOnLive,
  observeAttempt,
  resetMeshObserverForTests,
} from '../mesh-observe.service';

const sentFrames: Array<Record<string, unknown>> = [];
let live = true;

const CTX = {
  apiUrl: 'https://backend.test/v1',
  accessToken: 'tok',
  enrollmentId: 'enr-src',
  sendFrame: (frame: unknown) => {
    sentFrames.push(frame as Record<string, unknown>);
  },
  isLive: () => live,
};

function activityFrame(attemptId: string, sequence: number, text: string): ActivityFrame {
  return {
    type: 'activity',
    version: 1,
    id: `f-${sequence}`,
    attemptId,
    generation: 1,
    streamId: `attempt:${attemptId}`,
    sequence,
    payload: { kind: 'status', text, byteLength: text.length, truncated: false },
  };
}

function gapFrame(attemptId: string, from: number, to: number): GapFrame {
  return {
    type: 'gap',
    version: 1,
    id: `g-${from}`,
    attemptId,
    streamId: `attempt:${attemptId}`,
    fromSequence: from,
    toSequence: to,
  };
}

function durableEvent(
  cursor: number,
  attemptId: string,
  sequence: number,
  kind: string,
  payload: unknown,
): Record<string, unknown> {
  return {
    cursor,
    jobId: 'job-1',
    attemptId,
    streamId: `attempt:${attemptId}`,
    sequence,
    kind,
    generation: 1,
    payload,
    createdAt: '2026-09-13T00:00:00.000Z',
  };
}

beforeEach(() => {
  rpcCalls.length = 0;
  sentFrames.length = 0;
  live = true;
  rpcHandler = () => ({
    scopeKind: 'attempt',
    scopeId: 'x',
    jobId: 'job-1',
    events: [],
    nextCursor: 0,
    hasMore: false,
    hasGap: false,
  });
  resetMeshObserverForTests();
  configureMeshObserverContext(() => CTX);
});

describe('observeAttempt', () => {
  it('shares a finished transcript without a socket, renewal or reconnect read', async () => {
    rpcHandler = () => ({
      events: [durableEvent(1, 'done', 1, 'activity', { kind: 'stdout', text: 'complete' })],
      hasMore: false,
    });
    const first = vi.fn();
    const second = vi.fn();
    const stop = observeAttempt('done', first, true);
    await new Promise((resolve) => setImmediate(resolve));
    const stopOther = observeAttempt('done', second, true);
    expect(first).toHaveBeenCalledWith(expect.objectContaining({ text: 'complete' }));
    expect(second).toHaveBeenCalledWith(expect.objectContaining({ text: 'complete' }));
    meshObserverOnLive();
    stop();
    stopOther();
    expect(sentFrames).toEqual([]);
    expect(rpcCalls).toHaveLength(1);
  });

  it('stops a replay and any later pages immediately on account replacement', async () => {
    rpcHandler = () => ({
      events: [durableEvent(1, 'old', 1, 'activity', { kind: 'stdout', text: 'private' })],
      hasMore: true,
    });
    const listener = vi.fn();
    observeAttempt('old', listener);
    meshObserverOnGone();
    await new Promise((resolve) => setImmediate(resolve));
    expect(listener).not.toHaveBeenCalled();
    expect(rpcCalls).toHaveLength(1);
  });

  it('sends a subscribe frame and delivers activity to the listener', async () => {
    const received: AttemptActivity[] = [];
    const stop = observeAttempt('att-1', (a) => received.push(a));
    expect(sentFrames.some((f) => f['type'] === 'subscribe' && f['scope'] === 'att-1')).toBe(true);
    // Let the initial replayEvents promise settle before asserting.
    await new Promise((resolve) => setImmediate(resolve));

    handleActivityFrame(activityFrame('att-1', 1, 'hello'));
    expect(received).toHaveLength(1);
    expect(received[0].text).toBe('hello');
    expect(received[0].sequence).toBe(1);
    stop();
    expect(sentFrames.some((f) => f['type'] === 'unsubscribe')).toBe(true);
  });

  it('replays durable events the socket missed via event.pull', async () => {
    rpcHandler = (op) => {
      if (op === 'event.pull') {
        return {
          scopeKind: 'attempt',
          scopeId: 'att-2',
          jobId: 'job-1',
          events: [
            durableEvent(1, 'att-2', 0, 'attempt.state', { state: 'claimed' }),
            durableEvent(2, 'att-2', 1, 'activity', {
              kind: 'stdout',
              text: 'running',
              byteLength: 7,
              truncated: false,
            }),
          ],
          nextCursor: 2,
          hasMore: false,
          hasGap: false,
        };
      }
      return {};
    };
    const received: AttemptActivity[] = [];
    observeAttempt('att-2', (a) => received.push(a));
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    expect(received.map((r) => r.text)).toEqual(['[attempt.state]', 'running']);
    expect(received[1].kind).toBe('stdout');
    const pull = rpcCalls.find((c) => c.operation === 'event.pull');
    expect(pull).toBeDefined();
    expect((pull!.params as { scope: string }).scope).toBe('att-2');
  });

  it('marks a sequence following a gap frame and replays the durable journal', async () => {
    const received: AttemptActivity[] = [];
    observeAttempt('att-3', (a) => received.push(a));
    await new Promise((resolve) => setImmediate(resolve));
    sentFrames.length = 0;

    handleActivityFrame(activityFrame('att-3', 1, 'first'));
    handleGapFrame(gapFrame('att-3', 2, 3));
    handleActivityFrame(activityFrame('att-3', 4, 'fourth'));

    expect(received).toHaveLength(2);
    expect(received[0].gapBefore).toBe(false);
    // Sequence 4 arrives after a gap over 2–3 → the UI sees an explicit hole.
    expect(received[1].gapBefore).toBe(true);
    expect(rpcCalls.some((c) => c.operation === 'event.pull')).toBe(true);
  });

  it('re-subscribes with the durable cursor on reconnect (meshObserverOnLive)', async () => {
    // A prior pull advanced the durable cursor to 6; live frames do not
    // carry a cursor, so afterSequence is the durable position only.
    rpcHandler = (op) => {
      if (op === 'event.pull') {
        return {
          scopeKind: 'attempt',
          scopeId: 'att-4',
          jobId: 'job-1',
          events: [durableEvent(6, 'att-4', 3, 'attempt.state', { state: 'running' })],
          nextCursor: 6,
          hasMore: false,
          hasGap: false,
        };
      }
      return {};
    };
    observeAttempt('att-4', () => undefined);
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    handleActivityFrame(activityFrame('att-4', 7, 'seven'));
    sentFrames.length = 0;

    meshObserverOnLive();
    const resub = sentFrames.find((f) => f['type'] === 'subscribe');
    expect(resub).toBeDefined();
    expect(resub!['scope']).toBe('att-4');
    expect(resub!['afterSequence']).toBe(6);
  });

  it('does not re-deliver activity rows already seen live when replaying', async () => {
    const received: AttemptActivity[] = [];
    observeAttempt('att-7', (a) => received.push(a));
    await new Promise((resolve) => setImmediate(resolve));
    // Live frames deliver stream positions 1-2.
    handleActivityFrame(activityFrame('att-7', 1, 'one'));
    handleActivityFrame(activityFrame('att-7', 2, 'two'));
    // The durable journal replays those same rows plus a lifecycle row.
    rpcHandler = (op) => {
      if (op === 'event.pull') {
        return {
          scopeKind: 'attempt',
          scopeId: 'att-7',
          jobId: 'job-1',
          events: [
            durableEvent(1, 'att-7', 1, 'activity', { kind: 'status', text: 'one' }),
            durableEvent(2, 'att-7', 2, 'activity', { kind: 'status', text: 'two' }),
            durableEvent(3, 'att-7', 0, 'attempt.state', { state: 'completed' }),
          ],
          nextCursor: 3,
          hasMore: false,
          hasGap: false,
        };
      }
      return {};
    };
    meshObserverOnLive();
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    // 'one'/'two' delivered once (live); the lifecycle row arrives via pull.
    expect(received.map((r) => r.text)).toEqual(['one', 'two', '[attempt.state]']);
  });

  it('renews from contiguous live journal positions without skipping missed or legacy rows', async () => {
    vi.useFakeTimers();
    const received: string[] = [];
    rpcHandler = () => ({ events: [], nextCursor: 12, hasMore: false });
    const stop = observeAttempt('resume', (event) => received.push(event.text));
    try {
      await vi.advanceTimersByTimeAsync(0);
      handleActivityFrame({ ...activityFrame('resume', 1, 'first'), cursor: 13 });
      const later = { ...activityFrame('resume', 3, 'later'), cursor: 15 };
      handleActivityFrame(later);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(sentFrames.at(-1)?.['afterSequence']).toBe(13);

      // The renewal fills the hole and repeats a row already displayed.
      handleActivityFrame({ ...activityFrame('resume', 2, 'missed'), cursor: 14 });
      handleActivityFrame(later);
      handleActivityFrame(activityFrame('resume', 4, 'legacy'));
      await vi.advanceTimersByTimeAsync(60_000);
      expect(sentFrames.at(-1)?.['afterSequence']).toBe(15);
      expect(received).toEqual(['first', 'later', 'missed', 'legacy']);
      expect(rpcCalls).toHaveLength(1);
      meshObserverOnLive();
      await vi.advanceTimersByTimeAsync(0);
      expect(rpcCalls[1]?.params).toMatchObject({ scope: 'resume', afterSequence: 15 });
    } finally {
      stop();
      vi.useRealTimers();
    }
  });

  it('delivers a re-sent live frame once — subscribe replays on renewal dedup', async () => {
    const received: AttemptActivity[] = [];
    observeAttempt('att-8', (a) => received.push(a));
    await new Promise((resolve) => setImmediate(resolve));

    handleActivityFrame(activityFrame('att-8', 1, 'once'));
    // Backend replays journaled rows on every subscribe (including the
    // 60s renewal): the same stream position must not re-deliver.
    handleActivityFrame(activityFrame('att-8', 1, 'once'));
    handleActivityFrame(activityFrame('att-8', 2, 'twice'));
    handleActivityFrame(activityFrame('att-8', 2, 'twice'));

    expect(received.map((r) => r.text)).toEqual(['once', 'twice']);
  });

  it('dedups a lifecycle row delivered via pull then re-pushed by socket replay', async () => {
    rpcHandler = (op) => {
      if (op === 'event.pull') {
        return {
          scopeKind: 'attempt',
          scopeId: 'att-9',
          jobId: 'job-1',
          events: [
            durableEvent(1, 'att-9', 0, 'attempt.state', { state: 'claimed' }),
            durableEvent(2, 'att-9', 1, 'activity', { kind: 'status', text: 'live-1' }),
          ],
          nextCursor: 2,
          hasMore: false,
          hasGap: false,
        };
      }
      return {};
    };
    const received: AttemptActivity[] = [];
    observeAttempt('att-9', (a) => received.push(a));
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    expect(received.map((r) => r.text)).toEqual(['[attempt.state]', 'live-1']);

    // The backend maps the same journaled lifecycle row to a status frame
    // and re-pushes it on the socket — it must not render twice.
    handleActivityFrame(activityFrame('att-9', 0, '{"type":"attempt.state"}'));
    handleActivityFrame(activityFrame('att-9', 1, 'live-1'));
    expect(received.map((r) => r.text)).toEqual(['[attempt.state]', 'live-1']);
  });

  it('follows event.pull hasMore pages within the replay budget', async () => {
    let page = 0;
    rpcHandler = (op) => {
      if (op === 'event.pull') {
        page += 1;
        return {
          scopeKind: 'attempt',
          scopeId: 'att-10',
          jobId: 'job-1',
          events: [
            durableEvent(page, 'att-10', page, 'activity', {
              kind: 'stdout',
              text: `page-${page}`,
            }),
          ],
          nextCursor: page,
          hasMore: page < 3,
          hasGap: false,
        };
      }
      return {};
    };
    const received: AttemptActivity[] = [];
    observeAttempt('att-10', (a) => received.push(a));
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));

    expect(received.map((r) => r.text)).toEqual(['page-1', 'page-2', 'page-3']);
    const pulls = rpcCalls.filter((c) => c.operation === 'event.pull');
    expect(pulls).toHaveLength(3);
    expect((pulls[2].params as { afterSequence: number }).afterSequence).toBe(2);
  });

  it.each([false, true])(
    'deduplicates a batched stream against replay and a later gap (prefix delivered=%s)',
    async (prefix) => {
      const items: AttemptActivity[] = [];
      const row = (n: number, text: string) =>
        durableEvent(n, 'output', n, 'activity', { kind: 'stdout', text });
      const rows = [row(1, 'a🍵'), row(2, 'b'), row(3, 'c')];
      rpcHandler = () => ({
        events: rpcCalls.length === 1 ? rows.slice(0, Number(prefix)) : rows,
        nextCursor: rpcCalls.length === 1 ? Number(prefix) : 3,
        hasMore: false,
      });
      const stop = observeAttempt('output', (item) => items.push(item));
      await new Promise((resolve) => setImmediate(resolve));
      const batch: ActivityFrame = {
        ...activityFrame('output', 3, ''),
        payload: { kind: 'stdout', text: 'a🍵bc', byteLength: 7, truncated: false },
        chunkEnds: [3, 4],
      };
      handleActivityFrame(batch);
      handleActivityFrame(batch);
      handleGapFrame(gapFrame('output', 1, 3));
      await new Promise((resolve) => setImmediate(resolve));
      expect(items.map((item) => item.text).join('')).toBe('a🍵bc');
      expect(rpcCalls).toHaveLength(1);
      meshObserverOnLive();
      await new Promise((resolve) => setImmediate(resolve));
      expect(items.map((item) => item.text).join('')).toBe('a🍵bc');
      expect(items.every((item) => !item.gapBefore)).toBe(true);
      expect(rpcCalls).toHaveLength(2);
      stop();
    },
  );

  it('advances past empty archive pages and skips a follow-up if the active pull resolved the gap', async () => {
    const held = Promise.withResolvers<unknown>();
    rpcHandler = () =>
      rpcCalls.length === 1
        ? held.promise
        : {
            events: [durableEvent(52, 'a', 1, 'activity', { kind: 'stdout', text: 'one' })],
            nextCursor: 52,
            hasMore: false,
          };
    const items: AttemptActivity[] = [];
    const stop = observeAttempt('a', (item) => items.push(item));
    handleGapFrame(gapFrame('a', 1, 1));
    held.resolve({ events: [], nextCursor: 51, hasMore: true });
    await new Promise((resolve) => setImmediate(resolve));
    expect(rpcCalls).toHaveLength(2);
    expect(rpcCalls[1]?.params).toMatchObject({ scope: 'a', afterSequence: 51 });
    expect(items.map((item) => item.text)).toEqual(['one']);
    stop();
  });

  it('tracks sparse gaps as ranges and removes recovered positions independently', async () => {
    const items: AttemptActivity[] = [];
    const stop = observeAttempt('wide', (item) => items.push(item));
    handleActivityFrame(activityFrame('wide', 3, 'early'));
    handleGapFrame(gapFrame('wide', 1, Number.MAX_SAFE_INTEGER));
    handleGapFrame(gapFrame('wide', 1, 6));
    for (const n of [1, 5, 2, 4, 6]) handleActivityFrame(activityFrame('wide', n, String(n)));
    expect(items.map(({ gapBefore }) => gapBefore)).toEqual([
      false,
      false,
      true,
      false,
      false,
      false,
    ]);
    handleActivityFrame(activityFrame('wide', 10, 'tail'));
    expect(items.at(-1)?.gapBefore).toBe(true);
    stop();
  });

  it('shares a gap burst and catches up once from the latest durable cursor', async () => {
    const held = Promise.withResolvers<unknown>();
    rpcHandler = () =>
      rpcCalls.length === 1
        ? held.promise
        : {
            events: [durableEvent(2, 'a', 2, 'activity', { kind: 'stdout', text: 'second' })],
            hasMore: false,
          };
    const items: AttemptActivity[] = [];
    const stop = observeAttempt('a', (item) => items.push(item));
    for (let i = 0; i < 50; i++) handleGapFrame(gapFrame('a', 1, 2));
    expect(rpcCalls).toHaveLength(1);
    held.resolve({
      events: [durableEvent(1, 'a', 1, 'activity', { kind: 'stdout', text: 'first' })],
      hasMore: false,
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(rpcCalls).toHaveLength(2);
    expect(rpcCalls[1]?.params).toMatchObject({ scope: 'a', afterSequence: 1 });
    expect(items.map((item) => item.text)).toEqual(['first', 'second']);
    stop();
  });

  it('routes activity and gaps by attempt even when a stream name matches another listener', async () => {
    const other = vi.fn();
    const active = vi.fn();
    const stopA = observeAttempt('a', other);
    const stopB = observeAttempt('b', active);
    await new Promise((resolve) => setImmediate(resolve));
    rpcCalls.length = 0;
    handleGapFrame({ ...gapFrame('b', 1, 1), streamId: 'attempt:a' });
    handleActivityFrame({ ...activityFrame('b', 2, 'for b'), streamId: 'attempt:a' });
    expect(other).not.toHaveBeenCalled();
    expect(active).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'for b', gapBefore: true }),
    );
    expect(rpcCalls[0]?.params).toMatchObject({ scope: 'b' });
    stopA();
    stopB();
  });

  it('ignores a gap already recovered from the journal and displays only the lifecycle label', async () => {
    rpcHandler = () => ({
      events: [durableEvent(1, 'done', 1, 'activity', { kind: 'stdout', text: 'recovered' })],
      hasMore: false,
    });
    const items: AttemptActivity[] = [];
    const stop = observeAttempt('done', (item) => items.push(item));
    await new Promise((resolve) => setImmediate(resolve));
    handleGapFrame(gapFrame('done', 1, 1));
    expect(rpcCalls).toHaveLength(1);
    handleActivityFrame(activityFrame('done', 2, 'next'));
    expect(items.at(-1)?.gapBefore).toBe(false);
    handleActivityFrame({
      ...activityFrame('done', 3, '{"type":"approval.requested","sealed":"private"}'),
      streamId: 'lifecycle',
    });
    expect(items.at(-1)?.text).toBe('[approval.requested]');
    handleGapFrame({ ...gapFrame('done', 1, 1), streamId: 'other' });
    expect(rpcCalls).toHaveLength(2);
    stop();
  });

  it('isolates late refusals for sent observations until the socket changes', () => {
    const stop = observeAttempt('late', vi.fn());
    stop();
    const error = {
      type: 'error' as const,
      id: String(sentFrames[0]?.['id']),
      version: 1 as const,
      code: 'not-found' as const,
      message: 'scope',
      retryable: false,
    };
    expect(handleObserverError(error)).toBe(true);
    expect(handleObserverError({ ...error, code: 'unauthenticated' })).toBe(false);
    meshObserverOnLive();
    expect(handleObserverError(error)).toBe(false);
  });

  it('continues a long history after a transient failure and stops after completion or detach', async () => {
    vi.useFakeTimers();
    try {
      rpcHandler = (_, params) => {
        if (rpcCalls.length === 1 || rpcCalls.length > 12)
          throw new BackendRpcError({ code: 'unavailable', retryable: true, retryAfterMs: 5_000 });
        const cursor = (params as { afterSequence: number }).afterSequence + 1;
        return {
          events: [
            durableEvent(cursor, 'long', cursor, 'activity', {
              kind: 'stdout',
              text: String(cursor),
            }),
          ],
          hasMore: cursor < 11,
        };
      };
      const listener = vi.fn();
      const stop = observeAttempt('long', listener, true);
      await vi.advanceTimersByTimeAsync(4_999);
      expect(rpcCalls).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(6_000);
      expect(listener).toHaveBeenCalledTimes(11);
      expect(rpcCalls).toHaveLength(12);
      meshObserverOnLive();
      await vi.advanceTimersByTimeAsync(300_000);
      expect(rpcCalls).toHaveLength(12);
      stop();
      const detach = observeAttempt('removed', vi.fn(), true);
      await vi.advanceTimersByTimeAsync(1);
      detach();
      await vi.advanceTimersByTimeAsync(300_000);
      expect(rpcCalls).toHaveLength(13);
      expect(vi.getTimerCount()).toBe(0);
      expect(sentFrames).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops renewing and sending once gone', async () => {
    observeAttempt('att-5', () => undefined);
    sentFrames.length = 0;
    meshObserverOnGone();
    meshObserverOnLive(); // no-op: no subscriptions remain
    expect(sentFrames).toHaveLength(0);
  });

  it('buffers recent activity for a listener that attaches late', async () => {
    const first: AttemptActivity[] = [];
    const stop = observeAttempt('att-6', (a) => first.push(a));
    handleActivityFrame(activityFrame('att-6', 1, 'early'));
    const second: AttemptActivity[] = [];
    observeAttempt('att-6', (a) => second.push(a));
    // The second listener immediately sees the buffered event.
    expect(second.map((s) => s.text)).toEqual(['early']);
    stop();
  });
});
