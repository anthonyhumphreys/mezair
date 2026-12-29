import { beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SCHEMA_SQL } from '../../db/schema.js';

const inMemoryDb = new Database(':memory:');
inMemoryDb.exec(SCHEMA_SQL);

// chat-persistence reaches the PR helper, which imports BrowserWindow. Keep
// this service-only test independent of Electron's package install hook.
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] },
}));

vi.mock('../../db/database.js', () => ({
  getDb: () => inMemoryDb,
}));

import {
  clearChatHistory,
  createChatSession,
  createChatThread,
  createTemporaryChatThread,
  deleteChatThread,
  endChatSession,
  endTemporaryChatThread,
  ensureWorkItemChatThread,
  findChatAttachment,
  findChatAttachmentThreadIds,
  getChatThread,
  getChatThreadAccessCeiling,
  getWorkspaceAccessLimit,
  getChatThreadProviderBinding,
  listChatThreads,
  listWorkItemChatThreads,
  loadChatHistory,
  loadConversationHistory,
  reportDesktopThreadAccess,
  saveChatEntry,
  saveChatThreadGoal,
  saveChatThreadPlan,
  setChatSessionProviderTurnId,
  setChatThreadAccessMode,
  setChatThreadProviderThreadId,
  updateChatThread,
  updateChatThreadAttention,
} from '../chat-persistence.service.js';
import { CompanionReply } from '../companion-reply.js';
import { handleCodexServerLine } from '../codex-protocol.service.js';
import { saveChatEvent } from '../chat-evidence.service.js';
import {
  listChatArtifacts,
  readChatArtifactFile,
  upsertChatArtifact,
} from '../chat-artifact.service.js';

beforeEach(() => {
  inMemoryDb.exec('DELETE FROM chat_artifacts');
  inMemoryDb.exec('DELETE FROM chat_messages');
  inMemoryDb.exec('DELETE FROM chat_sessions');
  inMemoryDb.exec('DELETE FROM chat_threads');
  inMemoryDb.exec('DELETE FROM workspace_preferences');
  inMemoryDb.exec('DELETE FROM workspace_repos');
  inMemoryDb.exec('DELETE FROM workspaces');
  inMemoryDb.exec('DELETE FROM repos');

  inMemoryDb
    .prepare(
      `INSERT INTO workspaces (id, name, created_at, updated_at)
       VALUES (?, ?, datetime('now'), datetime('now'))`,
    )
    .run('ws-1', 'Workspace');

  inMemoryDb
    .prepare(
      `INSERT INTO repos (
         id,
         name,
         path,
         remote_url,
         default_branch,
         status,
         file_count,
         branch_count,
         created_at,
         updated_at
       ) VALUES (?, ?, ?, NULL, 'main', 'indexed', 0, 1, datetime('now'), datetime('now'))`,
    )
    .run('repo-1', 'orders-service', mkdtempSync(join(tmpdir(), 'mezair-artifact-repo-')));
});

describe('chat thread persistence', () => {
  it('keeps temporary chat threads, transcripts, and sessions in memory only', () => {
    const thread = createTemporaryChatThread('coder');
    const timestamp = new Date().toISOString();

    createChatSession(thread.id, null, 'coder', 'temporary-session');
    saveChatEntry(thread.id, null, 'temporary-session', {
      id: 'temporary-message',
      role: 'user',
      content: 'Explain this error.',
      timestamp,
      threadId: thread.id,
    });
    saveChatEvent(
      thread.id,
      null,
      'temporary-session',
      { type: 'status', status: 'complete' },
      timestamp,
    );

    expect(thread.temporary).toBe(true);
    expect(listChatThreads(null).some((listed) => listed.id === thread.id)).toBe(false);
    expect(loadChatHistory(thread.id)).toMatchObject([
      { id: 'temporary-message', content: 'Explain this error.', threadId: thread.id },
      { role: 'system', event: { type: 'status', status: 'complete' } },
    ]);
    expect(
      inMemoryDb.prepare('SELECT id FROM chat_threads WHERE id = ?').get(thread.id),
    ).toBeUndefined();
    expect(
      inMemoryDb.prepare('SELECT id FROM chat_messages WHERE thread_id = ?').all(thread.id),
    ).toEqual([]);
    expect(
      inMemoryDb.prepare('SELECT id FROM chat_sessions WHERE id = ?').get('temporary-session'),
    ).toBeUndefined();

    expect(endTemporaryChatThread(thread.id)).toBe(true);
    endChatSession('temporary-session');
    setChatSessionProviderTurnId('temporary-session', 'late-turn');
    saveChatEntry(thread.id, null, 'temporary-session', {
      id: 'late-temporary-message',
      role: 'assistant',
      content: 'A late provider event.',
      timestamp,
      threadId: thread.id,
    });
    expect(loadChatHistory(thread.id)).toEqual([]);
    expect(
      inMemoryDb.prepare('SELECT id FROM chat_sessions WHERE id = ?').get('temporary-session'),
    ).toBeUndefined();
    expect(
      inMemoryDb.prepare('SELECT id FROM chat_messages WHERE id = ?').get('late-temporary-message'),
    ).toBeUndefined();
    expect(endTemporaryChatThread(thread.id)).toBe(false);
  });

  it('inserts delegated status in display history only, before the later answer', () => {
    const thread = createChatThread({
      workspaceId: 'ws-1',
      personaId: 'coder',
      repoIds: ['repo-1'],
    });
    for (const [role, second] of [
      ['user', 1],
      ['assistant', 3],
    ] as const)
      saveChatEntry(thread.id, null, null, {
        id: role,
        role,
        content: role,
        timestamp: new Date(second * 1000).toISOString(),
      });
    inMemoryDb
      .prepare(
        `INSERT INTO workflow_runs
      (id,template_id,template_name,workspace_id,graph_json,kickoff,status,supervisor_thread_id,node_runs_json,created_at)
      VALUES ('run','template','Review','ws-1',?,'private prompt','completed',?,'[]',?)`,
      )
      .run(
        JSON.stringify({ chatOrigin: { threadId: thread.id } }),
        thread.id,
        new Date(2000).toISOString(),
      );
    expect(loadConversationHistory(thread.id).map((row) => row.content)).toEqual([
      'user',
      'Delegated work · completed · Review',
      'assistant',
    ]);
    expect(loadChatHistory(thread.id)).toHaveLength(2);
    clearChatHistory(thread.id);
    saveChatEntry(thread.id, null, null, {
      id: 'new',
      role: 'user',
      content: 'After',
      timestamp: new Date(5000).toISOString(),
    });
    expect(loadConversationHistory(thread.id).map((row) => row.content)).toEqual(['After']);
  });

  it.each(['cursor', 'agy', 'muse'] as const)(
    'keeps %s with its resumable thread id',
    (provider) => {
      const thread = createChatThread({
        workspaceId: 'ws-1',
        personaId: 'coder',
        repoIds: ['repo-1'],
      });

      createChatSession(thread.id, 'repo-1', 'coder', 'session-1', 'provider-thread-1', provider);

      expect(getChatThreadProviderBinding(thread.id)).toEqual({
        providerThreadId: 'provider-thread-1',
        provider,
      });
      expect(
        inMemoryDb.prepare('SELECT provider FROM chat_sessions WHERE id = ?').get('session-1'),
      ).toEqual({ provider });
    },
  );

  it('limits other surfaces to read-only until Desktop reports older access choices', () => {
    const create = () =>
      createChatThread({ workspaceId: 'ws-1', personaId: 'coder', repoIds: ['repo-1'] }).id;
    const [recorded, restricted, unset] = [create(), create(), create()];
    setChatThreadAccessMode(recorded, 'full-access');
    expect(getChatThreadAccessCeiling(recorded)).toBe('full-access');
    expect(getChatThreadAccessCeiling(unset)).toBe('read-only');

    reportDesktopThreadAccess({
      threads: { [recorded]: 'read-only', [restricted]: 'read-only', gone: 'read-only' },
      workspaces: {},
    });

    // An older stored copy never replaces what was applied since.
    expect(getChatThreadAccessCeiling(recorded)).toBe('full-access');
    expect(getChatThreadAccessCeiling(restricted)).toBe('read-only');
    expect(getChatThreadAccessCeiling(unset)).toBe('on-request');
  });

  it('applies a workspace default to its threads that have no choice of their own', () => {
    const create = () =>
      createChatThread({ workspaceId: 'ws-1', personaId: 'coder', repoIds: ['repo-1'] }).id;
    const [chosen, inherited, unset] = [create(), create(), create()];
    setChatThreadAccessMode(chosen, 'full-access');
    setChatThreadAccessMode(inherited, 'full-access');
    const report = (level: 'read-only' | 'full-access') =>
      reportDesktopThreadAccess({
        threads: { [chosen]: 'full-access' },
        workspaces: { 'ws-1': level },
      });

    report('read-only');
    expect(getChatThreadAccessCeiling(chosen)).toBe('full-access');
    expect(getChatThreadAccessCeiling(inherited)).toBe('read-only');
    expect(getChatThreadAccessCeiling(unset)).toBe('read-only');
    expect(getWorkspaceAccessLimit('ws-1')).toBe('read-only');
    expect(getChatThreadAccessCeiling(create())).toBe('read-only');

    // A run that began before the change cannot raise the limit again.
    setChatThreadAccessMode(inherited, 'full-access');
    expect(getChatThreadAccessCeiling(inherited)).toBe('read-only');
    report('read-only');

    // Raising the default never widens a thread until Desktop runs it.
    report('full-access');
    expect(getChatThreadAccessCeiling(inherited)).toBe('read-only');
  });

  it('creates, lists, and updates chat threads for a persona within a workspace', () => {
    const thread = createChatThread({
      workspaceId: 'ws-1',
      personaId: 'ba',
      title: 'Impact review',
      repoIds: ['repo-1'],
      activeRepoId: 'repo-1',
    });

    expect(thread.title).toBe('Impact review');
    expect(thread.personaId).toBe('ba');
    expect(thread.purpose).toBe('normal');
    expect(thread.repoIds).toEqual(['repo-1']);

    const listed = listChatThreads('ws-1', 'ba');
    expect(listed).toHaveLength(1);
    expect(listed[0].id).toBe(thread.id);

    const updated = updateChatThread(thread.id, {
      title: 'Renamed impact review',
      repoIds: [],
      activeRepoId: null,
    });

    expect(updated?.title).toBe('Renamed impact review');
    expect(updated?.repoIds).toEqual([]);
    expect(updated?.activeRepoId).toBeUndefined();
  });

  it('keeps each thread on its own model selection', () => {
    const selection = {
      provider: 'codex' as const,
      model: 'gpt-6.3-astra',
      reasoningEffort: 'high' as const,
    };
    const first = createChatThread({
      workspaceId: 'ws-1',
      personaId: 'coder',
      modelSelection: selection,
    });
    const second = createChatThread({ workspaceId: 'ws-1', personaId: 'coder' });
    expect(second.modelSelection).toBeUndefined();
    updateChatThread(second.id, { modelSelection: { provider: 'claude', model: 'opus' } });

    const listed = listChatThreads('ws-1');
    expect(listed.find((thread) => thread.id === first.id)?.modelSelection).toEqual(selection);
    expect(listed.find((thread) => thread.id === second.id)?.modelSelection).toEqual({
      provider: 'claude',
      model: 'opus',
    });
  });

  it('recovers the provider of a thread saved before models were recorded', () => {
    const thread = createChatThread({ workspaceId: 'ws-1', personaId: 'coder' });
    setChatThreadProviderThreadId(thread.id, 'native-1', 'codex');
    expect(getChatThread(thread.id)?.modelSelection).toEqual({ provider: 'codex' });
  });

  it('persists side-question purpose and parent metadata through thread reads', () => {
    const parent = createChatThread({ workspaceId: 'ws-1', personaId: 'coder' });
    const sideQuestion = createChatThread({
      workspaceId: 'ws-1',
      personaId: 'coder',
      title: 'Explain this implementation',
      purpose: 'side-question',
      sideQuestionOfThreadId: parent.id,
    });

    expect(sideQuestion).toMatchObject({
      purpose: 'side-question',
      sideQuestionOfThreadId: parent.id,
    });
    expect(getChatThread(sideQuestion.id)).toMatchObject({
      purpose: 'side-question',
      sideQuestionOfThreadId: parent.id,
    });
    expect(updateChatThread(sideQuestion.id, { title: 'What does this code do?' })).toMatchObject({
      purpose: 'side-question',
      sideQuestionOfThreadId: parent.id,
    });
    expect(listChatThreads('ws-1').find((thread) => thread.id === sideQuestion.id)).toMatchObject({
      purpose: 'side-question',
      sideQuestionOfThreadId: parent.id,
    });
  });

  it('requires a same-workspace parent and preserves read-only purpose if that parent is deleted', () => {
    inMemoryDb
      .prepare(
        `INSERT INTO workspaces (id, name, created_at, updated_at)
         VALUES (?, ?, datetime('now'), datetime('now'))`,
      )
      .run('ws-2', 'Other workspace');

    const parent = createChatThread({ workspaceId: 'ws-1', personaId: 'coder' });
    const otherWorkspaceParent = createChatThread({ workspaceId: 'ws-2', personaId: 'coder' });
    const titleOnlySideQuestion = createChatThread({
      workspaceId: 'ws-1',
      personaId: 'coder',
      title: 'Side question',
    });
    expect(titleOnlySideQuestion.purpose).toBe('normal');

    expect(() =>
      createChatThread({
        workspaceId: 'ws-1',
        personaId: 'coder',
        purpose: 'side-question',
      }),
    ).toThrow('must reference their parent thread');
    expect(() =>
      createChatThread({
        workspaceId: 'ws-1',
        personaId: 'coder',
        purpose: 'side-question',
        sideQuestionOfThreadId: 'missing-parent',
      }),
    ).toThrow('does not exist');
    expect(() =>
      createChatThread({
        workspaceId: 'ws-1',
        personaId: 'coder',
        purpose: 'side-question',
        sideQuestionOfThreadId: otherWorkspaceParent.id,
      }),
    ).toThrow('same workspace');
    expect(() =>
      createChatThread({
        workspaceId: 'ws-1',
        personaId: 'coder',
        sideQuestionOfThreadId: parent.id,
      }),
    ).toThrow('Only side-question threads');

    const sideQuestion = createChatThread({
      workspaceId: 'ws-1',
      personaId: 'coder',
      purpose: 'side-question',
      sideQuestionOfThreadId: parent.id,
    });

    inMemoryDb.pragma('foreign_keys = ON');
    try {
      deleteChatThread(parent.id);
    } finally {
      inMemoryDb.pragma('foreign_keys = OFF');
    }

    expect(getChatThread(sideQuestion.id)).toMatchObject({
      purpose: 'side-question',
      sideQuestionOfThreadId: undefined,
    });
    expect(
      inMemoryDb
        .prepare('SELECT purpose, side_question_of_thread_id FROM chat_threads WHERE id = ?')
        .get(sideQuestion.id),
    ).toEqual({ purpose: 'side-question', side_question_of_thread_id: null });
  });

  it('persists generated summaries and locks titles on manual rename', () => {
    const thread = createChatThread({
      workspaceId: 'ws-1',
      personaId: 'coder',
      title: 'how do I rotate certs',
      repoIds: ['repo-1'],
    });

    expect(thread.titleLocked).toBeFalsy();
    expect(thread.summary).toBeUndefined();

    const assisted = updateChatThread(thread.id, {
      title: 'Rotate TLS certificates',
      summary: 'Investigating how to rotate TLS certs for the orders service.',
    });
    expect(assisted?.title).toBe('Rotate TLS certificates');
    expect(assisted?.summary).toBe('Investigating how to rotate TLS certs for the orders service.');
    expect(assisted?.titleLocked).toBeFalsy();

    const renamed = updateChatThread(thread.id, {
      title: 'Cert rotation runbook',
      titleLocked: true,
    });
    expect(renamed?.titleLocked).toBe(true);
    expect(getChatThread(thread.id)?.summary).toBe(
      'Investigating how to rotate TLS certs for the orders service.',
    );
  });

  it('lists every classic thread when no persona filter is supplied', () => {
    const coderThread = createChatThread({ workspaceId: 'ws-1', personaId: 'coder' });
    const architectThread = createChatThread({ workspaceId: 'ws-1', personaId: 'architect' });
    createChatThread({ workspaceId: null, personaId: 'ba' });

    expect(new Set(listChatThreads('ws-1').map((thread) => thread.id))).toEqual(
      new Set([coderThread.id, architectThread.id]),
    );
  });

  it.each([false, true])('tracks inbox attention and settling for temporary=%s', (temporary) => {
    const thread = temporary
      ? createTemporaryChatThread('coder')
      : createChatThread({ workspaceId: 'ws-1', personaId: 'coder' });

    expect(thread.attentionState).toBe('idle');
    const settled = updateChatThread(thread.id, { settled: true });
    expect(settled?.settledAt).toBeTruthy();

    const working = updateChatThreadAttention(thread.id, 'working');
    expect(working).toMatchObject({
      attentionState: 'working',
      settledAt: undefined,
    });
    expect(working?.activeTurnStartedAt).toBeTruthy();
    expect(() => updateChatThread(thread.id, { settled: true })).toThrow('cannot be settled yet');

    const complete = updateChatThreadAttention(thread.id, 'complete');
    expect(complete?.attentionState).toBe('complete');
    expect(complete?.activeTurnStartedAt).toBeUndefined();
    expect(updateChatThread(thread.id, { settled: true })?.settledAt).toBeTruthy();
    expect(updateChatThread(thread.id, { settled: false, viewed: true })).toMatchObject({
      settledAt: undefined,
    });
    expect(getChatThread(thread.id)?.lastViewedAt).toBeTruthy();
  });

  it('never returns threads owned by another workspace or the global scope', () => {
    inMemoryDb
      .prepare(
        `INSERT INTO workspaces (id, name, created_at, updated_at)
         VALUES (?, ?, datetime('now'), datetime('now'))`,
      )
      .run('ws-2', 'Other workspace');

    const workspaceThread = createChatThread({ workspaceId: 'ws-1', personaId: 'coder' });
    const otherWorkspaceThread = createChatThread({ workspaceId: 'ws-2', personaId: 'coder' });
    const globalThread = createChatThread({ workspaceId: null, personaId: 'coder' });

    expect(listChatThreads('ws-1', 'coder').map((thread) => thread.id)).toEqual([
      workspaceThread.id,
    ]);
    expect(listChatThreads('ws-2', 'coder').map((thread) => thread.id)).toEqual([
      otherWorkspaceThread.id,
    ]);
    expect(listChatThreads(null, 'coder').map((thread) => thread.id)).toEqual([globalThread.id]);
  });

  it('keeps work-item threads out of classic persona lists and reuses the ticket thread', () => {
    const first = ensureWorkItemChatThread({
      workspaceId: 'ws-1',
      personaId: 'coder',
      workItemId: 'ADO-123',
      workItemProvider: 'ado',
      workItemTitle: 'Add chat layout switch',
      repoIds: ['repo-1'],
      activeRepoId: 'repo-1',
    });

    expect(first.workItemId).toBe('ADO-123');
    expect(first.workItemProvider).toBe('ado');
    expect(first.title).toBe('ADO-123: Add chat layout switch');
    expect(listChatThreads('ws-1', 'coder')).toEqual([]);
    expect(listWorkItemChatThreads('ws-1').map((thread) => thread.id)).toEqual([first.id]);

    const second = ensureWorkItemChatThread({
      workspaceId: 'ws-1',
      personaId: 'ba',
      workItemId: 'ADO-123',
      workItemProvider: 'ado',
      workItemTitle: 'Add chat layout toggle',
      repoIds: [],
      activeRepoId: null,
    });

    expect(second.id).toBe(first.id);
    expect(second.personaId).toBe('coder');
    expect(second.title).toBe('ADO-123: Add chat layout toggle');
    expect(second.workItemTitle).toBe('Add chat layout toggle');
    expect(second.repoIds).toEqual([]);
  });

  it('persists multiple threads for the same work item', () => {
    const first = createChatThread({
      workspaceId: 'ws-1',
      personaId: 'coder',
      title: 'Plan the ticket',
      workItemId: 'ADO-456',
      workItemProvider: 'ado',
      workItemTitle: 'Own several threads',
    });
    const second = createChatThread({
      workspaceId: 'ws-1',
      personaId: 'coder',
      title: 'Implement the ticket',
      workItemId: 'ADO-456',
      workItemProvider: 'ado',
      workItemTitle: 'Own several threads',
    });

    expect(new Set(listWorkItemChatThreads('ws-1').map((thread) => thread.id))).toEqual(
      new Set([first.id, second.id]),
    );
  });

  it('flushes the last throttled delta at teardown and retries transient locks', () => {
    vi.useFakeTimers();
    try {
      const save = vi.fn();
      const reply = new CompanionReply('coder', save);
      const first = reply.receive({
        type: 'text',
        text: 'Hello ',
        itemId: 'a',
        assistantPhase: 'final',
      });
      const last = reply.receive({ type: 'text', text: 'there', itemId: 'a' });
      expect([first.textOffset, last.textOffset]).toEqual([0, 6]);
      expect(save).toHaveBeenCalledTimes(1);
      save.mockImplementationOnce(() => {
        throw Object.assign(new Error('locked'), { code: 'SQLITE_BUSY' });
      });
      reply.finish(false);
      expect(save).toHaveBeenCalledTimes(2);
      vi.advanceTimersByTime(500);
      expect(save).toHaveBeenCalledTimes(3);
      expect(save).toHaveBeenLastCalledWith(
        expect.objectContaining({ id: first.itemId, content: 'Hello there' }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('reloads streamed companion answers without a renderer, including a second turn', () => {
    const thread = createChatThread({
      workspaceId: 'ws-1',
      personaId: 'coder',
      title: 'Phone',
      repoIds: ['repo-1'],
    });
    const session = createChatSession(thread.id, 'repo-1', 'coder');
    for (const turnId of ['first', 'second']) {
      const reply = new CompanionReply('coder', (entry) =>
        saveChatEntry(thread.id, 'repo-1', session, entry),
      );
      const state = { threadId: 'native', turnId, initialized: true };
      const send = (method: string, params: object) =>
        handleCodexServerLine(
          state,
          JSON.stringify({
            method,
            params: { threadId: 'native', turnId, ...params },
          }),
          {
            onEvent: (event) => {
              const delivered = reply.receive(event);
              if (event.type === 'text') expect(delivered.persistedBy).toBe('main');
            },
          },
        );
      send('item/started', { item: { type: 'agentMessage', id: 'note', phase: 'commentary' } });
      send('item/agentMessage/delta', { itemId: 'note', delta: 'Checking' });
      send('item/started', { item: { type: 'agentMessage', id: 'answer', phase: 'final_answer' } });
      send('item/agentMessage/delta', { itemId: 'answer', delta: 'Done ' });
      send('item/agentMessage/delta', { itemId: 'answer', delta: turnId });
      send('turn/completed', { turn: { id: turnId, status: 'completed' } });
    }
    expect(loadChatHistory(thread.id).map((m) => [m.role, m.content])).toEqual([
      ['system', 'Checking'],
      ['assistant', 'Done first'],
      ['system', 'Checking'],
      ['assistant', 'Done second'],
    ]);
  });

  it('saves thread-scoped history and updates preview metadata', () => {
    const thread = createChatThread({
      workspaceId: 'ws-1',
      personaId: 'coder',
      title: 'Checkout flow',
      repoIds: ['repo-1'],
      activeRepoId: 'repo-1',
    });
    const sessionId = createChatSession(thread.id, 'repo-1', 'coder');

    saveChatEntry(thread.id, 'repo-1', sessionId, {
      id: 'm-1',
      role: 'user',
      content: 'Add promo code support',
      timestamp: '2026-04-27T10:00:00.000Z',
      personaId: 'coder',
      threadId: thread.id,
      attachments: [
        {
          id: 'att-1',
          name: 'checkout-flow.png',
          mimeType: 'image/png',
          size: 2048,
          kind: 'image',
          path: '/tmp/checkout-flow.png',
          createdAt: '2026-04-27T09:59:59.000Z',
        },
      ],
    });
    saveChatEntry(thread.id, 'repo-1', sessionId, {
      id: 'm-2',
      role: 'assistant',
      content: 'We need to update checkout validation and totals.',
      timestamp: '2026-04-27T10:01:00.000Z',
      personaId: 'coder',
      threadId: thread.id,
    });

    const history = loadChatHistory(thread.id);
    expect(history.map((message) => message.id)).toEqual(['m-1', 'm-2']);
    expect(history[0].attachments).toEqual([
      {
        id: 'att-1',
        name: 'checkout-flow.png',
        mimeType: 'image/png',
        size: 2048,
        kind: 'image',
        path: '/tmp/checkout-flow.png',
        createdAt: '2026-04-27T09:59:59.000Z',
      },
    ]);
    expect(history[1].sessionId).toBe(sessionId);
    expect(findChatAttachment('att-1')).toEqual(history[0].attachments?.[0]);
    expect(findChatAttachmentThreadIds('att-1')).toEqual([thread.id]);
    expect(findChatAttachment('missing')).toBeNull();
    expect(findChatAttachmentThreadIds('missing')).toEqual([]);

    const refreshed = getChatThread(thread.id);
    expect(refreshed?.messageCount).toBe(2);
    expect(refreshed?.preview).toBe('We need to update checkout validation and totals.');
    expect(refreshed?.lastMessageAt).toBe('2026-04-27T10:01:00.000Z');
  });

  it('does not move conversation recency backwards when an older segment is persisted late', () => {
    const thread = createChatThread({
      workspaceId: 'ws-1',
      personaId: 'coder',
      title: 'Stable recency',
    });

    saveChatEntry(thread.id, null, null, {
      id: 'new-user-message',
      role: 'user',
      content: 'This is the newest activity.',
      timestamp: '2026-04-27T12:00:00.000Z',
    });
    saveChatEntry(thread.id, null, null, {
      id: 'late-progress-segment',
      role: 'system',
      content: 'This progress segment was flushed late.',
      timestamp: '2026-04-27T11:00:00.000Z',
      event: {
        type: 'text',
        text: 'This progress segment was flushed late.',
        assistantPhase: 'progress',
      },
    });
    saveChatEntry(thread.id, null, null, {
      id: 'late-final-segment',
      role: 'assistant',
      content: 'This final segment was also flushed late.',
      timestamp: '2026-04-27T11:30:00.000Z',
      event: {
        type: 'text',
        text: 'This final segment was also flushed late.',
        assistantPhase: 'final',
      },
    });

    expect(getChatThread(thread.id)?.lastMessageAt).toBe('2026-04-27T12:00:00.000Z');
  });

  it('uses deterministic ordering when thread activity timestamps match', () => {
    const first = createChatThread({ workspaceId: 'ws-1', personaId: 'coder' });
    const second = createChatThread({ workspaceId: 'ws-1', personaId: 'coder' });
    const timestamp = '2026-04-27T12:00:00.000Z';

    inMemoryDb
      .prepare(
        `UPDATE chat_threads
         SET created_at = ?, updated_at = ?, last_message_at = ?
         WHERE id IN (?, ?)`,
      )
      .run(timestamp, timestamp, timestamp, first.id, second.id);

    expect(listChatThreads('ws-1', 'coder').map((thread) => thread.id)).toEqual(
      [first.id, second.id].sort((left, right) => right.localeCompare(left)),
    );
  });

  it('builds turn evidence from persisted Codex events without inflating message count', () => {
    const thread = createChatThread({
      workspaceId: 'ws-1',
      personaId: 'coder',
      title: 'Evidence pass',
      repoIds: ['repo-1'],
      activeRepoId: 'repo-1',
    });
    const sessionId = createChatSession(thread.id, 'repo-1', 'coder');

    saveChatEntry(thread.id, 'repo-1', sessionId, {
      id: 'm-1',
      role: 'user',
      content: 'Fix the failing test',
      timestamp: '2026-04-27T10:00:00.000Z',
      personaId: 'coder',
      threadId: thread.id,
    });
    saveChatEvent(
      thread.id,
      'repo-1',
      sessionId,
      { type: 'file_edit', filePath: 'src/app.ts', diff: '--- a\n+++ b' },
      '2026-04-27T10:00:10.000Z',
    );
    saveChatEvent(
      thread.id,
      'repo-1',
      sessionId,
      { type: 'command_exec', command: 'pnpm test', output: 'failed', exitCode: 1 },
      '2026-04-27T10:00:20.000Z',
    );
    saveChatEntry(thread.id, 'repo-1', sessionId, {
      id: 'm-2',
      role: 'assistant',
      content: 'The test still fails.',
      timestamp: '2026-04-27T10:01:00.000Z',
      personaId: 'coder',
      threadId: thread.id,
    });

    const history = loadChatHistory(thread.id);
    expect(
      history.filter((message) => message.role === 'system').map((message) => message.event),
    ).toEqual([
      { type: 'file_edit', filePath: 'src/app.ts', diff: '--- a\n+++ b' },
      { type: 'command_exec', command: 'pnpm test', output: 'failed', exitCode: 1 },
    ]);

    const refreshed = getChatThread(thread.id);
    expect(refreshed?.messageCount).toBe(2);
  });

  it('coalesces command progress into one persisted activity card', () => {
    const thread = createChatThread({ workspaceId: 'ws-1', personaId: 'coder' });
    const sessionId = createChatSession(thread.id, 'repo-1', 'coder');

    saveChatEvent(
      thread.id,
      'repo-1',
      sessionId,
      { type: 'command_exec', command: 'pnpm test', output: '' },
      '2026-04-27T10:00:00.000Z',
    );
    saveChatEvent(
      thread.id,
      'repo-1',
      sessionId,
      { type: 'command_exec', output: 'running\n' },
      '2026-04-27T10:00:01.000Z',
    );
    saveChatEvent(
      thread.id,
      'repo-1',
      sessionId,
      { type: 'command_exec', command: 'pnpm test', output: 'passed\n', exitCode: 0 },
      '2026-04-27T10:00:02.000Z',
    );

    expect(loadChatHistory(thread.id).map((message) => message.event)).toEqual([
      { type: 'command_exec', command: 'pnpm test', output: 'passed\n', exitCode: 0 },
    ]);
  });

  it('round-trips segmented assistant metadata alongside activity in chronological order', () => {
    const thread = createChatThread({
      workspaceId: 'ws-1',
      personaId: 'coder',
      title: 'Segmented output',
      repoIds: ['repo-1'],
      activeRepoId: 'repo-1',
    });
    const sessionId = createChatSession(thread.id, 'repo-1', 'coder');

    saveChatEntry(thread.id, 'repo-1', sessionId, {
      id: 'assistant-progress',
      role: 'system',
      content: 'I am checking the failing test.',
      timestamp: '2026-04-27T10:00:00.000Z',
      event: {
        type: 'text',
        text: 'I am checking the failing test.',
        itemId: 'provider-message-1',
        assistantPhase: 'progress',
      },
    });
    saveChatEvent(
      thread.id,
      'repo-1',
      sessionId,
      { type: 'command_exec', command: 'pnpm test', output: 'passed', exitCode: 0 },
      '2026-04-27T10:00:00.000Z',
    );
    saveChatEntry(thread.id, 'repo-1', sessionId, {
      id: 'assistant-progress',
      role: 'system',
      content: 'I checked the failing test.',
      timestamp: '2026-04-27T10:00:00.000Z',
      event: {
        type: 'text',
        text: 'I checked the failing test.',
        itemId: 'provider-message-1',
        assistantPhase: 'progress',
      },
    });
    saveChatEntry(thread.id, 'repo-1', sessionId, {
      id: 'assistant-final',
      role: 'assistant',
      content: 'The test now passes.',
      timestamp: '2026-04-27T10:00:00.000Z',
      event: {
        type: 'text',
        text: 'The test now passes.',
        itemId: 'provider-message-2',
        assistantPhase: 'final',
      },
    });

    const history = loadChatHistory(thread.id);
    expect(history.map((message) => message.id)).toEqual([
      'assistant-progress',
      expect.any(String),
      'assistant-final',
    ]);
    expect(history.map((message) => message.event)).toEqual([
      {
        type: 'text',
        text: 'I checked the failing test.',
        itemId: 'provider-message-1',
        assistantPhase: 'progress',
      },
      { type: 'command_exec', command: 'pnpm test', output: 'passed', exitCode: 0 },
      {
        type: 'text',
        text: 'The test now passes.',
        itemId: 'provider-message-2',
        assistantPhase: 'final',
      },
    ]);
  });

  it('clears history without deleting the thread and can delete the thread completely', () => {
    const thread = createChatThread({
      workspaceId: 'ws-1',
      personaId: 'reviewer',
      title: 'Accessibility checks',
    });

    saveChatEntry(thread.id, null, null, {
      id: 'm-1',
      role: 'user',
      content: 'Review the form flow',
      timestamp: '2026-04-27T10:02:00.000Z',
      personaId: 'reviewer',
      threadId: thread.id,
    });

    clearChatHistory(thread.id);

    expect(loadChatHistory(thread.id)).toEqual([]);
    expect(getChatThread(thread.id)?.messageCount).toBe(0);

    deleteChatThread(thread.id);

    expect(getChatThread(thread.id)).toBeNull();
    expect(listChatThreads('ws-1', 'reviewer')).toEqual([]);
  });

  it('persists the latest plan and goal on the thread', () => {
    const thread = createChatThread({
      workspaceId: 'ws-1',
      personaId: 'coder',
      title: 'Plan mode',
    });

    const withPlan = saveChatThreadPlan(thread.id, {
      explanation: 'Do the boring correct thing first.',
      updatedAt: '2026-05-11T10:00:00.000Z',
      steps: [
        { step: 'Parse plan events', status: 'completed' },
        { step: 'Render the drawer', status: 'in_progress' },
      ],
    });

    expect(withPlan?.activePlan).toEqual({
      explanation: 'Do the boring correct thing first.',
      updatedAt: '2026-05-11T10:00:00.000Z',
      steps: [
        { step: 'Parse plan events', status: 'completed' },
        { step: 'Render the drawer', status: 'in_progress' },
      ],
    });

    const withGoal = saveChatThreadGoal(thread.id, {
      objective: 'Support Codex goals',
      status: 'active',
      tokenBudget: null,
      tokensUsed: 42,
      timeUsedSeconds: 3,
      createdAt: 100,
      updatedAt: 200,
    });

    expect(withGoal?.activeGoal).toEqual({
      objective: 'Support Codex goals',
      status: 'active',
      tokenBudget: null,
      tokensUsed: 42,
      timeUsedSeconds: 3,
      createdAt: 100,
      updatedAt: 200,
    });

    expect(listChatThreads('ws-1', 'coder')[0].activePlan?.steps).toHaveLength(2);

    const clearedGoal = saveChatThreadGoal(thread.id, null);
    expect(clearedGoal?.activeGoal).toBeUndefined();
  });

  it('persists versioned thread artifacts and writes repo-backed files', () => {
    const thread = createChatThread({
      workspaceId: 'ws-1',
      personaId: 'coder',
      title: 'Canvas work',
      repoIds: ['repo-1'],
      activeRepoId: 'repo-1',
    });
    const repo = inMemoryDb.prepare('SELECT path FROM repos WHERE id = ?').get('repo-1') as {
      path: string;
    };

    const first = upsertChatArtifact({
      threadId: thread.id,
      repoId: 'repo-1',
      sourceMessageId: 'm-1',
      title: 'Review Pack',
      kind: 'markdown',
      relativePath: 'reviews/review-pack.md',
      content: '# Review\n\nShip it carefully.',
    });

    expect(first.version).toBe(1);
    expect(first.status).toBe('draft');
    expect(first.visibility).toBe('local');
    expect(first.source).toBe('assistant');
    expect(first.filePath).toBe(join(repo.path, '.mezair/artifacts/reviews/review-pack.md'));
    expect(readFileSync(first.filePath!, 'utf8')).toContain('Ship it carefully.');

    const second = upsertChatArtifact({
      threadId: thread.id,
      repoId: 'repo-1',
      sourceMessageId: 'm-2',
      title: 'Review Pack',
      kind: 'markdown',
      relativePath: 'reviews/review-pack.md',
      content: '# Review\n\nNow with fewer footguns.',
      status: 'reviewed',
      visibility: 'shareable',
      model: 'gpt-5.6-sol',
      reasoningEffort: 'max',
    });

    expect(second.id).toBe(first.id);
    expect(second.version).toBe(2);
    expect(second.status).toBe('reviewed');
    expect(second.visibility).toBe('shareable');
    expect(second.model).toBe('gpt-5.6-sol');
    expect(second.reasoningEffort).toBe('max');
    expect(readFileSync(second.filePath!, 'utf8')).toContain('fewer footguns');
    expect(listChatArtifacts(thread.id).map((artifact) => artifact.id)).toEqual([first.id]);

    const revisionCount = inMemoryDb
      .prepare('SELECT COUNT(*) AS count FROM chat_artifact_revisions WHERE artifact_id = ?')
      .get(first.id) as { count: number };
    expect(revisionCount.count).toBe(2);

    rmSync(repo.path, { recursive: true, force: true });
  });

  it('references and safely reads binary files already created in the artifact directory', () => {
    const thread = createChatThread({
      workspaceId: 'ws-1',
      personaId: 'coder',
      title: 'Presentation',
      repoIds: ['repo-1'],
      activeRepoId: 'repo-1',
    });
    const repo = inMemoryDb.prepare('SELECT path FROM repos WHERE id = ?').get('repo-1') as {
      path: string;
    };
    const target = join(repo.path, '.mezair/artifacts/decks/demo.pptx');
    mkdirSync(join(repo.path, '.mezair/artifacts/decks'), { recursive: true });
    writeFileSync(target, Buffer.from([0x50, 0x4b, 0x03, 0x04]));

    const artifact = upsertChatArtifact({
      threadId: thread.id,
      repoId: 'repo-1',
      title: 'Demo deck',
      kind: 'pptx',
      relativePath: 'decks/demo.pptx',
      content: 'Generated PowerPoint deck.',
      contentEncoding: 'file',
    });

    expect(readFileSync(target)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
    expect(readChatArtifactFile(artifact.id)).toMatchObject({
      name: 'demo.pptx',
      mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      size: 4,
      dataBase64: 'UEsDBA==',
    });

    rmSync(repo.path, { recursive: true, force: true });
  });
});

describe('bounded history pages', () => {
  it('walks timestamp ties once, excludes new rows from an existing snapshot, and validates scope', async () => {
    const { loadChatHistoryPage } = await import('../chat-history-page.service.js');
    const thread = createChatThread({ personaId: 'coder', workspaceId: 'ws-1', title: 'Paged' });
    const save = (n: number) =>
      saveChatEntry(thread.id, null, null, {
        id: `paged-${n}`,
        role: 'user',
        content: `Message ${n}`,
        timestamp: '2026-01-01T00:00:00.000Z',
        threadId: thread.id,
      });
    for (let n = 0; n < 205; n++) save(n);
    const first = loadChatHistoryPage({ threadId: thread.id, limit: 50 });
    expect(first.messages.map((m) => m.id)).toEqual(
      Array.from({ length: 50 }, (_, i) => `paged-${155 + i}`),
    );
    save(205);
    let cursor = first.before;
    const all = [...first.messages];
    while (cursor) {
      const page = loadChatHistoryPage({ threadId: thread.id, before: cursor, limit: 50 });
      all.unshift(...page.messages);
      cursor = page.before;
    }
    expect(all.map((m) => m.id)).toEqual(Array.from({ length: 205 }, (_, i) => `paged-${i}`));
    expect(() => loadChatHistoryPage({ threadId: 'other', before: first.before! })).toThrow(
      'cursor',
    );
    expect(() => loadChatHistoryPage({ threadId: thread.id, limit: 201 })).toThrow('limit');
    expect(loadChatHistoryPage({ threadId: thread.id }).messages).toHaveLength(200);
  });
  it('pages temporary messages without persisting them', async () => {
    const { loadChatHistoryPage } = await import('../chat-history-page.service.js');
    const thread = createTemporaryChatThread('coder');
    for (let n = 0; n < 5; n++)
      saveChatEntry(thread.id, null, null, {
        id: `temp-${n}`,
        role: 'user',
        content: String(n),
        timestamp: new Date().toISOString(),
        threadId: thread.id,
      });
    const page = loadChatHistoryPage({ threadId: thread.id, limit: 2 });
    expect(page.messages.map((m) => m.id)).toEqual(['temp-3', 'temp-4']);
    expect(
      loadChatHistoryPage({ threadId: thread.id, before: page.before!, limit: 2 }).messages.map(
        (m) => m.id,
      ),
    ).toEqual(['temp-1', 'temp-2']);
    expect(inMemoryDb.prepare('SELECT count(*) AS total FROM chat_messages').get()).toEqual({
      total: 0,
    });
    endTemporaryChatThread(thread.id);
  });
});
