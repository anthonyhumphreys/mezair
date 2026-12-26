import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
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
  assert.equal(response.keep, 0);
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
        return { keep: 1, tag: 'wrong', messages: [3] };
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
