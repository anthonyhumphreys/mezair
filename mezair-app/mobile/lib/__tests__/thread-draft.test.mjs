import assert from 'node:assert/strict';
import test from 'node:test';
import { restoreThreadDraft, threadDraft, trackThreadDraft } from '../thread-draft.ts';

const original = { text: 'Look at this', attachments: [{ id: 'one', name: 'screenshot.png' }] };
const empty = { text: '', attachments: [] };

test('cancelling after leaving a thread restores the message and its attachments on return', () => {
  const unmount = trackThreadDraft('phone/thread', empty, () => assert.fail('unmounted'));
  unmount();
  assert.equal(restoreThreadDraft('phone/thread', original), true);
  assert.deepEqual(threadDraft('phone/thread'), original);
  assert.equal(threadDraft('other/thread'), undefined);
});

test('restoration reaches a remounted composer and never overwrites newer input', () => {
  let filled;
  const unmount = trackThreadDraft('return', empty, (draft) => {
    filled = draft;
  });
  assert.equal(restoreThreadDraft('return', original), true);
  assert.deepEqual(filled, original);
  unmount();
  const newer = { text: 'Keep this instead', attachments: [] };
  trackThreadDraft('return', newer, () => {});
  assert.equal(restoreThreadDraft('return', original), false);
  assert.deepEqual(threadDraft('return'), newer);
});
