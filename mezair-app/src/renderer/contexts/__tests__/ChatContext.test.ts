import type { AgentUIQuestionIntent } from '../../../shared/agent-ui-intents';
import { describe, expect, it } from 'vitest';
import type { ChatThread, Persona } from '../../../shared/types';
import {
  chatMessagesToEntries,
  canFinishBackgroundStart,
  mergePendingFirstMessage,
  mergeLiveAssistantSegments,
  resolveCompletedAssistantEntries,
  reusableChatSession,
  findPersonaForThread,
  planIntentToSnapshot,
  threadHasStarted,
  threadBelongsToChatList,
  threadBelongsToWorkspace,
  upsertThreadForChatList,
  updateFollowUpEntry,
} from '../ChatContext';

import { composeChatTurns, buildChatTurnTimeline } from '../../components/chat/chat-turns';
import { mergeHydratedHistory } from '../../utils/merge-hydrated-history';

it('keeps a launch between updates in both streaming and restored history', () => {
  const at = (n: number) => new Date(n * 1000).toISOString();
  const segments = [1, 3].map((n) => ({
    id: String(n),
    content: 'Update ' + n,
    createdAt: at(n),
    phase: 'progress' as const,
  }));
  const live = mergeLiveAssistantSegments([], segments, null);
  const restored = chatMessagesToEntries(
    segments.map((segment) => ({
      id: segment.id,
      role: 'system',
      content: segment.content,
      timestamp: segment.createdAt,
      event: { type: 'text', assistantPhase: segment.phase },
    })),
  );
  const runs = [{ id: 'run', createdAt: at(2) }] as NonNullable<
    Parameters<typeof buildChatTurnTimeline>[1]
  >;
  for (const entries of [live, restored]) {
    const [turn] = composeChatTurns(entries, { active: true });
    expect(buildChatTurnTimeline(turn, runs).map((row) => row.kind)).toEqual([
      'answer',
      'delegation',
      'answer',
    ]);
  }
});

const personas: Persona[] = [
  {
    id: 'coder',
    name: 'Coder',
    icon: 'code',
    colour: 'blue',
    description: 'Writes code',
    systemPromptTemplate: 'Code',
    capabilities: { canWriteFiles: true, canRunCommands: true, canReadFiles: true },
  },
  {
    id: 'architect',
    name: 'Architect',
    icon: 'blocks',
    colour: 'purple',
    description: 'Shapes systems',
    systemPromptTemplate: 'Architect',
    capabilities: { canWriteFiles: false, canRunCommands: false, canReadFiles: true },
  },
];

describe('findPersonaForThread', () => {
  it('resolves the persona owned by the selected thread', () => {
    expect(findPersonaForThread({ personaId: 'architect' }, personas)?.name).toBe('Architect');
  });

  it('does not substitute another persona for an unavailable owner', () => {
    expect(findPersonaForThread({ personaId: 'reviewer' }, personas)).toBeUndefined();
  });
});

describe('mergeLiveAssistantSegments', () => {
  const before = { threadId: 'thread', timestamp: '3', rowId: 3, snapshotRowId: 5 };
  const outline = {
    id: 'outline',
    content: 'Original outline',
    createdAt: '2',
    phase: 'final',
  } as const;
  const latest = { id: 'answer', content: 'Latest cut', createdAt: '5', phase: 'final' } as const;
  const page = chatMessagesToEntries([
    {
      id: 'work',
      role: 'system',
      content: '',
      timestamp: '3',
      event: { type: 'thinking', text: 'Checking' },
    },
    { id: 'request', role: 'user', content: 'Another variation', timestamp: '4' },
    { id: latest.id, role: 'assistant', content: latest.content, timestamp: '5' },
  ]);

  it('places unsaved commentary before a delegation and an already saved tool on reopen', () => {
    const at = (second: number) => new Date(second * 1000).toISOString();
    const saved = chatMessagesToEntries([
      { id: 'u', role: 'user', content: 'Review', timestamp: at(0) },
      {
        id: 't',
        role: 'system',
        content: 'Read',
        timestamp: at(3),
        event: { type: 'tool_call', itemId: 'read' },
      },
      { id: 'a', role: 'assistant', content: 'Checking', timestamp: at(4) },
    ]);
    const reopened = mergeLiveAssistantSegments(
      saved,
      [
        { id: 'c', content: 'Requesting review', phase: 'progress', createdAt: at(1) },
        { id: 'a', content: 'Checking now', phase: 'final', createdAt: at(4) },
      ],
      null,
    );
    const [turn] = composeChatTurns(reopened, { active: true });
    expect(mergeHydratedHistory(saved, saved, reopened).map((row) => row.kind)).toEqual([
      'user',
      'assistant',
      'event',
      'assistant',
    ]);
    const runs = [{ id: 'review', createdAt: at(2) }] as NonNullable<
      Parameters<typeof buildChatTurnTimeline>[1]
    >;
    expect(buildChatTurnTimeline(turn, runs).map((row) => row.kind)).toEqual([
      'answer',
      'delegation',
      'work',
      'answer',
    ]);
    expect(turn.answer?.content).toBe('Checking now');
  });

  it('keeps cached replies outside the page out of the latest turn, including after loading earlier messages', () => {
    const current = mergeLiveAssistantSegments(page, [outline, latest], before);
    expect(composeChatTurns(current).at(-1)?.answer?.content).toBe(latest.content);
    const earlier = chatMessagesToEntries([
      { id: 'first', role: 'user', content: 'Plan it', timestamp: '1' },
      { id: outline.id, role: 'assistant', content: outline.content, timestamp: '2' },
    ]);
    const full = mergeHydratedHistory([...earlier, ...page], page, current);
    expect(composeChatTurns(full).map((turn) => [turn.user?.id, turn.answer?.id])).toEqual([
      ['first', 'outline'],
      ['request', 'answer'],
    ]);
  });

  it.each(['cut', 'Latest cut again'])(
    'keeps a saved reply over a late renderer suffix %s',
    (content) => {
      const joined = mergeLiveAssistantSegments(
        page,
        [{ ...latest, mainOwned: true, firstTextOffset: 7, content }],
        null,
      );
      expect(joined.at(-1)).toMatchObject({ id: 'answer', content: 'Latest cut' });
    },
  );

  it('overlays a newer host stream received from the beginning', () => {
    const joined = mergeLiveAssistantSegments(
      page,
      [{ ...latest, mainOwned: true, firstTextOffset: 0, content: 'Latest cut extended' }],
      null,
    );
    expect(joined.at(-1)).toMatchObject({ id: 'answer', content: 'Latest cut extended' });
  });

  it('updates a matching boundary row in place and appends fresh streaming text', () => {
    const cursor = { ...before, timestamp: latest.createdAt };
    const current = mergeLiveAssistantSegments(
      page.slice(-1),
      [
        { ...outline, createdAt: cursor.timestamp },
        { ...latest, content: 'Updated' },
        { id: 'stream', content: 'Streaming', createdAt: '6' },
      ],
      cursor,
    );
    expect(current).toMatchObject([
      { id: 'answer', content: 'Updated' },
      { id: 'stream', content: 'Streaming' },
    ]);
  });
});

describe('chatMessagesToEntries', () => {
  it('publishes an automatic follow-up as the latest answer after an earlier final reply', () => {
    const entries = resolveCompletedAssistantEntries([
      { kind: 'user', content: 'Delegate a review' },
      { kind: 'assistant', content: 'Awaiting approval.', phase: 'final' },
      { kind: 'event', event: { type: 'turn_outcome', turnOutcome: 'completed' } },
      { kind: 'assistant', content: 'Review finished.' },
    ]);
    expect(entries.at(-1)).toMatchObject({ phase: 'final', content: 'Review finished.' });
    const restored = chatMessagesToEntries([
      { id: 'user', role: 'user', content: 'Delegate a review', timestamp: '1' },
      {
        id: 'first',
        role: 'assistant',
        content: 'Awaiting approval.',
        timestamp: '2',
        event: { type: 'text', text: 'Awaiting approval.', assistantPhase: 'final' },
      },
      {
        id: 'done1',
        role: 'system',
        content: 'Complete',
        timestamp: '3',
        event: { type: 'turn_outcome', turnOutcome: 'completed' },
      },
      {
        id: 'report',
        role: 'assistant',
        content: 'Review finished.',
        timestamp: '4',
        event: { type: 'text', text: 'Review finished.' },
      },
      {
        id: 'done2',
        role: 'system',
        content: 'Complete',
        timestamp: '5',
        event: { type: 'turn_outcome', turnOutcome: 'completed' },
      },
    ]);
    expect(
      restored.find((entry) => entry.kind === 'assistant' && entry.content === 'Review finished.'),
    ).toMatchObject({ phase: 'final' });
  });
  it('restores segmented assistant output and persisted activity', () => {
    expect(
      chatMessagesToEntries([
        {
          id: 'progress-1',
          role: 'system',
          content: 'Checking the tests.',
          timestamp: '2026-07-14T10:00:00.000Z',
          event: {
            type: 'text',
            text: 'Checking the tests.',
            itemId: 'provider-message-1',
            assistantPhase: 'progress',
          },
        },
        {
          id: 'command-1',
          role: 'system',
          content: 'Ran pnpm test',
          timestamp: '2026-07-14T10:00:01.000Z',
          event: { type: 'command_exec', command: 'pnpm test', exitCode: 0 },
        },
        {
          id: 'final-1',
          role: 'assistant',
          content: 'The tests pass.',
          timestamp: '2026-07-14T10:00:02.000Z',
          event: {
            type: 'text',
            text: 'The tests pass.',
            itemId: 'provider-message-2',
            assistantPhase: 'final',
          },
        },
      ]),
    ).toMatchObject([
      {
        kind: 'assistant',
        content: 'Checking the tests.',
        id: 'progress-1',
        itemId: 'provider-message-1',
        phase: 'progress',
      },
      { kind: 'event', event: { type: 'command_exec', command: 'pnpm test', exitCode: 0 } },
      {
        kind: 'assistant',
        content: 'The tests pass.',
        id: 'final-1',
        itemId: 'provider-message-2',
        phase: 'final',
      },
    ]);
  });

  it('only restores Muse approvals and questions that belong to the live process', () => {
    const request = {
      id: 'first',
      sessionId: 'old',
      role: 'system' as const,
      content: 'Approval needed',
      timestamp: '2026-04-27T10:00:00.000Z',
      event: { type: 'approval_request' as const, approvalRequestId: '1' },
    };
    const history = [
      request,
      { ...request, id: 'second', event: { type: 'input_request' as const, inputRequestId: '2' } },
      { ...request, id: 'third', sessionId: 'current' },
    ];
    expect(chatMessagesToEntries(history, { provider: 'muse' })).toEqual([]);
    expect(
      chatMessagesToEntries(history, { provider: 'muse', liveSessionId: 'current' }),
    ).toMatchObject([{ kind: 'event', event: { sessionId: 'current', approvalRequestId: '1' } }]);
  });

  it('does not restore approval and input cards after their requests were resolved', () => {
    expect(
      chatMessagesToEntries([
        {
          id: 'approval',
          role: 'system',
          content: 'Approval needed',
          timestamp: '2026-04-27T10:00:00.000Z',
          event: { type: 'approval_request', approvalRequestId: 7 },
        },
        {
          id: 'input',
          role: 'system',
          content: 'Input needed',
          timestamp: '2026-04-27T10:00:01.000Z',
          event: { type: 'input_request', inputRequestId: 'question-1' },
        },
        {
          id: 'approval-resolved',
          role: 'system',
          content: 'Request resolved',
          timestamp: '2026-04-27T10:00:02.000Z',
          event: { type: 'request_resolved', resolvedRequestId: 7 },
        },
        {
          id: 'input-resolved',
          role: 'system',
          content: 'Request resolved',
          timestamp: '2026-04-27T10:00:03.000Z',
          event: { type: 'request_resolved', resolvedRequestId: 'question-1' },
        },
      ]),
    ).toMatchObject([]);
  });

  it('resolves approval and input requests only within the originating session', () => {
    const entries = chatMessagesToEntries([
      {
        id: 'approval-a',
        role: 'system',
        content: 'Approval needed',
        timestamp: '2026-04-27T10:00:00.000Z',
        sessionId: 'session-a',
        event: { type: 'approval_request', approvalRequestId: 7 },
      },
      {
        id: 'approval-b',
        role: 'system',
        content: 'Approval needed in another session',
        timestamp: '2026-04-27T10:00:01.000Z',
        sessionId: 'session-b',
        event: { type: 'approval_request', approvalRequestId: 7 },
      },
      {
        id: 'resolved-a',
        role: 'system',
        content: 'Request resolved',
        timestamp: '2026-04-27T10:00:02.000Z',
        sessionId: 'session-a',
        event: { type: 'request_resolved', resolvedRequestId: 7 },
      },
    ]);

    expect(entries).toMatchObject([
      {
        kind: 'event',
        event: { type: 'approval_request', approvalRequestId: 7, sessionId: 'session-b' },
      },
    ]);
  });

  it('reconstructs follow-up delivery state by request ID across event ordering and transitions', () => {
    const entries = chatMessagesToEntries([
      {
        id: 'delivery-queued',
        role: 'system',
        content: 'Follow-up queued',
        timestamp: '2026-08-20T10:00:00.000Z',
        sessionId: 'session-1',
        event: {
          type: 'follow_up_delivery',
          followUpRequestId: 'request-1',
          followUpIntent: 'queue',
          followUpStatus: 'queued',
          followUpQueueDepth: 1,
        },
      },
      {
        id: 'request-1',
        role: 'user',
        content: 'Add a summary after the current task',
        timestamp: '2026-08-20T10:00:01.000Z',
        sessionId: 'session-1',
      },
      {
        id: 'delivery-failed',
        role: 'system',
        content: 'Follow-up rejected',
        timestamp: '2026-08-20T10:00:02.000Z',
        sessionId: 'session-1',
        event: {
          type: 'follow_up_delivery',
          followUpRequestId: 'request-1',
          followUpIntent: 'queue',
          followUpStatus: 'failed',
          followUpQueueDepth: 0,
          followUpError: 'The provider rejected the request.',
        },
      },
    ]);

    expect(entries).toMatchObject([
      {
        kind: 'user',
        id: 'request-1',
        requestId: 'request-1',
        content: 'Add a summary after the current task',
        delivery: 'failed',
        deliveryIntent: 'queue',
        deliveryError: 'The provider rejected the request.',
        attachments: undefined,
      },
    ]);
  });

  it('restores explicit failed follow-up results saved on the user row', () => {
    expect(
      chatMessagesToEntries([
        {
          id: 'request-local-failure',
          role: 'user',
          content: 'Explain the current output',
          timestamp: '2026-08-20T10:00:00.000Z',
          sessionId: 'session-1',
          event: {
            type: 'follow_up_delivery',
            followUpRequestId: 'request-local-failure',
            followUpIntent: 'guide',
            followUpStatus: 'failed',
            followUpQueueDepth: 0,
            followUpError: 'Session no longer exists.',
          },
        },
      ]),
    ).toMatchObject([
      {
        kind: 'user',
        id: 'request-local-failure',
        requestId: 'request-local-failure',
        content: 'Explain the current output',
        delivery: 'failed',
        deliveryIntent: 'guide',
        deliveryError: 'Session no longer exists.',
        attachments: undefined,
      },
    ]);
  });

  it('restores persisted thinking events as coalescing reasoning entries', () => {
    expect(
      chatMessagesToEntries([
        {
          id: 'think-1',
          role: 'system',
          content: 'thinking',
          timestamp: '2026-07-14T10:00:00.000Z',
          event: { type: 'thinking', text: 'First, check the config.' },
        },
        {
          id: 'think-2',
          role: 'system',
          content: 'thinking',
          timestamp: '2026-07-14T10:00:01.000Z',
          event: { type: 'thinking', text: ' It points at staging.' },
        },
        {
          id: 'command-1',
          role: 'system',
          content: 'Ran pnpm test',
          timestamp: '2026-07-14T10:00:02.000Z',
          event: { type: 'command_exec', command: 'pnpm test', exitCode: 0 },
        },
      ]),
    ).toMatchObject([
      { kind: 'thinking', content: 'First, check the config. It points at staging.' },
      { kind: 'event', event: { type: 'command_exec', command: 'pnpm test', exitCode: 0 } },
    ]);
  });

  it('keeps legacy flattened assistant history readable', () => {
    expect(
      chatMessagesToEntries([
        {
          id: 'legacy-1',
          role: 'assistant',
          content: 'Existing flattened output',
          timestamp: '2026-07-14T10:00:00.000Z',
        },
      ]),
    ).toMatchObject([{ kind: 'assistant', content: 'Existing flattened output', id: 'legacy-1' }]);
  });

  it('restores the latest intent revision and removes resolved questions', () => {
    const question = {
      protocolVersion: 1 as const,
      id: 'question-1',
      kind: 'question' as const,
      revision: 1,
      scope: { threadId: 'thread-1' },
      lifecycle: 'pending' as const,
      presentation: { collapsed: false, hidden: false },
      payload: {
        questions: [
          {
            id: 'target',
            kind: 'single_choice' as const,
            question: 'Where should this ship?',
            required: true,
            allowCancel: false,
            options: [{ id: 'preview', label: 'Preview', value: 'preview' }],
          },
        ],
      },
      createdAt: '2026-08-19T10:00:00.000Z',
      updatedAt: '2026-08-19T10:00:00.000Z',
    };
    const entries = chatMessagesToEntries([
      {
        id: 'question-created',
        role: 'system',
        content: 'Question',
        timestamp: question.createdAt,
        event: { type: 'agent_ui_intent', agentUIIntent: question },
      },
      {
        id: 'question-updated',
        role: 'system',
        content: 'Question updated',
        timestamp: question.createdAt,
        event: {
          type: 'agent_ui_intent',
          agentUIIntent: {
            ...question,
            revision: 2,
            presentation: { collapsed: true, hidden: false },
          },
        },
      },
      {
        id: 'question-resolved',
        role: 'system',
        content: 'Question resolved',
        timestamp: question.createdAt,
        event: { type: 'agent_ui_intent_resolved', agentUIIntentId: question.id },
      },
    ]);

    expect(entries).toMatchObject([]);
  });

  it('keeps subagent work at its original chronological position while updating its lifecycle', () => {
    const entries = chatMessagesToEntries([
      {
        id: 'user-1',
        role: 'user',
        content: 'Review the layout.',
        timestamp: '2026-08-07T10:00:00.000Z',
      },
      {
        id: 'agent-started',
        role: 'system',
        content: 'Subagent started',
        timestamp: '2026-08-07T10:00:01.000Z',
        event: {
          type: 'subagent_update',
          subagent: {
            id: 'subagent-1',
            kind: 'tool_call',
            tool: 'spawnAgent',
            status: 'inProgress',
            receiverThreadIds: ['thread-1'],
            agents: [{ threadId: 'thread-1', status: 'running' }],
          },
        },
      },
      {
        id: 'command-1',
        role: 'system',
        content: 'Read the file',
        timestamp: '2026-08-07T10:00:02.000Z',
        event: { type: 'command_exec', command: 'cat src/App.tsx', exitCode: 0 },
      },
      {
        id: 'agent-completed',
        role: 'system',
        content: 'Subagent completed',
        timestamp: '2026-08-07T10:00:03.000Z',
        event: {
          type: 'subagent_update',
          subagent: {
            id: 'subagent-1',
            kind: 'tool_call',
            tool: 'spawnAgent',
            status: 'completed',
            receiverThreadIds: ['thread-1'],
            agents: [
              { threadId: 'thread-1', status: 'completed', message: 'Layout audit complete.' },
            ],
          },
        },
      },
    ]);

    expect(entries).toHaveLength(3);
    expect(entries[1]).toMatchObject({
      kind: 'event',
      event: {
        type: 'subagent_update',
        subagent: { id: 'subagent-1', status: 'completed' },
      },
    });
    expect(entries[2]).toMatchObject({ kind: 'event', event: { type: 'command_exec' } });
  });

  it('drops persisted file_read rows — a dead renderer surface (H14)', () => {
    const entries = chatMessagesToEntries([
      {
        id: 'user-1',
        role: 'user',
        content: 'Check the config',
        timestamp: '2026-08-07T10:00:00.000Z',
      },
      {
        id: 'read-1',
        role: 'system',
        content: 'Read config',
        timestamp: '2026-08-07T10:00:01.000Z',
        event: { type: 'file_read', filePath: 'config.ts' },
      },
    ]);

    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ kind: 'user' });
  });

  it('reconstructs persisted thinking rows as coalescing thinking entries (H11)', () => {
    const entries = chatMessagesToEntries([
      {
        id: 'user-1',
        role: 'user',
        content: 'Think out loud',
        timestamp: '2026-08-07T10:00:00.000Z',
      },
      {
        id: 'think-1',
        role: 'system',
        content: 'First, check the config.',
        timestamp: '2026-08-07T10:00:01.000Z',
        event: { type: 'thinking', text: 'First, check the config.' },
      },
      {
        id: 'think-2',
        role: 'system',
        content: ' It points at staging.',
        timestamp: '2026-08-07T10:00:02.000Z',
        event: { type: 'thinking', text: ' It points at staging.' },
      },
    ]);

    expect(entries).toHaveLength(2);
    expect(entries[1]).toMatchObject({
      kind: 'thinking',
      content: 'First, check the config. It points at staging.',
    });
  });
});

describe('planIntentToSnapshot', () => {
  it('keeps legacy prompt context compatible with richer plan statuses', () => {
    expect(
      planIntentToSnapshot({
        protocolVersion: 1,
        id: 'plan-1',
        kind: 'plan',
        revision: 1,
        scope: { threadId: 'thread-1' },
        lifecycle: 'presented',
        presentation: { collapsed: false, hidden: false },
        payload: {
          planId: 'plan-1',
          title: 'Plan',
          lifecycle: 'active',
          phases: [],
          steps: [
            { id: 'todo', title: 'Todo', status: 'todo' },
            { id: 'blocked', title: 'Blocked', status: 'blocked' },
            { id: 'done', title: 'Done', status: 'done' },
          ],
        },
        createdAt: '2026-08-19T10:00:00.000Z',
        updatedAt: '2026-08-19T10:01:00.000Z',
      }),
    ).toMatchObject({
      steps: [
        { step: 'Todo', status: 'pending' },
        { step: 'Blocked', status: 'in_progress' },
        { step: 'Done', status: 'completed' },
      ],
    });
  });
});

describe('threadBelongsToWorkspace', () => {
  it('matches only the active workspace', () => {
    expect(threadBelongsToWorkspace({ workspaceId: 'workspace-a' }, 'workspace-a')).toBe(true);
    expect(threadBelongsToWorkspace({ workspaceId: 'workspace-b' }, 'workspace-a')).toBe(false);
  });

  it('keeps global and workspace-owned threads separate', () => {
    expect(threadBelongsToWorkspace({}, null)).toBe(true);
    expect(threadBelongsToWorkspace({}, 'workspace-a')).toBe(false);
    expect(threadBelongsToWorkspace({ workspaceId: 'workspace-a' }, null)).toBe(false);
  });
});

describe('threadBelongsToChatList', () => {
  it('rejects threads from another workspace even when they are still receiving updates', () => {
    expect(
      threadBelongsToChatList(
        {
          workspaceId: 'readingbridge',
          personaId: 'coder',
        },
        {
          workspaceId: 'mezair',
          personaId: 'coder',
          layout: 'classic',
        },
      ),
    ).toBe(false);
  });

  it('keeps classic and work-item thread lists separate within a workspace', () => {
    const classicScope = {
      workspaceId: 'mezair',
      personaId: 'coder',
      layout: 'classic' as const,
    };
    const workItemScope = { ...classicScope, layout: 'workitems' as const };

    expect(
      threadBelongsToChatList({ workspaceId: 'mezair', personaId: 'coder' }, classicScope),
    ).toBe(true);
    expect(
      threadBelongsToChatList({ workspaceId: 'mezair', personaId: 'architect' }, classicScope),
    ).toBe(true);
    expect(
      threadBelongsToChatList(
        {
          workspaceId: 'mezair',
          personaId: 'coder',
          workItemId: 'ANV-1',
        },
        classicScope,
      ),
    ).toBe(false);
    expect(
      threadBelongsToChatList(
        {
          workspaceId: 'mezair',
          personaId: 'architect',
          workItemId: 'ANV-1',
        },
        workItemScope,
      ),
    ).toBe(true);
  });
});

describe('upsertThreadForChatList', () => {
  it('does not leak a background update into the visible workspace thread list', () => {
    const visibleThread = buildThread({
      id: 'mezair-thread',
      workspaceId: 'mezair',
      title: 'Mezair work',
    });
    const readingBridgeThread = buildThread({
      id: 'readingbridge-thread',
      workspaceId: 'readingbridge',
      title: 'ReadingBridge work',
    });
    const current = [visibleThread];

    const next = upsertThreadForChatList(current, readingBridgeThread, {
      workspaceId: 'mezair',
      personaId: 'coder',
      layout: 'classic',
    });

    expect(next).toBe(current);
    expect(next.map((thread) => thread.id)).toEqual(['mezair-thread']);
  });
});

function buildThread(overrides: Partial<ChatThread> = {}): ChatThread {
  return {
    id: 'thread-1',
    personaId: 'coder',
    title: 'Thread',
    repoIds: [],
    createdAt: '2026-07-25T08:00:00.000Z',
    updatedAt: '2026-07-25T08:00:00.000Z',
    messageCount: 0,
    attentionState: 'idle',
    ...overrides,
  };
}

it('keeps a repo-less conversation scoped when repositories finish indexing', () => {
  expect(threadHasStarted(buildThread(), false)).toBe(false);
  expect(threadHasStarted(buildThread({ checkoutLocked: true }), false)).toBe(true);
  expect(threadHasStarted(buildThread(), true)).toBe(true);
  expect(threadHasStarted(buildThread({ messageCount: 2 }), false)).toBe(true);
  expect(threadHasStarted(buildThread({ providerThreadId: 'resume-me' }), false)).toBe(true);
});

describe('saved answer receipt', () => {
  it('restores one answered question at its original position with the saved answer', () => {
    const timestamp = '2026-10-18T16:00:00.000Z';
    const question: AgentUIQuestionIntent = {
      protocolVersion: 1,
      id: 'saved-question',
      kind: 'question',
      revision: 1,
      scope: { threadId: 'thread-1' },
      lifecycle: 'pending',
      presentation: { collapsed: false, hidden: false },
      createdAt: timestamp,
      updatedAt: timestamp,
      payload: {
        questions: [
          { id: 'layout', kind: 'yes_no', question: 'Compact?', required: true, allowCancel: true },
        ],
      },
    };
    const entries = chatMessagesToEntries([
      {
        id: 'q1',
        role: 'system',
        content: 'Question',
        timestamp,
        event: { type: 'agent_ui_intent', agentUIIntent: question },
      },
      {
        id: 'q2',
        role: 'system',
        content: 'Answered',
        timestamp,
        event: {
          type: 'agent_ui_intent',
          agentUIIntent: {
            ...question,
            revision: 2,
            lifecycle: 'resolved',
            payload: {
              ...question.payload,
              response: { action: 'submit', answers: { layout: false } },
            },
          },
        },
      },
    ]);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      kind: 'event',
      event: {
        agentUIIntent: {
          lifecycle: 'resolved',
          payload: { response: { answers: { layout: false } } },
        },
      },
    });
  });
});

describe('queued follow-up ordering', () => {
  it('promotes an accepted queued prompt after the preceding response only once', () => {
    const entries = [
      { kind: 'user' as const, id: 'original', content: 'Build it' },
      {
        kind: 'user' as const,
        id: 'queued',
        requestId: 'queued',
        content: 'Review it',
        delivery: 'queued' as const,
        deliveryIntent: 'queue' as const,
      },
      { kind: 'assistant' as const, content: 'Built.', phase: 'final' as const },
    ];
    const delivered = updateFollowUpEntry(entries, 'queued', { delivery: 'delivered' });
    expect(
      delivered.map((entry) =>
        entry.kind === 'user' ? entry.id : entry.kind === 'assistant' ? entry.content : entry.kind,
      ),
    ).toEqual(['original', 'Built.', 'queued']);
    const responding = [...delivered, { kind: 'assistant' as const, content: 'Reviewing.' }];
    expect(updateFollowUpEntry(responding, 'queued', { delivery: 'delivered' })).toEqual(
      responding,
    );
  });

  it('resolves the executing answer across an unaccepted prompt', () => {
    const entries = resolveCompletedAssistantEntries([
      { kind: 'user', content: 'Build it' },
      { kind: 'assistant', content: 'Built.' },
      { kind: 'user', content: 'Review later', delivery: 'queued', deliveryIntent: 'queue' },
    ]);
    expect(entries[1]).toMatchObject({ phase: 'final' });
  });

  it('keeps waiting follow-ups behind the first prompt when the queue drains', () => {
    const queued = (id: string) => ({
      kind: 'user' as const,
      id,
      requestId: id,
      content: id,
      delivery: 'queued' as const,
      deliveryIntent: 'queue' as const,
    });
    const entries = [
      { kind: 'user' as const, id: 'original', content: 'Build it' },
      queued('first'),
      queued('second'),
      { kind: 'assistant' as const, id: 'answer', content: 'Built.' },
    ];
    const delivered = updateFollowUpEntry(entries, 'first', { delivery: 'delivered' });
    expect(delivered.map((entry) => ('id' in entry ? entry.id : undefined))).toEqual([
      'original',
      'answer',
      'first',
      'second',
    ]);
    expect(delivered.at(-1)).toMatchObject({ id: 'second', delivery: 'queued' });
  });

  it('reconstructs the same delivery boundary from saved receipts', () => {
    const entries = chatMessagesToEntries([
      { id: 'original', role: 'user', content: 'Build it', timestamp: '2026-10-21T10:00:00Z' },
      { id: 'next', role: 'user', content: 'Review it', timestamp: '2026-10-21T10:00:01Z' },
      {
        id: 'queued',
        role: 'system',
        content: '',
        timestamp: '2026-10-21T10:00:02Z',
        event: {
          type: 'follow_up_delivery',
          followUpRequestId: 'next',
          followUpIntent: 'queue',
          followUpStatus: 'queued',
        },
      },
      { id: 'answer', role: 'assistant', content: 'Built.', timestamp: '2026-10-21T10:00:03Z' },
      {
        id: 'outcome',
        role: 'system',
        content: '',
        timestamp: '2026-10-21T10:00:04Z',
        event: { type: 'turn_outcome', turnOutcome: 'completed' },
      },
      {
        id: 'delivered',
        role: 'system',
        content: '',
        timestamp: '2026-10-21T10:00:05Z',
        event: {
          type: 'follow_up_delivery',
          followUpRequestId: 'next',
          followUpIntent: 'queue',
          followUpStatus: 'delivered',
        },
      },
    ]);
    expect(entries.map((entry) => (entry.kind === 'user' ? entry.id : entry.kind))).toEqual([
      'original',
      'assistant',
      'event',
      'next',
    ]);
    expect(entries[1]).toMatchObject({ content: 'Built.', phase: 'final' });
  });

  it('starts a queued turn at delivery when the initial queue receipt is missing', () => {
    const entries = chatMessagesToEntries([
      { id: 'first', role: 'user', content: 'Build it', timestamp: '1' },
      { id: 'next', role: 'user', content: 'Review it', timestamp: '2' },
      { id: 'answer', role: 'assistant', content: 'Built.', timestamp: '3' },
      {
        id: 'delivered',
        role: 'system',
        content: '',
        timestamp: '4',
        event: {
          type: 'follow_up_delivery',
          followUpRequestId: 'next',
          followUpIntent: 'queue',
          followUpStatus: 'delivered',
        },
      },
      { id: 'review', role: 'assistant', content: 'Reviewed.', timestamp: '5' },
    ]);
    expect(entries.map((entry) => ('id' in entry ? entry.id : undefined))).toEqual([
      'first',
      'answer',
      'next',
      'review',
    ]);
  });
});

describe('queued turn timing', () => {
  it('retains the authoritative delivery start time when hydrating queued messages', () => {
    const entries = chatMessagesToEntries([
      { id: 'queued', role: 'user', content: 'Follow-up', timestamp: '2026-11-07T10:00:00Z' },
      {
        id: 'delivered',
        role: 'system',
        content: '',
        timestamp: '2026-11-07T10:02:01Z',
        event: {
          type: 'follow_up_delivery',
          followUpRequestId: 'queued',
          followUpIntent: 'queue',
          followUpStatus: 'delivered',
          followUpStartedAt: '2026-11-07T10:02:00Z',
        },
      },
    ]);
    expect(entries.find((entry) => entry.kind === 'user')?.timestamp).toBe('2026-11-07T10:02:00Z');
  });
});

it('retires a restored session when the selected provider changes on another thread', () => {
  const session = {
    id: 'old',
    repoId: 'repo',
    personaId: 'coder',
    provider: 'codex',
    status: 'ready',
    startedAt: '1',
  } as const;
  expect(reusableChatSession(session, ['repo'], 'coder', 'codex')).toBe(session);
  expect(reusableChatSession(session, ['repo'], 'coder', 'claude')).toBeNull();
  expect(reusableChatSession(session, ['other'], 'coder', 'codex')).toBeNull();
  expect(reusableChatSession(session, ['repo'], 'reader', 'codex')).toBeNull();
  expect(
    reusableChatSession({ ...session, status: 'error' }, ['repo'], 'coder', 'codex'),
  ).toBeNull();
});

it('keeps an Opus launch bound to the submitted thread after navigation', () => {
  const source = {
    id: 'source',
    workspaceId: 'workspace',
    personaId: 'coder',
    repoIds: ['repo'],
    modelSelection: { provider: 'claude', model: 'opus' },
  } as ChatThread;
  const other = { ...source, id: 'other' };
  const finish = (...threads: ChatThread[]) =>
    canFinishBackgroundStart(source, threads, 'claude', 'opus');
  expect(finish(other, source)).toBe(true);
  expect(finish(other)).toBe(false);
  expect(finish({ ...source, modelSelection: { provider: 'codex' } })).toBe(false);
  expect(finish({ ...source, modelSelection: { provider: 'claude', model: 'sonnet' } })).toBe(
    false,
  );
  expect(finish({ ...source, repoIds: ['other'] })).toBe(false);
  expect(finish({ ...source, workspaceId: 'other' })).toBe(false);
});

it('restores a pending prompt before its fast reply exactly once', () => {
  const prompt = {
    id: 'u',
    role: 'user' as const,
    content: 'Hi',
    timestamp: '2026-12-26T16:00:00Z',
  };
  const reply = {
    id: 'a',
    role: 'assistant' as const,
    content: 'Hello',
    timestamp: '2026-12-26T16:00:01Z',
  };
  expect(mergePendingFirstMessage([reply], prompt)).toEqual([prompt, reply]);
  expect(mergePendingFirstMessage([prompt, reply], prompt)).toEqual([prompt, reply]);
});
