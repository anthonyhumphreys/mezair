import assert from 'node:assert/strict';
import test from 'node:test';
import { shareStructure } from '../structural-share.ts';

test('an identical response keeps every reference', () => {
  const previous = { threads: [{ id: 'a', repoIds: ['r'] }], title: undefined };
  assert.equal(shareStructure(previous, structuredClone(previous)), previous);
});

test('only changed branches get new references', () => {
  const previous = { threads: [{ id: 'a' }, { id: 'b' }], workspaces: [{ id: 'w' }] };
  const next = shareStructure(previous, {
    threads: [{ id: 'a' }, { id: 'b', preview: 'new' }],
    workspaces: [{ id: 'w' }],
  });
  assert.notEqual(next, previous);
  assert.equal(next.workspaces, previous.workspaces);
  assert.equal(next.threads[0], previous.threads[0]);
  assert.deepEqual(next.threads[1], { id: 'b', preview: 'new' });
});

test('notices removed keys, removed items and type changes', () => {
  assert.deepEqual(shareStructure({ a: 1, b: 2 }, { a: 1 }), { a: 1 });
  assert.deepEqual(shareStructure({ a: undefined }, { b: undefined }), { b: undefined });
  assert.deepEqual(shareStructure([1, 2], [1]), [1]);
  assert.deepEqual(shareStructure({ a: 1 }, [1]), [1]);
  assert.equal(shareStructure({ a: 1 }, null), null);
});
