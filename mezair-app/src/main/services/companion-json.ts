import type { IncomingMessage, ServerResponse } from 'node:http';
import { gzip } from 'node:zlib';

/** Pass the request for large reads, so clients that accept gzip get a compressed body. */
export function sendJson(
  res: ServerResponse,
  statusCode: number,
  body: unknown,
  req?: IncomingMessage,
): void {
  const json = JSON.stringify(body);
  const headers = { 'Content-Type': 'application/json' };
  if (json.length < 1024 || !/\bgzip\b/i.test(String(req?.headers['accept-encoding'] ?? ''))) {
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
