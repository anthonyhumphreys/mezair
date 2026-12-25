import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAlertFeed } from '../companion-alerts.ts';
test('silent baseline, dedupe and privacy across host and workspace changes', () => {
  const feed = createAlertFeed();
  const data = {
    activeWorkspace: { id: 'w' },
    activeSessions: [{ id: 's', appThreadId: 't' }],
    pendingApprovals: [],
    recentRuns: [],
    threads: [],
    notifications: [],
  };
  assert.deepEqual(feed('a', data, null), []);
  data.pendingApprovals = [
    { sessionId: 's', requestKey: 'key', createdAt: 'now', command: 'private' },
  ];
  const first = feed('a', data, null);
  assert.equal(first[0].thread, 't');
  assert.doesNotMatch(JSON.stringify(first), /private/);
  assert.deepEqual(feed('a', data, null), []);
  data.threads = [{ id: 't', attentionState: 'input', attentionUpdatedAt: 'q' }];
  assert.deepEqual(feed('a', data, 't'), []);
  assert.deepEqual(feed('a', data, null), []);
  data.threads[0].attentionUpdatedAt = 'q2';
  data.recentRuns = [{ id: 'run', status: 'failed', threadId: 'u' }];
  data.notifications = [{ type: 'handover', id: 'n', threadId: 'v' }];
  assert.deepEqual(
    feed('a', data, null).map((a) => a.thread),
    ['t', 'u', 'v'],
  );
  assert.deepEqual(feed('b', data, null), []);
  data.activeWorkspace.id = 'other';
  data.recentRuns = [{ id: 'old', status: 'completed' }];
  assert.deepEqual(feed('b', data, null), []);
});
