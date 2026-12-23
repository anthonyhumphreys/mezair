import { describe, it, expect, vi } from 'vitest';
import { claudeTerminalLink } from '../../../shared/cloud-live.js';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import {
  checkoutChannel,
  privateChannel,
  requestPrivateSignIn,
  streamGrokProgress,
} from '../cloud-live.service';

vi.mock('electron', () => ({ safeStorage: {} }));
vi.mock('../../db/database.js', () => ({
  getDb: () => {
    throw new Error('No persisted events');
  },
}));
vi.mock('../sync-keyring.service.js', async (original) => ({
  ...(await original<typeof import('../sync-keyring.service.js')>()),
  taskKeyFor: () => Buffer.alloc(32, 3),
}));

it('limits private terminal navigation to HTTPS provider domains', () => {
  for (const link of [
    'https://claude.ai/login?state=test',
    'https://claude.com/login',
    'https://platform.claude.com/oauth/authorize',
    'https://sso.claude.com/login',
    'https://console.anthropic.com/authorize',
  ])
    expect(claudeTerminalLink(link)).toBe(link);
  for (const link of [
    'file:///test',
    'javascript:void(0)',
    'http://claude.ai/login',
    'https://claude.ai.example.com',
    'https://notanthropic.com',
    'https://claude.com.example.test',
    'https://u@claude.ai',
    'https://anthropic.com:8443',
    'not a link',
  ])
    expect(claudeTerminalLink(link)).toBeNull();
});

class Socket extends EventEmitter {
  send = vi.fn((_data: string) => {});
  close = vi.fn();
}
const ctx = {
  scope: { backendId: 'backend', accountId: 'account', datasetEpoch: 'epoch' },
  apiUrl: 'https://worker.example/v1',
  accessToken: 'secret',
  enrollmentId: 'user',
};
const attempt = { id: 'attempt', jobId: 'job', fence: 7 };
it('isolates commit transfers from sign-in even with the same task, fence and connection nonce', () => {
  const sockets = [new Socket(), new Socket(), new Socket()];
  const received = vi.fn(),
    ready = vi.fn();
  const input = { context: () => ctx, attempt, received, ready };
  const dial = vi.fn(() => sockets[0]);
  const source = checkoutChannel({ ...input, side: 'source', dial });
  const worker = checkoutChannel({ ...input, side: 'worker', dial: () => sockets[1] });
  const terminal = privateChannel({ ...input, side: 'worker', dial: () => sockets[2] });
  const nonce = 'ready:' + randomUUID();
  sockets.forEach((s) => s.emit('message', nonce));
  expect(dial).toHaveBeenCalledWith(
    'wss://worker.example/v1/cloud-agents/live/job/attempt/7/checkout',
    'secret',
  );
  const frame = {
    kind: 'part',
    repo: 0,
    offset: 0,
    bytes: Buffer.from('private source file').toString('base64'),
    last: true,
  } as const;
  expect(worker.send(frame)).toBe(false);
  expect(source.send({ kind: 'pull', repo: 0, offset: 0 })).toBe(false);
  expect(source.send({ ...frame, bytes: 'a'.repeat(32772) })).toBe(false);
  expect(source.send(frame)).toBe(true);
  const wire = sockets[0].send.mock.calls[0][0];
  expect(wire).not.toContain(frame.bytes);
  sockets[2].emit('message', wire);
  expect(received).not.toHaveBeenCalled();
  sockets[1].emit('message', wire);
  expect(received).toHaveBeenCalledWith(frame);
  source.close();
  worker.close();
  terminal.close();
});

function pair() {
  const a = new Socket(),
    b = new Socket();
  const received = vi.fn(),
    ready = vi.fn(),
    dial = vi.fn(() => a);
  let session = ctx;
  const source = privateChannel({
    attempt,
    context: () => session,
    ready,
    side: 'source',
    received,
    dial,
  });
  const worker = privateChannel({
    attempt,
    context: () => ctx,
    ready,
    side: 'worker',
    received,
    dial: () => b,
  });
  const connect = () => {
    const data = 'ready:' + randomUUID();
    a.emit('message', data);
    b.emit('message', data);
  };
  return {
    a,
    b,
    source,
    worker,
    received,
    dial,
    connect,
    logout: () => {
      session = { ...ctx, enrollmentId: 'different' };
    },
  };
}

describe('live sign-in channel', () => {
  it('coalesces Grok previews and delivers only the latest bounded preview on reconnect', () => {
    vi.useFakeTimers();
    try {
      const send = vi.fn(() => true),
        close = vi.fn();
      let ready!: (connected: boolean) => void;
      const stream = streamGrokProgress(
        () => ctx,
        attempt,
        (input) => {
          ready = input.ready;
          return { send, close };
        },
      );
      stream.append('a'.repeat(5000));
      vi.advanceTimersByTime(400);
      expect(send).not.toHaveBeenCalled();
      ready(true);
      stream.append('b');
      vi.advanceTimersByTime(200);
      expect(send).toHaveBeenCalledExactlyOnceWith({
        kind: 'progress',
        text: 'a'.repeat(4095) + 'b',
      });
      ready(false);
      stream.append('c');
      vi.advanceTimersByTime(500);
      expect(send).toHaveBeenCalledOnce();
      ready(true);
      vi.advanceTimersByTime(200);
      expect(send).toHaveBeenLastCalledWith({ kind: 'progress', text: 'a'.repeat(4094) + 'bc' });
      stream.close();
      expect(close).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
  it('seals input, authenticates the sender and drops replayed frames', () => {
    const t = pair();
    const msg = { kind: 'input' as const, data: 'browser-return-code' };
    expect(t.source.send(msg)).toBe(false);
    t.connect();
    expect(t.source.send(msg)).toBe(true);
    expect(t.dial).toHaveBeenCalledWith(
      'wss://worker.example/v1/cloud-agents/live/job/attempt/7',
      'secret',
    );
    const wire = t.a.send.mock.calls[0][0];
    expect(wire).not.toContain(msg.data);
    t.b.emit('message', wire);
    expect(t.received).toHaveBeenCalledWith(msg);
    t.b.emit('message', wire);
    expect(t.b.close).toHaveBeenCalled();
    expect(t.received).toHaveBeenCalledOnce();
    t.source.close();
  });
  it('never accepts prior connection frames, including after reconnect', () => {
    const t = pair();
    t.connect();
    t.worker.send({ kind: 'output', data: 'private' });
    t.a.emit('message', 'detached');
    t.connect();
    t.a.emit('message', t.b.send.mock.calls[0][0]);
    expect(t.received).not.toHaveBeenCalled();
    expect(t.a.close).toHaveBeenCalled();
    t.worker.close();
  });
  it('stops on account change and will not connect to an arbitrary sign-in page', async () => {
    const t = pair();
    t.connect();
    t.logout();
    expect(t.source.send({ kind: 'consent', approved: true })).toBe(false);
    expect(t.a.close).toHaveBeenCalled();
    t.worker.close();
    expect(
      await requestPrivateSignIn(
        () => ctx,
        attempt,
        { userCode: 'secret', verificationUrl: 'https://wrong.example/' },
        () => false,
      ),
    ).toBe(false);
  });
});
