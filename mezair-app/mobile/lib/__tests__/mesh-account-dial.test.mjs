import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';

const result = await build({
  stdin: {
    contents: "export * from './account-dial'; export * from './mezair-api';",
    resolveDir: new URL('../', import.meta.url).pathname,
  },
  format: 'cjs',
  platform: 'node',
  bundle: true,
  write: false,
  external: [
    'react-native',
    'expo-secure-store',
    'expo-crypto',
    './mezair-account',
    './mesh-session',
  ],
});
const account = { session: { enrollmentId: 'phone' } };
const url = 'http://192.168.1.2:47631';
const host = {
  enrollmentId: 'mac',
  machineId: 'first-mac',
  online: true,
  protocolVersion: 2,
  capabilities: ['machine.session/2', 'machine.stream/1'],
  operations: ['read.snapshot'],
  routes: [{ url }],
};

function fixture(hosts = [host]) {
  const store = new Map();
  const scope = { connect: async () => ({ route: { url } }) };
  class MeshMachineRequestError extends Error {
    constructor(code) {
      super(code);
      this.code = code;
    }
  }
  const adapters = {
    'expo-secure-store': {
      getItemAsync: async (key) => store.get(key),
      setItemAsync: async (key, value) => store.set(key, value),
      deleteItemAsync: async (key) => store.delete(key),
    },
    'react-native': { Platform: { OS: 'ios' } },
    'expo-crypto': {},
    './mezair-account': { listMeshMachineHosts: async () => hosts },
    './mesh-session': {
      MeshMachineRequestError,
      getMeshMachineSession: (id) => scope.connect(id),
      meshMachineRouteCandidates: (value) => value.routes,
    },
  };
  const module = { exports: {} };
  Function('module', 'require', result.outputFiles[0].text)(module, (key) => adapters[key]);
  const controller = new AbortController();
  return {
    ...module.exports,
    controller,
    scope,
    MeshMachineRequestError,
    discover: () => module.exports.dialAccountHosts(account, controller.signal),
  };
}

test('WorkOS host becomes active on approval without a QR code or presence RPC', async () => {
  const f = fixture([
    host,
    { ...host, enrollmentId: 'offline', online: false },
    { ...host, enrollmentId: 'phone' },
  ]);
  f.scope.connect = async () => {
    throw new f.MeshMachineRequestError('approval-required');
  };
  const hosts = await f.discover();
  assert.deepEqual(
    hosts.map((h) => h.outcome),
    ['approval-required', 'offline'],
  );
  assert.match(f.hostGuidance(hosts[0].outcome), /Account device access/);
  assert.equal(await f.loadConnection(), null);
  f.scope.connect = async () => ({ route: { url } });
  assert.equal((await f.discover())[0].outcome, 'ready');
  const active = await f.loadConnection();
  assert.equal(active.id, 'acct:mac');
  assert.equal(active.authMode, 'account');
  assert.equal(active.token, '');
});

test('approving a second Mac on retry preserves the active Mac', async () => {
  const f = fixture([host, { ...host, enrollmentId: 'studio', machineId: 'studio' }]);
  f.scope.connect = async (id) => {
    if (id === 'studio') throw new f.MeshMachineRequestError('approval-required');
    return { route: { url } };
  };
  assert.deepEqual((await f.discover()).map((item) => item.outcome), ['ready', 'approval-required']);
  f.scope.connect = async () => ({ route: { url } });
  assert.deepEqual((await f.discover()).map((item) => item.outcome), ['ready', 'ready']);
  const state = await f.loadConnectionState();
  assert.equal(state.activeConnectionId, 'acct:mac');
  assert.equal(state.connections.length, 2);
});

test('a QR pairing and account host at the same address retain independent credentials and selection', async () => {
  const f = fixture();
  await f.discover();
  await f.saveConnection({ id: 'direct', baseUrl: url, token: 'paired', deviceName: 'Mac' });
  await f.discover();
  const state = await f.loadConnectionState();
  assert.equal(state.connections.length, 2);
  assert.equal(state.activeConnectionId, 'direct');
  assert.equal(state.connections.find((c) => c.authMode === 'account').token, '');
  await f.removeAccountConnections();
  assert.equal((await f.loadConnection()).token, 'paired');
});

test('sign-out while a session is opening cannot save the late host', async () => {
  const f = fixture();
  f.scope.connect = async () => {
    f.controller.abort();
    return { route: { url } };
  };
  assert.deepEqual(await f.discover(), []);
  assert.equal(await f.loadConnection(), null);
});
