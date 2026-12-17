import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { shell } from 'electron';

const random = () => randomBytes(32).toString('base64url');

// Bind before launching the browser. No bearer credential passes through a URL,
// the renderer, or the callback. Only the main process holds the verifier.
export async function connectThroughBrowser(origin: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const verifier = random();
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const state = random();
  const server = createServer({ requestTimeout: 5000, headersTimeout: 5000 });
  server.maxConnections = 8;
  server.setTimeout(5000, (socket) => socket.destroy());
  const callback = new Promise<string>((resolve, reject) => {
    const abort = () =>
      reject(new Error('Desktop connection cancelled or timed out. Start again from Compliance.'));
    signal.addEventListener('abort', abort, { once: true });
    server.once('close', () => signal.removeEventListener('abort', abort));
    server.once('error', () => reject(new Error('Could not open the local connection.')));
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string' || signal.aborted) return abort();
      const host = '127.0.0.1:' + addr.port;
      server.on('request', (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Referrer-Policy', 'no-referrer');
        res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.setHeader('Connection', 'close');
        if (
          req.headers.host !== host ||
          req.method !== 'GET' ||
          !req.url?.startsWith('/compliance/callback?')
        ) {
          res.writeHead(400).end('Invalid callback.');
          return;
        }
        const params = new URL(req.url, 'http://' + host).searchParams;
        const code = params.get('code');
        if (params.get('state') !== state || !code || !/^[\w-]{43}$/.test(code)) {
          res.writeHead(400).end('Invalid connection request.');
          return;
        }
        res.writeHead(200).end('You can return to Mezair Desktop to finish connecting.');
        resolve(code);
      });
      const url = new URL('/compliance/connect', origin);
      url.search = new URLSearchParams({ state, challenge, port: String(addr.port) }).toString();
      shell.openExternal(url.href).catch(() => reject(new Error('Could not open your browser.')));
    });
  });
  let code: string;
  try {
    code = await callback;
  } finally {
    server.close();
    server.closeIdleConnections();
  }
  const response = await fetch(origin + '/api/compliance/desktop/exchange', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, verifier }),
  });
  if (!response.ok || !response.headers.get('content-type')?.includes('application/json'))
    throw new Error('Connection expired. Choose Connect project to try again.');
  const { token } = (await response.json()) as { token?: string };
  if (typeof token !== 'string' || !/^md_[\w-]{43}$/.test(token))
    throw new Error('Invalid connection response.');
  return token;
}
