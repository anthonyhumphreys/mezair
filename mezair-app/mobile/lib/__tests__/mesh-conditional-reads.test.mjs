import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  conditionalQuery,
  historyResponse,
  snapshotResponse,
} from '../../../src/main/services/mesh-companion-reads.ts';
import { createConditionalReads } from '../mesh-conditional-reads.ts';
import { createRefreshQueue, sessionEnded } from '../mesh-refresh.ts';

const wire = (data) => JSON.parse(JSON.stringify(data));
const normalize = (raw) => raw;

test('a new timestamp alone needs no snapshot body, but a workspace or content change does', async () => {
  const reads = createConditionalReads();
  const snapshot = { generatedAt: '1', threads: [{ id: 'a' }] };
  assert.equal(snapshotResponse(snapshot, {}), snapshot);
  let response;
  const read = (key) =>
    reads.overview(
      key,
      async (params) => {
        response = wire(snapshotResponse(snapshot, wire(params)));
        return response;
      },
      ({ tag, ...content }) => content,
    );
  assert.deepEqual(await read(null), snapshot);
  snapshot.generatedAt = '2';
  assert.deepEqual(await read(null), snapshot);
  assert.equal(response.unchanged, true);
  assert.equal(response.threads, undefined);
  await read('workspace');
  assert.deepEqual(response.threads, snapshot.threads);
  snapshot.threads[0].id = 'b';
  assert.deepEqual(await read('workspace'), snapshot);
  assert.deepEqual(await reads.overview(null, async () => snapshot, normalize), snapshot);
});

test('reuse only matching prefixes across appends, edits, deletion, selection and older hosts', async () => {
  const reads = createConditionalReads();
  const rows = [
    { id: 'a', content: '😀' },
    { id: 'b', content: '2' },
  ];
  assert.equal(historyResponse(rows, {}), rows);
  let response;
  const read = (key) =>
    reads.thread(
      key,
      async (params) => {
        response = wire(historyResponse(rows, wire(params)));
        return response;
      },
      normalize,
    );
  const first = await read('one');
  assert.equal(await read('one'), first);
  assert.deepEqual(response.messages, []);
  rows.push({ id: 'c', content: '3' });
  assert.deepEqual(await read('one'), rows);
  assert.equal(response.keep, 2);
  rows[0].content = 'changed';
  assert.deepEqual(await read('one'), rows);
  assert.equal(response.keep, 0);
  rows.pop();
  assert.deepEqual(await read('one'), rows);
  assert.equal(response.keep, 2);
  await read('two');
  assert.equal(response.keep, 0);
  assert.deepEqual(await reads.thread('two', async () => rows, normalize), rows);
  await assert.rejects(
    reads.thread('other', async () => ({ tag: 'x', keep: 1, messages: [] }), normalize),
  );
});

test('a busy companion transfers less than half the JSON bytes across ten history polls', async () => {
  const reads = createConditionalReads();
  const rows = Array.from({ length: 60 }, (_, id) => ({ id, content: 'abcdef '.repeat(80) }));
  let baseline = 0;
  let conditional = 0;
  const bytes = (data) => Buffer.byteLength(JSON.stringify(data));
  for (let i = 0; i < 10; i++) {
    if (i % 3 === 0) rows.push({ id: rows.length, content: 'new output' });
    const actual = await reads.thread(
      'thread',
      async (params) => {
        const request = { threadId: 'thread' };
        const response = historyResponse(rows, params);
        baseline += bytes(request) + bytes(rows);
        conditional += bytes({ ...request, ...params }) + bytes(response);
        return wire(response);
      },
      normalize,
    );
    assert.deepEqual(actual, rows);
  }
  console.info('History JSON bytes', { baseline, conditional });
  assert.ok(conditional < baseline / 2);
});

test('slow refreshes absorb poll ticks, retain a trailing event and stop on disposal', async () => {
  let calls = 0;
  let release;
  const queue = createRefreshQueue(
    () =>
      new Promise((resolve) => {
        calls++;
        release = resolve;
      }),
  );
  const pending = queue.refresh();
  await queue.refresh(true);
  for (let i = 0; i < 50; i++) await queue.refresh();
  assert.equal(calls, 1);
  release();
  await Promise.resolve();
  assert.equal(calls, 2);
  await queue.refresh();
  queue.dispose();
  release();
  await pending;
  assert.equal(calls, 2);
});

test('activity bursts share a deadline, lifecycle reads flush it and disposal cancels it', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let calls = 0;
  const queue = createRefreshQueue(async () => {
    calls++;
  });
  for (let i = 0; i < 20; i++) {
    queue.activity();
    t.mock.timers.tick(10);
  }
  assert.equal(calls, 0);
  t.mock.timers.tick(50);
  await Promise.resolve();
  assert.equal(calls, 1);
  queue.activity();
  await queue.refresh();
  t.mock.timers.tick(250);
  assert.equal(calls, 2);
  queue.activity();
  queue.dispose();
  t.mock.timers.tick(250);
  assert.equal(calls, 2);
});

test('a session completed during reconnect triggers one final focused history read', () => {
  const busy = [{ id: 'a', activeSessionId: 's' }];
  const idle = [{ id: 'a' }];
  assert.equal(sessionEnded('a', busy, idle), true);
  assert.equal(sessionEnded('a', busy, []), true);
  assert.equal(sessionEnded('a', idle, idle), false);
  assert.equal(sessionEnded('b', busy, idle), false);
  assert.equal(sessionEnded(null, busy, idle), false);
});

test('failed continuations leave the last complete history intact for retry', async () => {
  const reads = createConditionalReads();
  const first = await reads.thread(
    'a',
    async () => ({ keep: 0, tag: 'one', messages: [1] }),
    normalize,
  );
  await assert.rejects(
    reads.thread(
      'a',
      async ({ count }) => {
        if (count === 1) return { keep: 1, tag: 'two', messages: [2], more: true };
        return { keep: 3, tag: 'wrong', messages: [3] };
      },
      normalize,
    ),
    /Invalid Mesh history revision/,
  );
  const retried = await reads.thread(
    'a',
    async ({ count, tag }) => {
      assert.equal(count, 1);
      assert.equal(tag, 'one');
      return { keep: 1, tag: 'three', messages: [2, 3] };
    },
    normalize,
  );
  assert.deepEqual(first, [1]);
  assert.deepEqual(retried, [1, 2, 3]);
});

test('pages by UTF-8 bytes, rechecks edited prefixes and never caches partial history', async () => {
  const reads = createConditionalReads();
  const rows = Array.from({ length: 3 }, (_, id) => ({ id, content: '😀'.repeat(50000) }));
  let calls = 0;
  const read = () =>
    reads.thread(
      'a',
      async (params) => {
        if (++calls === 2) rows[0].content = 'edited';
        const page = historyResponse(rows, wire(params));
        assert.ok(Buffer.from(JSON.stringify(page)).toString('base64').length < 512 * 1024);
        if (calls === 2) assert.equal(page.keep, 0);
        return wire(page);
      },
      normalize,
    );
  assert.deepEqual(await read(), rows);
  assert.equal(calls, 3);
  assert.deepEqual(await read(), rows);
  assert.equal(calls, 4);
  assert.deepEqual(historyResponse(rows, { conditional: 1 }), { tooLarge: true });
  await assert.rejects(
    reads.thread(
      'b',
      async (params) => historyResponse([{ content: 'x'.repeat(524288) }], params),
      normalize,
    ),
    /machine-history-too-large/,
  );
  await assert.rejects(
    reads.thread('b', async () => ({ tag: 'x', keep: 0, messages: [], more: true }), normalize),
    /Invalid Mesh history page/,
  );
});

const bytes = (data) => Buffer.byteLength(JSON.stringify(data));

test('a growing reply resends only the messages from the first change', async () => {
  const reads = createConditionalReads();
  const rows = Array.from({ length: 200 }, (_, id) => ({ id, content: 'abcdef '.repeat(80) }));
  let response;
  const read = () =>
    reads.thread(
      'thread',
      async (params) => (response = wire(historyResponse(rows, wire(params)))),
      normalize,
    );
  await read();
  rows.push({ id: 'reply', content: 'Hel' }, { id: 'tool', content: 'running' });
  await read();
  assert.equal(response.keep, 200);
  const before = await read();
  // The reply grows in place while a later row stays put.
  rows[200] = { id: 'reply', content: 'Hello there' };
  const after = await read();
  assert.deepEqual(after, rows);
  assert.equal(response.keep, 200);
  assert.ok(bytes(response) < 1024);
  assert.equal(before[200].content, 'Hel');
  // Rows can also disappear or move without losing the shared prefix.
  rows.splice(150, 1);
  assert.deepEqual(await read(), rows);
  assert.equal(response.keep, 150);
  rows.length = 20;
  assert.deepEqual(await read(), rows);
  assert.equal(response.keep, 20);
  assert.deepEqual(response.messages, []);
});

test('phones without delta support never receive a shorter prefix', () => {
  const rows = [{ id: 'a' }, { id: 'b' }];
  const first = historyResponse(rows, { conditional: 1, delta: 1 });
  const request = { conditional: 1, tag: first.tag, count: 2 };
  const changed = [{ id: 'a' }, { id: 'changed' }];
  assert.equal(historyResponse(changed, request).keep, 0);
  assert.equal(historyResponse(changed, { ...request, delta: 1 }).keep, 1);
  // A restarted host no longer knows the revision, so it sends everything.
  assert.equal(historyResponse(changed, { ...request, delta: 1, tag: 'unknown' }).keep, 0);
});

test('a changed thread patches the overview instead of resending every list', async () => {
  const reads = createConditionalReads();
  const thread = (id, preview) => ({ id, preview, padding: 'x'.repeat(600) });
  let snapshot = {
    generatedAt: '1',
    threads: Array.from({ length: 40 }, (_, id) => thread(id, 'old')),
    workflow: { health: 'busy' },
    providers: ['codex'],
    defaultProvider: 'codex',
  };
  let response;
  const read = () =>
    reads.overview(
      null,
      async (params) => (response = wire(snapshotResponse(snapshot, wire(params)))),
      ({ tag, ...content }) => content,
    );
  const first = await read();
  const full = bytes(response);
  const [a, b, ...rest] = snapshot.threads;
  // Activity moves a thread to the top; another section changes and one goes away.
  const { defaultProvider, ...kept } = snapshot;
  snapshot = {
    ...kept,
    generatedAt: '2',
    threads: [thread(b.id, 'new'), a, ...rest.slice(0, -1), thread(99, 'added')],
    workflow: { health: 'idle' },
    providers: ['codex', 'claude'],
  };
  assert.deepEqual(await read(), snapshot);
  assert.ok(bytes(response) < full / 10, `${bytes(response)} of ${full}`);
  assert.equal(first.threads[0].preview, 'old');
  snapshot = { ...snapshot, generatedAt: '3' };
  assert.deepEqual(await read(), snapshot);
  assert.equal(response.unchanged, true);
  snapshot = { ...snapshot, generatedAt: '4', threads: [] };
  assert.deepEqual(await read(), snapshot);
});

test('phones without delta support still receive a complete overview', () => {
  const first = snapshotResponse({ generatedAt: '1', threads: [{ id: 1 }] }, { conditional: 1 });
  const next = { generatedAt: '2', threads: [{ id: 2 }] };
  assert.deepEqual(snapshotResponse(next, { conditional: 1, tag: first.tag }).threads, next.threads);
});

test('an overview patch for another revision is rejected', async () => {
  const reads = createConditionalReads();
  await reads.overview(null, async () => ({ generatedAt: '1', tag: 'a', threads: [] }), normalize);
  await assert.rejects(
    reads.overview(null, async () => ({ generatedAt: '2', tag: 'c', base: 'b', set: {} }), normalize),
    /Invalid Mesh snapshot revision/,
  );
  await assert.rejects(
    reads.overview(
      null,
      async () => ({ generatedAt: '2', tag: 'c', base: 'a', items: { threads: [4] } }),
      normalize,
    ),
    /Invalid Mesh snapshot revision/,
  );
});

test('local network reads round trip as query parameters without a page limit', async () => {
  const reads = createConditionalReads();
  const rows = [{ id: 'a', content: 'x'.repeat(800_000) }, { id: 'b', content: '1' }];
  let response;
  const read = () =>
    reads.thread(
      'a',
      async (params) => {
        const query = new URLSearchParams();
        for (const [name, value] of Object.entries(params))
          if (value !== undefined) query.set(name, String(value));
        return (response = wire(historyResponse(rows, conditionalQuery(query), Infinity)));
      },
      normalize,
    );
  assert.deepEqual(await read(), rows);
  rows[1] = { id: 'b', content: '12' };
  assert.deepEqual(await read(), rows);
  assert.equal(response.keep, 1);
  // Older phones send no parameters and keep the original array.
  assert.equal(historyResponse(rows, conditionalQuery(new URLSearchParams()), Infinity), rows);
});
