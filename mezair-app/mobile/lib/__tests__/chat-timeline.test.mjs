import assert from 'node:assert/strict';
import test from 'node:test';
import { buildTimelineMessages, sameMessages } from '../chat-timeline.ts';

const message = (id, role, event) => ({ id, role, content: id, event, timestamp: '' });

test('groups consecutive activity, shows failed outcomes and puts unsent messages last', () => {
  const history = [
    message('u', 'user'),
    message('a1', 'system', { type: 'command_exec' }),
    message('a2', 'system', { type: 'file_edit' }),
    message('r', 'assistant'),
    message('ok', 'system', { type: 'turn_outcome', turnOutcome: 'completed' }),
    message('bad', 'system', { type: 'turn_outcome', turnOutcome: 'failed' }),
  ];
  const unsent = { id: 'o', content: 'hi', state: 'sending', input: {} };
  assert.deepEqual(
    buildTimelineMessages(history, [unsent]).map((item) => [
      item.kind,
      item.kind === 'activity' ? item.messages.length : item.message.id,
    ]),
    [
      ['persisted', 'u'],
      ['activity', 2],
      ['persisted', 'r'],
      ['outcome', 'bad'],
      ['optimistic', 'o'],
    ],
  );
});

test('an activity group only counts as changed when a message in it changed', () => {
  const a = message('a', 'system');
  assert.equal(sameMessages([a], [a]), true);
  assert.equal(sameMessages([a], [a, a]), false);
  assert.equal(sameMessages([a], [{ ...a }]), false);
});
