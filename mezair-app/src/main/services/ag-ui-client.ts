import { HttpAgent } from '@ag-ui/client';
import type { Interrupt, Message, ResumeEntry } from '@ag-ui/core';

const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

export function normalizeExternalAgentEndpoint(value: string): string {
  const url = new URL(value);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (
    (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error('Enter an HTTPS AG-UI endpoint or a local HTTP endpoint without credentials.');
  }
  return url.href;
}

export async function streamExternalAgent(
  options: {
    endpoint: string;
    token?: string;
    threadId: string;
    runId: string;
    messages: Message[];
    state?: unknown;
    resume?: ResumeEntry[];
    controller: AbortController;
    onStart: () => void;
    onText: (id: string, delta: string) => void;
  },
  fetchAgent: typeof fetch = fetch,
): Promise<{
  messages: Message[];
  state: unknown;
  outcome: 'success' | 'cancelled' | 'interrupt';
  interrupts: Interrupt[];
}> {
  const agent = new HttpAgent({
    url: options.endpoint,
    threadId: options.threadId,
    initialMessages: options.messages,
    initialState: options.state ?? {},
    headers: options.token ? { Authorization: `Bearer ${options.token}` } : {},
    maxEnforcedEntries: 30_000,
    fetch: async (url, init) => {
      const response = await fetchAgent(url, { ...init, redirect: 'error', credentials: 'omit' });
      if (
        !response.ok ||
        !response.body ||
        !/^text\/event-stream(?:\s*;|\s*$)/i.test(response.headers.get('content-type') ?? '')
      ) {
        await response.body?.cancel();
        throw new Error(`External agent did not open an AG-UI stream (HTTP ${response.status}).`);
      }
      let bytes = 0;
      const body = response.body.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, stream) {
            bytes += chunk.byteLength;
            if (bytes > MAX_RESPONSE_BYTES) {
              stream.error(new Error('External agent response exceeds the stream size limit.'));
              return;
            }
            stream.enqueue(chunk);
          },
        }),
      );
      return new Response(body, { headers: response.headers, status: response.status });
    },
  });

  let requestedRunActive = false;
  let outcome: 'success' | 'cancelled' | 'interrupt' | undefined;
  let interrupts: Interrupt[] = [];
  await agent.runAgent(
    {
      runId: options.runId,
      abortController: options.controller,
      tools: [],
      context: [],
      forwardedProps: {},
      resume: options.resume,
    },
    {
      onRunStartedEvent: ({ event }) => {
        requestedRunActive = event.runId === options.runId && event.threadId === options.threadId;
        if (requestedRunActive) options.onStart();
      },
      onTextMessageContentEvent: ({ event, messages }) => {
        if (
          requestedRunActive &&
          messages.some((message) => message.id === event.messageId && message.role === 'assistant')
        )
          options.onText(event.messageId, event.delta);
      },
      onRunFinishedEvent: (finished) => {
        if (finished.event.runId !== options.runId || finished.event.threadId !== options.threadId)
          return;
        outcome = finished.outcome;
        interrupts = finished.outcome === 'interrupt' ? finished.interrupts : [];
        requestedRunActive = false;
      },
    },
  );

  if (!outcome)
    throw new Error('The external agent stream ended before confirming the run outcome.');
  const users = new Map(
    options.messages.flatMap((message) =>
      message.role === 'user' ? [[message.id, message] as const] : [],
    ),
  );
  return {
    messages: agent.messages.flatMap<Message>((message) => {
      if (message.role === 'assistant' || message.role === 'tool') return [message];
      const user = message.role === 'user' ? users.get(message.id) : undefined;
      return user ? [user] : [];
    }),
    state: agent.state,
    outcome,
    interrupts,
  };
}
