import { describe, expect, it, vi } from 'vitest';
import { createGrokCloudClient, readGrokSse, watchGrokCloudRun } from '../grok-cloud.service.js';

const agent = 'bc-test';
const runId = 'run-test';
const run = { id: runId, agentId: agent, status: 'FINISHED', result: 'Done' };
const json = (data: unknown) => Response.json(data);

describe('Grok Build Cloud v1 client', () => {
  it('lists only on the fixed API and paginates without forwarding connection data', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      json({
        items: [{ id: agent, name: 'Test agent', status: 'IDLE', secret: 'hidden' }],
        nextCursor: 'next&token=irrelevant',
      }),
    );
    await expect(createGrokCloudClient('fake', fetcher).list('a&b')).resolves.toEqual({
      agents: [{ id: agent, name: 'Test agent', status: 'IDLE' }],
      nextCursor: 'next&token=irrelevant',
    });
    expect(fetcher).toHaveBeenCalledWith(
      'https://api.cursor.com/v1/agents?limit=20&includeArchived=false&cursor=a%26b',
      expect.objectContaining({
        redirect: 'error',
        headers: { Authorization: 'Bearer fake', Accept: 'application/json' },
      }),
    );
  });

  it('checks both agent and run identity before returning provider output', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json({ items: [{ ...run, result: undefined }] }))
      .mockResolvedValueOnce(json(run))
      .mockResolvedValueOnce(json({ items: [{ ...run, agentId: 'bc-other' }] }));
    const api = createGrokCloudClient('fake', fetcher);
    await expect(api.runs(agent)).resolves.toEqual([
      { id: runId, status: 'FINISHED', result: 'Done' },
    ]);
    await expect(api.runs(agent)).rejects.toThrow('different agent or run');
    await expect(api.runs('bc-../other')).rejects.toThrow('valid Grok Build');
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('separates follow-up, queued steering and stopping an exact run', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json({ run }))
      .mockResolvedValueOnce(json({ delivery: 'queued' }))
      .mockResolvedValueOnce(json({ id: runId }));
    const api = createGrokCloudClient('fake', fetcher);
    await expect(api.send(agent, 'next step', 'follow-up')).resolves.toEqual({
      delivery: 'follow-up',
      runId,
    });
    await expect(api.send(agent, 'change of direction', 'steer')).resolves.toEqual({
      delivery: 'queued',
    });
    await expect(api.cancel(agent, runId)).resolves.toBeUndefined();
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toEqual({
      prompt: { text: 'next step' },
    });
    expect(JSON.parse(String(fetcher.mock.calls[1]?.[1]?.body))).toEqual({
      prompt: { text: 'change of direction' },
      delivery: 'steer',
    });
    expect(fetcher.mock.calls[2]?.[0]).toBe(
      'https://api.cursor.com/v1/agents/bc-test/runs/run-test/cancel',
    );
  });

  it('launches only on the chosen GitHub repository without requesting a PR or a push to the current branch', async () => {
    const request = '12345678-1234-1234-1234-123456789abc';
    const agentId = 'bc-' + request;
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      json({
        agent: { id: agentId },
        run: { ...run, agentId },
      }),
    );
    const api = createGrokCloudClient('fake', fetcher);
    await expect(
      api.launch('https://github.com/example/scratch/', 'review README', request),
    ).resolves.toEqual({ agentId, runId });
    await expect(
      api.launch('https://github.com/example/../', 'review README', request),
    ).rejects.toThrow('connected GitHub repository URL');
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toEqual({
      agentId,
      prompt: { text: 'review README' },
      repos: [{ url: 'https://github.com/example/scratch' }],
      workOnCurrentBranch: false,
      autoCreatePR: false,
    });
  });

  it('sanitizes rejection and does not replay ambiguous writes', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('upstream secret', { status: 403 }))
      .mockRejectedValueOnce(new Error('upstream secret'));
    const api = createGrokCloudClient('fake', fetcher);
    await expect(api.list()).rejects.toThrow('Run agents permission');
    await expect(api.send(agent, 'send once', 'steer')).rejects.toThrow('did not confirm');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});

describe('Grok Build Cloud stream', () => {
  const stream = (parts: string[]) =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          for (const part of parts) controller.enqueue(new TextEncoder().encode(part));
          controller.close();
        },
      }),
    );

  it('parses split event boundaries, multiline data and comments', async () => {
    const response = stream([
      ': ping\r\nid: 1\r\nevent: assistant\r\ndata: one\r',
      '\ndata: two\r\n\r\n',
    ]);
    const events = [];
    for await (const value of readGrokSse(response.body!)) events.push(value);
    expect(events).toEqual([{ id: '1', event: 'assistant', data: 'one\ntwo' }]);
  });

  it('reconnects with the last event ID, suppresses duplicates and replaces deltas with final text', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(stream(['id: 1\nevent: assistant\ndata: {"text":"hi"}\n\n']))
      .mockResolvedValueOnce(
        stream([
          'id: 1\nevent: assistant\ndata: {"text":"hi"}\n\n',
          'id: 2\nevent: assistant\ndata: {"text":" again"}\n\n',
          'id: 3\nevent: result\ndata: {"runId":"run-test","status":"FINISHED","text":"hi again."}\n\n',
        ]),
      );
    const emit = vi.fn();
    await watchGrokCloudRun('fake', agent, runId, emit, new AbortController().signal, fetcher);
    expect(fetcher.mock.calls[1]?.[1]?.headers).toMatchObject({ 'Last-Event-ID': '1' });
    expect(emit.mock.calls.map(([update]) => update)).toEqual([
      { text: 'hi' },
      { text: 'hi again' },
      { text: 'hi again.', status: 'FINISHED', finished: true },
    ]);
  });

  it('does not retry expired history or an explicitly disconnected watch', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 410 }));
    const emit = vi.fn();
    const controller = new AbortController();
    await watchGrokCloudRun('fake', agent, runId, emit, controller.signal, fetcher);
    controller.abort();
    await watchGrokCloudRun('fake', agent, runId, emit, controller.signal, fetcher);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith({
      error: 'Live history expired. Refresh runs for the final result.',
      finished: true,
    });
  });
});

it('prevents publishing likely credentials to a new or existing agent', async () => {
  const fetcher = vi.fn<typeof fetch>();
  const client = createGrokCloudClient('fake', fetcher);
  const secret = 'sk-' + '0123456789'.repeat(4);
  await expect(
    client.launch('https://github.com/team/repo', secret, crypto.randomUUID()),
  ).rejects.toThrow(/secret/);
  await expect(client.send('bc-test', secret, 'steer')).rejects.toThrow(/secret/);
  expect(fetcher).not.toHaveBeenCalled();
});
