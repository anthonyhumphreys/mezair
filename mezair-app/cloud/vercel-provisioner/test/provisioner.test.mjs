import test from 'node:test';
import assert from 'node:assert/strict';
import { serve } from '../provisioner.mjs';
import entry from '../api/provision.mjs';

const origin = 'https://customer.example.org';
const id = 'mezair-' + 'a'.repeat(32);
const env = {
  VERCEL: '1',
  MEZAIR_WORKER_CREATES: 'true',
  MEZAIR_PROVISIONER_KEY: 'mezair-vp1-' + 'b'.repeat(64),
  MEZAIR_BACKEND_URL: 'https://backend.example.org',
  MEZAIR_WORKER_HOSTS: 'backend.example.org,github.com',
  MEZAIR_WORKER_IMAGE: 'vcr.vercel.com/a/b/worker@sha256:' + 'a'.repeat(64),
};
const bootstrap = {
  kind: 'mezair.mesh-environment',
  schemaVersion: '0.2',
  backendUrl: env.MEZAIR_BACKEND_URL,
  provider: 'vercel-sandbox',
  environmentId: 'env-123',
  ttlSeconds: 900,
  enrollmentCode: 'mezair-ec-ABCDE-ABCDE-ABCDE-ABCDE',
};
const doc = { environmentId: 'env-123', ttlSeconds: 900, bootstrap };
function request(method = 'POST', payload = doc, token = env.MEZAIR_PROVISIONER_KEY) {
  return new Request(origin + '/v1/environments' + (method === 'POST' ? '' : '/' + id), {
    method,
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: method === 'POST' ? JSON.stringify(payload) : undefined,
  });
}
test('requires project authorization and an explicitly enabled pinned image', async (t) => {
  const api = { create: t.mock.fn() };
  assert.equal(typeof entry.fetch, 'function');
  assert.equal((await serve(request('POST', doc, 'wrong'), env, api)).status, 403);
  for (const change of [
    { MEZAIR_WORKER_CREATES: 'false' },
    { MEZAIR_WORKER_HOSTS: '*' },
    { MEZAIR_WORKER_IMAGE: 'latest' },
    { MEZAIR_BACKEND_URL: 'https://wrong.host' },
  ])
    assert.equal((await serve(request(), { ...env, ...change }, api)).status, 503);
  for (const change of [
    { pairing: 'mezair-pair-' },
    { provider: 'mezair-managed' },
    { networkPolicy: ['*'] },
    { backendUrl: 'https://wrong.host' },
    { enrollmentCode: 'invalid' },
  ])
    assert.equal(
      (await serve(request('POST', { ...doc, bootstrap: { ...bootstrap, ...change } }), env, api))
        .status,
      400,
    );
  assert.equal(api.create.mock.callCount(), 0);
});
test('leaves SDK authentication to OIDC and sends only a one-time enrollment to the boot command', async (t) => {
  const runCommand = t.mock.fn();
  const create = t.mock.fn(async (o) => ({ name: o.name, runCommand }));
  const result = await serve(request(), env, { create });
  assert.equal(result.status, 201);
  const { providerRef } = await result.json();
  assert.match(providerRef, /^mezair-[0-9a-f]{32}$/);
  assert.deepEqual(create.mock.calls[0].arguments, [
    {
      name: providerRef,
      image: env.MEZAIR_WORKER_IMAGE,
      timeout: 900000,
      persistent: false,
      networkPolicy: { allow: env.MEZAIR_WORKER_HOSTS.split(',') },
    },
  ]);
  assert.deepEqual(runCommand.mock.calls[0].arguments, [
    {
      cmd: '/opt/mezair/bin/mezair-worker-boot',
      detached: true,
      env: { MEZAIR_BOOTSTRAP_JSON: JSON.stringify(bootstrap) },
    },
  ]);
});
test('stops on boot failure and never reflects SDK errors', async (t) => {
  const stop = t.mock.fn();
  const create = async (o) => ({
    name: o.name,
    stop,
    runCommand() {
      throw new Error('sensitive');
    },
  });
  const res = await serve(request(), env, { create });
  assert.equal(res.status, 502);
  assert.doesNotMatch(await res.text(), /sensitive/);
  assert.equal(stop.mock.callCount(), 1);
});
test('teardown works with creates off, with distinct requested and verified outcomes', async (t) => {
  const disabled = { ...env, MEZAIR_WORKER_CREATES: 'false' };
  const stop = t.mock.fn();
  const get = t.mock.fn(async () => ({ status: 'running', stop }));
  const res = await serve(request('DELETE'), disabled, { get });
  assert.equal(res.status, 202);
  assert.equal(stop.mock.callCount(), 1);
  assert.deepEqual(get.mock.calls[0].arguments, [{ name: id, resume: false }]);
  const receipt = await serve(request('GET'), disabled, {
    get: async () => {
      throw { response: { status: 404 } };
    },
  });
  assert.equal((await receipt.json()).status, 'terminated');
  const error = await serve(request('GET'), disabled, {
    get: async () => {
      throw new Error('bad request 404');
    },
  });
  assert.equal(error.status, 502);
});
