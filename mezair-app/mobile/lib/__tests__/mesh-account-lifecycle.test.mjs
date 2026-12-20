import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';

const result = await build({
  entryPoints: [new URL('../mezair-account.ts', import.meta.url).pathname],
  bundle: true,
  write: false,
  platform: 'node',
  format: 'esm',
  define: { 'process.env.EXPO_PUBLIC_MEZAIR_DEPLOYMENT_ENV': '"production"' },
  plugins: [
    {
      name: 'native-test-adapters',
      setup(api) {
        api.onResolve({ filter: /^expo-secure-store$/ }, () => ({
          path: 'store',
          namespace: 'test',
        }));
        api.onResolve({ filter: /^expo\/fetch$/ }, () => ({ path: 'fetch', namespace: 'test' }));
        api.onResolve({ filter: /^react-native$/ }, () => ({ path: 'native', namespace: 'test' }));
        api.onLoad({ filter: /^native$/, namespace: 'test' }, () => ({
          contents: `
            export const AppState = {
              get currentState() { return globalThis.__mobileState ?? 'active'; },
              addEventListener(_, handler) {
                globalThis.__mobileListener = handler;
                globalThis.__subscribed?.();
                return { remove() { delete globalThis.__mobileListener; } };
              },
            };`,
        }));
        api.onLoad({ filter: /.*/, namespace: 'test' }, ({ path }) => ({
          contents: path === 'fetch' ? 'export const fetch = (...args) => globalThis.fetch(...args);' : `
          export const getItemAsync = async (key) => globalThis.__meshAccountStore.get(key) ?? null;
          export const setItemAsync = async (key, value) => { await globalThis.__meshAccountWrite?.(); globalThis.__meshAccountStore.set(key, value); };
          export const deleteItemAsync = async (key) => { globalThis.__meshAccountStore.delete(key); };
        `,
        }));
      },
    },
  ],
});
const account = await import(
  `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`
);
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
const session = (accountId) => ({
  accountId,
  enrollmentId: 'phone',
  datasetEpoch: 'dataset',
  accessToken: `access-${accountId}`,
  accessExpiresAt: '2026-12-07T00:00:00Z',
  refreshToken: `refresh-${accountId}`,
  credentialGeneration: 1,
});
const seed = () => {
  globalThis.__meshAccountStore = new Map([
    ['mezair.account.backend.v1', 'https://old.test'],
    ['mezair.account.session.v1', JSON.stringify(session('old'))],
  ]);
};
const response = (body) => new Response(JSON.stringify(body), { status: 200 });

const productionOrigin = 'https://mezair-sync-hosted-production.mezair.workers.dev';
const productionClient = 'client_01M69C8R4SFHSC6YPKRM6JFD2V';
const workosIssuer = 'https://api.workos.com/user_management';
const hostedDescriptor = {
  descriptorVersion: 1,
  deploymentId: 'prod',
  displayName: 'Mezair',
  protocols: ['mezair-backend/2'],
  apiPath: 'v1',
  socketPath: 'v1/connect',
  authModes: ['workos-device'],
  auth: { issuer: workosIssuer, publicClientId: productionClient, scopes: ['openid'] },
  limits: { entityBytes: 65536, pageBytes: 262144, batchChanges: 50, liveFrameBytes: 16384 },
};
const challenge = {
  device_code: 'private-workos-device-code',
  user_code: 'MEZA-IR00',
  verification_uri: 'https://test.authkit.app/device',
  verification_uri_complete: 'https://test.authkit.app/device?user_code=MEZA-IR00',
  interval: 1,
  expires_in: 300,
};

test('hosted WorkOS sign-in opens the prefilled browser link and enrolls at the verified broker', async () => {
  globalThis.__meshAccountStore = new Map();
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, init) => {
    requests.push({ url, init });
    if (url.endsWith('/.well-known/mezair-backend')) return response(hostedDescriptor);
    if (url === `${workosIssuer}/authorize/device`) return response(challenge);
    if (requests.length === 3) {
      return new Response(JSON.stringify({ error: { code: 'device-authorization-pending' } }), { status: 503 });
    }
    return response(session('hosted'));
  };
  try {
    const controller = new AbortController();
    const connected = await account.signInWithWorkOS({
      displayName: 'iPhone',
      signal: controller.signal,
      onChallenge(publicChallenge) {
        assert.equal(publicChallenge.verificationUriComplete, challenge.verification_uri_complete);
        assert.doesNotMatch(JSON.stringify(publicChallenge), /private-workos-device-code/);
      },
    });
    assert.deepEqual(requests.map(({ url }) => url), [
      `${productionOrigin}/.well-known/mezair-backend`,
      `${workosIssuer}/authorize/device`,
      `${productionOrigin}/v1/enroll`,
      `${productionOrigin}/v1/enroll`,
    ]);
    assert.ok(requests.every(({ init }) => init.redirect === 'error' && init.credentials === 'omit'));
    assert.equal(new URLSearchParams(requests[1].init.body).get('client_id'), productionClient);
    const enrollment = JSON.parse(requests[3].init.body);
    assert.deepEqual(enrollment.proof, { method: 'workos-device', issuer: workosIssuer, deviceCode: challenge.device_code });
    assert.equal(enrollment.displayName, 'iPhone');
    assert.equal(connected.apiUrl, `${productionOrigin}/v1`);
    assert.deepEqual(await account.getAccountConnection(), connected);
    assert.ok([...globalThis.__meshAccountStore.values()].every(value => !value.includes(challenge.device_code)));
  } finally {
    globalThis.fetch = originalFetch;
    delete globalThis.__meshAccountStore;
  }
});

for (const action of ['return', 'cancel', 'expire']) {
  test(`WorkOS waits for the browser to close and handles ${action} without a background exchange`, async (t) => {
    seed();
    const originalFetch = globalThis.fetch;
    const waiting = deferred();
    const controller = new AbortController();
    let clock = Date.now();
    t.mock.method(Date, 'now', () => clock);
    let requests = 0;
    globalThis.__subscribed = waiting.resolve;
    globalThis.fetch = async (url) => {
      if (url.endsWith('/.well-known/mezair-backend')) return response(hostedDescriptor);
      if (url.endsWith('/authorize/device')) return response(challenge);
      requests++;
      return response(session('new'));
    };
    try {
      const signIn = account.signInWithWorkOS({
        displayName: 'iPhone',
        signal: controller.signal,
        onChallenge: () => {
          globalThis.__mobileState = 'background';
        },
      });
      await Promise.race([waiting.promise, signIn]);
      assert.equal(requests, 0);
      globalThis.__mobileListener('inactive');
      if (action === 'cancel') controller.abort();
      else {
        if (action === 'expire') clock += 360_000;
        globalThis.__mobileState = 'active';
        globalThis.__mobileListener('active');
      }
      if (action === 'return') {
        assert.equal((await signIn).session.accountId, 'new');
        assert.equal(requests, 1);
      } else {
        await assert.rejects(signIn, { code: action === 'cancel' ? 'cancelled' : 'timeout' });
        assert.equal(requests, 0);
        assert.equal((await account.getAccountConnection()).session.accountId, 'old');
      }
      assert.equal(globalThis.__mobileListener, undefined);
    } finally {
      controller.abort();
      delete globalThis.__subscribed;
      delete globalThis.__mobileState;
      globalThis.fetch = originalFetch;
    }
  });
}

for (const [failure, expected] of [
  [
    () => {
      throw new TypeError('private-workos-device-code');
    },
    /connection was interrupted/,
  ],
  [() => new Response('private-workos-device-code', { status: 503 }), /HTTP 503/],
  [() => new Response('{"error":{"code":"device-limit"}}', { status: 403 }), /device limit/],
]) {
  test(`failed enrollment gives safe guidance for ${expected}`, async () => {
    seed();
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      if (url.endsWith('/.well-known/mezair-backend')) return response(hostedDescriptor);
      if (url.endsWith('/authorize/device')) return response(challenge);
      return failure();
    };
    try {
      await assert.rejects(
        account.signInWithWorkOS({
          displayName: 'iPhone',
          signal: new AbortController().signal,
          onChallenge() {},
        }),
        (error) => {
          assert.match(error.message, expected);
          assert.doesNotMatch(error.message, /private-workos-device-code/);
          return true;
        },
      );
      assert.equal((await account.getAccountConnection()).session.accountId, 'old');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
}

test('hosted sign-in rejects a mismatched WorkOS client before opening the browser', async () => {
  globalThis.__meshAccountStore = new Map();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    assert.equal(url, `${productionOrigin}/.well-known/mezair-backend`);
    return response({ ...hostedDescriptor, auth: { ...hostedDescriptor.auth, publicClientId: 'client_wrong' } });
  };
  try {
    await assert.rejects(account.signInWithWorkOS({
      displayName: 'iPhone',
      signal: new AbortController().signal,
      onChallenge: () => assert.fail('unverified sign-in opened a browser'),
    }), { code: 'workos-unavailable' });
    assert.equal(await account.getAccountConnection(), null);
    assert.equal(globalThis.__meshAccountStore.size, 0);
  } finally {
    globalThis.fetch = originalFetch;
    delete globalThis.__meshAccountStore;
  }
});

test('cancelling the WorkOS challenge stops enrollment and retains the stored connection', async () => {
  seed();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (url.endsWith('/.well-known/mezair-backend')) return response(hostedDescriptor);
    assert.equal(url, `${workosIssuer}/authorize/device`);
    return response(challenge);
  };
  try {
    const controller = new AbortController();
    await assert.rejects(account.signInWithWorkOS({
      displayName: 'iPhone',
      signal: controller.signal,
      onChallenge: () => controller.abort(),
    }), { code: 'cancelled' });
    assert.equal((await account.getAccountConnection()).session.accountId, 'old');
  } finally {
    globalThis.fetch = originalFetch;
    delete globalThis.__meshAccountStore;
  }
});

test('sign-out hides credentials immediately and a late refresh cannot overwrite new enrollment', async () => {
  seed();
  const refresh = deferred();
  const revoke = deferred();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) =>
    url.endsWith('session/refresh')
      ? refresh.promise
      : url.endsWith('session/revoke')
        ? revoke.promise
        : response(session('new'));
  try {
    const refreshing = account.refreshAccountSession();
    await tick();
    const signingOut = account.signOutAccount();
    assert.equal(await account.getAccountConnection(), null);
    await tick();
    const enrolled = await account.enrollWithCode('https://new.test', 'single-use-code', 'Phone');
    assert.equal(enrolled.session.accountId, 'new');
    const rejected = assert.rejects(refreshing, /account connection changed/);
    refresh.resolve(response(session('old')));
    await rejected;
    revoke.resolve(response({ ok: true }));
    await signingOut;
    assert.equal((await account.getAccountConnection()).session.accountId, 'new');
    assert.equal((await account.getAccountConnection()).apiUrl, 'https://new.test');
  } finally {
    globalThis.fetch = originalFetch;
    delete globalThis.__meshAccountStore;
  }
});

test('sign-out clears an already-writing refresh after both secure-store writes finish', async () => {
  seed();
  const writing = deferred();
  globalThis.__meshAccountWrite = () => writing.promise;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) =>
    response(url.endsWith('session/refresh') ? session('old') : { ok: true });
  try {
    const refreshing = account.refreshAccountSession();
    await tick();
    const signingOut = account.signOutAccount();
    assert.equal(await account.getAccountConnection(), null);
    const rejected = assert.rejects(refreshing, /account connection changed/);
    writing.resolve();
    await rejected;
    await signingOut;
    assert.equal(await account.getAccountConnection(), null);
  } finally {
    writing.resolve();
    globalThis.fetch = originalFetch;
    delete globalThis.__meshAccountStore;
    delete globalThis.__meshAccountWrite;
  }
});

test('concurrent host discovery and roster refresh rotate one single-use credential', async () => {
  seed();
  const originalFetch = globalThis.fetch;
  let rotations = 0;
  const old = await account.getAccountConnection();
  globalThis.fetch = async (url, init) => {
    if (url.endsWith('/session/refresh')) {
      rotations++;
      await tick();
      return response({ ...session('old'), accessToken: 'rotated' });
    }
    if (init.headers.Authorization !== 'Bearer rotated')
      return Response.json({ error: { code: 'unauthenticated' } }, { status: 401 });
    if (url.endsWith('/mesh/hosts')) return response({ v: 2, hosts: [] });
    return response({ result: { devices: [] } });
  };
  try {
    const [hosts, devices] = await Promise.all([account.listMeshMachineHosts(), account.listAccountDevices()]);
    assert.deepEqual(hosts, []);
    assert.deepEqual(devices, { devices: [] });
    assert.equal((await account.refreshAccountSession(old)).session.accessToken, 'rotated');
    assert.equal(rotations, 1);
  } finally {
    globalThis.fetch = originalFetch;
    delete globalThis.__meshAccountStore;
  }
});

test('an incompatible roster is distinct from an empty account', async () => {
  seed();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => response({ v: 2, hosts: [{ online: true }] });
  try {
    await assert.rejects(account.listMeshMachineHosts(), /No compatible Mesh hosts/);
  } finally {
    globalThis.fetch = originalFetch;
    delete globalThis.__meshAccountStore;
  }
});
