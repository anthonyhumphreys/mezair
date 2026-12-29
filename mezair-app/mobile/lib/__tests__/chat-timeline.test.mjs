import assert from 'node:assert/strict';
import test from 'node:test';
import {
  activityStart,
  outcomeLabel,
  failedAttempt,
  buildTimelineMessages,
  sameMessages,
} from '../chat-timeline.ts';

const message = (id, role, event) => ({ id, role, content: id, event, timestamp: '' });

test('an exhausted Muse subscription gives a safe next step independently of the current provider', () => {
  const failure = { type: 'turn_outcome', turnOutcome: 'failed', errorMessage: 'private details' };
  assert.match(outcomeLabel({ ...failure, turnFailure: 'muse-quota' }), /muse usage/);
  assert.equal(outcomeLabel(failure), 'Run failed');
  assert.equal(outcomeLabel({ ...failure, turnOutcome: 'interrupted' }), 'Run interrupted');
});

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

test('keeps commentary and delegated outcomes between tool groups', () => {
  const rows = buildTimelineMessages(
    ['command_exec', 'text', 'tool_call', 'subagent_update', 'file_edit'].map((type) =>
      message(type, 'system', { type }),
    ),
    [],
  );
  assert.deepEqual(
    rows.map((row) => row.kind),
    ['activity', 'persisted', 'activity', 'persisted', 'activity'],
  );
});

test('an activity group only counts as changed when a message in it changed', () => {
  const a = message('a', 'system');
  assert.equal(sameMessages([a], [a]), true);
  assert.equal(sameMessages([a], [a, a]), false);
  assert.equal(sameMessages([a], [{ ...a }]), false);
});

test('expanded activity keeps its first visible step across live updates and backfill', () => {
  const steps = Array.from({ length: 35 }, (_, i) => message(String(i), 'system'));
  assert.equal(activityStart(steps, null), 25);
  const first = steps[5].id;
  steps.push(message('next', 'system'));
  assert.equal(activityStart(steps, first), 5);
  steps.unshift(message('older', 'system'));
  assert.equal(activityStart(steps, first), 6);
  assert.equal(activityStart(steps.slice(-3), first), 0);
});

test('command and tool failures are attempts, distinct from a failed turn', () => {
  assert.equal(failedAttempt({ type: 'command_exec', exitCode: 1 }), true);
  assert.equal(failedAttempt({ type: 'command_exec', toolStatus: 'failed' }), true);
  assert.equal(failedAttempt({ type: 'tool_call', toolStatus: 'failed' }), true);
  assert.equal(failedAttempt({ type: 'command_exec', exitCode: 0 }), false);
  assert.equal(failedAttempt({ type: 'turn_outcome', turnOutcome: 'failed' }), false);
});
