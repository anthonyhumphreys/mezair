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
  const [{ HttpAgent }, { default: jsonPatch }] = await Promise.all([
    import('@ag-ui/client'),
    import('fast-json-patch'),
  ]);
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

  // An incoming snapshot may be null. The SDK uses the wire convention for optional
  // null input fields and still keeps the snapshot as the local patch baseline.
  if (options.state === null) agent.setState(null);

  let requestedRunActive = false;
  let fault: string | undefined;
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
      onEvent: () => (fault ? { stopPropagation: true } : undefined),
      onRunStartedEvent: ({ event }) => {
        if (event.threadId !== options.threadId || outcome) {
          fault = 'The external agent returned an unexpected run.';
          return { stopPropagation: true };
        }
        requestedRunActive = event.runId === options.runId;
        if (requestedRunActive) options.onStart();
      },
      onStateDeltaEvent: ({ event, state }) => {
        try {
          // The SDK's fallback logs the state and patch on failure.
          const patched = jsonPatch.applyPatch(state, event.delta, true, false);
          return { state: patched.newDocument, stopPropagation: true };
        } catch {
          fault = 'The external agent returned an invalid state change.';
          return { stopPropagation: true };
        }
      },
      onRunFailed: ({ state }) => {
        fault ??= 'The external agent stream ended without a confirmed outcome.';
        return { state, stopPropagation: true };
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

  if (fault) throw new Error(fault);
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
