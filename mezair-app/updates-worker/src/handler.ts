import { isUpdateTarget, updateAssetKey } from '../../src/shared/desktop-update.js';

type UpdateServiceEnv = {
  ASSET_RATE_LIMITER: RateLimit;
  FEED_RATE_LIMITER: RateLimit;
  RELEASES: Pick<R2Bucket, 'get' | 'head'>;
};

type PublicObject = {
  cacheControl: string;
  key: string;
  rateLimiter: RateLimit;
};

const SHORT_CACHE = 'public, max-age=60, s-maxage=300, must-revalidate';
const IMMUTABLE_CACHE = 'public, max-age=31536000, immutable';

export async function handleRequest(request: Request, env: UpdateServiceEnv): Promise<Response> {
  const url = new URL(request.url);

  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return jsonResponse({ error: 'Method not allowed.' }, 405, { Allow: 'GET, HEAD' });
  }

  if (url.pathname === '/health' && request.method === 'GET') {
    return jsonResponse({ ok: true }, 200, { 'Cache-Control': 'no-store' });
  }

  const publicObject = resolvePublicObject(url.pathname, env);
  if (!publicObject) {
    return jsonResponse({ error: 'Not found.' }, 404);
  }

  const rateLimitKey = request.headers.get('CF-Connecting-IP') ?? 'unknown';
  const rateLimit = await publicObject.rateLimiter.limit({ key: rateLimitKey });
  if (!rateLimit.success) {
    return jsonResponse({ error: 'Rate limit exceeded.' }, 429, {
      'Cache-Control': 'no-store',
      'Retry-After': '60',
    });
  }

  if (request.method === 'HEAD') {
    const object = await env.RELEASES.head(publicObject.key);
    if (!object) return jsonResponse({ error: 'Not found.' }, 404);
    return objectResponse(null, object, publicObject.cacheControl, 200);
  }

  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('Range') ?? '');
  let object;
  try {
    object = await env.RELEASES.get(publicObject.key, {
      onlyIf: request.headers,
      range: range ? request.headers : undefined,
    });
  } catch (error) {
    // R2 can reject the range before returning the metadata needed for a 416.
    if (!range || !(error instanceof Error) || !error.message.endsWith('(10039)')) throw error;
    const metadata = await env.RELEASES.head(publicObject.key);
    if (!metadata) return jsonResponse({ error: 'Not found.' }, 404);
    return unsatisfiableRange(metadata.size);
  }
  if (!object) return jsonResponse({ error: 'Not found.' }, 404);

  if (!('body' in object)) {
    const status =
      request.headers.has('If-None-Match') || request.headers.has('If-Modified-Since') ? 304 : 412;
    return objectResponse(null, object, publicObject.cacheControl, status);
  }

  // R2 may return an offset and length even when the request had no Range header.
  if (
    range &&
    (Number(range[1]) >= object.size ||
      (!range[1] && !Number(range[2])) ||
      (range[2] && Number(range[2]) < Number(range[1])))
  ) {
    await object.body.cancel();
    return unsatisfiableRange(object.size);
  }
  return objectResponse(
    object.body,
    object,
    publicObject.cacheControl,
    range && object.range ? 206 : 200,
  );
}

function unsatisfiableRange(size: number): Response {
  return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
}

function resolvePublicObject(pathname: string, env: UpdateServiceEnv): PublicObject | null {
  const [, , os, arch, , version] = pathname.split('/');
  const target = `${os}/${arch}`;
  if (!isUpdateTarget(target)) return null;

  if (pathname === `/v1/${target}/feed.json`) {
    return {
      cacheControl: SHORT_CACHE,
      key: `${target}/feed.json`,
      rateLimiter: env.FEED_RATE_LIMITER,
    };
  }

  const key = updateAssetKey(target, version);
  if (!key || pathname !== `/v1/${key}`) return null;

  return {
    cacheControl: IMMUTABLE_CACHE,
    key,
    rateLimiter: env.ASSET_RATE_LIMITER,
  };
}

function objectResponse(
  body: ReadableStream | null,
  object: R2Object,
  cacheControl: string,
  status: number,
): Response {
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set('Accept-Ranges', 'bytes');
  headers.set('Cache-Control', cacheControl);
  headers.set('ETag', object.httpEtag);
  headers.set('X-Content-Type-Options', 'nosniff');

  if (status === 200) {
    headers.set('Content-Length', String(object.size));
  } else if (status === 206 && object.range) {
    const { start, length } = contentRange(object.range, object.size);
    headers.set('Content-Length', String(length));
    headers.set('Content-Range', `bytes ${start}-${start + length - 1}/${object.size}`);
  }

  return new Response(body, { headers, status });
}

function contentRange(range: R2Range, objectSize: number) {
  if ('suffix' in range && typeof range.suffix === 'number') {
    const length = Math.min(range.suffix, objectSize);
    return { start: objectSize - length, length };
  }

  const start = ('offset' in range && range.offset) || 0;
  const length = Math.min(('length' in range && range.length) || objectSize, objectSize - start);
  return { start, length };
}

function jsonResponse(
  value: Record<string, unknown>,
  status: number,
  extraHeaders: Record<string, string> = {},
): Response {
  return Response.json(value, {
    status,
    headers: {
      'Cache-Control': 'no-store',
      ...extraHeaders,
    },
  });
}
