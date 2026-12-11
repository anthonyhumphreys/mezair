import { scanForSecrets } from './share-secret-scan.js';
import { createHash } from 'node:crypto';
import { activeGrokCloudRun } from '../../shared/grok-cloud.js';
import type {
  GrokCloudAgentPage,
  GrokCloudMessageReceipt,
  GrokCloudRun,
  GrokCloudStreamUpdate,
} from '../../shared/grok-cloud.js';

const MAX_STREAM_TEXT = 64 * 1024;
const MAX_EVENT_SIZE = 256 * 1024;

export interface GrokSseEvent {
  id?: string;
  event: string;
  data: string;
}

/** Separates SSE framing from JSON, including split CRLF, multibyte text, and data lines. */
export async function* readGrokSse(body: ReadableStream<Uint8Array>): AsyncGenerator<GrokSseEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return;
      pending += decoder.decode(chunk.value, { stream: true });
      for (;;) {
        const end = /\r?\n\r?\n/.exec(pending);
        if (!end) break;
        if (end.index > MAX_EVENT_SIZE)
          throw new Error('Grok Build stream event exceeded the limit.');
        const block = pending.slice(0, end.index);
        pending = pending.slice(end.index + end[0].length);
        let id: string | undefined;
        let event = 'message';
        const data: string[] = [];
        for (const line of block.split(/\r?\n/)) {
          const index = line.indexOf(':');
          if (index < 1) continue;
          const value = line.slice(index + 1).replace(/^ /, '');
          const name = line.slice(0, index);
          if (name === 'id' && /^[!-~]{1,256}$/.test(value)) id = value;
          if (name === 'event') event = value;
          if (name === 'data') data.push(value);
        }
        if (data.length > 0) yield { id, event, data: data.join('\n') };
      }
      if (pending.length > MAX_EVENT_SIZE)
        throw new Error('Grok Build stream event exceeded the limit.');
    }
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}

export async function watchGrokCloudRun(
  key: string,
  rawAgent: unknown,
  rawRun: unknown,
  emit: (update: Omit<GrokCloudStreamUpdate, 'watchId'>) => void,
  signal: AbortSignal,
  fetcher: typeof fetch = fetch,
): Promise<void> {
  const agent = pathId(rawAgent, 'bc-');
  const runId = pathId(rawRun, 'run-');
  const url = ROOT + '/' + agent + '/runs/' + runId + '/stream';
  let lastId: string | undefined;
  const seen = new Set<string>();
  let output = '';
  for (let attempt = 0; attempt < 3 && !signal.aborted; attempt += 1) {
    try {
      const response = await fetcher(url, {
        redirect: 'error',
        headers: {
          Authorization: 'Bearer ' + key,
          Accept: 'text/event-stream',
          ...(lastId ? { 'Last-Event-ID': lastId } : {}),
        },
        signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]),
      });
      if (!response.ok || !response.body) {
        void response.body?.cancel().catch(() => undefined);
        emit({
          error:
            response.status === 410
              ? 'Live history expired. Refresh runs for the final result.'
              : requestError(response.status, false),
          finished: true,
        });
        return;
      }
      for await (const entry of readGrokSse(response.body)) {
        if (signal.aborted) return;
        const eventKey = entry.id && entry.event + ':' + entry.id;
        if (eventKey && seen.has(eventKey)) continue;
        if (entry.id) {
          lastId = entry.id;
          if (eventKey) seen.add(eventKey);
          if (seen.size > 4096) seen.delete(seen.values().next().value!);
        }
        if (entry.event === 'error') {
          break;
        }
        if (entry.event === 'done') {
          emit({ finished: true });
          return;
        }
        if (!['assistant', 'result', 'status'].includes(entry.event)) continue;
        const parsed = record(JSON.parse(entry.data) as unknown);
        if (entry.event === 'assistant') {
          const delta = field(parsed, 'text');
          if (typeof delta === 'string' && output.length < MAX_STREAM_TEXT) {
            output = (output + delta).slice(0, MAX_STREAM_TEXT);
            emit({ text: output });
          }
          continue;
        }
        if (field(parsed, 'runId') !== runId) throw new Error('Mismatched stream run.');
        const status = string(field(parsed, 'status'), 60);
        if (entry.event === 'status') {
          // A terminal framing status can precede replayed assistant/result events.
          emit({ status });
        } else {
          const final = field(parsed, 'text');
          emit({
            status,
            ...(typeof final === 'string' ? { text: final.slice(0, MAX_STREAM_TEXT) } : {}),
            finished: !activeGrokCloudRun(status),
          });
          if (!activeGrokCloudRun(status)) return;
        }
      }
    } catch {
      if (signal.aborted) return;
    }
    if (signal.aborted) return;
    // Without a provider cursor it is unsafe to replay assistant text already shown.
    if (output && !lastId) break;
  }
  if (!signal.aborted)
    emit({ error: 'Live stream ended. Refresh runs to check the final status.', finished: true });
}

const ROOT = 'https://api.cursor.com/v1/agents';
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const ID_SUFFIX = '[a-zA-Z0-9_-]{1,120}';

function field(value: object, key: string): unknown {
  return (value as Record<string, unknown>)[key];
}

function record(value: unknown): object {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Grok Build Cloud returned an unexpected response.');
  }
  return value;
}

function string(value: unknown, max = 300): string {
  if (typeof value !== 'string' || !value.length || value.length > max) {
    throw new Error('Grok Build Cloud returned an unexpected response.');
  }
  return value;
}

function pathId(value: unknown, prefix: 'bc-' | 'run-'): string {
  if (typeof value !== 'string' || !new RegExp('^' + prefix + ID_SUFFIX + '$').test(value)) {
    throw new Error('Select a valid Grok Build Cloud agent or run.');
  }
  return value;
}

function page(value: unknown): object[] {
  const items = field(record(value), 'items');
  if (!Array.isArray(items) || items.length > 100) {
    throw new Error('Grok Build Cloud returned an unexpected response.');
  }
  return items.map(record);
}

function run(value: object, agentId: string, runId?: string): GrokCloudRun {
  const id = pathId(field(value, 'id'), 'run-');
  if (field(value, 'agentId') !== agentId || (runId !== undefined && id !== runId)) {
    throw new Error('Grok Build Cloud returned a different agent or run.');
  }
  const result = field(value, 'result');
  return {
    id,
    status: string(field(value, 'status'), 60),
    ...(typeof result === 'string' ? { result: result.slice(0, 64 * 1024) } : {}),
  };
}

async function boundedJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Grok Build Cloud returned an empty response.');
  const decoder = new TextDecoder();
  let size = 0;
  let result = '';
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > MAX_RESPONSE_BYTES)
        throw new Error('Grok Build Cloud response exceeded the limit.');
      result += decoder.decode(chunk.value, { stream: true });
    }
    try {
      return JSON.parse(result + decoder.decode()) as unknown;
    } catch {
      throw new Error('Grok Build Cloud returned invalid JSON.');
    }
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}

function requestError(code: number, write: boolean): string {
  switch (code) {
    case 401:
      return 'Grok Build rejected this credential. Reconnect or use a valid Cloud key.';
    case 403:
      return 'Grok Build denied access. Check the key’s Run agents permission, team access, and feature availability.';
    case 404:
      return 'Grok Build could not find this agent or run for your account.';
    case 409:
      return 'The agent’s state changed. Refresh the run before trying again.';
    case 429:
      return 'Grok Build is rate limiting this account. Wait before refreshing.';
    default:
      return write && code >= 500
        ? 'Grok Build did not confirm the action. Check the run before retrying.'
        : 'Grok Build Cloud could not complete the request (' + code + ').';
  }
}

export function grokCloudCredentialFingerprint(key: string): string {
  return createHash('sha256').update(key).digest('hex');
}

// Privileged main-process client. Never expose keys or unfiltered error bodies to IPC.
export function createGrokCloudClient(key: string, fetcher: typeof fetch = fetch) {
  async function request(path: string, method: 'GET' | 'POST' = 'GET', payload?: object) {
    const write = method === 'POST';
    let response: Response;
    try {
      response = await fetcher(ROOT + path, {
        method,
        headers: {
          Authorization: 'Bearer ' + key,
          Accept: 'application/json',
          ...(payload ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(payload ? { body: JSON.stringify(payload) } : {}),
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new Error(
        write
          ? 'Grok Build did not confirm the action. Check the run before retrying.'
          : 'Could not reach Grok Build Cloud. Try refreshing.',
      );
    }
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined);
      throw new Error(requestError(response.status, write));
    }
    try {
      return await boundedJson(response);
    } catch (cause) {
      if (write)
        throw new Error('Grok Build did not confirm the action. Check the run before retrying.');
      throw cause;
    }
  }

  return {
    async list(cursor?: unknown): Promise<GrokCloudAgentPage> {
      if (cursor !== undefined && (typeof cursor !== 'string' || cursor.length > 2048)) {
        throw new Error('Invalid Grok Build Cloud page.');
      }
      const query = new URLSearchParams({ limit: '20', includeArchived: 'false' });
      if (cursor) query.set('cursor', cursor);
      const payload = record(await request('?' + query));
      const next = field(payload, 'nextCursor');
      return {
        agents: page(payload).map((item) => ({
          id: pathId(field(item, 'id'), 'bc-'),
          name: string(field(item, 'name')),
          status: string(field(item, 'status'), 60),
        })),
        ...(typeof next === 'string' && next.length <= 2048 ? { nextCursor: next } : {}),
      };
    },
    async launch(
      repository: unknown,
      value: unknown,
      rawRequest: unknown,
    ): Promise<{ agentId: string; runId: string }> {
      if (
        typeof repository !== 'string' ||
        repository.length > 300 ||
        !/^https:\/\/github\.com\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9_.-]+\/?$/.test(repository) ||
        ['.', '..'].includes(repository.replace(/\/$/, '').split('/').at(-1) ?? '')
      ) {
        throw new Error(
          'Enter a connected GitHub repository URL such as https://github.com/team/repo.',
        );
      }
      if (typeof value !== 'string' || !value.trim() || value.length > 8_000) {
        throw new Error('Enter a task of up to 8,000 characters.');
      }
      if (scanForSecrets(value).length)
        throw new Error('This task appears to contain a secret. Remove it before sending.');
      if (
        typeof rawRequest !== 'string' ||
        !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(rawRequest)
      ) {
        throw new Error('Invalid Grok Build launch request.');
      }
      const agentId = 'bc-' + rawRequest;
      const result = record(
        await request('', 'POST', {
          agentId,
          prompt: { text: value.trim() },
          repos: [{ url: repository.replace(/\/$/, '') }],
          workOnCurrentBranch: false,
          autoCreatePR: false,
        }),
      );
      if (field(record(field(result, 'agent')), 'id') !== agentId) {
        throw new Error('Grok Build did not confirm launch. Reload agents before trying again.');
      }
      return { agentId, runId: run(record(field(result, 'run')), agentId).id };
    },
    async runs(id: unknown): Promise<GrokCloudRun[]> {
      const agentId = pathId(id, 'bc-');
      const base = '/' + agentId + '/runs';
      const runs = page(await request(base + '?limit=12')).map((item) => run(item, agentId));
      const latest = runs[0];
      if (latest) runs[0] = run(record(await request(base + '/' + latest.id)), agentId, latest.id);
      return runs;
    },
    async send(id: unknown, value: unknown, mode: unknown): Promise<GrokCloudMessageReceipt> {
      const agentId = pathId(id, 'bc-');
      if (typeof value !== 'string' || !value.trim() || value.length > 8_000) {
        throw new Error('Enter a message of up to 8,000 characters.');
      }
      if (scanForSecrets(value).length)
        throw new Error('This task appears to contain a secret. Remove it before sending.');
      if (mode !== 'follow-up' && mode !== 'steer') throw new Error('Invalid delivery mode.');
      const result = record(
        await request('/' + agentId + '/runs', 'POST', {
          prompt: { text: value.trim() },
          ...(mode === 'steer' ? { delivery: 'steer' } : {}),
        }),
      );
      if (mode === 'follow-up') {
        return { delivery: mode, runId: run(record(field(result, 'run')), agentId).id };
      }
      switch (field(result, 'delivery')) {
        case 'queued':
          return { delivery: 'queued' };
        case 'steered':
          return { delivery: 'steered', runId: pathId(field(result, 'runId'), 'run-') };
        default:
          throw new Error('Grok Build did not confirm the action. Check the run before retrying.');
      }
    },
    async cancel(id: unknown, selectedRun: unknown): Promise<void> {
      const agentId = pathId(id, 'bc-');
      const runId = pathId(selectedRun, 'run-');
      const result = record(await request('/' + agentId + '/runs/' + runId + '/cancel', 'POST'));
      if (field(result, 'id') !== runId) {
        throw new Error('Grok Build did not confirm cancellation. Check the run before retrying.');
      }
    },
  };
}
