import { EventType } from '@ag-ui/core';
import { describe, expect, it, vi } from 'vitest';
import { normalizeExternalAgentEndpoint, streamExternalAgent } from '../ag-ui-client.js';

const threadId = 'thread-1';
const runId = 'run-1';
const started = { type: EventType.RUN_STARTED, threadId, runId, protocolVersion: '1.0' };
const text = [
  { type: EventType.TEXT_MESSAGE_START, messageId: 'reply', role: 'assistant' },
  { type: EventType.TEXT_MESSAGE_CONTENT, messageId: 'reply', delta: 'Hello from the agent.' },
  { type: EventType.TEXT_MESSAGE_END, messageId: 'reply' },
];
const success = { type: EventType.RUN_FINISHED, threadId, runId };
function stream(events: object[]) {
  return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  });
}

function options() {
  return {
    endpoint: 'https://agent.example.com/run',
    token: 'test-token',
    threadId,
    runId,
    messages: [{ id: 'question', role: 'user' as const, content: 'Hi' }],
    controller: new AbortController(),
    onStart: vi.fn(),
    onText: vi.fn(),
  };
}

describe('AG-UI HTTP client', () => {
  it('sends the selected conversation, streams text, and builds the next run history', async () => {
    const input = options();
    const transport = vi.fn<typeof fetch>().mockResolvedValue(stream([started, ...text, success]));
    const result = await streamExternalAgent(input, transport);

    expect(input.onStart).toHaveBeenCalledOnce();
    expect(input.onText).toHaveBeenCalledWith('reply', 'Hello from the agent.');
    expect(result.outcome).toBe('success');
    expect(result.messages).toEqual([
      ...input.messages,
      { id: 'reply', role: 'assistant', content: 'Hello from the agent.' },
    ]);
    const request = transport.mock.calls[0]?.[1];
    expect(request).toMatchObject({
      redirect: 'error',
      credentials: 'omit',
      headers: { Authorization: 'Bearer test-token' },
    });
    expect(JSON.parse(request?.body as string)).toMatchObject({
      threadId,
      runId,
      protocolVersion: '1.0',
      messages: input.messages,
      tools: [],
      context: [],
    });
  });

  it('keeps approval interrupts and submits answers to the same thread under a new run ID', async () => {
    const input = options();
    const interrupts = [{ id: 'approve-1', reason: 'confirmation', message: 'Continue?' }];
    const pause = { ...success, outcome: { type: 'interrupt', interrupts } };
    const first = await streamExternalAgent(
      input,
      vi.fn().mockResolvedValue(stream([started, pause])),
    );
    const nextRunId = 'run-2';
    const resume = [{ interruptId: 'approve-1', status: 'resolved' as const, payload: true }];
    const transport = vi.fn<typeof fetch>().mockResolvedValue(
      stream([
        { ...started, runId: nextRunId },
        { ...success, runId: nextRunId },
      ]),
    );
    await streamExternalAgent(
      { ...input, runId: nextRunId, messages: first.messages, resume },
      transport,
    );

    expect(first).toMatchObject({ outcome: 'interrupt', interrupts });
    expect(JSON.parse(transport.mock.calls[0]?.[1]?.body as string)).toMatchObject({
      threadId,
      runId: nextRunId,
      resume,
    });
  });

  it('distinguishes a producer-confirmed cancellation from a truncated stream', async () => {
    await expect(
      streamExternalAgent(
        options(),
        vi
          .fn()
          .mockResolvedValue(stream([started, { ...success, outcome: { type: 'cancelled' } }])),
      ),
    ).resolves.toMatchObject({ outcome: 'cancelled' });
    await expect(
      streamExternalAgent(options(), vi.fn().mockResolvedValue(stream([started, ...text]))),
    ).rejects.toThrow();
  });

  it('applies valid state updates and keeps invalid state out of diagnostics', async () => {
    const patched = await streamExternalAgent(
      options(),
      vi
        .fn()
        .mockResolvedValue(
          stream([
            started,
            { type: EventType.STATE_SNAPSHOT, snapshot: { step: 1 } },
            { type: EventType.STATE_DELTA, delta: [{ op: 'replace', path: '/step', value: 2 }] },
            success,
          ]),
        ),
    );
    expect(patched.state).toEqual({ step: 2 });

    const log = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await expect(
        streamExternalAgent(
          options(),
          vi
            .fn()
            .mockResolvedValue(
              stream([
                started,
                { type: EventType.STATE_SNAPSHOT, snapshot: { private: 'private remote state' } },
                {
                  type: EventType.STATE_DELTA,
                  delta: [{ op: 'replace', path: '/missing', value: 2 }],
                },
                success,
              ]),
            ),
        ),
      ).rejects.toThrow('invalid state change');
      expect(log).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });

  it('rejects a second run that follows the requested outcome', async () => {
    await expect(
      streamExternalAgent(
        options(),
        vi
          .fn()
          .mockResolvedValue(
            stream([
              started,
              success,
              { ...started, runId: 'other-run', threadId: 'other-thread' },
              { type: EventType.STATE_SNAPSHOT, snapshot: { foreign: 'state' } },
              { ...success, runId: 'other-run', threadId: 'other-thread' },
            ]),
          ),
      ),
    ).rejects.toThrow('unexpected run');
  });

  it('only permits cleartext HTTP for a local endpoint', () => {
    expect(normalizeExternalAgentEndpoint('http://127.0.0.1:1337/run')).toBe(
      'http://127.0.0.1:1337/run',
    );
    expect(() => normalizeExternalAgentEndpoint('http://example.com/run')).toThrow();
    expect(() => normalizeExternalAgentEndpoint('https://user:pass@example.com/run')).toThrow();
  });
});
