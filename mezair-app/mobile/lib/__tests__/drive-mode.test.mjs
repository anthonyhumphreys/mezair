import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';

async function fixture() {
  const store = new Map();
  const calls = [];
  const events = new Map();
  const replies = [];
  const scope = { store, events, replies, calls, result: null, direct: null };
  const result = await build({
    entryPoints: [new URL('../drive-mode-bridge.ts', import.meta.url).pathname],
    format: 'cjs',
    platform: 'node',
    bundle: true,
    write: false,
    external: [
      'react-native',
      'expo-secure-store',
      'expo-crypto',
      './mezair-api',
      './mezair-account',
    ],
  });
  const module = { exports: {} };
  const adapters = {
    'expo-crypto': { randomUUID: () => 'revision' },
    'expo-secure-store': {
      getItemAsync: async (key) => store.get(key),
      setItemAsync: async (key, value) => store.set(key, value),
      deleteItemAsync: async (key) => store.delete(key),
    },
    'react-native': {
      Platform: { OS: 'ios' },
      NativeModules: {
        MezairDriveModeBridge: {
          prepare: async () => null,
          configure: async (value) => {
            scope.settings = value;
          },
          reply: (id, value) => replies.push({ id, value }),
        },
      },
      NativeEventEmitter: class {
        addListener(name, callback) {
          events.set(name, callback);
          return { remove: () => events.delete(name) };
        }
      },
    },
    './mezair-account': {
      getAccountConnection: async () => ({
        apiUrl: 'https://example.com',
        session: { enrollmentId: 'phone', accountId: 'user', datasetEpoch: '1' },
      }),
      setDriveAccountAccess: async () => {},
    },
    './mezair-api': {
      requestEncryptedCompanionOperation: async (_, op, params) => {
        calls.push({ op, params });
        return scope.result;
      },
    },
  };
  Function(
    'module',
    'require',
    'fetch',
    result.outputFiles[0].text,
  )(
    module,
    (key) => adapters[key],
    async (url, options) => {
      calls.push({ url, options });
      return new Response(JSON.stringify(scope.direct));
    },
  );
  const bridge = module.exports;
  const stop = bridge.subscribeDrive();
  return { ...bridge, scope, stop, emit: (event) => events.get('DriveTurn')(event) };
}

const connection = {
  id: 'mac',
  authMode: 'account',
  baseUrl: 'https://mac',
  token: '',
  enrollmentId: 'host',
};
const status = { workspaceId: 'ws', running: 3, desktop: 1, blocked: 2, pending: 4, canSave: true };
const turn = { revision: 'revision', requestId: 'turn' };
const write = { ...turn, id: 'note', body: 'hello', expiresAt: Date.now() + 300000 };
const tick = () => new Promise((resolve) => setImmediate(resolve));

test('Mesh returns counts only, rejects mismatched workspaces and never falls back to HTTP', async () => {
  const f = await fixture();
  f.scope.result = { ...status, title: 'private', recentNotes: ['secret'] };
  await f.enableDrive(connection, 'ws', 'Studio', true);
  assert.deepEqual(f.scope.settings, { revision: 'revision', alias: 'Studio', notes: true });
  f.emit(turn);
  await tick();
  assert.deepEqual(f.scope.replies[0].value, {
    running: 3,
    desktop: 1,
    blocked: 2,
    pending: 4,
    canSave: true,
  });
  f.scope.result = { ...status, workspaceId: 'other' };
  f.emit(turn);
  await tick();
  assert.equal(f.scope.replies[1].value.failure, 'denied');
  assert.ok(f.scope.calls.every((c) => c.op === 'read.carplay-snapshot'));
  f.stop();
});

test('denied setup, disabled notes, stale revisions and cancellation do not submit notes', async () => {
  const f = await fixture();
  f.scope.result = { ...status, canSave: false };
  await assert.rejects(f.enableDrive(connection, 'ws', '', true));
  await f.enableDrive(connection, 'ws', '', false);
  f.emit(write);
  await tick();
  f.emit({ ...write, revision: 'stale' });
  await tick();
  assert.ok(f.scope.replies.every((r) => r.value.failure === 'denied'));
  f.emit(turn);
  f.emit({ cancel: turn.requestId });
  await tick();
  assert.equal(f.scope.replies.length, 2);
  await f.checkDriveSelection(connection, 'other');
  assert.equal(await f.driveSetup(), null);
  assert.ok(f.scope.calls.every((c) => c.op === 'read.carplay-snapshot'));
  f.stop();
});

test('a lost or mismatched acknowledgement is never replayed and switching hosts fences late responses', async () => {
  const f = await fixture();
  f.scope.result = status;
  await f.enableDrive(connection, 'ws', '', true);
  f.scope.result = {
    id: 'wrong',
    body: 'hello',
    workspaceId: 'ws',
    createdAt: 'today',
    status: 'open',
    source: 'carplay',
  };
  f.emit(write);
  f.emit(write);
  await tick();
  assert.equal(f.scope.calls.filter((c) => c.op === 'command.carplay-note').length, 1);
  assert.equal(f.scope.replies[0].value.failure, 'denied');
  let reply;
  f.scope.result = new Promise((resolve) => {
    reply = resolve;
  });
  f.emit(turn);
  await tick();
  await f.disableDrive();
  reply(status);
  await tick();
  assert.equal(f.scope.replies.length, 1);
  f.stop();
});

test('a paired device sends the exact destination and confirmation, then validates the returned note', async () => {
  const f = await fixture();
  f.scope.direct = status;
  await f.enableDrive({ ...connection, authMode: 'paired', token: 'test' }, 'ws', '', true);
  f.scope.direct = {
    id: 'note',
    body: 'hello',
    workspaceId: 'ws',
    createdAt: 'today',
    status: 'open',
    source: 'carplay',
  };
  f.emit(write);
  await tick();
  assert.equal(f.scope.calls[1].url, 'https://mac/api/carplay/notes');
  assert.deepEqual(JSON.parse(f.scope.calls[1].options.body), {
    workspaceId: 'ws',
    body: 'hello',
    source: 'carplay',
    voice: { id: 'note', expiresAt: write.expiresAt },
  });
  assert.deepEqual(f.scope.replies[0].value, { saved: true });
  f.stop();
});
