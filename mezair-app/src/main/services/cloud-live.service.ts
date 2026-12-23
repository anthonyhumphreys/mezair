import { createRequire } from 'node:module';
import {
  isCloudInput,
  isCloudOutput,
  type CloudInput,
  type CloudOutput,
} from '../../shared/cloud-live.js';
import type { SyncScope } from '../../shared/sync-mesh.js';
import type { ExecutionAttempt } from '../../../cloud/contract/jobs.js';
import { sealTaskResult, unsealTaskResult, taskKeyFor } from './sync-keyring.service.js';
import type { BackendWebSocketLike } from './sync-backend-client.service.js';

export type LiveContext = {
  apiUrl: string;
  accessToken: string;
  enrollmentId: string;
  scope?: SyncScope;
};
export type LiveAttempt = Pick<ExecutionAttempt, 'id' | 'jobId' | 'fence'>;
export interface PrivateChannel {
  send: (value: CloudInput | CloudOutput) => boolean;
  close: () => void;
}

const requireNode = createRequire(import.meta.url);
type Socket = BackendWebSocketLike & { bufferedAmount?: number };
function connect(url: string, token: string): Socket {
  const { WebSocket } = requireNode('ws') as {
    WebSocket: new (url: string, options: Record<string, unknown>) => Socket;
  };
  return new WebSocket(url, {
    headers: { Authorization: 'Bearer ' + token },
    handshakeTimeout: 10000,
    maxPayload: 65536,
    perMessageDeflate: false,
    followRedirects: false,
  });
}

type LiveOptions<T> = {
  context: () => LiveContext | null;
  attempt: LiveAttempt;
  side: 'worker' | 'source';
  received: (value: T) => void;
  ready: (connected: boolean) => void;
  dial?: typeof connect;
};

export function privateChannel(input: LiveOptions<CloudInput | CloudOutput>): PrivateChannel {
  return privateTransport(input, 'live', (value, sender) =>
    sender === 'worker' ? isCloudOutput(value) : isCloudInput(value),
  );
}

// A separate authenticated stream keeps source bytes out of the terminal,
// renderer IPC, durable artifacts and chat history.
export type CheckoutFrame =
  | { kind: 'pull'; repo: number; offset: number }
  | { kind: 'part'; repo: number; offset: number; bytes: string; last: boolean }
  | { kind: 'unavailable' };

export function checkoutChannel(input: LiveOptions<CheckoutFrame>) {
  return privateTransport(input, 'checkout', (value, sender) => {
    if (!value || typeof value !== 'object') return false;
    const v = value as CheckoutFrame;
    if (v.kind === 'unavailable') return sender === 'source';
    if (
      !Number.isSafeInteger(v.repo) ||
      v.repo < 0 ||
      !Number.isSafeInteger(v.offset) ||
      v.offset < 0
    )
      return false;
    if (sender === 'worker') return v.kind === 'pull';
    return (
      v.kind === 'part' &&
      typeof v.last === 'boolean' &&
      typeof v.bytes === 'string' &&
      v.bytes.length <= 32768 &&
      v.bytes.length % 4 === 0 &&
      /^[A-Za-z0-9+/]+={0,2}$/.test(v.bytes)
    );
  });
}

function privateTransport<T>(
  input: LiveOptions<T>,
  purpose: 'live' | 'checkout',
  valid: (value: unknown, sender: 'source' | 'worker') => boolean,
): { send(value: T): boolean; close(): void } {
  const first = input.context();
  const scope = first?.scope;
  const { attempt, side } = input;
  if (!scope || !first) throw new Error('Missing private session context.');
  const key = taskKeyFor(scope, attempt.jobId);
  if (!key) throw new Error('Missing private session key.');
  const base = new URL(first.apiUrl.endsWith('/') ? first.apiUrl : first.apiUrl + '/');
  if (
    base.username ||
    base.password ||
    base.search ||
    base.hash ||
    (base.protocol !== 'https:' &&
      !(base.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(base.hostname)))
  )
    throw new Error('Private session requires a secure connection.');
  const url = new URL(
    'cloud-agents/live/' +
      [attempt.jobId, attempt.id, attempt.fence]
        .map((v) => encodeURIComponent(String(v)))
        .join('/') +
      (purpose === 'checkout' ? '/checkout' : ''),
    base,
  );
  url.protocol = base.protocol === 'https:' ? 'wss:' : 'ws:';
  let socket: Socket | undefined;
  let session: string | undefined;
  let stopped = false;
  let sent = 0,
    received = 0;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const aad = (sender: string) =>
    [
      purpose === 'checkout' ? 'cloud-checkout/v1' : 'cloud-live/v1',
      attempt.id,
      attempt.fence,
      session,
      sender,
    ].join('/');
  const current = () => {
    try {
      const ctx = input.context();
      if (
        ctx &&
        ctx.apiUrl === first.apiUrl &&
        ctx.enrollmentId === first.enrollmentId &&
        ctx.scope?.backendId === scope.backendId &&
        ctx.scope.accountId === scope.accountId &&
        ctx.scope.datasetEpoch === scope.datasetEpoch
      )
        return ctx;
    } catch {
      /* signed out */
    }
    return null;
  };
  const detach = () => {
    if (session) {
      session = undefined;
      input.ready(false);
    }
  };
  const close = () => {
    stopped = true;
    if (retry) clearTimeout(retry);
    detach();
    const active = socket;
    socket = undefined;
    active?.close();
    key.fill(0);
  };
  const dial = () => {
    const ctx = current();
    if (!ctx || stopped) {
      close();
      return;
    }
    let peer: Socket;
    try {
      peer = (input.dial ?? connect)(url.href, ctx.accessToken);
    } catch {
      close();
      return;
    }
    socket = peer;
    const disconnected = (code?: unknown) => {
      if (socket !== peer || stopped) return;
      if (code === 1000 || code === 1008) {
        close();
        return;
      }
      socket = undefined;
      detach();
      retry = setTimeout(dial, 1500);
    };
    peer.on('close', disconnected);
    peer.on('error', () => {
      disconnected();
      peer.close();
    });
    peer.on('message', (raw) => {
      if (socket !== peer || stopped) return;
      if (!current()) {
        close();
        return;
      }
      const text = Buffer.isBuffer(raw) ? raw.toString('utf8') : raw;
      if (typeof text !== 'string' || text.length > 65536) {
        close();
        return;
      }
      if (text === 'detached') {
        detach();
        return;
      }
      if (/^ready:[0-9a-f-]{36}$/.test(text)) {
        detach();
        session = text.slice(6);
        sent = 0;
        received = 0;
        input.ready(true);
        return;
      }
      if (!session) return;
      try {
        const payload = unsealTaskResult(
          scope,
          attempt.jobId,
          aad(side === 'worker' ? 'source' : 'worker'),
          key,
          JSON.parse(text),
        ) as { n: number; value: unknown };
        if (
          payload.n !== received + 1 ||
          !valid(payload.value, side === 'worker' ? 'source' : 'worker')
        )
          throw new Error('invalid');
        received = payload.n;
        input.received(payload.value as T);
      } catch {
        close();
      }
    });
  };
  dial();
  return {
    close,
    send(value) {
      if (stopped || !session || !socket) return false;
      if (!current() || (socket.bufferedAmount ?? 0) > 1024 * 1024) {
        close();
        return false;
      }
      if (!valid(value, side)) return false;
      try {
        const frame = JSON.stringify(
          sealTaskResult(scope, attempt.jobId, aad(side), key, { n: sent + 1, value }),
        );
        if (frame.length > 65536) return false;
        socket.send(frame);
        sent++;
        return true;
      } catch {
        close();
        return false;
      }
    },
  };
}

// Grok progress is a transient preview. Only the sealed final answer is
// authoritative. A slow or offline viewer must never stall a paid run.
export function streamGrokProgress(
  context: () => LiveContext | null,
  attempt: LiveAttempt,
  open = privateChannel,
) {
  let latest = '',
    pending = false,
    online = false;
  const channel = open({
    attempt,
    context,
    side: 'worker',
    received: () => {},
    ready: (connected) => {
      online = connected;
      pending = connected && !!latest;
    },
  });
  const flush = () => {
    if (online && pending && channel.send({ kind: 'progress', text: latest })) pending = false;
  };
  const timer = setInterval(flush, 200);
  return {
    append(text: string) {
      latest = (latest + text).slice(-4096);
      pending = true;
    },
    close() {
      clearInterval(timer);
      flush();
      channel.close();
      latest = '';
    },
  };
}

/** The CLI owns the device authorization. Never convert the code to an approval
 * record. A transient disconnect just re-presents the same pending challenge. */
export function requestPrivateSignIn(
  context: () => LiveContext | null,
  attempt: LiveAttempt,
  request: { verificationUrl: string; userCode: string },
  cancelled: () => boolean,
  signal?: AbortSignal,
): Promise<boolean> {
  const challenge = { kind: 'device' as const, ...request };
  if (!isCloudOutput(challenge) || signal?.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const deadline = Date.now() + 5 * 60_000;
    const channel = privateChannel({
      context,
      attempt,
      side: 'worker',
      ready: (connected) => {
        if (connected) channel.send(challenge);
      },
      received: (msg) => {
        if (msg.kind === 'consent') finish(msg.approved);
      },
    });
    const poll = setInterval(() => {
      if (Date.now() >= deadline || cancelled()) finish(false);
    }, 500);
    const abort = () => finish(false);
    signal?.addEventListener('abort', abort, { once: true });
    function finish(ok: boolean) {
      signal?.removeEventListener('abort', abort);
      clearInterval(poll);
      channel.send({ kind: 'complete' });
      channel.close();
      resolve(ok);
    }
  });
}
