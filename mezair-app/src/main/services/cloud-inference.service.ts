import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ExecutionAttempt } from '../../../cloud/contract/jobs.js';

type Context = { apiUrl: string; accessToken: string; enrollmentId: string };
export type IncludedConnection = { baseUrl: string; token: string; close: () => void };
const LIMIT = 192 * 1024;

function reject(res: ServerResponse, status = 403) {
  if (res.headersSent || res.destroyed) {
    res.destroy();
    return;
  }
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(
    JSON.stringify({
      error: {
        message:
          status === 429
            ? 'Included requests exhausted.'
            : 'Included inference unavailable. Check this run before retrying.',
      },
    }),
  );
}

// A fresh, single-attempt loopback endpoint lets the unmodified Codex CLI
// stream Responses without receiving either the Sync bearer or a project key.
// Never forward caller headers or retry a dispatch with an unknown outcome.
export async function startIncludedConnection(
  context: () => Context | null,
  attempt: Pick<ExecutionAttempt, 'id' | 'fence'>,
  cancelled: () => boolean,
  send: typeof fetch = fetch,
): Promise<IncludedConnection> {
  const initial = context();
  if (!initial?.accessToken) throw new Error('Missing worker session.');
  const base = new URL(initial.apiUrl.endsWith('/') ? initial.apiUrl : initial.apiUrl + '/');
  if (
    base.username ||
    base.password ||
    base.hash ||
    base.search ||
    (base.protocol !== 'https:' &&
      !(base.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname)))
  )
    throw new Error('Included inference requires a secure backend.');
  const url = new URL('cloud-agents/responses', base);
  const token = randomBytes(32).toString('hex');
  let authority = '';
  let active: AbortController | undefined;
  let stopped = false;
  const server = createServer(
    { maxHeaderSize: 16384, requestTimeout: 15000, headersTimeout: 10000 },
    async (req, res) => {
      if (
        stopped ||
        req.method !== 'POST' ||
        req.url !== '/v1/responses' ||
        req.headers.origin ||
        req.headers.host !== authority ||
        req.headers.authorization !== 'Bearer ' + token ||
        req.headers['content-encoding'] ||
        !req.headers['content-type']?.startsWith('application/json')
      )
        return reject(res);
      if (active) return reject(res, 409);
      const abort = new AbortController();
      active = abort;
      const timeout = setTimeout(() => abort.abort(), 130000);
      res.once('close', () => abort.abort());
      try {
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > LIMIT) return reject(res, 413);
          chunks.push(chunk);
        }
        const ctx = context();
        if (
          !ctx?.accessToken ||
          ctx.apiUrl !== initial.apiUrl ||
          ctx.enrollmentId !== initial.enrollmentId ||
          stopped ||
          abort.signal.aborted ||
          cancelled()
        )
          return reject(res);
        const payload = JSON.stringify({
          attemptId: attempt.id,
          fence: attempt.fence,
          requestId: randomUUID(),
          body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
        });
        if (Buffer.byteLength(payload) > LIMIT) return reject(res, 413);
        const upstream = await send(url.href, {
          method: 'POST',
          redirect: 'error',
          signal: abort.signal,
          body: payload,
          headers: {
            authorization: 'Bearer ' + ctx.accessToken,
            'content-type': 'application/json',
            accept: 'text/event-stream',
          },
        });
        if (
          !upstream.ok ||
          !upstream.body ||
          !upstream.headers.get('content-type')?.startsWith('text/event-stream')
        ) {
          await upstream.body?.cancel();
          return reject(res, upstream.status === 429 ? 429 : 403);
        }
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
        await pipeline(Readable.from(upstream.body), res, { signal: abort.signal });
      } catch {
        reject(res, 502);
      } finally {
        clearTimeout(timeout);
        abort.abort();
        active = undefined;
      }
    },
  );
  server.maxConnections = 4;
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('Cannot open inference connection.');
  }
  authority = '127.0.0.1:' + address.port;
  const close = () => {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    active?.abort();
    server.close();
    server.closeAllConnections();
  };
  const timer = setInterval(() => {
    try {
      const current = context();
      if (
        cancelled() ||
        current?.apiUrl !== initial.apiUrl ||
        current?.enrollmentId !== initial.enrollmentId ||
        !current?.accessToken
      )
        close();
    } catch {
      close();
    }
  }, 250);
  return { baseUrl: 'http://' + authority + '/v1', token, close };
}

// Apply this to every credential-bearing Codex process. An exclusion list
// alone is insufficient when a shell snapshot restores the parent environment.
export function workerShellOptions(): string[] {
  return [
    '-c',
    'shell_environment_policy.inherit="core"',
    '-c',
    'shell_environment_policy.ignore_default_excludes=false',
    '-c',
    'features.shell_snapshot=false',
  ];
}

export function includedCodexOptions(connection: IncludedConnection): string[] {
  if (
    !/^http:\/\/127\.0\.0\.1:[0-9]{1,5}\/v1$/.test(connection.baseUrl) ||
    !/^[a-f0-9]{64}$/.test(connection.token)
  )
    throw new Error('Invalid included inference connection.');
  const config: Record<string, unknown> = {
    model_provider: 'mezair_included',
    'model_providers.mezair_included.name': 'Mezair included inference',
    'model_providers.mezair_included.base_url': connection.baseUrl,
    'model_providers.mezair_included.env_key': 'MEZAIR_INCLUDED_TOKEN',
    'model_providers.mezair_included.wire_api': 'responses',
    'model_providers.mezair_included.requires_openai_auth': false,
    'model_providers.mezair_included.supports_websockets': false,
    'model_providers.mezair_included.request_max_retries': 0,
    'model_providers.mezair_included.stream_max_retries': 0,
    'features.multi_agent': false,
    'features.image_generation': false,
    web_search: 'disabled',
    model_auto_compact_token_limit: 30000,
  };
  return [
    ...workerShellOptions(),
    ...Object.entries(config).flatMap(([k, v]) => ['-c', k + '=' + JSON.stringify(v)]),
  ];
}
