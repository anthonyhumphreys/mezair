import { isRecord, RpcFailure } from '../rpc';

export const INCLUDED_PATH = '/v1/cloud-agents/responses';
export const MAX_INCLUDED_BYTES = 192 * 1024;
export const MAX_INCLUDED_OUTPUT = 4096;
const MAX_DURATION = 120_000;

function textOnly(content: unknown): boolean {
  return (
    typeof content === 'string' ||
    (Array.isArray(content) &&
      content.every(
        (part) =>
          isRecord(part) &&
          ['input_text', 'output_text'].includes(String(part.type)) &&
          typeof part.text === 'string',
      ))
  );
}

function localTool(tool: unknown): boolean {
  if (!isRecord(tool)) return false;
  if (tool.type === 'namespace')
    return (
      Array.isArray(tool.tools) &&
      tool.tools.every((t) => isRecord(t) && t.type !== 'namespace' && localTool(t))
    );
  return (tool.type === 'function' || tool.type === 'custom') && typeof tool.name === 'string';
}

function localInput(item: unknown): boolean {
  if (!isRecord(item)) return false;
  switch (item.type) {
    case undefined:
    case 'message':
      return textOnly(item.content);
    case 'function_call_output':
    case 'custom_tool_call_output':
      return textOnly(item.output);
    case 'function_call':
    case 'custom_tool_call':
      return true;
    case 'reasoning':
      return (
        Array.isArray(item.summary) &&
        item.summary.every(
          (entry) =>
            isRecord(entry) && entry.type === 'summary_text' && typeof entry.text === 'string',
        )
      );
    default:
      return false;
  }
}

/** Deliberately narrow subset for local Codex tools. Construct a fresh body.
 * No hosted tools, remote files, image inputs, conversations or billable extras.
 * Size is bounded on both sides of the worker -> coordinator boundary. */
export function includedBody(raw: unknown, model: string): string {
  if (
    !isRecord(raw) ||
    raw.model !== model ||
    raw.stream !== true ||
    raw.store === true ||
    raw.previous_response_id ||
    raw.conversation ||
    raw.background ||
    raw.prompt ||
    !(typeof raw.input === 'string' || (Array.isArray(raw.input) && raw.input.every(localInput))) ||
    (raw.instructions !== undefined && typeof raw.instructions !== 'string') ||
    (raw.tools !== undefined && !(Array.isArray(raw.tools) && raw.tools.every(localTool))) ||
    (raw.tool_choice !== undefined && raw.tool_choice !== 'auto')
  )
    throw new RpcFailure('malformed-request', { reason: 'unsupported-included-request' });
  const body = JSON.stringify({
    model,
    input: raw.input,
    instructions: raw.instructions,
    tools: raw.tools,
    stream: true,
    store: false,
    service_tier: 'default',
    max_output_tokens: MAX_INCLUDED_OUTPUT,
    parallel_tool_calls: raw.parallel_tool_calls === true,
    ...(isRecord(raw.reasoning)
      ? {
          reasoning: { effort: raw.reasoning.effort, summary: raw.reasoning.summary },
          include: ['reasoning.encrypted_content'],
        }
      : {}),
  });
  if (new TextEncoder().encode(body).byteLength > MAX_INCLUDED_BYTES)
    throw new RpcFailure('payload-too-large');
  return body;
}

interface Receipt {
  state: 'completed' | 'incomplete' | 'failed' | 'unknown' | 'rejected';
  input?: number;
  output?: number;
}
export function recordInference(sql: SqlStorage, id: string, result: Receipt): void {
  sql.exec(
    `UPDATE cloud_inference SET state=?,input_tokens=?,output_tokens=?
    WHERE request_id=? AND state='reserved'`,
    result.state,
    result.input ?? null,
    result.output ?? null,
    id,
  );
}

// Inspect only terminal usage, never persist or journal stream contents.
function receipt(line: string): Receipt | undefined {
  if (!line.startsWith('data:')) return;
  try {
    const e: unknown = JSON.parse(line.slice(5));
    if (!isRecord(e) || !isRecord(e.response)) return;
    const state =
      e.type === 'response.completed'
        ? 'completed'
        : e.type === 'response.incomplete'
          ? 'incomplete'
          : e.type === 'response.failed'
            ? 'failed'
            : undefined;
    if (!state) return;
    const usage = e.response.usage;
    const count = (n: unknown) =>
      typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : undefined;
    return isRecord(usage)
      ? { state, input: count(usage.input_tokens), output: count(usage.output_tokens) }
      : { state };
  } catch {
    return;
  }
}

/** Unknown outcomes keep the reservation. Only explicit upstream refusals
 * before streaming release it. No upstream headers or error bodies escape. */
export async function dispatchIncluded(
  body: string,
  key: string,
  finish: (result: Receipt) => void,
  send: typeof fetch = fetch,
): Promise<Response> {
  const abort = new AbortController();
  const timeout = setTimeout(() => abort.abort(), MAX_DURATION);
  let done = false;
  const settle = (result: Receipt) => {
    if (done) return;
    done = true;
    clearTimeout(timeout);
    finish(result);
  };
  const unavailable = () =>
    Response.json(
      { error: { message: 'Included inference unavailable. Check the run before retrying.' } },
      { status: 502 },
    );
  let response: Response;
  try {
    response = await send('https://api.openai.com/v1/responses', {
      method: 'POST',
      redirect: 'manual',
      signal: abort.signal,
      body,
      headers: {
        'content-type': 'application/json',
        accept: 'text/event-stream',
        authorization: 'Bearer ' + key,
      },
    });
  } catch {
    settle({ state: 'unknown' });
    return unavailable();
  }
  if (
    !response.ok ||
    !response.body ||
    !response.headers.get('content-type')?.startsWith('text/event-stream')
  ) {
    settle({
      state: [400, 401, 403, 404, 422, 429].includes(response.status) ? 'rejected' : 'unknown',
    });
    await response.body?.cancel().catch(() => undefined);
    return unavailable();
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let line = '';
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const chunk = await reader.read();
        if (chunk.done) {
          settle(receipt(line) ?? { state: 'unknown' });
          controller.close();
          return;
        }
        if (!done) {
          line += decoder.decode(chunk.value, { stream: true });
          const lines = line.split('\n');
          line = lines.pop() ?? '';
          if (line.length > 512 * 1024) throw new Error('event-too-large');
          for (const data of lines) {
            const result = receipt(data);
            if (result) {
              settle(result);
              break;
            }
          }
        }
        controller.enqueue(chunk.value);
      } catch {
        abort.abort();
        settle({ state: 'unknown' });
        controller.error(new Error('Included response interrupted'));
      }
    },
    async cancel() {
      abort.abort();
      settle({ state: 'unknown' });
      await reader.cancel().catch(() => undefined);
    },
  });
  return new Response(stream, {
    headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store' },
  });
}
