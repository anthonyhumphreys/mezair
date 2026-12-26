import type { IncomingMessage, ServerResponse } from 'node:http';
import { gzip } from 'node:zlib';

function acceptsGzip(req?: IncomingMessage): boolean {
  return String(req?.headers['accept-encoding'] ?? '')
    .split(',')
    .some((entry) => {
      const [name, ...options] = entry.split(';').map((part) => part.trim().toLowerCase());
      return name === 'gzip' && !options.some((option) => /^q=0(\.0*)?$/.test(option));
    });
}

/** Pass the request for large reads, so clients that accept gzip get a compressed body. */
export function sendJson(
  res: ServerResponse,
  statusCode: number,
  body: unknown,
  req?: IncomingMessage,
): void {
  const json = JSON.stringify(body);
  const headers = { 'Content-Type': 'application/json' };
  if (json.length < 1024 || !acceptsGzip(req)) {
    res.writeHead(statusCode, headers);
    res.end(json);
    return;
  }
  res.appendHeader('Vary', 'Accept-Encoding');
  gzip(json, (error, compressed) => {
    if (res.destroyed) return;
    res.writeHead(statusCode, error ? headers : { ...headers, 'Content-Encoding': 'gzip' });
    res.end(error ? json : compressed);
  });
}
