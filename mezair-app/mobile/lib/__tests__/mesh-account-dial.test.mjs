import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { pastedImage } from '../pasted-image.ts';
import { build } from 'esbuild';

const result = await build({
  stdin: {
    contents: `
      export * from './account-dial';
      export * from './mezair-api';
      export { threadOutbox, reconcileQueued } from './chat-timeline';
    `,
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
  const scope = {
    connect: async () => ({ route: { url } }),
    save: async (key, value) => store.set(key, value),
  };
  class MeshMachineRequestError extends Error {
    constructor(code) {
      super(code);
      this.code = code;
    }
  }
  const adapters = {
    'expo-secure-store': {
      getItemAsync: async (key) => store.get(key),
      setItemAsync: (key, value) => scope.save(key, value),
      deleteItemAsync: async (key) => store.delete(key),
    },
    'react-native': { Platform: { OS: 'ios' } },
    'expo-crypto': { randomUUID },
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
    { ...host, enrollmentId: 'offline', online: false, routes: [] },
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

test('a socket failure after approval retries without asking for another Mac approval', async () => {
  const f = fixture();
  for (const code of [
    'machine-socket-error',
    'machine-session-closed',
    'machine-session-timeout',
    'machine-send-failed',
  ]) {
    f.scope.connect = async () => {
      throw new f.MeshMachineRequestError(code);
    };
    const hosts = await f.discover();
    assert.equal(hosts[0].outcome, 'socket-unavailable');
    assert.match(f.hostGuidance(hosts[0].outcome), /Mac found.*Stay signed in.*Refresh devices/);
    assert.ok(f.needsDiscoveryRetry(hosts));
    assert.equal(await f.loadConnection(), null);
  }
});

test('a failed device save after connecting never reports the Mac as unreachable', async () => {
  const f = fixture();
  f.scope.save = async () => {
    throw new Error('keychain unavailable');
  };
  const hosts = await f.discover();
  assert.equal(hosts[0].outcome, 'save-failed');
  assert.match(f.hostGuidance(hosts[0].outcome), /reached this Mac.*save the connection securely/);
  assert.equal(f.needsDiscoveryRetry(hosts), false);
  assert.equal(await f.loadConnection(), null);
});

test('missing native support points to the phone and avoids futile retries', async () => {
  const f = fixture();
  f.scope.connect = async () => {
    throw new f.MeshMachineRequestError('companion-update-required');
  };
  const hosts = await f.discover();
  assert.equal(hosts[0].outcome, 'companion-update-required');
  assert.match(f.hostGuidance(hosts[0].outcome), /Update Mezair on this device/);
  assert.equal(f.needsDiscoveryRetry(hosts), false);
  assert.match(f.hostGuidance('protocol-mismatch'), /Update Mezair on this Mac/);
});

test('approving a second Mac on retry preserves the active Mac', async () => {
  const f = fixture([host, { ...host, enrollmentId: 'studio', machineId: 'studio' }]);
  f.scope.connect = async (id) => {
    if (id === 'studio') throw new f.MeshMachineRequestError('approval-required');
    return { route: { url } };
  };
  assert.deepEqual(
    (await f.discover()).map((item) => item.outcome),
    ['ready', 'approval-required'],
  );
  f.scope.connect = async () => ({ route: { url } });
  assert.deepEqual(
    (await f.discover()).map((item) => item.outcome),
    ['ready', 'ready'],
  );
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

test('a queued draft follows its host across switches and is cleared on sign-out or unpairing', async () => {
  const f = fixture();
  await f.discover();
  const mac = await f.loadConnection();
  const paired = { id: 'direct', baseUrl: url, token: 'test', deviceName: 'Mac' };
  const draft = { id: 'q', queuedRequestId: 'q', input: { message: 'send me' }, state: 'queued' };
  f.threadOutbox(mac, 'thread').update(() => [draft]);

  await f.saveConnection(paired);
  const direct = f.threadOutbox(await f.loadConnection(), 'thread');
  assert.deepEqual(direct.getSnapshot(), []);
  direct.update(() => [{ id: 'other' }]);
  const back = await f.activateConnection(mac.id);
  assert.notEqual(back, mac);
  const box = f.threadOutbox(back, 'thread');
  box.update((messages) => f.reconcileQueued(messages, [{
    role: 'system',
    event: { type: 'follow_up_delivery', followUpRequestId: 'q', followUpStatus: 'failed' },
  }]));
  assert.equal(box.getSnapshot()[0]?.state, 'failed');
  assert.equal(box.getSnapshot()[0].input, draft.input);

  await f.removeAccountConnections();
  assert.deepEqual(box.getSnapshot(), []);
  await f.discover();
  assert.deepEqual(f.threadOutbox(await f.activateConnection(mac.id), 'thread').getSnapshot(), []);
  assert.equal(f.threadOutbox(await f.activateConnection('direct'), 'thread').getSnapshot()[0].id, 'other');
  await f.removeConnection('direct');
  assert.deepEqual(direct.getSnapshot(), []);
  assert.deepEqual(f.threadOutbox(paired, 'thread').getSnapshot(), []);
});

test('pairing a different token at the same address drops drafts from the previous pairing', async () => {
  const f = fixture();
  const paired = { id: 'local', baseUrl: url, token: 'first', deviceName: 'Mac' };
  await f.saveConnection(paired);
  const box = f.threadOutbox(await f.loadConnection(), 'chat');
  box.update(() => [{ id: 'private' }]);
  await f.saveConnection({ ...paired, token: 'replacement' });
  assert.deepEqual(box.getSnapshot(), []);
  assert.deepEqual(f.threadOutbox(await f.loadConnection(), 'chat').getSnapshot(), []);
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

test('Sync socket loss does not mask a working Mesh route', async () => {
  const f = fixture([{ ...host, online: false }]);
  const hosts = await f.discover();
  assert.equal(hosts[0].outcome, 'ready');
  assert.equal(f.needsDiscoveryRetry(hosts), false);
  assert.equal((await f.loadConnection()).id, 'acct:mac');
});

test('empty rosters and temporary failures retry without repeatedly requesting denied access', () => {
  const { needsDiscoveryRetry, isTemporaryPairing } = fixture();
  assert.ok(needsDiscoveryRetry([]));
  for (const outcome of ['approval-required', 'offline', 'route-unavailable']) {
    assert.ok(needsDiscoveryRetry([{ outcome }]));
  }
  assert.equal(needsDiscoveryRetry([{ outcome: 'denied' }]), false);
  assert.equal(needsDiscoveryRetry([{ outcome: 'ready' }, { outcome: 'offline' }]), false);
  assert.equal(isTemporaryPairing('http://169.254.16.59:47631'), true);
  assert.equal(isTemporaryPairing(url), false);
  assert.equal(isTemporaryPairing('invalid'), false);
});

test('only other enrolled devices appear, with no usable addresses or credentials', () => {
  const { otherAccountDevices } = fixture();
  const devices = otherAccountDevices(
    'phone',
    [
      { enrollmentId: 'phone' },
      { enrollmentId: 'also-me', self: true },
      { enrollmentId: 'deleted', revoked: true },
      { enrollmentId: 'old', trustState: 'revoked' },
      { enrollmentId: 'temp', enrollmentClass: 'ephemeral' },
      { enrollmentId: 'studio', displayName: 'Studio', trustState: 'pending' },
      { enrollmentId: 'mac', displayName: 'Mac', identityPub: 'private-to-roster' },
    ],
    [{ enrollmentId: 'mac', online: true, endpoints: [{ url }] }],
  );
  assert.deepEqual(devices, [
    { enrollmentId: 'studio', displayName: 'Studio', detail: 'Waiting for device trust' },
    { enrollmentId: 'mac', displayName: 'Mac', detail: 'Online in Sync · Mesh unavailable' },
  ]);
});

test('opening the picker refreshes Mesh provider discovery without forcing routine polls', async () => {
  const f = fixture();
  await f.discover();
  const connection = await f.loadConnection();
  const models = [{ id: 'opus', label: 'Opus' }];
  const calls = [];
  f.scope.connect = async () => ({
    request: async (operation, params) => {
      assert.equal(operation, 'read.snapshot');
      assert.equal(params.workspaceId, 'workspace');
      calls.push(params.refreshProviders);
      if (calls.length === 1) return { tag: 'old' };
      if (calls.length === 3) return { tag: 'new', unchanged: true, generatedAt: 'now' };
      return {
        tag: 'new',
        defaultProvider: 'claude',
        providers: [{ id: 'claude', label: 'Claude Code', available: true, models }],
      };
    },
  });
  assert.equal((await f.fetchOverview(connection, 'workspace')).providers, undefined);
  const fresh = await f.fetchOverview(connection, 'workspace', true);
  assert.equal(fresh.defaultProvider, 'claude');
  assert.deepEqual(fresh.providers[0].models, models);
  assert.deepEqual((await f.fetchOverview(connection, 'workspace')).providers, fresh.providers);
  assert.deepEqual(calls, [undefined, true, undefined]);
});

test('paired host refresh preserves the workspace and leaves normal reads cached', async (t) => {
  const f = fixture();
  const paths = [];
  t.mock.method(globalThis, 'fetch', async (path) => {
    paths.push(path);
    return Response.json({ providers: [] });
  });
  const connection = { baseUrl: url, token: 'paired' };
  await f.fetchOverview(connection);
  await f.fetchOverview(connection, 'a&b', true);
  assert.deepEqual(paths, [
    url + '/api/overview?conditional=1&delta=1',
    url + '/api/overview?conditional=1&delta=1&workspaceId=a%26b&refreshProviders=1',
  ]);
});

test('normalizes old and new desktop catalogues without leaking Codex levels into other providers', async () => {
  const f = fixture();
  await f.discover();
  const connection = await f.loadConnection();
  const models = ['gpt-5.6-luna', 'gpt-reserve', 'codex-auto-review', 'gpt-6.3-astra'].map(
    (id) => ({ id, label: id }),
  );
  const response = {
    providers: [
      {
        id: 'codex',
        label: 'Codex',
        available: true,
        defaultModel: 'gpt-5.6-luna',
        models: [
          ...models,
          { id: 'secret', label: 'Hidden', hidden: true },
          {
            id: 'custom',
            label: 'Custom',
            supportedReasoningEfforts: ['high', 'bad', 'high'],
            defaultReasoningEffort: 'high',
          },
        ],
      },
      {
        id: 'llmgateway',
        label: 'Gateway',
        available: true,
        models: [{ ...models[3], supportedReasoningEfforts: [] }],
      },
    ],
  };
  f.scope.connect = async () => ({ request: async () => response });
  const [codex, gateway] = (await f.fetchOverview(connection, 'workspace', true)).providers;
  assert.equal(codex.defaultModel, 'gpt-6.3-astra');
  assert.equal(codex.models.length, 2);
  assert.deepEqual(codex.models.find((m) => m.id === 'custom').supportedReasoningEfforts, ['high']);
  assert.ok(
    codex.models
      .find((m) => m.id === codex.defaultModel)
      .supportedReasoningEfforts.includes('persistent'),
  );
  assert.deepEqual(gateway.models[0].supportedReasoningEfforts, []);
  response.providers[0].models = models.slice(0, 3);
  const [legacy] = (await f.fetchOverview(connection, 'workspace', true)).providers;
  assert.equal(legacy.available, false);
  assert.equal(legacy.existingThreadsOnly, true);
});

test('Mesh returns queue IDs and distinguishes rejected models from an ambiguous send', async () => {
  const f = fixture();
  await f.discover();
  const connection = await f.loadConnection();
  const input = { provider: 'agy', model: 'variant', message: 'continue' };
  let reply = { accepted: false, sessionId: 'live', modelRejected: true };
  f.scope.connect = async () => ({
    host: { operations: ['command.steer', 'command.submit'] },
    request: async () => reply,
  });
  const send = () => f.sendThreadMessage(connection, 'thread', 'live', input);
  await assert.rejects(send(), (error) => error instanceof f.ModelRejectedError);
  await assert.rejects(f.startWorkflow(connection, input), (error) => error instanceof f.ModelRejectedError);
  reply = { accepted: true, sessionId: 'live', queuedRequestId: 'mobile:123' };
  assert.equal(await send(), 'mobile:123');
  reply = { accepted: false, sessionId: 'live' };
  await assert.rejects(send(), /did not confirm/);
});

test('a stale steer keeps the upload for a deliberate retry through folder confirmation', async () => {
  const f = fixture();
  await f.discover();
  const connection = await f.loadConnection();
  let batch;
  const operations = [];
  f.scope.connect = async () => ({
    host: { operations: ['command.prepare-attachments', 'command.steer', 'command.submit'] },
    request: async (operation, input) => {
      operations.push(operation);
      if (operation === 'command.prepare-attachments') {
        batch = input.batchId;
        return {
          batchId: batch,
          attachments: [
            {
              id: 'prepared',
              name: 'a.txt',
              size: 1,
              kind: 'file',
              mimeType: 'text/plain',
              createdAt: 'now',
            },
          ],
        };
      }
      assert.equal(input.batchId, batch);
      assert.deepEqual(input.attachmentIds, ['prepared']);
      if (operation === 'command.steer')
        return { sessionId: input.sessionId, accepted: false, restartForAccess: true };
      return {
        workspaceTrustRequired: {
          provider: 'codex',
          repoId: 'repo',
          checkout: 'project',
          token: 'once',
        },
      };
    },
  });
  const attachments = await f.prepareChatAttachments(connection, [
    { name: 'a.txt', dataUrl: 'data:text/plain;base64,YQ==' },
  ]);
  const input = { message: 'continue', attachments };
  await assert.rejects(f.sendThreadMessage(connection, 'thread', 'old', input), /Access changed/);
  assert.deepEqual(operations, ['command.prepare-attachments', 'command.steer']);
  await assert.rejects(
    f.startWorkflow(connection, { ...input, threadId: 'thread' }, async () => false),
    /Cancelled/,
  );
  assert.deepEqual(operations, ['command.prepare-attachments', 'command.steer', 'command.submit']);
});

test('a pasted screenshot is staged in chunks and sent with the selected model and effort', async () => {
  const f = fixture();
  await f.discover();
  const connection = await f.loadConnection();
  const bytes = Buffer.alloc(360000, 37);
  const attachment = pastedImage('data:image/png;base64,' + bytes.toString('base64'));
  const chunks = [];
  let batch;
  let sent;
  f.scope.connect = async () => ({
    host: {
      operations: [
        'command.attachment.begin',
        'command.attachment.chunk',
        'command.attachment.finish',
        'command.steer',
      ],
    },
    request: async (operation, input) => {
      switch (operation) {
        case 'command.attachment.begin':
          assert.equal(input.totalBytes, bytes.length);
          assert.equal(input.mimeType, 'image/png');
          batch = input.batchId;
          return { ...input, nextOffset: 0, chunkBytes: 128 * 1024 };
        case 'command.attachment.chunk': {
          const part = Buffer.from(input.bytesBase64, 'base64');
          chunks.push(part);
          return { uploadId: input.uploadId, nextOffset: input.offset + part.length };
        }
        case 'command.attachment.finish':
          return {
            id: 'prepared',
            name: attachment.name,
            kind: 'image',
            mimeType: 'image/png',
            size: bytes.length,
            createdAt: 'now',
          };
        case 'command.steer':
          sent = input;
          return { accepted: true, sessionId: input.sessionId };
        default:
          assert.fail(operation);
      }
    },
  });
  await f.sendThreadMessage(connection, 'thread', 'session', {
    message: 'Check screenshot',
    attachments: [attachment],
    collaborationMode: 'default',
    model: 'gpt-6.3-astra',
    reasoningEffort: 'persistent',
  });
  assert.equal(chunks.length, 3);
  assert.deepEqual(Buffer.concat(chunks), bytes);
  assert.deepEqual(sent, {
    sessionId: 'session',
    message: 'Check screenshot',
    batchId: batch,
    attachmentIds: ['prepared'],
    collaborationMode: 'default',
    model: 'gpt-6.3-astra',
    reasoningEffort: 'persistent',
  });
});
