import { createHash, timingSafeEqual } from 'node:crypto';

const json = (data, status = 200) =>
  Response.json(data, { status, headers: { 'cache-control': 'no-store' } });
const fail = (status) => json({ error: 'provisioner_request_failed' }, status);
const validName = /^mezair-[0-9a-f]{32}$/;
const validCode = /^(?:mezair-ec-)?[A-HJKMNP-Z2-9]{5}(?:-[A-HJKMNP-Z2-9]{5}){3}$/i;
function authorize(request, env) {
  const key = env.MEZAIR_PROVISIONER_KEY;
  if (env.VERCEL !== '1' || !/^mezair-vp1-[a-f0-9]{64}$/.test(key ?? '')) return false;
  const expected = Buffer.from('Bearer ' + key);
  const value = Buffer.from(request.headers.get('authorization') ?? '');
  return value.length === expected.length && timingSafeEqual(value, expected);
}

function config(env) {
  const image = env.MEZAIR_WORKER_IMAGE;
  const allow = env.MEZAIR_WORKER_HOSTS?.split(',').map((host) => host.trim());
  if (
    !/^vcr\.vercel\.com\/[a-zA-Z0-9._/-]+@sha256:[0-9a-f]{64}$/.test(image ?? '') ||
    !allow?.length ||
    allow.length > 64 ||
    !allow.every(
      (host) =>
        host.length <= 253 && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host),
    )
  )
    return;
  try {
    const backend = new URL(env.MEZAIR_BACKEND_URL);
    if (
      backend.protocol !== 'https:' ||
      backend.username ||
      backend.password ||
      backend.port ||
      backend.search ||
      backend.hash ||
      !allow.includes(backend.hostname)
    )
      return;
    return { backendUrl: backend.href, image, allow };
  } catch {
    return;
  }
}

async function readBootstrap(request, backendUrl) {
  if (!request.headers.get('content-type')?.startsWith('application/json') || !request.body) return;
  const chunks = [];
  let size = 0;
  for await (const chunk of request.body) {
    size += chunk.length;
    if (size > 8192) return;
    chunks.push(chunk);
  }
  try {
    const {
      environmentId,
      ttlSeconds,
      bootstrap: b,
      ...other
    } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (
      Object.keys(other).length ||
      typeof environmentId !== 'string' ||
      !/^[A-Za-z0-9._:-]{1,200}$/.test(environmentId) ||
      !Number.isSafeInteger(ttlSeconds) ||
      ttlSeconds < 60 ||
      ttlSeconds > 3600 ||
      b?.environmentId !== environmentId ||
      b.ttlSeconds !== ttlSeconds ||
      b.provider !== 'vercel-sandbox' ||
      b.kind !== 'mezair.mesh-environment' ||
      b.schemaVersion !== '0.2' ||
      new URL(b.backendUrl).href !== backendUrl ||
      typeof b.enrollmentCode !== 'string' ||
      !validCode.test(b.enrollmentCode) ||
      Object.keys(b).some(
        (k) =>
          ![
            'environmentId',
            'ttlSeconds',
            'provider',
            'kind',
            'schemaVersion',
            'backendUrl',
            'enrollmentCode',
          ].includes(k),
      )
    )
      return;
    return b;
  } catch {
    return;
  }
}

export async function serve(request, env, api) {
  if (!authorize(request, env)) return fail(403);
  const url = new URL(request.url);
  const name =
    url.pathname === '/api/provision'
      ? url.searchParams.get('name')
      : /^\/v1\/environments\/([^/]+)$/.exec(url.pathname)?.[1];
  try {
    if (
      request.method === 'POST' &&
      !name &&
      ['/api/provision', '/v1/environments'].includes(url.pathname)
    ) {
      // Disabling creates must leave inspection and teardown available.
      const policy = config(env);
      if (!policy || env.MEZAIR_WORKER_CREATES !== 'true') return fail(503);
      const bootstrap = await readBootstrap(request, policy.backendUrl);
      if (!bootstrap) return fail(400);
      const id =
        'mezair-' + createHash('sha256').update(bootstrap.environmentId).digest('hex').slice(0, 32);
      const box = await api.create({
        name: id,
        image: policy.image,
        timeout: bootstrap.ttlSeconds * 1000,
        persistent: false,
        networkPolicy: { allow: policy.allow },
      });
      try {
        if (box.name !== id) throw new Error();
        // Command-local only. Never put deployment credentials in the VM.
        await box.runCommand({
          cmd: '/opt/mezair/bin/mezair-worker-boot',
          detached: true,
          env: { MEZAIR_BOOTSTRAP_JSON: JSON.stringify(bootstrap) },
        });
      } catch {
        await box.stop();
        return fail(502);
      }
      return json({ providerRef: id }, 201);
    }
    if (!validName.test(name ?? '') || !['GET', 'DELETE'].includes(request.method))
      return fail(400);
    let box;
    try {
      box = await api.get({ name, resume: false });
    } catch (error) {
      if (error?.response?.status === 404) return json({ status: 'terminated' });
      throw error;
    }
    if (['aborted', 'failed', 'stopped'].includes(box.status))
      return json({ status: 'terminated' });
    if (request.method === 'DELETE') {
      await box.stop();
      return json({ status: 'pending' }, 202);
    }
    return json({ status: box.status === 'running' ? 'running' : 'pending' });
  } catch {
    return fail(502);
  }
}
