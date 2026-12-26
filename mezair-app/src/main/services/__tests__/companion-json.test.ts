import { createServer, get, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gunzipSync } from 'node:zlib';
import { afterEach, expect, it } from 'vitest';
import { sendJson } from '../companion-json.js';

let server: Server | undefined;
afterEach(() => server?.close());

async function read(body: unknown, acceptEncoding?: string) {
  server = createServer((req, res) => {
    res.setHeader('Vary', 'Origin');
    sendJson(res, 200, body, req);
  });
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return new Promise<{ headers: IncomingHttpHeaders; raw: Buffer }>((resolve, reject) => {
    const headers = acceptEncoding ? { 'accept-encoding': acceptEncoding } : {};
    get({ host: '127.0.0.1', port, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => resolve({ headers: res.headers, raw: Buffer.concat(chunks) }));
    }).on('error', reject);
  });
}

const large = { messages: Array.from({ length: 200 }, (_, id) => ({ id, content: 'hello 😀' })) };

it('compresses a large body only for clients that accept gzip', async () => {
  const compressed = await read(large, 'br, gzip;q=0.5');
  expect(compressed.headers['content-encoding']).toBe('gzip');
  expect(compressed.headers.vary).toBe('Origin, Accept-Encoding');
  expect(JSON.parse(gunzipSync(compressed.raw).toString())).toEqual(large);
  expect(compressed.raw.length).toBeLessThan(JSON.stringify(large).length / 3);
  server?.close();
  const plain = await read(large);
  expect(plain.headers['content-encoding']).toBeUndefined();
  expect(JSON.parse(plain.raw.toString())).toEqual(large);
});

it.each(['gzip;q=0', 'br, gzip; q=0.0'])(
  'honours a client that refuses gzip: %s',
  async (header) => {
    const plain = await read(large, header);
    expect(plain.headers['content-encoding']).toBeUndefined();
    expect(JSON.parse(plain.raw.toString())).toEqual(large);
  },
);

it('leaves small bodies uncompressed', async () => {
  const small = await read({ ok: true }, 'gzip');
  expect(small.headers['content-encoding']).toBeUndefined();
  expect(JSON.parse(small.raw.toString())).toEqual({ ok: true });
});
