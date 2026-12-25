import assert from 'node:assert/strict';
import test from 'node:test';
import { buildDashboard, threadPreview } from '../dashboard.ts';

const at = (minute) => `2026-12-23T10:${String(minute).padStart(2, '0')}:00.000Z`;
const thread = (id, workspaceId, minute, extra = {}) => ({
  id,
  workspaceId,
  title: `Thread ${id}`,
  personaId: 'coder',
  repoIds: [],
  messageCount: 2,
  updatedAt: at(minute),
  pendingApprovalCount: 0,
  ...extra,
});
const session = (id, workspaceId, status, appThreadId) => ({
  id,
  workspaceId,
  status,
  appThreadId,
  personaId: 'coder',
  provider: 'claude',
  startedAt: at(0),
});
const overview = {
  workspaces: [
    { id: 'quiet', name: 'Quiet', repoCount: 1 },
    { id: 'idle', name: 'Idle', repoCount: 1 },
    { id: 'busy', name: 'Busy', repoCount: 2 },
    { id: 'blocked', name: 'Blocked', repoCount: 1 },
  ],
  activeSessions: [
    session('s1', 'busy', 'busy', 't1'),
    session('s2', 'blocked', 'busy', 't2'),
    session('s3', 'blocked', 'error', 't3'),
    session('s4', 'idle', 'ready', 't4'),
  ],
  // Hosts leave workspaceId unset for workspaces that are not selected.
  pendingApprovals: [
    { sessionId: 's2', requestKey: 'a', kind: 'command', command: 'pnpm test', createdAt: at(1) },
  ],
  threads: [
    thread('t1', 'busy', 5, { activeSessionId: 's1' }),
    thread('t2', 'blocked', 4, { activeSessionId: 's2' }),
    thread('t3', 'blocked', 3, { activeSessionId: 's3' }),
    thread('t4', 'idle', 2, { activeSessionId: 's4' }),
    thread('t5', 'busy', 9),
  ],
};

test('collects activity from every workspace, with each thread in one section', () => {
  const result = buildDashboard(overview);
  assert.deepEqual(
    result.attention.map((item) => [item.kind, item.threadId, item.workspaceName]),
    [
      ['approval', 't2', 'Blocked'],
      ['failed', 't3', 'Blocked'],
    ],
  );
  assert.deepEqual(
    result.running.map((item) => item.threadId),
    ['t1'],
  );
  assert.deepEqual(
    result.recent.map((item) => item.threadId),
    ['t5', 't4'],
  );
});

test('orders workspaces by what needs the user, then activity', () => {
  const { workspaces } = buildDashboard(overview);
  assert.deepEqual(
    workspaces.map((item) => [item.id, item.approvals, item.failed, item.running]),
    [
      ['blocked', 1, 1, 0],
      ['busy', 0, 0, 1],
      ['idle', 0, 0, 0],
      ['quiet', 0, 0, 0],
    ],
  );
  assert.equal(workspaces[1].lastActivityAt, at(9));
  assert.equal(workspaces[3].lastActivityAt, undefined);
});

test('scopes lists to one workspace without changing the totals', () => {
  const result = buildDashboard(overview, { workspaceId: 'busy', recent: 1 });
  assert.equal(result.attention.length, 0);
  assert.deepEqual(
    [...result.running, ...result.recent].map((item) => item.threadId),
    ['t1', 't5'],
  );
  assert.equal(result.workspaces.find((item) => item.id === 'blocked').approvals, 1);
});

test('finds a running thread linked only by its session, and leaves the input order alone', () => {
  const data = {
    ...overview,
    activeSessions: [session('s1', 'busy', 'busy', undefined)],
    pendingApprovals: [],
  };
  const before = data.threads.map((item) => item.id);
  const result = buildDashboard(data);
  assert.deepEqual(
    result.running.map((item) => item.threadId),
    ['t1'],
  );
  assert.ok(!result.recent.some((item) => item.threadId === 't1'));
  assert.deepEqual(
    data.threads.map((item) => item.id),
    before,
  );
});

test('legacy thread previews show message counts instead of internal events', () => {
  for (const preview of ['turn_outcome', 'command_exec', 'tool_call', 'thinking']) {
    assert.equal(threadPreview(thread('t', 'w', 0, { preview })), '2 messages');
  }
  assert.equal(
    threadPreview(thread('t', 'w', 0, { preview: '  Finished!\nAll done.' })),
    'Finished! All done.',
  );
});
