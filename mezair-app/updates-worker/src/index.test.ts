import { describe, expect, it, vi } from 'vitest';
import { handleRequest } from './handler.js';

function createRateLimiter(success = true): RateLimit {
  return { limit: vi.fn(async () => ({ success })) };
}

function createObject(
  key: string,
  body = 'update',
  options: { range?: R2Range; size?: number } = {},
): R2ObjectBody {
  const bytes = new TextEncoder().encode(body);
  const headers = new Headers({ 'Content-Type': 'application/octet-stream' });
  return {
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(bytes);
        controller.close();
      },
    }),
    bodyUsed: false,
    key,
    version: '1',
    size: options.size ?? bytes.byteLength,
    etag: 'etag',
    httpEtag: '"etag"',
    checksums: { toJSON: () => ({}) },
    uploaded: new Date('2026-08-31T00:00:00Z'),
    httpMetadata: { contentType: headers.get('Content-Type') ?? undefined },
    customMetadata: {},
    range: options.range,
    storageClass: 'Standard',
    writeHttpMetadata(target) {
      for (const [name, value] of headers) target.set(name, value);
    },
    arrayBuffer: async () => new Blob([bytes]).arrayBuffer(),
    blob: async () => new Blob([bytes]),
    bytes: async () => bytes,
    json: async <T>() => JSON.parse(body) as T,
    text: async () => body,
  };
}

function createEnv(options: { assetAllowed?: boolean; feedAllowed?: boolean } = {}) {
  return {
    ASSET_RATE_LIMITER: createRateLimiter(options.assetAllowed ?? true),
    FEED_RATE_LIMITER: createRateLimiter(options.feedAllowed ?? true),
    RELEASES: {
      get: vi.fn(async (key: string) => createObject(key)),
      head: vi.fn(async (key: string) => createObject(key)),
    },
  };
}

describe('desktop updates Worker', () => {
  it('serves a full R2 object as 200 even when R2 returns a range descriptor', async () => {
    const env = createEnv();
    env.RELEASES.get.mockResolvedValue(
      createObject('macos/arm64/feed.json', 'update', { range: { offset: 0, length: 6 } }),
    );
    const response = await handleRequest(
      new Request('https://updates.example/v1/macos/arm64/feed.json'),
      env,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Length')).toBe('6');
    expect(response.headers.has('Content-Range')).toBe(false);
  });

  it('serves the feed from its fixed R2 key with short caching', async () => {
    const env = createEnv();
    const response = await handleRequest(
      new Request('https://updates.example/v1/macos/arm64/feed.json', {
        headers: { 'CF-Connecting-IP': '203.0.113.10' },
      }),
      env,
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toContain('max-age=60');
    expect(env.RELEASES.get).toHaveBeenCalledWith('macos/arm64/feed.json', expect.any(Object));
    expect(env.FEED_RATE_LIMITER.limit).toHaveBeenCalledWith({ key: '203.0.113.10' });
  });

  it('serves only valid versioned release assets with immutable caching', async () => {
    const env = createEnv();
    const response = await handleRequest(
      new Request(
        'https://updates.example/v1/macos/arm64/releases/0.6.13/Mezair-0.6.13-arm64-mac.zip',
      ),
      env,
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toContain('immutable');
    expect(env.RELEASES.get).toHaveBeenCalledWith(
      'macos/arm64/releases/0.6.13/Mezair-0.6.13-arm64-mac.zip',
      expect.any(Object),
    );
  });

  it.each([
    ['windows/x64', 'Mezair.Setup.1.2.3.exe'],
    ['linux/x64', 'Mezair-1.2.3.AppImage'],
  ])('exposes only the signed feed and the matching installer for %s', async (target, file) => {
    const env = createEnv();
    for (const key of [`${target}/feed.json`, `${target}/releases/1.2.3/${file}`]) {
      const response = await handleRequest(new Request(`https://updates.example/v1/${key}`), env);
      expect(response.status).toBe(200);
      expect(env.RELEASES.get).toHaveBeenCalledWith(key, expect.any(Object));
    }
  });

  it.each([
    '/secrets/internal.txt',
    '/v1/macos/arm64/releases/1.2.3/Mezair-1.2.4-arm64-mac.zip',
    '/v1/windows/x64/releases/1.2.3/Mezair.1.2.3.exe',
    '/v1/linux/x64/releases/1.2.3/Mezair.Setup.1.2.3.exe',
    '/v1/linux/arm64/feed.json',
    '/v1/linux/x64/releases/1.2.3/Mezair-1.2.3.AppImage/extra',
  ])('rejects non-public path %s', async (path) => {
    const env = createEnv();
    const response = await handleRequest(new Request(`https://updates.example${path}`), env);

    expect(response.status).toBe(404);
    expect(env.RELEASES.get).not.toHaveBeenCalled();
  });

  it('returns retry guidance when the asset limit is exceeded', async () => {
    const env = createEnv({ assetAllowed: false });
    const response = await handleRequest(
      new Request(
        'https://updates.example/v1/macos/arm64/releases/0.6.13/Mezair-0.6.13-arm64-mac.zip',
      ),
      env,
    );

    expect(response.status).toBe(429);
    expect(response.headers.get('Retry-After')).toBe('60');
    expect(env.RELEASES.get).not.toHaveBeenCalled();
  });

  it('supports metadata-only HEAD requests', async () => {
    const env = createEnv();
    const response = await handleRequest(
      new Request('https://updates.example/v1/macos/arm64/feed.json', { method: 'HEAD' }),
      env,
    );

    expect(response.status).toBe(200);
    expect(env.RELEASES.head).toHaveBeenCalledWith('macos/arm64/feed.json');
    expect(env.RELEASES.get).not.toHaveBeenCalled();
  });

  it('returns byte-range headers without buffering the asset', async () => {
    const env = createEnv();
    env.RELEASES.get.mockResolvedValue(
      createObject('macos/arm64/releases/0.6.13/Mezair-0.6.13-arm64-mac.zip', 'part', {
        // R2 exposes an unset suffix property even on offset-based ranges.
        range: { offset: 2, length: 4, suffix: undefined },
        size: 10,
      }),
    );

    const response = await handleRequest(
      new Request(
        'https://updates.example/v1/macos/arm64/releases/0.6.13/Mezair-0.6.13-arm64-mac.zip',
        { headers: { Range: 'bytes=2-5' } },
      ),
      env,
    );

    expect(response.status).toBe(206);
    expect(response.headers.get('Accept-Ranges')).toBe('bytes');
    expect(response.headers.get('Content-Range')).toBe('bytes 2-5/10');
    expect(response.headers.get('Content-Length')).toBe('4');
    expect(env.RELEASES.head).not.toHaveBeenCalled();
  });

  it('looks up the size only when R2 rejects an unsatisfiable range', async () => {
    const env = createEnv();
    const key = 'linux/x64/releases/0.8.31/Mezair-0.8.31.AppImage';
    const request = new Request(`https://updates.example/v1/${key}`, {
      headers: { Range: 'bytes=6-' },
    });
    env.RELEASES.get.mockRejectedValueOnce(new Error('get: Range not satisfiable (10039)'));
    const response = await handleRequest(request, env);
    expect(response.status).toBe(416);
    expect(response.headers.get('Content-Range')).toBe('bytes */6');
    expect(env.RELEASES.head).toHaveBeenCalledWith(key);

    env.RELEASES.get.mockRejectedValueOnce(new Error('R2 unavailable'));
    await expect(handleRequest(request, env)).rejects.toThrow('R2 unavailable');
    expect(env.RELEASES.head).toHaveBeenCalledTimes(1);
  });

  it.each(['bytes=6-', 'bytes=-0', 'bytes=3-1'])('rejects unsatisfiable %s', async (range) => {
    const response = await handleRequest(
      new Request('https://updates.example/v1/linux/x64/feed.json', { headers: { Range: range } }),
      createEnv(),
    );
    expect(response.status).toBe(416);
    expect(response.headers.get('Content-Range')).toBe('bytes */6');
  });
});
