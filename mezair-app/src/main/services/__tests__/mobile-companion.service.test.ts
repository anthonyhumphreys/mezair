import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { app } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ChatMessage,
  ChatThread,
  CodexSession,
  MobileOverview,
} from '../../../shared/types.js';
import {
  createChatSession,
  createChatThread,
  deleteChatThread,
  getChatThread,
  getChatThreadAccessCeiling,
  getChatThreadAccessLimit,
  getWorkspaceAccessLimit,
  hasDesktopReportedAccess,
  getChatThreadProviderBinding,
  loadConversationHistory,
  saveChatEntry,
  updateChatThread,
} from '../chat-persistence.service.js';
import {
  followUpTurn,
  getCodexSession,
  listActiveCodexSessions,
  listPendingApprovalRequests,
  resolveApproval,
  sendMessage,
  startSession,
  stopSessionAndWait,
} from '../codex-session.service.js';
import { AntigravityModelError } from '../acp-models.js';
import { listCompanionProviders } from '../local-agent-providers.service.js';
import { getSettings } from '../settings.service.js';
import { getWorkspace } from '../workspace.service.js';

const desktopWindow = vi.hoisted(() => ({ send: vi.fn(), getURL: () => '' }));
vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/mezair-mobile-companion-test-user-data') },
  BrowserWindow: { getAllWindows: () => [{ webContents: desktopWindow }] },
}));

const dbMock = vi.hoisted(() => ({ prepare: null as null | ((sql: string) => unknown) }));
vi.mock('../../db/database.js', () => ({
  getDb: () => {
    if (!dbMock.prepare) throw new Error('Database should not be used by workflow digest tests');
    return { prepare: dbMock.prepare };
  },
}));

vi.mock('../local-agent-providers.service.js', () => ({
  listCompanionProviders: vi.fn(() => []),
  resolveCompanionProvider: vi.fn((requested?: string) => requested ?? 'codex'),
}));

vi.mock('../change-review.service.js', () => ({
  resolveReviewRepairPaths: vi.fn(() => undefined),
}));

vi.mock('../settings.service.js', () => ({
  getSettings: vi.fn(() => ({})),
}));

vi.mock('../workspace.service.js', () => ({
  getWorkspace: vi.fn(),
  listWorkspaces: vi.fn(() => []),
}));

vi.mock('../companion-events.service.js', () => ({
  emitCompanionEvent: vi.fn(),
  onCompanionEvent: vi.fn(() => () => undefined),
}));

vi.mock('../codex-session.service.js', () => ({
  resolvePersonaCodexPolicy: vi.fn((mode: string) => ({
    sandbox: mode === 'read-only' ? 'read-only' : 'workspace-write',
  })),
  assertCodexSessionScope: vi.fn(),
  followUpTurn: vi.fn(async () => ({ status: 'queued' })),
  getCodexSession: vi.fn(),
  getCodexSessionModel: vi.fn(() => null),
  hasActiveThreadSession: vi.fn(() => false),
  interruptTurn: vi.fn(),
  listActiveCodexSessions: vi.fn(() => []),
  listPendingApprovalRequests: vi.fn(() => []),
  resolveApproval: vi.fn(),
  sendMessage: vi.fn(),
  startSession: vi.fn(),
  stopSessionAndWait: vi.fn(),
}));

vi.mock('../chat-persistence.service.js', () => ({
  createChatSession: vi.fn(),
  createChatThread: vi.fn(),
  deleteChatThread: vi.fn(),
  getChatThread: vi.fn(),
  getChatThreadAccessCeiling: vi.fn(() => 'on-request'),
  getChatThreadAccessLimit: vi.fn(),
  getWorkspaceAccessLimit: vi.fn(),
  hasDesktopReportedAccess: vi.fn(() => true),
  getChatThreadProviderBinding: vi.fn(() => null),
  loadConversationHistory: vi.fn(() => []),
  saveChatEntry: vi.fn(),
  updateChatThread: vi.fn(),
}));

import {
  buildMobileWorkQueue,
  buildWorkflowDigest,
  getMeshCompanionOverview,
  listMeshCompanionChatThreads,
  readMeshCompanionThreadHistory,
  resolveMeshCompanionFileMentions,
  resolveMeshCompanionApproval,
  resolveMobileActiveWorkspace,
  sendMeshCompanionMessage,
  startMeshCompanionWorkflow,
  startMobileWorkflow,
} from '../mobile-companion.service.js';

const workspace = {
  id: 'ws-1',
  name: 'Launch Control',
  syncSelected: false,
  createdAt: '2026-05-26T10:00:00.000Z',
  updatedAt: '2026-05-26T10:00:00.000Z',
  repos: [
    {
      id: 'repo-1',
      name: 'mezair',
      path: '/tmp/mezair',
      defaultBranch: 'main',
      languages: [],
      status: 'indexed',
      fileCount: 42,
      branchCount: 3,
    },
  ],
} as NonNullable<MobileOverview['activeWorkspace']>;

describe('mobile companion workspace selection', () => {
  const getWorkspaceMock = vi.mocked(getWorkspace);

  it('keeps an explicit mobile selection ahead of the Mac workspace', () => {
    getWorkspaceMock.mockImplementation((workspaceId) => ({
      ...workspace,
      id: workspaceId,
      name: workspaceId,
    }));

    expect(
      resolveMobileActiveWorkspace('mobile-workspace', 'mac-workspace', [], [], 'launch-workspace')
        ?.id,
    ).toBe('mobile-workspace');
  });

  it('follows the Mac active workspace ahead of stale window and session state', () => {
    getWorkspaceMock.mockImplementation((workspaceId) => ({
      ...workspace,
      id: workspaceId,
      name: workspaceId,
    }));

    expect(
      resolveMobileActiveWorkspace(
        undefined,
        'mac-workspace',
        [],
        ['session-workspace'],
        'launch-workspace',
      )?.id,
    ).toBe('mac-workspace');
  });

  it('fails closed for a deleted explicit Mesh workspace instead of falling back to the active workspace', () => {
    getWorkspaceMock.mockClear();
    vi.mocked(getSettings).mockReturnValue({
      activeWorkspaceId: 'workspace-b',
    } as ReturnType<typeof getSettings>);
    getWorkspaceMock.mockImplementation((workspaceId) => {
      if (workspaceId === 'workspace-b') {
        return { ...workspace, id: 'workspace-b', name: 'Workspace B' };
      }
      throw new Error('Workspace is missing.');
    });

    expect(() => getMeshCompanionOverview('deleted-workspace-a')).toThrow(
      'The requested Mesh workspace is unavailable.',
    );
    expect(getWorkspaceMock).toHaveBeenCalledTimes(1);
    expect(getWorkspaceMock).toHaveBeenCalledWith('deleted-workspace-a');
  });
});

describe('Mesh file mention snapshots', () => {
  let userDataDirectory: string;
  let repositoryDirectory: string;
  let temporaryDirectory: string;

  beforeEach(() => {
    temporaryDirectory = mkdtempSync(path.join(tmpdir(), 'mezair-mesh-mentions-'));
    userDataDirectory = path.join(temporaryDirectory, 'user-data');
    repositoryDirectory = path.join(temporaryDirectory, 'repository');
    mkdirSync(userDataDirectory);
    mkdirSync(repositoryDirectory);
    vi.mocked(app.getPath).mockReturnValue(userDataDirectory);
    vi.mocked(getWorkspace).mockImplementation((workspaceId) => ({
      ...workspace,
      id: workspaceId,
      repos: [{ ...workspace.repos[0], path: repositoryDirectory }],
    }));
  });

  afterEach(() => {
    rmSync(temporaryDirectory, { recursive: true, force: true });
    vi.mocked(app.getPath).mockReturnValue('/tmp/mezair-mobile-companion-test-user-data');
  });

  it('keeps the originally selected bytes when the workspace path is replaced by an outside symlink', () => {
    const selectedPath = path.join(repositoryDirectory, 'selected.ts');
    const outsidePath = path.join(temporaryDirectory, 'outside-secret.ts');
    writeFileSync(selectedPath, 'original selected content');
    writeFileSync(outsidePath, 'outside replacement content');

    const [attachment] = resolveMeshCompanionFileMentions(
      'workspace-1',
      ['repo-1'],
      [{ repoId: 'repo-1', relativePath: 'selected.ts' }],
    );
    expect(attachment?.path).not.toBe(selectedPath);

    rmSync(selectedPath);
    symlinkSync(outsidePath, selectedPath);

    expect(readFileSync(attachment!.path!, 'utf8')).toBe('original selected content');
    expect(readFileSync(attachment!.path!, 'utf8')).not.toContain('outside replacement content');
  });

  it('removes snapshots already made when a later mention fails repository containment', () => {
    const firstPath = path.join(repositoryDirectory, 'first.txt');
    const outsidePath = path.join(temporaryDirectory, 'outside.txt');
    const outsideLink = path.join(repositoryDirectory, 'outside-link.txt');
    writeFileSync(firstPath, 'safe content');
    writeFileSync(outsidePath, 'outside content');
    symlinkSync(outsidePath, outsideLink);

    expect(() =>
      resolveMeshCompanionFileMentions(
        'workspace-1',
        ['repo-1'],
        [
          { repoId: 'repo-1', relativePath: 'first.txt' },
          { repoId: 'repo-1', relativePath: 'outside-link.txt' },
        ],
      ),
    ).toThrow('Mesh file mention resolves outside its repository.');

    const snapshotDirectory = path.join(
      userDataDirectory,
      'chat-attachments',
      '.mesh-file-mentions',
    );
    expect(readdirSync(snapshotDirectory)).toEqual([]);
  });
});

describe('mesh companion history projection', () => {
  it('keeps conversation text and safe activity hints within the iPhone socket limit', () => {
    const base = { timestamp: '2026-05-26T10:00:00.000Z', role: 'system' } as const;
    const content = 'Long reply'.repeat(1000);
    vi.mocked(loadConversationHistory).mockReturnValue([
      ...Array.from({ length: 210 }, (_, i) => ({
        ...base,
        id: String(i),
        content: 'x'.repeat(2500),
        event: { type: 'command_exec' as const, exitCode: 1, command: '/private/path' },
      })),
      {
        ...base,
        id: 'tool',
        content: 'Tool failed',
        event: { type: 'tool_call', toolStatus: 'failed', toolInput: { path: '/private/path' } },
      },
      { ...base, id: 'reply', role: 'assistant', content },
      {
        ...base,
        id: 'ok',
        content: 'turn_outcome',
        event: { type: 'turn_outcome', turnOutcome: 'completed' },
      },
      {
        ...base,
        id: 'failed',
        content: 'turn_outcome',
        event: {
          type: 'turn_outcome',
          turnOutcome: 'failed',
          turnFailure: 'muse-quota',
          errorMessage: 'private',
        },
      },
    ]);
    const rows = readMeshCompanionThreadHistory('thread-1');
    expect(rows[0].event).toEqual({ type: 'command_exec', exitCode: 1 });
    expect(rows.at(-3)?.event).toEqual({ type: 'tool_call', toolStatus: 'failed' });
    expect(rows.at(-2)?.content).toBe(content);
    expect(rows.at(-1)?.event).toEqual({
      type: 'turn_outcome',
      turnOutcome: 'failed',
      turnFailure: 'muse-quota',
    });
    expect(Buffer.from(JSON.stringify(rows)).toString('base64').length).toBeLessThan(512 * 1024);
  });

  it('exposes only the mobile queue id and final status for Mesh reconciliation', () => {
    const requestId = 'mobile:02c8629f-32d7-49e2-a72f-cbe6f897c88f';
    vi.mocked(loadConversationHistory).mockReturnValue(
      [requestId, 'desktop-only'].map((followUpRequestId) => ({
        id: 'event',
        timestamp: 'now',
        role: 'system',
        content: '/private/path',
        event: {
          type: 'follow_up_delivery',
          followUpRequestId,
          followUpStatus: 'failed',
          followUpError: 'secret provider diagnostic',
        },
      })),
    );
    expect(readMeshCompanionThreadHistory('thread-1')).toEqual([
      {
        id: 'event',
        timestamp: 'now',
        role: 'system',
        content: '',
        event: {
          type: 'follow_up_delivery',
          followUpRequestId: requestId,
          followUpStatus: 'failed',
        },
      },
    ]);
  });

  it('does not expose host paths through event, repo, citation, or attachment metadata', () => {
    vi.mocked(loadConversationHistory).mockReturnValue([
      {
        id: 'message-1',
        role: 'assistant',
        content: 'Here is the result.',
        timestamp: '2026-05-26T10:00:00.000Z',
        event: { type: 'file_read', filePath: '/Users/anthony/private/repo/file.ts' },
        repoContext: '/Users/anthony/private/repo',
        citations: [{ filePath: '/Users/anthony/private/repo/file.ts', lineStart: 4 }],
        attachments: [
          {
            id: 'attachment-1',
            name: 'notes.txt',
            mimeType: 'text/plain',
            size: 5,
            path: '/Users/anthony/private/attachment.txt',
          },
        ],
      } as ChatMessage,
    ]);

    const [message] = readMeshCompanionThreadHistory('thread-1');

    expect(message).toMatchObject({
      content: 'Here is the result.',
      citations: [{ filePath: 'file.ts', lineStart: 4 }],
      attachments: [{ id: 'attachment-1', name: 'notes.txt', mimeType: 'text/plain', size: 5 }],
    });
    expect(message).not.toHaveProperty('event');
    expect(message).not.toHaveProperty('repoContext');
    expect(JSON.stringify(message)).not.toContain('/Users/anthony');
  });
});

describe('mobile companion workflow digest', () => {
  it('marks an unselected workspace as unconfigured', () => {
    const digest = buildWorkflowDigest(undefined, [], [], []);

    expect(digest.health).toBe('unconfigured');
    expect(digest.headline).toBe('No active workspace');
    expect(digest.counts.workspaceRepos).toBe(0);
  });

  it('prioritises pending approvals over busy sessions', () => {
    const digest = buildWorkflowDigest(
      workspace,
      [
        {
          id: 'session-1',
          personaId: 'coder',
          status: 'busy',
          startedAt: '2026-05-26T10:00:00.000Z',
        },
      ],
      [
        {
          sessionId: 'session-1',
          requestKey: 'approval-1',
          requestId: 'approval-1',
          kind: 'command',
          createdAt: '2026-05-26T10:01:00.000Z',
        },
      ],
      [],
    );

    expect(digest.health).toBe('needs-approval');
    expect(digest.counts.pendingApprovals).toBe(1);
    expect(digest.counts.busySessions).toBe(1);
  });

  it('reports busy and idle workspace states for remote launch surfaces', () => {
    const busyDigest = buildWorkflowDigest(
      workspace,
      [
        {
          id: 'session-1',
          personaId: 'coder',
          status: 'busy',
          startedAt: '2026-05-26T10:00:00.000Z',
        },
      ],
      [],
      [],
    );
    const idleDigest = buildWorkflowDigest(workspace, [], [], []);

    expect(busyDigest.health).toBe('busy');
    expect(idleDigest.health).toBe('idle');
    expect(idleDigest.headline).toBe('Ready to launch');
  });
});

describe('mobile companion work queue', () => {
  it('puts policy-aware approvals ahead of running sessions', () => {
    const queue = buildMobileWorkQueue(
      workspace,
      [
        {
          id: 'session-1',
          repoId: 'repo-1',
          workspaceId: 'ws-1',
          personaId: 'coder',
          status: 'busy',
          startedAt: '2026-05-26T10:00:00.000Z',
          appThreadId: 'thread-1',
        },
      ],
      [
        {
          sessionId: 'session-1',
          requestKey: 'approval-1',
          requestId: 'approval-1',
          kind: 'command',
          command: 'rm -rf dist',
          createdAt: '2026-05-26T10:01:00.000Z',
          workspaceId: 'ws-1',
          workspaceName: 'Launch Control',
          repoId: 'repo-1',
          repoName: 'mezair',
        },
      ],
      [
        {
          id: 'thread-1',
          personaId: 'coder',
          title: 'Release check',
          workspaceId: 'ws-1',
          repoIds: ['repo-1'],
          preview: 'Checking the release.',
          messageCount: 2,
          updatedAt: '2026-05-26T10:02:00.000Z',
          activeSessionId: 'session-1',
          activeSessionStatus: 'busy',
          pendingApprovalCount: 1,
        },
      ],
    );

    expect(queue[0]).toMatchObject({
      kind: 'approval',
      priority: 'critical',
      statusLabel: 'Desktop review',
      repoName: 'mezair',
      requiresDesktopReview: true,
    });
    expect(queue[1]).toMatchObject({
      kind: 'session',
      title: 'Release check',
      statusLabel: 'Blocked',
    });
  });

  it('keeps recent inactive threads behind active work', () => {
    const queue = buildMobileWorkQueue(
      workspace,
      [
        {
          id: 'session-1',
          repoId: 'repo-1',
          workspaceId: 'ws-1',
          personaId: 'coder',
          status: 'ready',
          startedAt: '2026-05-26T10:00:00.000Z',
          appThreadId: 'thread-1',
        },
      ],
      [],
      [
        {
          id: 'thread-1',
          personaId: 'coder',
          title: 'Ready session',
          workspaceId: 'ws-1',
          repoIds: ['repo-1'],
          messageCount: 3,
          updatedAt: '2026-05-26T10:03:00.000Z',
          activeSessionId: 'session-1',
          activeSessionStatus: 'ready',
          pendingApprovalCount: 0,
        },
        {
          id: 'thread-2',
          personaId: 'reviewer',
          title: 'Yesterday review',
          workspaceId: 'ws-1',
          repoIds: ['repo-1'],
          preview: 'No findings.',
          messageCount: 4,
          updatedAt: '2026-05-26T09:00:00.000Z',
          pendingApprovalCount: 0,
        },
      ],
    );

    expect(queue.map((item) => item.kind)).toEqual(['session', 'thread']);
    expect(queue[1]).toMatchObject({
      title: 'Yesterday review',
      statusLabel: 'Recent',
      actionLabel: 'Continue',
    });
  });
});

describe('companion task start and continuation', () => {
  const thread = {
    id: 'thread-1',
    workspaceId: 'ws-1',
    personaId: 'coder',
    title: 'Fix the parser',
    repoIds: ['repo-1'],
  } as ChatThread;
  const live = (overrides: Partial<CodexSession> = {}): CodexSession => ({
    id: 'old-session',
    appThreadId: 'thread-1',
    workspaceId: 'ws-1',
    personaId: 'coder',
    provider: 'codex',
    status: 'ready',
    startedAt: '2026-12-23T10:00:00.000Z',
    ...overrides,
  });
  let sessions: CodexSession[];

  beforeEach(() => {
    vi.clearAllMocks();
    sessions = [];
    dbMock.prepare = (sql) => ({
      all: () => [],
      get: () => (sql.includes('FROM repos') ? { path: '/tmp/mezair' } : undefined),
      run: () => undefined,
    });
    vi.mocked(getSettings).mockReturnValue({
      activeWorkspaceId: 'ws-1',
      llmProvider: 'codex',
      codexMode: 'full-access',
    } as ReturnType<typeof getSettings>);
    vi.mocked(getWorkspace).mockReturnValue(workspace);
    vi.mocked(listCompanionProviders).mockReturnValue([]);
    vi.mocked(createChatThread).mockReturnValue(thread);
    vi.mocked(getChatThread).mockReturnValue(thread);
    vi.mocked(getChatThreadAccessCeiling).mockReturnValue('on-request');
    vi.mocked(getChatThreadAccessLimit).mockReturnValue(undefined);
    vi.mocked(getWorkspaceAccessLimit).mockReturnValue(undefined);
    vi.mocked(getChatThreadProviderBinding).mockReturnValue(null);
    vi.mocked(listActiveCodexSessions).mockImplementation(() => sessions);
    vi.mocked(getCodexSession).mockImplementation(
      (id) => sessions.find((session) => session.id === id) ?? null,
    );
    vi.mocked(stopSessionAndWait).mockImplementation(async (id) => {
      sessions = sessions.filter((session) => session.id !== id);
    });
    vi.mocked(startSession).mockImplementation(async (_paths, _ids, _persona, options) => {
      const session = live({
        id: 'new-session',
        provider: options?.provider,
        providerThreadId: 'native-new',
      });
      sessions = [...sessions, session];
      return session;
    });
  });
  afterEach(() => {
    dbMock.prepare = null;
  });

  it('confirms the exact Muse checkout on the initiating phone before consuming uploads or creating a thread', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'mobile-muse-'));
    try {
      vi.mocked(getWorkspace).mockReturnValue({
        ...workspace,
        repos: [{ ...workspace.repos[0], path: root }],
      });
      const claim = vi.fn(async () => []);
      const input = {
        provider: 'muse' as const,
        message: 'Hello',
        model: 'spark',
        reasoningEffort: 'high' as const,
        workspaceTrust: { version: 1 as const },
      };
      const first = await startMeshCompanionWorkflow(input, 'phone', claim);
      if (!('workspaceTrustRequired' in first)) throw new Error('Missing challenge');
      expect(first.workspaceTrustRequired).toMatchObject({
        provider: 'muse',
        checkout: path.basename(root),
      });
      expect(claim).not.toHaveBeenCalled();
      expect(createChatThread).not.toHaveBeenCalled();
      expect(startSession).not.toHaveBeenCalled();
      const accepted = {
        ...input,
        workspaceTrust: { version: 1 as const, token: first.workspaceTrustRequired.token },
      };
      const result = await startMeshCompanionWorkflow(accepted, 'phone', claim);
      expect(result).toMatchObject({ thread: { provider: 'muse' } });
      expect(claim).toHaveBeenCalledOnce();
      const start = vi.mocked(startSession).mock.calls[0]?.[3];
      expect(start).toMatchObject({ provider: 'muse', model: 'spark', codexMode: 'on-request' });
      expect(
        start?.companionConfirmation?.({
          provider: 'muse',
          repoId: 'repo-1',
          cwd: root,
          readOnly: false,
        })?.root,
      ).toBeTruthy();
      expect(sendMessage).toHaveBeenCalledWith(
        'new-session',
        'Hello',
        [],
        expect.objectContaining({ companion: true, reasoningEffort: 'high', model: 'spark' }),
      );
      await expect(startMeshCompanionWorkflow(accepted, 'phone', claim)).rejects.toThrow('expired');
      expect(claim).toHaveBeenCalledOnce();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each(['muse', 'agy'] as const)(
    'keeps %s on its own thread and rejects incompatible turns before persistence',
    async (provider) => {
      vi.mocked(getChatThreadProviderBinding).mockReturnValue({
        provider,
        providerThreadId: 'native',
      });
      await expect(
        startMobileWorkflow({
          threadId: 'thread-1',
          message: 'No plan',
          collaborationMode: 'plan',
        }),
      ).rejects.toThrow('Build');
      vi.mocked(getChatThreadAccessCeiling).mockReturnValueOnce('read-only');
      await expect(startMobileWorkflow({ threadId: 'thread-1', message: 'Read' })).rejects.toThrow(
        'read-only',
      );
      expect(saveChatEntry).not.toHaveBeenCalled();
      expect(startSession).not.toHaveBeenCalled();
      await startMobileWorkflow({ threadId: 'thread-1', message: 'Resume' });
      expect(vi.mocked(startSession).mock.calls[0]?.[3]).toMatchObject({
        provider,
        model: 'auto',
        providerThreadId: 'native',
        codexMode: 'on-request',
      });
      sessions = [live({ provider, status: 'busy' })];
      await expect(
        startMobileWorkflow({ threadId: 'thread-1', actionId: 'status-sweep' }),
      ).rejects.toThrow('interactive chat');
      expect(followUpTurn).not.toHaveBeenCalled();
      await startMobileWorkflow({ threadId: 'thread-1', message: 'Also' });
      expect(followUpTurn).toHaveBeenCalledWith(
        expect.objectContaining({ intent: 'queue' }),
        expect.objectContaining({ companion: true }),
      );
      expect(startSession).toHaveBeenCalledOnce();
    },
  );

  it.each(['muse', 'agy'] as const)(
    'checks the current %s permission revision and limits approval to one low-risk command',
    (provider) => {
      sessions = [live({ provider, status: 'busy' })];
      const approval = {
        sessionId: 'old-session',
        requestKey: 'key',
        requestId: 'rpc',
        createdAt: new Date().toISOString(),
        kind: 'permissions' as const,
        command: 'git status',
        oneTime: { provider, reviewId: 'current' },
      };
      vi.mocked(listPendingApprovalRequests).mockReturnValue([approval]);
      const decide = (id: string, decision: 'acceptForSession' | 'accept' = 'accept') =>
        resolveMeshCompanionApproval('old-session', 'key', decision, undefined, id);
      expect(() => decide('stale')).toThrow('current');
      expect(() => decide('current', 'acceptForSession')).toThrow('one-time');
      for (const command of [
        'git status && echo hidden',
        'pnpm test:other',
        'git status --output=file',
        'vitest-runner',
        'pnpm test --watch',
      ]) {
        approval.command = command;
        expect(() => decide('current')).toThrow('one-time');
      }
      approval.command = 'git status';
      expect(resolveApproval).not.toHaveBeenCalled();
      decide('current');
      expect(resolveApproval).toHaveBeenCalledWith('old-session', 'rpc', 'accept');
      vi.mocked(listPendingApprovalRequests).mockReturnValue([]);
    },
  );

  it('does not transfer reasoning effort from an explicit Muse model to Auto or a new model', async () => {
    vi.mocked(getChatThread).mockReturnValue({
      ...thread,
      modelSelection: { provider: 'muse', model: 'spark', reasoningEffort: 'high' },
    });
    sessions = [live({ provider: 'muse' })];
    await startMobileWorkflow({ threadId: thread.id, message: 'Use auto', model: 'auto' });
    expect(sendMessage).toHaveBeenLastCalledWith(
      'old-session',
      'Use auto',
      [],
      expect.objectContaining({ model: 'auto', reasoningEffort: undefined }),
    );
    sessions = [];
    await startMobileWorkflow({ threadId: thread.id, message: 'Continue', model: 'ember' });
    expect(sendMessage).toHaveBeenLastCalledWith(
      'new-session',
      'Continue',
      [],
      expect.objectContaining({ model: 'ember', reasoningEffort: undefined }),
    );
  });

  it('keeps the previous agent running when a strict workspace, a side chat or an intervening turn prevents handoff', async () => {
    sessions = [live()];
    const input = { threadId: thread.id, provider: 'agy' as const, message: 'Continue' };
    vi.mocked(getChatThreadAccessCeiling).mockReturnValueOnce('workspace-auto');
    await expect(startMobileWorkflow(input)).rejects.toThrow('workspace-auto');
    vi.mocked(getChatThread).mockReturnValue({ ...thread, purpose: 'side-question' });
    await expect(startMobileWorkflow(input)).rejects.toThrow('read-only');
    vi.mocked(getChatThread).mockReturnValue(thread);
    await expect(
      startMeshCompanionWorkflow(input, 'phone', async () => {
        sessions = [live({ status: 'busy' })];
        return [];
      }),
    ).rejects.toThrow('during upload');
    expect(stopSessionAndWait).not.toHaveBeenCalled();
    expect(startSession).not.toHaveBeenCalled();
    expect(saveChatEntry).not.toHaveBeenCalled();
  });

  function offerAntigravity() {
    const model = 'gemini-helium-medium';
    vi.mocked(listCompanionProviders).mockReturnValue([
      {
        id: 'agy',
        label: 'Antigravity',
        available: true,
        defaultModel: 'auto',
        models: [{ id: model, label: 'Gemini Helium (Medium)' }],
        reasoningEfforts: [],
      },
    ]);
    return model;
  }

  it.each(['new', 'handoff', 'live'] as const)(
    'does not save a rejected Antigravity send or replace the binding (%s)',
    async (route) => {
      const model = offerAntigravity();
      if (route === 'live') sessions = [live({ provider: 'agy' })];
      if (route === 'handoff') {
        sessions = [live()];
        vi.mocked(getChatThreadProviderBinding).mockReturnValue({
          provider: 'codex',
          providerThreadId: 'original',
        });
      }
      vi.mocked(sendMessage).mockRejectedValueOnce(new Error('Model not confirmed'));
      await expect(
        startMobileWorkflow({
          threadId: route === 'new' ? undefined : thread.id,
          message: 'Do this once',
          provider: 'agy',
          model,
        }),
      ).rejects.toThrow('Model not confirmed');
      expect(createChatSession).not.toHaveBeenCalled();
      expect(saveChatEntry).not.toHaveBeenCalled();
      expect(updateChatThread).not.toHaveBeenCalled();
      expect(desktopWindow.send).not.toHaveBeenCalled();
      if (route === 'new') expect(deleteChatThread).toHaveBeenCalledWith(thread.id);
      else expect(deleteChatThread).not.toHaveBeenCalled();
      if (route === 'live') expect(stopSessionAndWait).not.toHaveBeenCalled();
      else expect(stopSessionAndWait).toHaveBeenCalledWith('new-session');
    },
  );

  it('keeps a queued Antigravity selection pending until its own prompt is sent', async () => {
    sessions = [live({ provider: 'agy', status: 'busy' })];
    const model = offerAntigravity();
    const result = await startMobileWorkflow({ threadId: thread.id, message: 'Next', model });
    const [request, options] = vi.mocked(followUpTurn).mock.calls[0];
    expect(result.queuedRequestId).toBe(request.requestId);
    expect(request.requestId).toMatch(/^mobile:/);
    expect(saveChatEntry).not.toHaveBeenCalled();
    expect(updateChatThread).not.toHaveBeenCalled();
    options?.onQueuedDispatch?.();
    expect(vi.mocked(saveChatEntry).mock.calls[0]?.[3]).toMatchObject({
      id: request.requestId,
      content: 'Next',
    });
    expect(updateChatThread).toHaveBeenCalledWith(thread.id, {
      modelSelection: { provider: 'agy', model },
    });
  });

  it('distinguishes a pre-dispatch model rejection from an uncertain send over Mesh', async () => {
    const input = { provider: 'agy' as const, model: offerAntigravity(), message: 'Review' };
    const rejection = new AntigravityModelError('private');
    vi.mocked(sendMessage).mockRejectedValueOnce(rejection);
    await expect(startMeshCompanionWorkflow(input, 'phone', async () => [])).resolves.toEqual({
      accepted: false,
      modelRejected: true,
    });
    sessions = [live({ provider: 'agy' })];
    const send = () => sendMeshCompanionMessage('old-session', input, async () => []);
    vi.mocked(sendMessage).mockRejectedValueOnce(rejection);
    await expect(send()).resolves.toEqual({
      sessionId: 'old-session',
      accepted: false,
      modelRejected: true,
    });
    vi.mocked(sendMessage).mockRejectedValueOnce(new Error('connection lost'));
    await expect(send()).rejects.toThrow('connection lost');
    sessions = [live({ provider: 'agy', status: 'busy' })];
    await expect(send()).resolves.toMatchObject({
      sessionId: 'old-session',
      accepted: true,
      queuedRequestId: expect.stringMatching(/^mobile:/),
    });
  });

  it('adopts a busy live session when the phone dispatches after model confirmation', async () => {
    sessions = [live({ provider: 'agy' })];
    vi.mocked(sendMessage).mockImplementationOnce(async () => {
      sessions = [live({ provider: 'agy', status: 'busy' })];
    });
    await startMobileWorkflow({ threadId: thread.id, message: 'Next', model: offerAntigravity() });
    expect(desktopWindow.send).toHaveBeenCalledWith(
      'chat:event',
      expect.objectContaining({
        type: 'companion_turn',
        companionTurn: expect.objectContaining({
          session: expect.objectContaining({ status: 'busy' }),
        }),
      }),
    );
  });

  it('passes an advertised Antigravity model from a phone to the Desktop turn', async () => {
    const model = offerAntigravity();
    vi.mocked(sendMessage).mockImplementationOnce(async () => {
      expect(createChatSession).not.toHaveBeenCalled();
      expect(saveChatEntry).not.toHaveBeenCalled();
      expect(updateChatThread).not.toHaveBeenCalled();
    });
    await startMobileWorkflow({ message: 'Hello', provider: 'agy', model });
    expect(createChatSession).toHaveBeenCalledOnce();
    expect(saveChatEntry).toHaveBeenCalledOnce();
    expect(updateChatThread).toHaveBeenCalledWith(thread.id, {
      modelSelection: { provider: 'agy', model },
    });
    expect(startSession).toHaveBeenCalledWith(
      ['/tmp/mezair'],
      ['repo-1'],
      'coder',
      expect.objectContaining({ provider: 'agy', model }),
    );
    expect(sendMessage).toHaveBeenCalledWith(
      'new-session',
      'Hello',
      [],
      expect.objectContaining({ model, reasoningEffort: undefined }),
    );
  });

  it('rejects unknown Antigravity models, separate effort and multiple Muse repositories before handoff', async () => {
    sessions = [live()];
    await expect(
      startMobileWorkflow({
        threadId: 'thread-1',
        message: 'Use agy',
        provider: 'agy',
        model: 'codex-model',
      }),
    ).rejects.toThrow('Antigravity model');
    await expect(
      startMobileWorkflow({
        threadId: 'thread-1',
        message: 'Use agy',
        provider: 'agy',
        reasoningEffort: 'low',
      }),
    ).rejects.toThrow('reasoning');
    vi.mocked(getChatThread).mockReturnValue({ ...thread, repoIds: ['repo-1', 'repo-2'] });
    await expect(
      startMobileWorkflow({ threadId: 'thread-1', message: 'Use Muse', provider: 'muse' }),
    ).rejects.toThrow('one repository');
    expect(stopSessionAndWait).not.toHaveBeenCalled();
  });

  it('starts a new thread with the chosen provider and never sends it a Codex model', async () => {
    const result = await startMobileWorkflow({ message: 'Hello', provider: 'claude' });

    expect(startSession).toHaveBeenCalledWith(
      ['/tmp/mezair'],
      ['repo-1'],
      'coder',
      expect.objectContaining({ threadId: 'thread-1', provider: 'claude', model: 'auto' }),
    );
    expect(createChatSession).toHaveBeenCalledWith(
      'thread-1',
      'repo-1',
      'coder',
      'new-session',
      'native-new',
      'claude',
    );
    expect(sendMessage).toHaveBeenCalledWith(
      'new-session',
      'Hello',
      [],
      expect.objectContaining({ model: 'auto', companion: true }),
    );
    expect(result.thread).toMatchObject({ id: 'thread-1', provider: 'claude' });
  });

  it('continues an idle thread in place and resumes the same provider natively', async () => {
    vi.mocked(getChatThreadProviderBinding).mockReturnValue({
      provider: 'codex',
      providerThreadId: 'native-1',
    });

    await startMobileWorkflow({ threadId: 'thread-1', message: 'Carry on' });

    expect(createChatThread).not.toHaveBeenCalled();
    expect(startSession).toHaveBeenCalledWith(
      ['/tmp/mezair'],
      ['repo-1'],
      'coder',
      expect.objectContaining({ provider: 'codex', providerThreadId: 'native-1' }),
    );
  });

  it('tells open windows about a companion turn before its output starts', async () => {
    desktopWindow.send.mockClear();
    let sentBeforeTurn: unknown[] = [];
    vi.mocked(sendMessage).mockImplementationOnce(async () => {
      sentBeforeTurn = desktopWindow.send.mock.calls.map(([, event]) => event);
    });

    await startMobileWorkflow({ threadId: 'thread-1', message: 'Carry on' });

    expect(sentBeforeTurn).toContainEqual(
      expect.objectContaining({
        type: 'companion_turn',
        sessionId: 'new-session',
        appThreadId: 'thread-1',
        companionTurn: {
          thread: expect.objectContaining({ id: 'thread-1' }),
          session: expect.objectContaining({ id: 'new-session' }),
          message: expect.objectContaining({ role: 'user', content: 'Carry on' }),
        },
      }),
    );
  });

  it('continues a thread on its saved model instead of the desktop default', async () => {
    vi.mocked(getChatThread).mockReturnValue({
      ...thread,
      modelSelection: { provider: 'codex', model: 'gpt-6.3-astra', reasoningEffort: 'high' },
    });
    vi.mocked(getChatThreadProviderBinding).mockReturnValue({
      provider: 'codex',
      providerThreadId: 'native-1',
    });

    await startMobileWorkflow({ threadId: 'thread-1', message: 'Carry on' });

    expect(vi.mocked(startSession).mock.calls[0]?.[3]).toMatchObject({ model: 'gpt-6.3-astra' });
    expect(sendMessage).toHaveBeenCalledWith(
      'new-session',
      'Carry on',
      [],
      expect.objectContaining({ model: 'gpt-6.3-astra', reasoningEffort: 'high' }),
    );
  });

  it('hands a ready thread to another provider without the old native session', async () => {
    sessions = [live()];
    vi.mocked(getChatThreadProviderBinding).mockReturnValue({
      provider: 'codex',
      providerThreadId: 'native-1',
    });

    const result = await startMobileWorkflow({
      threadId: 'thread-1',
      provider: 'claude',
      model: 'opus',
      message: 'Take over',
    });

    expect(stopSessionAndWait).toHaveBeenCalledWith('old-session');
    expect(vi.mocked(startSession).mock.calls[0]?.[3]).toMatchObject({
      provider: 'claude',
      model: 'opus',
      providerThreadId: undefined,
    });
    expect(result.session.id).toBe('new-session');
  });

  it('refuses to hand off while an agent is running', async () => {
    sessions = [live({ status: 'busy' })];
    await expect(
      startMobileWorkflow({ threadId: 'thread-1', provider: 'claude', message: 'Take over' }),
    ).rejects.toThrow('Stop the running agent');
    expect(stopSessionAndWait).not.toHaveBeenCalled();
  });

  it.each([['read-only'], ['workspace-auto']] as const)(
    'never exceeds the desktop access choice (%s)',
    async (ceiling) => {
      vi.mocked(getChatThreadAccessCeiling).mockReturnValue(ceiling);
      await startMobileWorkflow({ threadId: 'thread-1', message: 'Carry on' });
      expect(vi.mocked(startSession).mock.calls[0]?.[3]?.codexMode).toBe(ceiling);
    },
  );

  it('applies access that Desktop tightens while the old agent is stopping', async () => {
    sessions = [live()];
    vi.mocked(getChatThreadAccessCeiling).mockReturnValue('full-access');
    vi.mocked(stopSessionAndWait).mockImplementationOnce(async () => {
      sessions = [];
      vi.mocked(getChatThreadAccessCeiling).mockReturnValue('read-only');
    });
    await startMobileWorkflow({ threadId: 'thread-1', provider: 'claude', message: 'Take over' });
    expect(vi.mocked(startSession).mock.calls[0]?.[3]?.codexMode).toBe('read-only');
  });

  it('starts a new thread within the workspace default', async () => {
    vi.mocked(getWorkspaceAccessLimit).mockReturnValue('read-only');
    await startMobileWorkflow({ message: 'Hello' });
    expect(vi.mocked(startSession).mock.calls[0]?.[3]?.codexMode).toBe('read-only');
  });

  it('waits for Desktop to report access before starting a new thread', async () => {
    vi.mocked(hasDesktopReportedAccess).mockReturnValueOnce(false);
    await expect(startMobileWorkflow({ message: 'Hello' })).rejects.toThrow('still starting');
    expect(createChatThread).not.toHaveBeenCalled();
  });

  it('does not send when access is reduced while the agent starts', async () => {
    vi.mocked(startSession).mockImplementationOnce(async () => {
      vi.mocked(getChatThreadAccessLimit).mockReturnValue('read-only');
      return live({ id: 'new-session', mode: 'full-access' });
    });
    await expect(startMobileWorkflow({ message: 'Hello' })).rejects.toThrow('Access changed');
    expect(stopSessionAndWait).toHaveBeenCalledWith('new-session');
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('accepts a live Mesh steer once on the named session', async () => {
    sessions = [live({ mode: 'on-request' })];
    const claim = vi.fn(async () => []);
    const result = await sendMeshCompanionMessage('old-session', { message: 'Go on' }, claim);
    expect(result).toEqual({ accepted: true, sessionId: 'old-session' });
    expect(claim).toHaveBeenCalledOnce();
    expect(sendMessage).toHaveBeenCalledOnce();
    expect(sendMessage).toHaveBeenCalledWith('old-session', 'Go on', [], expect.anything());
  });

  it('never delivers a stale Mesh steer to a replacement session', async () => {
    sessions = [live({ mode: 'full-access' })];
    vi.mocked(getChatThreadAccessLimit).mockReturnValue('read-only');
    vi.mocked(getChatThreadAccessCeiling).mockReturnValue('read-only');
    const input = { message: 'Carry on' };
    const claim = vi.fn(async () => []);
    expect(await sendMeshCompanionMessage('old-session', input, claim)).toEqual({
      accepted: false,
      restartForAccess: true,
      sessionId: 'old-session',
    });
    expect(claim).not.toHaveBeenCalled();
    expect(stopSessionAndWait).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();

    expect(listMeshCompanionChatThreads()[0]?.restartForAccess).toBe(true);
    const result = await startMeshCompanionWorkflow(
      { ...input, threadId: thread.id },
      'phone',
      claim,
    );
    expect(result).toMatchObject({ session: { id: 'new-session' } });
    expect(claim).toHaveBeenCalledOnce();
    expect(sendMessage).toHaveBeenCalledOnce();
  });

  it('collects fresh trust before replacing a session after Desktop reduces access', async () => {
    sessions = [live({ provider: 'llmgateway', mode: 'full-access' })];
    vi.mocked(getChatThreadAccessLimit).mockReturnValue('on-request');
    const root = mkdtempSync(path.join(tmpdir(), 'restart-trust-'));
    try {
      const prepare = dbMock.prepare!;
      dbMock.prepare = (sql) =>
        sql.includes('FROM repos') ? { get: () => ({ path: root }) } : prepare(sql);
      const input = {
        threadId: thread.id,
        message: 'Carry on',
        workspaceTrust: { version: 1 as const },
      };
      const claim = vi.fn(async () => []);
      expect(await sendMeshCompanionMessage('old-session', input, claim)).toMatchObject({
        accepted: false,
        restartForAccess: true,
      });
      const first = await startMeshCompanionWorkflow(input, 'phone', claim);
      if (!('workspaceTrustRequired' in first)) throw new Error('Missing challenge');
      expect(stopSessionAndWait).not.toHaveBeenCalled();
      expect(claim).not.toHaveBeenCalled();
      expect(sendMessage).not.toHaveBeenCalled();
      const result = await startMeshCompanionWorkflow(
        {
          ...input,
          workspaceTrust: { version: 1, token: first.workspaceTrustRequired.token },
        },
        'phone',
        claim,
      );
      expect(result).toMatchObject({ session: { id: 'new-session', provider: 'llmgateway' } });
      expect(stopSessionAndWait).toHaveBeenCalledWith('old-session');
      expect(claim).toHaveBeenCalledOnce();
      expect(sendMessage).toHaveBeenCalledOnce();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('restarts an idle session that has more access than Desktop now allows', async () => {
    sessions = [live({ status: 'ready', mode: 'full-access' })];
    vi.mocked(getChatThreadAccessLimit).mockReturnValue('on-request');
    const result = await startMobileWorkflow({ threadId: 'thread-1', message: 'Carry on' });
    expect(result.session.id).toBe('new-session');
    expect(stopSessionAndWait).toHaveBeenCalledWith('old-session');
    expect(vi.mocked(startSession).mock.calls[0]?.[3]?.codexMode).toBe('on-request');
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(vi.mocked(sendMessage).mock.calls[0]?.[0]).toBe('new-session');
  });

  it('refuses to steer a running session that has more access than Desktop now allows', async () => {
    sessions = [live({ status: 'busy', mode: 'full-access' })];
    vi.mocked(getChatThreadAccessLimit).mockReturnValue('read-only');
    await expect(
      startMobileWorkflow({ threadId: 'thread-1', message: 'Also do this' }),
    ).rejects.toThrow('Stop the run');
    expect(followUpTurn).not.toHaveBeenCalled();
    expect(stopSessionAndWait).not.toHaveBeenCalled();
  });

  it('keeps the thread when continuing it fails', async () => {
    vi.mocked(startSession).mockRejectedValueOnce(new Error('CLI missing'));
    await expect(
      startMobileWorkflow({ threadId: 'thread-1', message: 'Carry on' }),
    ).rejects.toThrow('CLI missing');
    expect(deleteChatThread).not.toHaveBeenCalled();
  });

  it('rejects another workspace, a temporary thread and an external conversation', async () => {
    await expect(
      startMobileWorkflow({ threadId: 'thread-1', workspaceId: 'ws-2', message: 'Hi' }),
    ).rejects.toThrow('different workspace');
    vi.mocked(getChatThread).mockReturnValue({ ...thread, temporary: true });
    await expect(startMobileWorkflow({ threadId: 'thread-1', message: 'Hi' })).rejects.toThrow(
      'no longer available',
    );
    vi.mocked(getChatThread).mockReturnValue({ ...thread, externalAgentConnectionId: 'agent' });
    await expect(startMobileWorkflow({ threadId: 'thread-1', message: 'Hi' })).rejects.toThrow(
      'external agent',
    );
    expect(startSession).not.toHaveBeenCalled();
  });

  it.each([
    ['claude', undefined, 'queue'],
    ['codex', 'turn-1', 'guide'],
    ['codex', undefined, 'queue'],
  ] as const)(
    'follows a running %s turn instead of starting a second one',
    async (provider, currentTurnId, intent) => {
      sessions = [live({ status: 'busy', provider, currentTurnId })];
      await startMobileWorkflow({ threadId: 'thread-1', message: 'Also do this' });
      expect(followUpTurn).toHaveBeenCalledWith(
        expect.objectContaining({ sessionId: 'old-session', intent, message: 'Also do this' }),
        expect.anything(),
      );
      expect(sendMessage).not.toHaveBeenCalled();
    },
  );

  it('saves a queued message under the id its delivery receipts use', async () => {
    sessions = [live({ status: 'busy', provider: 'claude' })];
    vi.mocked(saveChatEntry).mockClear();
    vi.mocked(followUpTurn).mockClear();
    await startMobileWorkflow({ threadId: 'thread-1', message: 'Also do this' });
    const savedId = vi.mocked(saveChatEntry).mock.calls[0]?.[3].id;
    expect(savedId).toBeTruthy();
    expect(vi.mocked(followUpTurn).mock.calls[0]?.[0].requestId).toBe(savedId);
  });

  it('saves an effort change that comes without a model', async () => {
    sessions = [live()];
    vi.mocked(getChatThread).mockReturnValue({
      ...thread,
      modelSelection: { provider: 'codex', model: 'gpt-retired', reasoningEffort: 'low' },
    });
    await startMobileWorkflow({ threadId: 'thread-1', message: 'Go on', reasoningEffort: 'high' });
    expect(updateChatThread).toHaveBeenCalledWith('thread-1', {
      modelSelection: { provider: 'codex', model: 'gpt-retired', reasoningEffort: 'high' },
    });
  });

  it('queues a plan as its own turn, with the chosen settings', async () => {
    sessions = [live({ status: 'busy', provider: 'codex', currentTurnId: 'turn-1' })];
    await startMobileWorkflow({
      threadId: 'thread-1',
      message: 'Plan the next step',
      collaborationMode: 'plan',
      reasoningEffort: 'high',
    });
    expect(followUpTurn).toHaveBeenCalledWith(
      expect.objectContaining({ intent: 'queue' }),
      expect.objectContaining({
        collaborationMode: 'plan',
        reasoningEffort: 'high',
        companion: true,
      }),
    );
  });
});
