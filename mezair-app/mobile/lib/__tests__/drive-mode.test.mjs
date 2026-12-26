import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';

async function fixture() {
  const store = new Map();
  const calls = [];
  const events = new Map();
  const replies = [];
  const scope = { store, events, replies, calls, result: null, direct: null };
  scope.overview = {
    activeWorkspace: { id: 'ws', repos: [{ id: 'repo' }] },
    activeSessions: [{ id: 's', workspaceId: 'ws' }],
    pendingApprovals: [],
  };
  scope.chat = [];
  scope.history = [{ id: 'response', role: 'assistant', content: 'Scoped.' }];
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
      fetchThreads: async () => scope.overview.threads,
      fetchOverview: async () => {
        if (scope.noSnapshot) throw new Error('machine-request-timeout');
        return scope.overview;
      },
      fetchThreadHistory: async () => [
        { id: 'prompt', role: 'user', content: scope.chat.at(-1)?.message },
        ...scope.history,
      ],
      startWorkflow: async (_, input) => {
        scope.chat.push(input);
        if (scope.failAfterSend) scope.noSnapshot = true;
        return { thread: { workspaceId: input.workspaceId, id: 'thread' }, session: { id: 's' } };
      },
      resolveApproval: async (_, item, decision) => calls.push({ item, decision }),
      requestEncryptedCompanionOperation: async (_, op, params) => {
        calls.push({ op, params });
        return typeof scope.result === 'function' ? scope.result(params) : scope.result;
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
      return new Response(
        JSON.stringify(typeof scope.direct === 'function' ? scope.direct(url) : scope.direct),
      );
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
const turn = { conversationId: 'drive-1', revision: 'revision', requestId: 'turn' };
const write = { ...turn, id: 'note', body: 'hello', expiresAt: Date.now() + 300000 };
const tick = () => new Promise((resolve) => setImmediate(resolve));

test('Mesh returns counts only, rejects mismatched workspaces and never falls back to HTTP', async () => {
  const f = await fixture();
  f.scope.result = { ...status, title: 'private', recentNotes: ['secret'] };
  await f.enableDrive(connection, ['ws'], { workspaceId: 'ws', alias: 'Studio' });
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
  await assert.rejects(f.enableDrive(connection, ['ws'], { workspaceId: 'ws', alias: '' }));
  await f.enableDrive(connection, ['ws']);
  f.emit(write);
  await tick();
  f.emit({ ...write, revision: 'stale' });
  await tick();
  assert.ok(f.scope.replies.every((r) => r.value.failure === 'denied'));
  f.emit(turn);
  f.emit({ cancel: turn.requestId });
  await tick();
  assert.equal(f.scope.replies.length, 2);
  await f.checkDriveSelection({ ...connection, id: 'other' });
  assert.equal(await f.driveSetup(), null);
  assert.ok(f.scope.calls.every((c) => c.op === 'read.carplay-snapshot'));
  f.stop();
});

test('a lost or mismatched acknowledgement is never replayed and switching hosts fences late responses', async () => {
  const f = await fixture();
  f.scope.result = status;
  await f.enableDrive(connection, ['ws'], { workspaceId: 'ws', alias: '' });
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
  await f.enableDrive({ ...connection, authMode: 'paired', token: 'test' }, ['ws'], {
    workspaceId: 'ws',
    alias: '',
  });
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

test('reports all workspaces once, independently of the optional notes destination', async () => {
  const f = await fixture();
  f.scope.result = ({ workspaceId }) => ({
    ...status,
    workspaceId,
    canSave: workspaceId === 'studio',
    title: 'private',
  });
  await f.enableDrive(connection, ['studio', 'home', 'studio']);
  assert.equal(f.scope.settings.notes, false);
  assert.deepEqual(
    f.scope.calls.map((c) => c.params.workspaceId),
    ['home', 'studio'],
  );
  f.emit(turn);
  await tick();
  assert.deepEqual(f.scope.replies[0].value, {
    running: 6,
    desktop: 2,
    blocked: 4,
    pending: 8,
    canSave: false,
  });
  await assert.rejects(f.enableDrive(connection, [], undefined));
  await assert.rejects(f.enableDrive(connection, ['home'], { workspaceId: 'missing', alias: '' }));
  await assert.rejects(
    f.enableDrive(connection, ['studio', 'home'], { workspaceId: 'home', alias: '' }),
  );
  await f.enableDrive(connection, ['studio', 'home'], { workspaceId: 'studio', alias: 'Studio' });
  await f.checkDriveSelection({ ...connection, baseUrl: 'https://alternate' });
  f.emit(turn);
  await tick();
  assert.equal(f.scope.replies[1].value.canSave, true);
  f.scope.result = {
    id: 'note',
    body: 'hello',
    workspaceId: 'studio',
    createdAt: 'now',
    source: 'carplay',
    status: 'open',
  };
  f.emit(write);
  await tick();
  assert.equal(f.scope.calls.at(-1).params.workspaceId, 'studio');
  assert.equal(f.scope.replies.at(-1).value.saved, true);
  const removing = syncRoster(f, connection, ['home', 'other']);
  // A Settings read started in the same render must wait for the roster write.
  const settings = await f.driveSetup();
  await removing;
  assert.equal(settings.notes, false);
  assert.equal(settings.workspaceId, undefined);
  await syncRoster(f, connection, ['home', 'studio']);
  assert.equal((await f.driveSetup()).notes, false);
  f.emit(write);
  await tick();
  assert.equal(f.scope.replies.at(-1).value.failure, 'denied');
  assert.equal(f.scope.calls.filter((c) => c.op === 'command.carplay-note').length, 1);
  f.stop();
});

test('a wrong workspace in one reply withholds totals and cannot fall back to paired HTTP', async () => {
  const f = await fixture();
  f.scope.result = ({ workspaceId }) => ({ ...status, workspaceId });
  await f.enableDrive(connection, ['ws', 'other']);
  f.scope.result = status;
  f.emit(turn);
  await tick();
  assert.deepEqual(f.scope.replies[0].value, { failure: 'denied' });
  assert.ok(f.scope.calls.every((c) => c.op === 'read.carplay-snapshot'));
  f.stop();
});

test('paired updates use the live workspace roster, never another host or an old single-workspace grant', async () => {
  const f = await fixture();
  const paired = { ...connection, authMode: 'paired', token: 'test' };
  f.scope.direct = (url) => ({
    ...status,
    workspaceId: new URL(url).searchParams.get('workspaceId'),
  });
  await f.enableDrive(paired, ['ws']);
  await syncRoster(f, { ...paired, token: 'different' }, ['other']);
  assert.deepEqual((await f.driveSetup()).workspaceIds, ['ws']);
  await syncRoster(f, paired, ['ws', 'added']);
  f.emit(turn);
  await tick();
  assert.equal(f.scope.replies[0].value.running, 6);
  const legacy = { ...(await f.driveSetup()), workspaceIds: undefined, workspaceId: 'ws' };
  f.scope.store.set('mezair.drive.setup.v2', JSON.stringify(legacy));
  await syncRoster(f, paired, ['ws', 'added']);
  f.emit(turn);
  await tick();
  assert.equal(f.scope.replies[1].value.running, 3);
  assert.deepEqual(f.scope.settings.workspaces, [{ id: 'ws', name: 'ws' }]);
  assert.equal(f.scope.settings.pinned, true);
  f.emit({ ...turn, target: 'conductor', message: 'Update', history: [] });
  await tick();
  assert.equal(f.scope.replies.at(-1).value.failure, 'denied');
  f.scope.direct = { answer: 'Scoped.' };
  f.emit({ ...turn, target: 'workspace', workspaceId: 'ws', message: 'Update', history: [] });
  await tick();
  assert.equal(f.scope.replies.at(-1).value.answer, 'Scoped.');
  await f.checkDriveSelection({ ...paired, token: 'rotated' });
  assert.equal(await f.driveSetup(), null);
  f.stop();
});

function syncRoster(f, host, ids) {
  return f.connectDrive(
    host,
    ids.map((id) => ({ id, name: id })),
  );
}

test('a live roster configures voice without setup and routes scoped follow-ups via Mesh', async () => {
  const f = await fixture();
  await f.connectDrive(connection, [{ id: 'ws', name: 'Studio', repos: ['private'] }]);
  assert.deepEqual(f.scope.settings.workspaces, [{ id: 'ws', name: 'Studio' }]);
  assert.equal(f.scope.settings.notes, false);
  assert.equal(f.scope.calls.length, 0);
  const chat = {
    target: 'workspace',
    workspaceId: 'ws',
    message: 'What changed?',
    history: ['You: Update', 'Mezair: Two tests failed'],
  };
  f.scope.history = [{ id: 'msg', role: 'assistant', content: 'The tests passed.' }];
  f.emit({ ...turn, ...chat });
  await tick();
  assert.deepEqual(f.scope.chat, [
    { workspaceId: 'ws', repoIds: ['repo'], message: 'What changed?' },
  ]);
  assert.deepEqual(f.scope.replies[0].value, { answer: 'The tests passed.' });
  await syncRoster(f, connection, ['other']);
  f.emit({ ...turn, ...chat });
  await tick();
  assert.equal(f.scope.chat.length, 1);
  assert.deepEqual(f.scope.replies.at(-1).value, { failure: 'denied' });
  await syncRoster(f, connection, []);
  assert.equal(await f.driveSetup(), null);
  f.stop();
});

test('direct CarPlay sends only the selected conversation and does not replay cancelled turns', async () => {
  const f = await fixture();
  await syncRoster(f, { ...connection, authMode: 'paired', token: 'test' }, ['ws']);
  f.scope.direct = { answer: 'Nothing pending.' };
  const chat = { target: 'conductor', message: 'What needs me?', history: [] };
  f.emit({ ...turn, ...chat });
  await tick();
  assert.equal(f.scope.calls[0].url, 'https://mac/api/carplay/chat');
  assert.deepEqual(JSON.parse(f.scope.calls[0].options.body), chat);
  f.emit({ ...turn, ...chat });
  f.emit({ cancel: turn.requestId });
  await tick();
  assert.equal(f.scope.calls.length, 1);
  f.stop();
});

test('queued updates preserve the latest workspace list without reviving a signed-out setup', async () => {
  const f = await fixture();
  await Promise.all([syncRoster(f, connection, ['a']), syncRoster(f, connection, ['b', 'a'])]);
  assert.deepEqual((await f.driveSetup()).workspaceIds, ['a', 'b']);
  await Promise.all([syncRoster(f, connection, ['old']), f.disableDrive()]);
  assert.equal(await f.driveSetup(), null);
  f.stop();
});

test('unchanged settings do not reset a conversation when overview order changes', async () => {
  const f = await fixture();
  f.scope.result = ({ workspaceId }) => ({ ...status, workspaceId });
  await f.enableDrive(connection, ['b', 'a'], undefined, [
    { id: 'b', name: 'b' },
    { id: 'a', name: 'a' },
  ]);
  const before = f.scope.settings;
  await syncRoster(f, connection, ['a', 'b']);
  assert.equal(f.scope.settings, before);
  f.stop();
});

test('missing pinned workspaces remain restricted through empty and unrelated rosters', async () => {
  const f = await fixture();
  await syncRoster(f, connection, ['ws']);
  const prior = { ...(await f.driveSetup()), workspaceIds: undefined, workspaceId: 'ws' };
  f.scope.store.set('mezair.drive.setup.v2', JSON.stringify(prior));
  for (const ids of [[], ['other']]) {
    await syncRoster(f, connection, ids);
    assert.deepEqual(f.scope.settings, {});
    assert.equal((await f.driveSetup()).workspaceId, 'ws');
    f.emit(turn);
    await tick();
    assert.equal(f.scope.replies.at(-1).value.failure, 'denied');
  }
  await syncRoster(f, connection, ['other', 'ws']);
  assert.equal(f.scope.settings.pinned, true);
  assert.deepEqual(f.scope.settings.workspaces, [{ id: 'ws', name: 'ws' }]);
  f.stop();
});

const voice = { ...turn, target: 'workspace', workspaceId: 'ws', history: [] };
const review = {
  sessionId: 's',
  requestKey: 'request',
  requestId: 3,
  createdAt: 'now',
  workspaceId: 'ws',
  kind: 'command',
  command: 'pnpm test',
  policy: { risk: 'low', requiresFullReview: false, allowedSurfaces: ['carplay', 'mobile'] },
};
async function talk(f, message, overrides = {}) {
  f.emit({ ...voice, message, ...overrides });
  await tick();
  return f.scope.replies.at(-1)?.value.answer;
}
test('a missed progress read after acceptance never resubmits a voice task', async () => {
  const f = await fixture();
  await syncRoster(f, connection, ['ws']);
  f.scope.failAfterSend = true;
  assert.match(await talk(f,'Run tests'), /Sent to .*check progress/);
  f.scope.noSnapshot = false;
  assert.equal(await talk(f,'Check progress'), 'Scoped.');
  assert.equal(f.scope.chat.length,1);
  f.stop();
});
test('workspace speech launches normal tasks and follows up on the same thread', async () => {
  const f = await fixture();
  await syncRoster(f, connection, ['ws']);
  assert.equal(await talk(f, 'Run the tests'), 'Scoped.');
  f.scope.history = [...f.scope.history, { id: 'next', role: 'assistant', content: 'Passed.' }];
  assert.equal(await talk(f, 'Now run lint'), 'Passed.');
  assert.deepEqual(f.scope.chat[1], {
    workspaceId: 'ws',
    threadId: 'thread',
    message: 'Now run lint',
  });
  await talk(f, 'New conversation', { conversationId: 'drive-2' });
  assert.equal(f.scope.chat[2].threadId, undefined);
  f.stop();
});
test('Conductor routes a named task only to a unique permitted workspace', async () => {
  const f = await fixture();
  await f.connectDrive(connection, [{ id: 'ws', name: 'Studio' }]);
  const destination = { target: 'conductor', workspaceId: undefined };
  await talk(f, 'Ask Unknown to deploy', destination);
  assert.equal(f.scope.chat.length, 0);
  await talk(f, 'Ask Studio to run tests', destination);
  assert.deepEqual(f.scope.chat, [{ workspaceId: 'ws', repoIds: ['repo'], message: 'run tests' }]);
  f.stop();
});
test('speech binds explicit decisions to a live command and consumes the read-back', async () => {
  const f = await fixture();
  await syncRoster(f, connection, ['ws']);
  f.scope.overview.pendingApprovals = [review];
  f.scope.result = { ok: true };
  assert.match(await talk(f, 'Run tests'), /pnpm test/);
  await talk(f, 'yes');
  assert.deepEqual(f.scope.calls, []);
  assert.equal(await talk(f, 'Approve once.'), 'Approved once.');
  assert.deepEqual(f.scope.calls, [
    { op: 'command.carplay-approval', params: { approvalId: 's:request', decision: 'approve' } },
  ]);
  await talk(f, 'approve once');
  assert.equal(f.scope.calls.length, 1);
  await talk(f, 'decline');
  assert.equal(f.scope.calls.at(-1).params.decision, 'decline');
  f.stop();
});
test('changed requests, another conversation and desktop-only requests never grant authority', async () => {
  const f = await fixture();
  await syncRoster(f, connection, ['ws']);
  f.scope.overview.pendingApprovals = [review];
  await talk(f, 'Review approvals');
  f.scope.overview.pendingApprovals = [{ ...review, command: 'pnpm build' }];
  assert.match(await talk(f, 'approve once'), /changed/);
  await talk(f, 'Review approvals');
  await talk(f, 'approve for session', { conversationId: 'next' });
  f.scope.overview.pendingApprovals = [{ ...review, policy: { requiresFullReview: true } }];
  assert.match(await talk(f, 'Review approvals'), /Mac/);
  await talk(f, 'approve once');
  assert.deepEqual(f.scope.calls, []);
  assert.deepEqual(f.scope.chat, []);
  f.stop();
});

test('session approval requires an explicit decision after read-back', async () => {
  const f = await fixture();
  await syncRoster(f, connection, ['ws']);
  f.scope.overview.pendingApprovals = [review];
  await talk(f, 'approve for session');
  assert.deepEqual(f.scope.calls, []);
  await talk(f, 'approve for session');
  assert.deepEqual(f.scope.calls, [{ item: review, decision: 'acceptForSession' }]);
  f.stop();
});

test('thread checks do not reuse a previous reply or a prompt from another session', async () => {
  const f = await fixture();
  await syncRoster(f, connection, ['ws']);
  await talk(f, 'Run tests');
  f.scope.history = [
    { role: 'assistant', content: 'old' },
    { role: 'user', content: 'another task' },
  ];
  assert.match(await talk(f, 'check progress'), /Sent to ws/);
  f.scope.history = [{ role: 'assistant', content: 'different session', sessionId: 'other' }];
  assert.match(await talk(f, 'check progress'), /Sent to ws/);
  assert.equal(f.scope.chat.length, 1);
  f.stop();
});

test('checking progress never starts work, and a queued prompt cannot claim an earlier reply', async () => {
  const f = await fixture();
  await syncRoster(f, connection, ['ws']);
  assert.match(await talk(f, 'Check progress.'), /No task/);
  assert.equal(f.scope.chat.length, 0);
  await talk(f, 'Run tests');
  f.scope.overview.activeSessions[0].status = 'busy';
  f.scope.history = [{ id: 'stale', role: 'assistant', content: 'First turn complete.' }];
  assert.match(await talk(f, 'Now run lint'), /Sent your follow-up/);
  assert.match(await talk(f, 'Check progress'), /Sent your follow-up/);
  assert.equal(f.scope.chat.length, 2);
  f.stop();
});

test('recent selection filters scope and never starts a replacement on stale selection', async () => {
  const f = await fixture();
  await syncRoster(f, connection, ['ws']);
  const t = { id: 'thread', title: 'Website', workspaceId: 'ws', updatedAt: '2026-01-01' };
  f.scope.overview.threads = [{ ...t, workspaceId: 'other' }, { ...t, external: true }, t];
  f.scope.noSnapshot = true;
  f.emit({ ...turn, recent: true });
  await tick();
  assert.deepEqual(f.scope.replies.at(-1).value.threads, [
    { id: 'thread', title: 'Website', workspaceId: 'ws' },
  ]);
  f.scope.noSnapshot = false;
  assert.match(await talk(f, 'Run tests', { threadId: 'gone' }), /unavailable/);
  assert.equal(f.scope.chat.length, 0);
  await talk(f, 'Run tests', { threadId: 'thread' });
  assert.equal(f.scope.chat[0].threadId, 'thread');
  const conductor = { target: 'conductor', workspaceId: undefined };
  assert.match(await talk(f, 'Resume my last conversation in ws', conductor), /Website/);
  assert.equal(f.scope.chat.length, 1);
  await talk(f, 'Follow up', conductor);
  assert.equal(f.scope.chat[1].threadId, 'thread');
  f.stop();
});

test('spoken titles must match exactly one accessible thread and never submit on selection', async () => {
  const f = await fixture();
  await syncRoster(f, connection, ['ws']);
  const t = {
    id: 'thread',
    title: 'Website — Review!',
    workspaceId: 'ws',
    updatedAt: '2026-01-01',
  };
  f.scope.overview.threads = [t, { ...t, id: 'other' }];
  assert.match(await talk(f, 'Resume thread website review'), /Choose a thread/);
  f.scope.overview.threads = [t, { ...t, id: 'other', workspaceId: 'private' }];
  assert.match(await talk(f, 'Resume conversation called website'), /Choose a thread/);
  f.scope.overview.threads = [
    { ...t, title: 'Called customer' },
    { ...t, id: 'other', title: 'Customer' },
  ];
  assert.match(await talk(f, 'Resume thread Called customer'), /Resuming Called customer/);
  f.scope.overview.threads = [t];
  assert.match(await talk(f, 'Resume thread named website review'), /Resuming Website/);
  assert.equal(f.scope.chat.length, 0);
  await talk(f, 'What changed?');
  assert.equal(f.scope.chat[0].threadId, 'thread');
  f.stop();
});
