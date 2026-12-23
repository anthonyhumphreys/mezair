import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  startIncludedConnection,
  includedCodexOptions,
  type IncludedConnection,
} from '../cloud-inference.service';

const worker = {
  apiUrl: 'https://backend.example/v1',
  accessToken: 'worker-only',
  enrollmentId: 'worker',
};
const attempt = { id: 'attempt', fence: 7 };
const event = 'data: {"type":"response.completed"}\n\n';
let proxy: IncludedConnection;
function request(override: Record<string, string> = {}, path = '/responses') {
  return fetch(proxy.baseUrl + path, {
    method: 'POST',
    body: JSON.stringify({ input: 'question' }),
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer ' + proxy.token,
      ...override,
    },
  });
}
afterEach(() => proxy?.close());

describe('attempt-only Codex inference connection', () => {
  it('forwards a single bounded request using only the live worker bearer', async () => {
    const send = vi.fn(
      async () =>
        new Response(event, {
          headers: { 'content-type': 'text/event-stream', 'x-upstream': 'secret' },
        }),
    );
    proxy = await startIncludedConnection(
      () => worker,
      attempt,
      () => false,
      send,
    );
    const reply = await request({ 'x-custom': 'do not forward' });
    expect(reply.status).toBe(200);
    expect(reply.headers.has('x-upstream')).toBe(false);
    expect(await reply.text()).toBe(event);
    expect(send).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledWith(
      'https://backend.example/v1/cloud-agents/responses',
      expect.objectContaining({
        headers: {
          authorization: 'Bearer worker-only',
          accept: 'text/event-stream',
          'content-type': 'application/json',
        },
        redirect: 'error',
      }),
    );
    const args = send.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(args[1].body))).toEqual({
      attemptId: 'attempt',
      fence: 7,
      requestId: expect.any(String),
      body: { input: 'question' },
    });
    const options = includedCodexOptions(proxy);
    expect(options).toContain('model_providers.mezair_included.request_max_retries=0');
    expect(options).toContain('model_providers.mezair_included.stream_max_retries=0');
    expect(options).toContain('shell_environment_policy.inherit="core"');
    expect(options).toContain('shell_environment_policy.ignore_default_excludes=false');
    expect(options).toContain('features.shell_snapshot=false');
    expect(options.join(' ')).not.toContain('worker-only');
    expect(options.join(' ')).not.toContain(proxy.token);
  });
  it('rejects incorrect bearer, browser origins, oversized input and wrong target before spending', async () => {
    const send = vi.fn();
    let ctx = worker;
    proxy = await startIncludedConnection(
      () => ctx,
      attempt,
      () => false,
      send,
    );
    expect((await request({ authorization: 'Bearer other' })).status).toBe(403);
    expect((await request({ origin: 'https://example.org' })).status).toBe(403);
    expect((await request({}, '/files')).status).toBe(403);
    expect(
      (
        await fetch(proxy.baseUrl + '/responses', {
          method: 'POST',
          body: 'a'.repeat(200 * 1024),
          headers: { authorization: 'Bearer ' + proxy.token, 'content-type': 'application/json' },
        })
      ).status,
    ).toBe(413);
    ctx = { ...worker, enrollmentId: 'replaced' };
    expect((await request()).status).toBe(403);
    expect(send).not.toHaveBeenCalled();
  });
  it('does not retry or reflect backend failure bodies on exhaustion', async () => {
    const send = vi.fn(async () => new Response('sensitive', { status: 429 }));
    proxy = await startIncludedConnection(
      () => worker,
      attempt,
      () => false,
      send,
    );
    const res = await request();
    expect(res.status).toBe(429);
    expect(await res.text()).not.toContain('sensitive');
    expect(send).toHaveBeenCalledOnce();
  });
  it('only allows one concurrent request and aborts it on cancellation', async () => {
    let stop = false;
    const aborted = vi.fn();
    const send = vi.fn(
      async (_url: unknown, opts?: RequestInit) =>
        new Promise<Response>((_, reject) => {
          opts!.signal!.addEventListener('abort', () => {
            aborted();
            reject(new Error('cancelled'));
          });
        }),
    );
    proxy = await startIncludedConnection(
      () => worker,
      attempt,
      () => stop,
      send,
    );
    const first = request().catch(() => null);
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    expect((await request()).status).toBe(409);
    stop = true;
    await vi.waitFor(() => expect(aborted).toHaveBeenCalledOnce());
    await first;
    expect(send).toHaveBeenCalledOnce();
  });
  it('never sends data to an insecure remote backend', async () => {
    await expect(
      startIncludedConnection(
        () => ({ ...worker, apiUrl: 'http://example.org/v1' }),
        attempt,
        () => false,
      ),
    ).rejects.toThrow(/secure/);
  });
});
