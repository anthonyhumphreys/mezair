import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A fake ACP agent process: stdin writes are captured, stdout lines are
// emitted by the test to drive the JSON-RPC stream.
interface FakeAcpProcess extends EventEmitter {
  stdin: {
    writable: boolean;
    destroyed: boolean;
    writableEnded: boolean;
    write: (chunk: string) => boolean;
    on: () => unknown;
  };
  stdout: EventEmitter;
  stderr: EventEmitter;
  kill: ReturnType<typeof vi.fn>;
  written: string[];
}

function createFakeAcpProcess(): FakeAcpProcess {
  const proc = new EventEmitter() as FakeAcpProcess;
  const written: string[] = [];
  proc.stdin = {
    writable: true,
    destroyed: false,
    writableEnded: false,
    write: (chunk: string) => {
      written.push(chunk);
      return true;
    },
    on: () => proc.stdin,
  };
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.kill = vi.fn();
  proc.written = written;
  return proc;
}

function emit(proc: FakeAcpProcess, payload: Record<string, unknown>): void {
  proc.stdout.emit('data', Buffer.from(`${JSON.stringify(payload)}\n`));
}

function writtenRequests(proc: FakeAcpProcess, method: string): Record<string, unknown>[] {
  return proc.written
    .flatMap((chunk) => chunk.split('\n').filter(Boolean))
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((msg) => msg.method === method);
}

const mocks = vi.hoisted(() => ({
  settings: {
    llmProvider: 'cursor',
    enabledLlmProviders: ['cursor', 'devin', 'claude', 'codex', 'openai', 'azure', 'llmgateway'],
    codexMode: 'workspace-auto',
    openaiModel: 'auto',
    reasoningLevel: 'medium',
  } as Record<string, unknown>,
  personas: {} as Record<
    string,
    { capabilities: { canWriteFiles: boolean; canRunCommands: boolean; canReadFiles: boolean } }
  >,
  spawnResults: [] as FakeAcpProcess[],
  timeline: [] as string[],
  persistedEventTypes: [] as string[],
  threadRepoIds: ['r1'] as string[],
  workspaceId: undefined as string | undefined,
  membershipAllowed: true,
  continuation: '',
  questionRecords: new Map<
    string,
    {
      intent: {
        id: string;
        payload: { questions: Array<{ id: string; options?: Array<{ value: string }> }> };
      };
    }
  >(),
}));

vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawn: vi.fn(() => {
    const proc = mocks.spawnResults.shift();
    if (!proc) throw new Error('No fake ACP process queued for spawn()');
    return proc;
  }),
}));

vi.mock('../cursor-runtime.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../cursor-runtime.js')>();
  return { ...actual, resolveCursorRuntime: vi.fn(async () => actual.LEGACY_CURSOR_RUNTIME) };
});

vi.mock('../workspace-trust.js', () => ({ confirmCodexWorkspace: async () => undefined }));
vi.mock('../muse-workspace.js', () => ({
  confirmMuseWorkspace: vi.fn(async (_id: string, root: string) => ({
    root,
    assertUnchanged: () => {},
  })),
}));
vi.mock('../muse-agent-process.js', () => ({
  MUSE_QUOTA_ERROR_CODE: -32029,
  MuseAgentProcess: class {
    constructor() {
      return vi.mocked(spawn)('muse', [], { stdio: 'pipe' }) as unknown as FakeAcpProcess;
    }
  },
}));

vi.mock('../claude-agent-process.js', () => ({
  ClaudeAgentProcess: class {
    constructor() {
      return vi.mocked(spawn)('claude', [], { stdio: 'pipe' }) as unknown as FakeAcpProcess;
    }
  },
}));
vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/mezair-test', getVersion: () => '0.0.0-test' },
  BrowserWindow: { getAllWindows: () => [] },
}));

vi.mock('../chat-checkpoint.service.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../chat-checkpoint.service.js')>();
  return { ...actual, captureTurnCheckpoints: vi.fn(async () => []) };
});
vi.mock('../chat-session-scope.js', () => ({
  assertWorkspaceRepositoryMembership: () => {
    if (!mocks.membershipAllowed) throw new Error('repository is no longer in this workspace');
  },
}));
vi.mock('../settings.service.js', () => ({ getSettings: () => mocks.settings }));

vi.mock('../persona.service.js', () => ({
  getPersonaById: (id: string) => mocks.personas[id] ?? null,
  buildSystemPrompt: () => 'system prompt',
  buildDesignSystemPrompt: () => 'design prompt',
  buildScaffoldSystemPrompt: () => 'scaffold prompt',
}));

vi.mock('../mesh-ownership.service.js', () => ({ assertSessionTurnAllowed: () => undefined }));
vi.mock('../dojo-analytics.service.js', () => ({
  listDojoPrices: () => [],
  recordDojoExecutionEvent: () => undefined,
}));
vi.mock('../companion-events.service.js', () => ({ emitCompanionEvent: () => undefined }));
vi.mock('../chat-persistence.service.js', () => ({
  setChatThreadAccessMode: vi.fn(),
  getChatThread: (id: string) => ({
    id,
    repoIds: mocks.threadRepoIds,
    workspaceId: mocks.workspaceId,
    purpose: 'chat',
  }),
  isTemporaryChatThread: () => false,
  updateChatThreadAttention: () => undefined,
  setChatThreadProviderThreadId: () => undefined,
}));
vi.mock('../chat-continuation.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../chat-continuation.service.js')>()),
  captureThreadContinuation: () => ({ context: mocks.continuation }),
}));
vi.mock('../chat-evidence.service.js', () => ({
  saveChatEvent: vi.fn((_threadId, _repoId, _sessionId, event) => {
    mocks.persistedEventTypes.push(event.type);
    mocks.timeline.push(`persist:${event.type}`);
  }),
}));
vi.mock('../agent-ui-intent.service.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../agent-ui-intent.service.js')>();
  return {
    ...actual,
    getAgentUIIntent: vi.fn(() => null),
    getAgentUIIntentRecord: (id: string) => mocks.questionRecords.get(id),
    upsertAgentUIIntent: (record: {
      intent: {
        id: string;
        payload: { questions: Array<{ id: string; options?: Array<{ value: string }> }> };
      };
    }) => {
      mocks.questionRecords.set(record.intent.id, record);
      return record.intent;
    },
  };
});
vi.mock('../thread-assist.service.js', () => ({ scheduleThreadMetadataRefresh: () => undefined }));
vi.mock('../notification.service.js', () => ({ notifyChatActivity: () => undefined }));
vi.mock('../llm-gateway.service.js', () => ({
  applyLlmGatewayEnvironment: () => undefined,
  resolveLlmGatewayModelConfig: vi.fn(),
}));
vi.mock('../llm-gateway-runtime.service.js', () => ({
  syncGatewayCodexIntegrations: vi.fn(),
  writeGatewayCodexCatalog: vi.fn(async () => []),
}));
vi.mock('../codex-runtime.service.js', () => ({ resolveCodexRuntime: async () => '/bin/codex' }));
// Thread checkout binding reads the database; these tests cover session behaviour, not checkouts.
vi.mock('../thread-checkout.service.js', () => ({
  validateThreadCheckouts: vi.fn(async () => undefined),
}));

import { acquireCheckpointPaths, canonicalCheckpointPath } from '../chat-checkpoint-locks.js';
import { spawn } from 'node:child_process';
import { confirmMuseWorkspace } from '../muse-workspace.js';
import { setAgentMcpEndpoint } from '../agent-mcp/registry.js';
import {
  listPendingApprovalRequests,
  startSession,
  getAgentToolSessionContext,
  getCodexSession,
  getCodexSessionModel,
  getSessionStatus,
  hasPendingSessionStarts,
  resolveApproval,
  resolveInputRequest,
  resolveAgentUIQuestion,
  getCodexSessionExecutionPaths,
  getCodexSessionCheckpointBindings,
  steerTurn,
  sendMessage,
  emitLocalAssistantTurnEnd,
  followUpTurn,
  interruptTurn,
  stopSession,
  stopAllSessions,
  claimSessionForBrowser,
  subscribeToCodexEvents,
  type CodexEventSubscription,
} from '../codex-session.service.js';

const INIT_RESULT = (loadSession: boolean) => ({
  jsonrpc: '2.0',
  id: 'init-1',
  result: {
    protocolVersion: 1,
    agentCapabilities: {
      loadSession,
      promptCapabilities: { image: true, embeddedContext: true },
    },
  },
});

async function waitForSpawn(): Promise<void> {
  await vi.waitFor(() => expect(vi.mocked(spawn)).toHaveBeenCalled(), { timeout: 2000 });
}

async function startAcpSession(
  proc: FakeAcpProcess,
  options?: Parameters<typeof startSession>[3],
  personaId = 'coder',
  bindings = { paths: ['/repo'], ids: ['r1'] },
  runtime?: Parameters<typeof startSession>[4],
) {
  mocks.spawnResults.push(proc);
  const started = startSession(bindings.paths, bindings.ids, personaId, options, runtime);
  // startSession awaits the env build before spawning — emit only once the
  // fake process's stdout listeners are attached.
  await waitForSpawn();
  emit(proc, INIT_RESULT(true));
  emit(proc, { jsonrpc: '2.0', id: 's1', result: { sessionId: 'acp-1' } });
  return started;
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

async function acknowledgeLastRequest(proc: FakeAcpProcess, method: string): Promise<void> {
  await vi.waitFor(() => expect(writtenRequests(proc, method).length).toBeGreaterThan(0));
  const request = writtenRequests(proc, method).at(-1);
  expect(request?.id).toBeDefined();
  emit(proc, { jsonrpc: '2.0', id: request?.id, result: {} });
  await tick();
}

async function sendConfiguredMessage(
  proc: FakeAcpProcess,
  sessionId: string,
  message: string,
): Promise<void> {
  const sending = sendMessage(sessionId, message, [], {});
  expect(writtenRequests(proc, 'session/prompt')).toHaveLength(0);
  await acknowledgeLastRequest(proc, 'session/set_mode');
  expect(writtenRequests(proc, 'session/prompt')).toHaveLength(0);
  await acknowledgeLastRequest(proc, 'session/set_config_option');
  expect(writtenRequests(proc, 'session/set_config_option').at(-1)?.params).toMatchObject({
    configId: 'model',
    value: 'default',
  });
  await sending;
}

describe('ACP session parity (cursor/devin)', () => {
  let events: CodexEventSubscription[];
  let unsubscribe: () => void;

  beforeEach(() => {
    events = [];
    mocks.threadRepoIds = ['r1'];
    mocks.workspaceId = undefined;
    mocks.membershipAllowed = true;
    mocks.questionRecords.clear();
    mocks.timeline = [];
    mocks.persistedEventTypes = [];
    unsubscribe = subscribeToCodexEvents((payload) => {
      events.push(payload);
      mocks.timeline.push(`event:${payload.event.type}`);
    });
    mocks.settings.llmProvider = 'cursor';
    mocks.settings.openaiModel = 'auto';
    mocks.settings.codexMode = 'workspace-auto';
    mocks.personas['coder'] = {
      capabilities: { canWriteFiles: true, canRunCommands: true, canReadFiles: true },
    };
    mocks.personas['reader'] = {
      capabilities: { canWriteFiles: false, canRunCommands: false, canReadFiles: true },
    };
  });

  afterEach(() => {
    unsubscribe();
    stopAllSessions();
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it('reports truthful capabilities: ACP mid-turn sends queue, goals are unsupported', async () => {
    const proc = createFakeAcpProcess();
    const session = await startAcpSession(proc);

    expect(session.capabilities).toMatchObject({
      resumable: true,
      midTurnSend: 'queue',
      followUp: { guide: false, queue: true },
      readOnlySession: false,
      goals: false,
      accessModes: ['ask', 'agent', 'plan'],
    });
    expect(session.continuity).toBe('new');
    expect(session.resumable).toBe(true);
    expect(vi.mocked(spawn)).toHaveBeenCalledWith(
      'cursor-agent',
      ['acp'],
      expect.objectContaining({ cwd: '/repo' }),
    );
  });

  it('resumes a Grok Build chat after the advertised cached login succeeds', async () => {
    const { resolveCursorRuntime } = await import('../cursor-runtime.js');
    vi.mocked(resolveCursorRuntime).mockResolvedValueOnce({ kind: 'unified', executable: 'grok' });
    const proc = createFakeAcpProcess();
    mocks.spawnResults.push(proc);
    const starting = startSession(['/repo'], ['r1'], 'coder', {
      providerThreadId: 'grok:groksession',
    });
    await vi.waitFor(() => expect(writtenRequests(proc, 'initialize')).toHaveLength(1));
    const initialize = writtenRequests(proc, 'initialize')[0];
    emit(proc, {
      id: initialize.id,
      result: {
        protocolVersion: 1,
        authMethods: [{ id: 'cached_token' }],
        agentCapabilities: { loadSession: true },
      },
    });
    expect(writtenRequests(proc, 'session/load')).toHaveLength(0);
    const auth = writtenRequests(proc, 'authenticate')[0];
    expect(auth.params).toEqual({ methodId: 'cached_token', _meta: { headless: true } });
    emit(proc, { id: auth.id, result: {} });
    await vi.waitFor(() => expect(writtenRequests(proc, 'session/load')).toHaveLength(1));
    const resume = writtenRequests(proc, 'session/load')[0];
    expect(resume.params).toMatchObject({ sessionId: 'groksession' });
    emit(proc, {
      method: 'session/update',
      params: {
        sessionId: 'groksession',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'History' },
        },
      },
    });
    emit(proc, {
      id: resume.id,
      result: { modes: { availableModes: [{ id: 'agent' }, { id: 'plan' }] } },
    });
    expect(events.some(({ event }) => event.type === 'text' && event.text === 'History')).toBe(
      false,
    );
    await expect(starting).resolves.toMatchObject({
      providerThreadId: 'grok:groksession',
      continuity: 'resumed',
    });
    expect(resolveCursorRuntime).toHaveBeenCalledWith('unified');
    expect(spawn).toHaveBeenCalledWith(
      'grok',
      ['--no-auto-update', 'agent', 'stdio'],
      expect.objectContaining({ cwd: '/repo' }),
    );
    const session = await starting;
    const plan = sendMessage(session.id, 'Plan a change', [], { collaborationMode: 'plan' });
    await acknowledgeLastRequest(proc, 'session/set_mode');
    expect(writtenRequests(proc, 'session/set_mode')[0]?.params).toMatchObject({ modeId: 'plan' });
    await acknowledgeLastRequest(proc, 'session/set_config_option');
    await plan;
  });

  it.each([
    ['legacy-session', 'legacy', 'legacy Cursor CLI (cursor-agent)'],
    ['grok:session', 'unified', 'Grok Build CLI 2.x'],
  ])('names the required runtime for headless resume of %s', async (sessionId, kind, name) => {
    const { resolveCursorRuntime } = await import('../cursor-runtime.js');
    vi.mocked(resolveCursorRuntime).mockResolvedValueOnce(undefined);
    await expect(
      startSession(
        ['/repo'],
        [],
        'coder',
        { providerThreadId: sessionId },
        {
          provider: 'cursor',
          model: 'auto',
          codexMode: 'on-request',
          headless: true,
          bypassEnabledProviderGate: true,
        },
      ),
    ).rejects.toThrow(name);
    expect(resolveCursorRuntime).toHaveBeenCalledExactlyOnceWith(kind);
    expect(spawn).not.toHaveBeenCalled();
  });

  it('rejects stale repository scope for ordinary and queued sends without checkpointing the replacement', async () => {
    const proc = createFakeAcpProcess();
    const session = await startAcpSession(proc, { threadId: 'bound-thread' });
    expect([...getCodexSessionCheckpointBindings(session.id)]).toEqual([
      ['r1', canonicalCheckpointPath('/repo')],
    ]);
    const { captureTurnCheckpoints } = await import('../chat-checkpoint.service.js');
    vi.mocked(captureTurnCheckpoints).mockClear();
    mocks.threadRepoIds = ['replacement'];
    expect(() => getCodexSessionCheckpointBindings(session.id)).toThrow('repositories changed');
    await expect(sendMessage(session.id, 'ordinary')).rejects.toThrow('repositories changed');
    const result = await followUpTurn({
      sessionId: session.id,
      requestId: 'stale-queue',
      intent: 'queue',
      message: 'queued',
    });
    expect(result.status).toBe('failed');
    expect(vi.mocked(captureTurnCheckpoints)).not.toHaveBeenCalled();
    expect(writtenRequests(proc, 'session/prompt')).toHaveLength(0);
    expect(getCodexSessionExecutionPaths(session.id)).toContain(canonicalCheckpointPath('/repo'));
  });

  it('includes a repo-less workspace cwd in send/recovery exclusion', async () => {
    const proc = createFakeAcpProcess();
    const cwd = path.join(os.tmpdir(), 'mezair-workspace-scope');
    const session = await startAcpSession(
      proc,
      { workspace: { workspaceId: 'ws', cwd } },
      'coder',
      { paths: [], ids: [] },
    );
    expect(getCodexSessionExecutionPaths(session.id)).toContain(canonicalCheckpointPath(cwd));
    const release = acquireCheckpointPaths([cwd]);
    try {
      const sending = sendMessage(session.id, 'Must wait');
      await expect(sending).rejects.toThrow('Wait for file rewind');
      expect(writtenRequests(proc, 'session/prompt')).toHaveLength(0);
    } finally {
      release();
    }
  });

  it('rejects a workspace removed by a reset even when its thread and repo IDs remain', async () => {
    mocks.workspaceId = 'ws';
    const proc = createFakeAcpProcess();
    const session = await startAcpSession(proc, { threadId: 'workspace-thread' });
    mocks.workspaceId = undefined;
    await expect(sendMessage(session.id, 'Must not reuse the old grant')).rejects.toThrow(
      'conversation workspace changed',
    );
    expect(writtenRequests(proc, 'session/prompt')).toHaveLength(0);
    expect(getAgentToolSessionContext(session.id)).toBeUndefined();
  });

  it('rechecks workspace membership after ACP acknowledgements before sending content', async () => {
    mocks.workspaceId = 'ws';
    const proc = createFakeAcpProcess();
    const session = await startAcpSession(proc, { threadId: 'workspace-thread' });
    const sending = sendMessage(session.id, 'Do not write after detach');
    const rejected = expect(sending).rejects.toThrow('no longer in this workspace');
    await acknowledgeLastRequest(proc, 'session/set_mode');
    mocks.membershipAllowed = false;
    await acknowledgeLastRequest(proc, 'session/set_config_option');
    await rejected;
    expect(writtenRequests(proc, 'session/prompt')).toHaveLength(0);
    expect(getAgentToolSessionContext(session.id)).toBeUndefined();
  });

  it('rechecks membership when a previously queued request reaches delivery', async () => {
    mocks.workspaceId = 'ws';
    const proc = createFakeAcpProcess();
    const session = await startAcpSession(proc, { threadId: 'workspace-thread' });
    await sendConfiguredMessage(proc, session.id, 'Allowed turn');
    const request = {
      sessionId: session.id,
      requestId: 'detached-queue',
      intent: 'queue' as const,
      message: 'Must not start',
    };
    await followUpTurn(request);
    mocks.membershipAllowed = false;
    emit(proc, { jsonrpc: '2.0', id: 't1', result: { stopReason: 'end_turn' } });
    await vi.waitFor(async () =>
      expect(await followUpTurn(request)).toMatchObject({ status: 'failed' }),
    );
    expect(writtenRequests(proc, 'session/prompt')).toHaveLength(1);
  });

  it.each([true, false])(
    'keeps follow-ups queued through ordinary send preparation (local=%s)',
    async (local) => {
      const proc = createFakeAcpProcess();
      const session = await startAcpSession(proc, { threadId: 'local-history' });
      let finish: ((handled: boolean) => void) | undefined;
      const sending = sendMessage(
        session.id,
        'First',
        [],
        undefined,
        undefined,
        () =>
          new Promise<boolean>((resolve) => {
            finish = resolve;
          }),
      );
      await vi.waitFor(() => expect(finish).toBeDefined());
      expect(getSessionStatus(session.id)).toBe('busy');
      const request = {
        sessionId: session.id,
        requestId: 'during-preparation',
        intent: 'queue' as const,
        message: 'Next',
      };
      expect(await followUpTurn(request)).toMatchObject({ status: 'queued' });
      if (local) {
        mocks.continuation = 'Visible local request: First\nVisible local answer: Local answer';
        emitLocalAssistantTurnEnd(session.id);
      }
      finish!(local);
      await acknowledgeLastRequest(proc, 'session/set_mode');
      await acknowledgeLastRequest(proc, 'session/set_config_option');
      await sending;
      if (!local) {
        const before = writtenRequests(proc, 'session/set_mode').length;
        emit(proc, { jsonrpc: '2.0', id: 't1', result: { stopReason: 'end_turn' } });
        await vi.waitFor(() =>
          expect(writtenRequests(proc, 'session/set_mode').length).toBeGreaterThan(before),
        );
        await acknowledgeLastRequest(proc, 'session/set_mode');
        await acknowledgeLastRequest(proc, 'session/set_config_option');
      }
      await vi.waitFor(async () =>
        expect(await followUpTurn(request)).toMatchObject({ status: 'delivered' }),
      );
      expect(writtenRequests(proc, 'session/prompt')).toHaveLength(local ? 1 : 2);
      if (local) {
        const payload = JSON.stringify(writtenRequests(proc, 'session/prompt').at(-1));
        expect(payload).toContain('Visible local request: First');
        expect(payload).toContain('Visible local answer: Local answer');
        expect(payload).toContain('Next');
      }
      mocks.continuation = '';
    },
  );

  it.each(['scaffold', 'headless'] as const)(
    'starts explicit repo-less %s execution roots',
    async (kind) => {
      const proc = createFakeAcpProcess();
      const root = '/explicit-execution-root';
      const session = await startAcpSession(
        proc,
        kind === 'scaffold' ? { scaffold: { workspaceId: 'ws', rootPath: root } } : {},
        'coder',
        { paths: [root], ids: [] },
        kind === 'headless'
          ? {
              provider: 'cursor',
              model: 'default',
              codexMode: 'workspace-auto',
              headless: true,
              bypassEnabledProviderGate: true,
            }
          : undefined,
      );
      expect(getCodexSessionExecutionPaths(session.id)).toContain(canonicalCheckpointPath(root));
      expect(session.repoIds).toEqual([]);
    },
  );

  it('keeps denied approval, input and question submissions pending and allows cancellation after detachment', async () => {
    mocks.workspaceId = 'ws';
    const proc = createFakeAcpProcess();
    const session = await startAcpSession(proc, { threadId: 'workspace-thread' });
    emit(proc, {
      jsonrpc: '2.0',
      id: 'scope-permission',
      method: 'session/request_permission',
      params: {
        sessionId: 'acp-1',
        toolCall: { title: 'Write', kind: 'execute', rawInput: { command: 'touch file' } },
        options: [
          { optionId: 'allow-once', kind: 'allow_once', name: 'Allow once' },
          { optionId: 'reject-once', kind: 'reject_once', name: 'Reject' },
        ],
      },
    });
    emit(proc, {
      jsonrpc: '2.0',
      id: 'scope-plan',
      method: 'cursor/create_plan',
      params: { plan: 'Write the files' },
    });
    emit(proc, {
      jsonrpc: '2.0',
      id: 'scope-user-input',
      method: 'item/tool/requestUserInput',
      params: { questions: [{ id: 'question', header: 'Header', question: 'Continue?' }] },
    });
    emit(proc, {
      jsonrpc: '2.0',
      id: 'scope-elicitation',
      method: 'mcpServer/elicitation/request',
      params: {
        serverName: 'test',
        message: 'Continue?',
        requestedSchema: { type: 'object', properties: {} },
      },
    });
    mocks.membershipAllowed = false;
    expect(() => resolveApproval(session.id, 'scope-permission', 'accept')).toThrow(
      'no longer in this workspace',
    );
    expect(() => resolveApproval(session.id, 'scope-permission', 'decline', 'allow-once')).toThrow(
      'no longer in this workspace',
    );
    expect(() =>
      resolveInputRequest(session.id, 'scope-plan', {
        kind: 'cursor_create_plan',
        action: 'submit',
      }),
    ).toThrow('no longer in this workspace');
    expect(() =>
      resolveInputRequest(session.id, 'scope-user-input', {
        kind: 'user_input',
        answers: { question: ['yes'] },
      }),
    ).toThrow('no longer in this workspace');
    expect(() =>
      resolveInputRequest(session.id, 'scope-user-input', {
        kind: 'user_input',
        answers: { 'secret-label': [] },
      }),
    ).toThrow('no longer in this workspace');
    expect(() =>
      resolveInputRequest(session.id, 'scope-elicitation', {
        kind: 'mcp_elicitation',
        action: 'decline',
        content: { secret: 'Do not publish' },
      }),
    ).toThrow('no longer in this workspace');
    const record = [...mocks.questionRecords.values()][0];
    const question = record.intent.payload.questions[0];
    expect(() =>
      resolveAgentUIQuestion(record.intent.id, {
        intentId: record.intent.id,
        action: 'submit',
        answers: { [question.id]: true },
        answeredAt: new Date().toISOString(),
      }),
    ).toThrow('no longer in this workspace');
    const replies = () =>
      proc.written
        .flatMap((line) => line.split('\n').filter(Boolean))
        .map((line) => JSON.parse(line) as { id?: string; result?: unknown })
        .filter((message) =>
          ['scope-permission', 'scope-plan', 'scope-user-input', 'scope-elicitation'].includes(
            message.id ?? '',
          ),
        );
    expect(replies()).toHaveLength(0);
    // The provider option is authoritative even when the generic UI decision is accept.
    expect(() =>
      resolveApproval(session.id, 'scope-permission', 'accept', 'reject-once'),
    ).not.toThrow();
    emit(proc, {
      jsonrpc: '2.0',
      id: 'scope-permission',
      method: 'session/request_permission',
      params: {
        sessionId: 'acp-1',
        toolCall: { title: 'Write', kind: 'execute' },
        options: [{ optionId: 'allow-once', kind: 'allow_once', name: 'Allow' }],
      },
    });
    expect(() => resolveApproval(session.id, 'scope-permission', 'cancel')).not.toThrow();
    expect(() =>
      resolveInputRequest(session.id, 'scope-plan', {
        kind: 'cursor_create_plan',
        action: 'cancel',
      }),
    ).not.toThrow();
    expect(() =>
      resolveInputRequest(session.id, 'scope-user-input', {
        kind: 'user_input',
        answers: { question: [] },
      }),
    ).not.toThrow();
    expect(() =>
      resolveInputRequest(session.id, 'scope-elicitation', {
        kind: 'mcp_elicitation',
        action: 'cancel',
      }),
    ).not.toThrow();
    expect(replies()).toHaveLength(5);
  });
  it('cancels automatic provider approval safely when the workspace grant was removed', async () => {
    mocks.workspaceId = 'ws';
    mocks.settings.codexMode = 'full-access';
    const proc = createFakeAcpProcess();
    const session = await startAcpSession(proc, { threadId: 'workspace-thread' });
    mocks.membershipAllowed = false;
    expect(() =>
      emit(proc, {
        jsonrpc: '2.0',
        id: 'automatic-after-removal',
        method: 'session/request_permission',
        params: {
          sessionId: 'acp-1',
          toolCall: { title: 'Write', kind: 'execute' },
          options: [{ optionId: 'allow-once', kind: 'allow_once', name: 'Allow' }],
        },
      }),
    ).not.toThrow();
    const response = proc.written
      .flatMap((line) => line.split('\n').filter(Boolean))
      .map((line) => JSON.parse(line) as { id?: string; result?: unknown })
      .find((message) => message.id === 'automatic-after-removal');
    expect(response?.result).toEqual({ outcome: { outcome: 'cancelled' } });
    expect(getAgentToolSessionContext(session.id)).toBeUndefined();
  });

  it('resumes via session/load when the agent advertises loadSession', async () => {
    const proc = createFakeAcpProcess();
    const session = await startAcpSession(proc, {
      provider: 'cursor',
      providerThreadId: 'acp-old',
    });

    const loads = writtenRequests(proc, 'session/load');
    expect(loads).toHaveLength(1);
    expect(loads[0].params).toMatchObject({ sessionId: 'acp-old' });
    expect(writtenRequests(proc, 'session/new')).toHaveLength(0);
    expect(session.continuity).toBe('resumed');
    expect(session.resumable).toBe(true);
  });

  it('falls back to session/new and reports transcript-seeded when loadSession is not advertised', async () => {
    const proc = createFakeAcpProcess();
    mocks.spawnResults.push(proc);
    const started = startSession(['/repo'], ['r1'], 'coder', {
      provider: 'cursor',
      providerThreadId: 'acp-gone',
    });
    await waitForSpawn();
    // session/new must be deferred until the initialize result arrives
    expect(writtenRequests(proc, 'session/new')).toHaveLength(0);
    emit(proc, INIT_RESULT(false));
    expect(writtenRequests(proc, 'session/new')).toHaveLength(1);
    emit(proc, { jsonrpc: '2.0', id: 's1', result: { sessionId: 'acp-2' } });
    const session = await started;

    expect(session.continuity).toBe('transcript-seeded');
    expect(session.resumable).toBe(false);
    expect(session.capabilities?.resumable).toBe(false);
  });

  it('reports an ACP fork as transcript-seeded, never protocol-forked', async () => {
    const proc = createFakeAcpProcess();
    const session = await startAcpSession(proc, {
      provider: 'cursor',
      forkFromProviderThreadId: 'acp-source',
    });

    expect(writtenRequests(proc, 'session/new')).toHaveLength(1);
    expect(writtenRequests(proc, 'session/load')).toHaveLength(0);
    expect(session.continuity).toBe('transcript-seeded');
  });

  it('rejects read-only personas before spawning an ACP provider', async () => {
    await expect(startSession(['/repo'], ['r1'], 'reader', { provider: 'cursor' })).rejects.toThrow(
      'read-only sandbox',
    );
    expect(spawn).not.toHaveBeenCalled();
  });

  it('queues a busy-send and flushes it via session/prompt when the turn completes (H2)', async () => {
    const proc = createFakeAcpProcess();
    const session = await startAcpSession(proc);

    await sendConfiguredMessage(proc, session.id, 'first message');
    // The public session snapshot above is stale — internally the session is
    // now 'busy', which is what routes the steer into the queue.

    const result = await steerTurn(session.id, 'also handle this', []);
    expect(result).toMatchObject({
      disposition: 'queued',
      queueDepth: 1,
      requestId: expect.any(String),
    });
    expect(
      events.some((e) => e.event.type === 'queue_update' && e.event.queuedSendCount === 1),
    ).toBe(true);

    // Turn completes → queued message is delivered as a new prompt.
    emit(proc, { jsonrpc: '2.0', id: 't1', result: { stopReason: 'end_turn' } });
    await acknowledgeLastRequest(proc, 'session/set_mode');
    await acknowledgeLastRequest(proc, 'session/set_config_option');
    await tick();
    await tick();

    const prompts = writtenRequests(proc, 'session/prompt');
    const queuedPrompt = prompts.at(-1);
    expect(queuedPrompt?.params).toMatchObject({ sessionId: 'acp-1' });
    expect(JSON.stringify(queuedPrompt?.params)).toContain('also handle this');
    expect(
      events.some((e) => e.event.type === 'queue_update' && e.event.queuedSendCount === 0),
    ).toBe(true);
  });

  it('deduplicates explicit queue retries and rejects a reused requestId with changed content', async () => {
    const proc = createFakeAcpProcess();
    const session = await startAcpSession(proc);
    await sendConfiguredMessage(proc, session.id, 'active work');
    vi.setSystemTime(new Date('2026-11-08T10:00:00.000Z'));

    const request = {
      sessionId: session.id,
      requestId: 'follow-up-1',
      intent: 'queue' as const,
      message: 'run the next task',
      attachments: [],
    };
    expect(await followUpTurn(request)).toMatchObject({ status: 'queued', queueDepth: 1 });
    expect(await followUpTurn(request)).toMatchObject({ status: 'queued', queueDepth: 1 });
    expect(await followUpTurn({ ...request, message: 'different content' })).toMatchObject({
      status: 'failed',
      queueDepth: 1,
    });
    expect(writtenRequests(proc, 'session/prompt')).toHaveLength(1);

    const deliveredAt = '2026-11-08T10:02:00.000Z';
    vi.setSystemTime(new Date(deliveredAt));
    emit(proc, { jsonrpc: '2.0', id: 't-follow-up', result: { stopReason: 'end_turn' } });
    await acknowledgeLastRequest(proc, 'session/set_mode');
    await acknowledgeLastRequest(proc, 'session/set_config_option');
    await tick();
    await tick();

    const prompts = writtenRequests(proc, 'session/prompt');
    expect(prompts).toHaveLength(2);
    expect(JSON.stringify(prompts[1].params)).toContain('run the next task');
    expect(
      events
        .filter((item) => item.event.type === 'follow_up_delivery')
        .map((item) => item.event.followUpStatus),
    ).toEqual(['queued', 'delivered']);

    expect(await followUpTurn(request)).toMatchObject({
      status: 'delivered',
      queueDepth: 0,
      startedAt: deliveredAt,
    });
    expect(
      events.findLast((item) => item.event.type === 'follow_up_delivery')?.event.followUpStartedAt,
    ).toBe(deliveredAt);
    expect(writtenRequests(proc, 'session/prompt')).toHaveLength(2);
  });

  it('queues a simultaneous idle follow-up while the first send is preparing', async () => {
    const proc = createFakeAcpProcess();
    const session = await startAcpSession(proc);
    const first = followUpTurn({
      sessionId: session.id,
      requestId: 'first-idle',
      intent: 'queue',
      message: 'first',
    });
    const second = followUpTurn({
      sessionId: session.id,
      requestId: 'second-idle',
      intent: 'queue',
      message: 'second',
    });
    expect(await second).toMatchObject({ status: 'queued', queueDepth: 1 });
    expect(getCodexSession(session.id)?.status).toBe('busy');
    await acknowledgeLastRequest(proc, 'session/set_mode');
    await acknowledgeLastRequest(proc, 'session/set_config_option');
    expect(await first).toMatchObject({ status: 'delivered' });
    expect(writtenRequests(proc, 'session/prompt')).toHaveLength(1);
    emit(proc, { jsonrpc: '2.0', id: 'first-complete', result: { stopReason: 'end_turn' } });
    await acknowledgeLastRequest(proc, 'session/set_mode');
    await acknowledgeLastRequest(proc, 'session/set_config_option');
    await tick();
    expect(writtenRequests(proc, 'session/prompt')).toHaveLength(2);
    expect(
      await followUpTurn({
        sessionId: session.id,
        requestId: 'second-idle',
        intent: 'queue',
        message: 'second',
      }),
    ).toMatchObject({ status: 'delivered' });
  });

  it('fails queued work on interruption and does not start it automatically', async () => {
    const proc = createFakeAcpProcess();
    const session = await startAcpSession(proc);
    await sendConfiguredMessage(proc, session.id, 'active work');
    const request = {
      sessionId: session.id,
      requestId: 'follow-up-after-interrupt',
      intent: 'queue' as const,
      message: 'next task',
    };
    await followUpTurn(request);

    emit(proc, { jsonrpc: '2.0', id: 't-cancelled', result: { stopReason: 'cancelled' } });
    await tick();

    expect(writtenRequests(proc, 'session/prompt')).toHaveLength(1);
    expect(
      events.find(
        (item) =>
          item.event.type === 'follow_up_delivery' &&
          item.event.followUpRequestId === request.requestId &&
          item.event.followUpStatus === 'failed',
      )?.event.followUpError,
    ).toContain('interrupted');
  });

  it('fails queued follow-ups when the active ACP prompt is rejected', async () => {
    const proc = createFakeAcpProcess();
    const session = await startAcpSession(proc);
    await sendConfiguredMessage(proc, session.id, 'active work');
    const activePrompt = writtenRequests(proc, 'session/prompt').at(-1);
    expect(activePrompt?.id).toBeDefined();
    const request = {
      sessionId: session.id,
      requestId: 'follow-up-active-prompt-rejected',
      intent: 'queue' as const,
      message: 'next task',
    };
    await followUpTurn(request);

    emit(proc, {
      jsonrpc: '2.0',
      id: activePrompt?.id,
      error: { message: 'active prompt rejected' },
    });

    expect(await followUpTurn(request)).toMatchObject({ status: 'failed' });
    expect(writtenRequests(proc, 'session/prompt')).toHaveLength(1);
    expect(
      events.some(
        (item) => item.event.type === 'turn_outcome' && item.event.turnOutcome === 'failed',
      ),
    ).toBe(true);
  });

  it('keeps queued work if an interrupt could not be sent and drains it after completion', async () => {
    const proc = createFakeAcpProcess();
    const session = await startAcpSession(proc);
    await sendConfiguredMessage(proc, session.id, 'active work');
    const request = {
      sessionId: session.id,
      requestId: 'follow-up-cancel-write-failed',
      intent: 'queue' as const,
      message: 'next task',
    };
    await followUpTurn(request);

    proc.stdin.writable = false;
    expect(() => interruptTurn(session.id)).toThrow('could not accept the cancel request');
    expect(await followUpTurn(request)).toMatchObject({ status: 'queued', queueDepth: 1 });

    proc.stdin.writable = true;
    emit(proc, { jsonrpc: '2.0', id: 't-not-cancelled', result: { stopReason: 'end_turn' } });
    await acknowledgeLastRequest(proc, 'session/set_mode');
    await acknowledgeLastRequest(proc, 'session/set_config_option');
    await tick();
    expect(writtenRequests(proc, 'session/prompt')).toHaveLength(2);
    expect(await followUpTurn(request)).toMatchObject({ status: 'delivered' });
  });

  it('fails queued follow-up without sending it when ACP rejects mode setup', async () => {
    const proc = createFakeAcpProcess();
    const session = await startAcpSession(proc);
    await sendConfiguredMessage(proc, session.id, 'active work');
    const request = {
      sessionId: session.id,
      requestId: 'follow-up-mode-rejected',
      intent: 'queue' as const,
      message: 'next task',
    };
    await followUpTurn(request);

    emit(proc, {
      jsonrpc: '2.0',
      id: 't-before-mode-rejection',
      result: { stopReason: 'end_turn' },
    });
    await vi.waitFor(() => expect(writtenRequests(proc, 'session/set_mode').length).toBe(2));
    const modeRequest = writtenRequests(proc, 'session/set_mode').at(-1);
    expect(modeRequest?.id).toBeDefined();
    emit(proc, {
      jsonrpc: '2.0',
      id: modeRequest?.id,
      error: { message: 'mode cannot be changed' },
    });
    await tick();

    expect(await followUpTurn(request)).toMatchObject({ status: 'failed' });
    expect(writtenRequests(proc, 'session/prompt')).toHaveLength(1);
  });

  it('settles a dequeued follow-up if the session stops while provider setup awaits an ack', async () => {
    const proc = createFakeAcpProcess();
    const session = await startAcpSession(proc);
    await sendConfiguredMessage(proc, session.id, 'active work');
    const request = {
      sessionId: session.id,
      requestId: 'follow-up-stop-race',
      intent: 'queue' as const,
      message: 'next task',
    };
    await followUpTurn(request);

    emit(proc, { jsonrpc: '2.0', id: 't-before-stop', result: { stopReason: 'end_turn' } });
    await vi.waitFor(() => expect(writtenRequests(proc, 'session/set_mode').length).toBe(2));
    stopSession(session.id);
    await tick();

    expect(
      events.some(
        (item) =>
          item.event.type === 'follow_up_delivery' &&
          item.event.followUpRequestId === request.requestId &&
          item.event.followUpStatus === 'failed' &&
          item.event.followUpError?.includes('session stopped'),
      ),
    ).toBe(true);
    expect(writtenRequests(proc, 'session/prompt')).toHaveLength(1);
  });

  it('updates a delivered receipt if the provider later rejects its prompt', async () => {
    const proc = createFakeAcpProcess();
    const session = await startAcpSession(proc);
    await sendConfiguredMessage(proc, session.id, 'active work');
    const request = {
      sessionId: session.id,
      requestId: 'follow-up-provider-error',
      intent: 'queue' as const,
      message: 'next task',
    };
    await followUpTurn(request);
    const laterRequest = {
      ...request,
      requestId: 'follow-up-after-provider-error',
      message: 'task after that',
    };
    await followUpTurn(laterRequest);

    emit(proc, { jsonrpc: '2.0', id: 't-complete', result: { stopReason: 'end_turn' } });
    await acknowledgeLastRequest(proc, 'session/set_mode');
    await acknowledgeLastRequest(proc, 'session/set_config_option');
    await tick();
    await tick();
    const queuedPrompt = writtenRequests(proc, 'session/prompt').at(-1);
    expect(queuedPrompt?.id).toBeDefined();
    emit(proc, {
      jsonrpc: '2.0',
      id: queuedPrompt?.id,
      error: { message: 'prompt rejected' },
    });

    expect(await followUpTurn(request)).toMatchObject({ status: 'failed' });
    expect(await followUpTurn(laterRequest)).toMatchObject({ status: 'failed' });
    expect(writtenRequests(proc, 'session/prompt')).toHaveLength(2);
    expect(
      events.some(
        (item) =>
          item.event.type === 'follow_up_delivery' &&
          item.event.followUpRequestId === request.requestId &&
          item.event.followUpStatus === 'failed' &&
          item.event.followUpError?.includes('prompt rejected'),
      ),
    ).toBe(true);
  });

  it('persists terminal outcomes before the next queued task is dispatched', async () => {
    const proc = createFakeAcpProcess();
    const session = await startAcpSession(proc, { threadId: 'thread-terminal' });
    await sendConfiguredMessage(proc, session.id, 'active work');
    await followUpTurn({
      sessionId: session.id,
      requestId: 'follow-up-terminal-order',
      intent: 'queue',
      message: 'next task',
    });

    const previousModeRequests = writtenRequests(proc, 'session/set_mode').length;
    emit(proc, { jsonrpc: '2.0', id: 't-terminal-order', result: { stopReason: 'end_turn' } });
    await vi.waitFor(() =>
      expect(writtenRequests(proc, 'session/set_mode').length).toBeGreaterThan(
        previousModeRequests,
      ),
    );
    await acknowledgeLastRequest(proc, 'session/set_mode');
    await acknowledgeLastRequest(proc, 'session/set_config_option');
    await tick();
    await tick();

    await vi.waitFor(() =>
      expect(
        events.some(
          (item) =>
            item.event.type === 'follow_up_delivery' && item.event.followUpStatus === 'delivered',
        ),
      ).toBe(true),
    );
    const persistedAt = mocks.timeline.indexOf('persist:turn_outcome');
    const deliveredAt = mocks.timeline.indexOf('event:turn_outcome');
    const followUpAt = mocks.timeline.lastIndexOf('event:follow_up_delivery');
    expect(persistedAt).toBeGreaterThanOrEqual(0);
    expect(persistedAt).toBeLessThan(deliveredAt);
    expect(deliveredAt).toBeLessThan(followUpAt);
    expect(mocks.persistedEventTypes).toContain('follow_up_delivery');
    expect(events.find((item) => item.event.type === 'follow_up_delivery')?.event.persistedBy).toBe(
      'main',
    );
  });

  it('rejects read-only ACP sessions because ask mode cannot enforce the contract', async () => {
    const start = startSession(['/repo'], ['r1'], 'coder', {
      provider: 'cursor',
      codexMode: 'read-only',
    });
    await expect(start).rejects.toThrow('cannot guarantee a provider-enforced read-only session');
    expect(vi.mocked(spawn)).not.toHaveBeenCalled();
  });

  it('sends immediately when the ACP session is idle', async () => {
    const proc = createFakeAcpProcess();
    const session = await startAcpSession(proc);

    const sending = steerTurn(session.id, 'hello', []);
    await acknowledgeLastRequest(proc, 'session/set_mode');
    await acknowledgeLastRequest(proc, 'session/set_config_option');
    const result = await sending;
    expect(result).toMatchObject({
      disposition: 'sent',
      queueDepth: 0,
      requestId: expect.any(String),
      startedAt: expect.any(String),
    });
    expect(writtenRequests(proc, 'session/prompt')).toHaveLength(1);
  });

  it('registers ACP permission requests as pending approvals for companion/statusbar (H8)', async () => {
    const proc = createFakeAcpProcess();
    const session = await startAcpSession(proc);
    await sendConfiguredMessage(proc, session.id, 'run a thing');

    emit(proc, {
      jsonrpc: '2.0',
      id: 'perm-1',
      method: 'session/request_permission',
      params: {
        sessionId: 'acp-1',
        toolCall: { title: 'Run tests', kind: 'execute', rawInput: { command: 'npm test' } },
        options: [{ optionId: 'allow-once', kind: 'allow_once', name: 'Allow once' }],
      },
    });

    const pending = listPendingApprovalRequests();
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({
      sessionId: session.id,
      kind: 'permissions',
    });
  });
  it('auto-approves Cursor tool requests only while the thread has Full access', async () => {
    mocks.settings.codexMode = 'full-access';
    const proc = createFakeAcpProcess();
    const session = await startAcpSession(proc);
    await sendConfiguredMessage(proc, session.id, 'run tests');
    emit(proc, {
      jsonrpc: '2.0',
      id: 'full-perm',
      method: 'session/request_permission',
      params: {
        sessionId: 'acp-1',
        toolCall: { title: 'Run tests', kind: 'execute' },
        options: [{ optionId: 'allow-once', kind: 'allow_once', name: 'Allow once' }],
      },
    });
    expect(listPendingApprovalRequests()).toHaveLength(0);
    expect(
      proc.written.some((line) => line.includes('full-perm') && line.includes('allow-once')),
    ).toBe(true);
    expect(events.some((e) => e.event.type === 'approval_request')).toBe(false);
  });

  it('keeps a Codex session on its own model when the desktop default is Claude', async () => {
    Object.assign(mocks.settings, { llmProvider: 'claude', openaiModel: 'opus' });
    const proc = createFakeAcpProcess();
    const session = await startAcpSession(proc, { provider: 'codex', model: 'gpt-6.2-sol' });
    await sendMessage(session.id, 'from the phone', [], { companion: true });
    expect(writtenRequests(proc, 'turn/start').at(-1)?.params).toMatchObject({
      model: 'gpt-6.2-sol',
    });
  });

  it('does not start Codex on the default model of another provider', async () => {
    Object.assign(mocks.settings, { llmProvider: 'claude', openaiModel: 'opus' });
    const proc = createFakeAcpProcess();
    await startAcpSession(proc, { provider: 'codex' });
    expect(writtenRequests(proc, 'thread/start').at(-1)?.params).toMatchObject({
      model: 'gpt-6.3-astra',
    });
  });

  it('uses Codex automatic approval review without changing the workspace sandbox', async () => {
    const proc = createFakeAcpProcess();
    const session = await startAcpSession(proc, { provider: 'codex' });
    await sendMessage(session.id, 'implement', [], {
      permissionMode: 'on-request',
      permissionProfile: 'auto-review',
    });
    expect(writtenRequests(proc, 'turn/start').at(-1)?.params).toMatchObject({
      approvalPolicy: 'on-request',
      approvalsReviewer: 'auto_review',
      sandboxPolicy: { type: 'workspaceWrite' },
    });
    emit(proc, {
      jsonrpc: '2.0',
      method: 'turn/completed',
      params: { turn: { id: 'first', status: 'completed' } },
    });
    await sendMessage(session.id, 'next', [], {
      permissionMode: 'on-request',
      permissionProfile: 'default',
    });
    expect(writtenRequests(proc, 'turn/start').at(-1)?.params).toMatchObject({
      approvalsReviewer: 'user',
    });
  });
  it('reads the access modes advertised by the live ACP session', async () => {
    const proc = createFakeAcpProcess();
    mocks.spawnResults.push(proc);
    const starting = startSession(['/repo'], ['r1'], 'coder', { provider: 'devin' });
    await waitForSpawn();
    emit(proc, INIT_RESULT(true));
    emit(proc, {
      jsonrpc: '2.0',
      id: 's1',
      result: {
        sessionId: 'acp-1',
        modes: {
          availableModes: [{ id: 'accept-edits', name: 'Code' }],
          currentModeId: 'accept-edits',
        },
      },
    });
    const session = await starting;
    expect(session.capabilities?.accessModes).toEqual(['accept-edits']);
    await expect(
      sendMessage(session.id, 'run', [], { permissionMode: 'full-access' }),
    ).rejects.toThrow('does not advertise');
    expect(writtenRequests(proc, 'session/prompt')).toHaveLength(0);
  });
  it('keeps effective and selected access unchanged when ACP rejects a transition', async () => {
    const proc = createFakeAcpProcess();
    const session = await startAcpSession(proc);
    await sendConfiguredMessage(proc, session.id, 'first');
    emit(proc, { jsonrpc: '2.0', id: 'first', result: { stopReason: 'end_turn' } });
    const before = getAgentToolSessionContext(session.id);
    const changing = sendMessage(session.id, 'next', [], { permissionMode: 'full-access' });
    const rejected = expect(changing).rejects.toThrow('rejected');
    await vi.waitFor(() => expect(writtenRequests(proc, 'session/set_mode')).toHaveLength(2));
    expect(getAgentToolSessionContext(session.id)).toEqual(before);
    emit(proc, {
      jsonrpc: '2.0',
      id: writtenRequests(proc, 'session/set_mode').at(-1)?.id,
      error: { message: 'blocked' },
    });
    await rejected;
    expect(getAgentToolSessionContext(session.id)).toEqual(before);
    expect(getCodexSession(session.id)?.mode).toBe('workspace-auto');
  });
  it('preserves automatic approval review across a Plan turn and an optionless queued follow-up', async () => {
    const proc = createFakeAcpProcess();
    const session = await startAcpSession(proc, {
      provider: 'codex',
      codexMode: 'on-request',
      permissionProfile: 'auto-review',
    });
    await sendMessage(session.id, 'plan', [], { collaborationMode: 'plan' });
    await acknowledgeLastRequest(proc, 'turn/start');
    expect(getAgentToolSessionContext(session.id)?.mode).toBe('read-only');
    await followUpTurn({
      sessionId: session.id,
      requestId: 'after-plan',
      intent: 'queue',
      message: 'implement',
    });
    emit(proc, {
      jsonrpc: '2.0',
      method: 'turn/completed',
      params: { turn: { id: 'plan', status: 'completed' } },
    });
    await vi.waitFor(() => expect(writtenRequests(proc, 'turn/start')).toHaveLength(2));
    expect(writtenRequests(proc, 'turn/start').at(-1)?.params).toMatchObject({
      approvalsReviewer: 'auto_review',
      sandboxPolicy: { type: 'workspaceWrite' },
    });
  });
  it('tracks pending starts before checkout validation registers a session', async () => {
    const { validateThreadCheckouts } = await import('../thread-checkout.service.js');
    const gate = Promise.withResolvers<never>();
    vi.mocked(validateThreadCheckouts).mockReturnValueOnce(gate.promise);
    const starting = startSession(['/repo'], ['r1'], 'coder', { threadId: 'pending-chat' });
    expect(hasPendingSessionStarts()).toBe(true);
    gate.reject(new Error('checkout unavailable'));
    await expect(starting).rejects.toThrow('checkout unavailable');
    expect(hasPendingSessionStarts()).toBe(false);
  });

  it('starts Opus without reporting work until the first send', async () => {
    const proc = createFakeAcpProcess();
    const session = await startAcpSession(proc, {
      provider: 'claude',
      model: 'opus',
      codexMode: 'full-access',
    });
    expect(session.status).toBe('ready');
    expect(events.filter(({ event }) => event.type === 'status')).toEqual([]);
    const sending = sendMessage(session.id, 'first prompt', [], { model: 'opus' });
    await acknowledgeLastRequest(proc, 'session/set_mode');
    await acknowledgeLastRequest(proc, 'session/set_config_option');
    await sending;
    expect(events.map(({ event }) => event)).toContainEqual(
      expect.objectContaining({ type: 'status', status: 'thinking' }),
    );
    expect(writtenRequests(proc, 'session/prompt')).toHaveLength(1);
  });

  it('keeps Claude busy when a stale composer attempts a second direct send', async () => {
    const proc = createFakeAcpProcess();
    const session = await startAcpSession(proc, { provider: 'claude', model: 'opus' });
    const sending = sendMessage(session.id, 'watch CI', [], { model: 'opus' });
    await acknowledgeLastRequest(proc, 'session/set_mode');
    await acknowledgeLastRequest(proc, 'session/set_config_option');
    await sending;
    await expect(sendMessage(session.id, 'also check this')).rejects.toThrow('Queue a follow-up');
    expect(getCodexSession(session.id)?.status).toBe('busy');
    expect(writtenRequests(proc, 'session/prompt')).toHaveLength(1);
    expect(writtenRequests(proc, 'session/set_mode')).toHaveLength(1);
    expect(await steerTurn(session.id, 'also check this')).toMatchObject({ disposition: 'queued' });
    expect(events.some(({ event }) => event.turnOutcome === 'failed')).toBe(false);
  });

  it('selects Claude’s eligible model before enabling Auto review', async () => {
    const proc = createFakeAcpProcess();
    const session = await startAcpSession(proc, {
      provider: 'claude',
      codexMode: 'on-request',
      permissionProfile: 'auto-review',
    });
    const sending = sendMessage(session.id, 'work', [], { model: 'opus' });
    await vi.waitFor(() =>
      expect(writtenRequests(proc, 'session/set_config_option')).toHaveLength(1),
    );
    expect(writtenRequests(proc, 'session/set_mode')).toHaveLength(0);
    await acknowledgeLastRequest(proc, 'session/set_config_option');
    await acknowledgeLastRequest(proc, 'session/set_mode');
    await sending;
    expect(writtenRequests(proc, 'session/set_mode').at(-1)?.params).toMatchObject({
      modeId: 'auto',
    });
  });
});

describe('Muse Code managed sessions', () => {
  const endpoint = { port: 4455, url: 'http://127.0.0.1:4455/mcp' };
  const options = { provider: 'muse' as const };
  const originalSettings = { ...mocks.settings };

  beforeEach(() => {
    mocks.settings.llmProvider = 'codex';
    mocks.settings.enabledLlmProviders = ['codex', 'muse'];
    mocks.settings.codexMode = 'on-request';
    mocks.threadRepoIds = ['r1'];
    mocks.workspaceId = undefined;
    mocks.membershipAllowed = true;
    mocks.continuation = '';
    mocks.personas['coder'] = {
      capabilities: { canWriteFiles: true, canRunCommands: true, canReadFiles: true },
    };
    mocks.personas['reader'] = {
      capabilities: { canWriteFiles: false, canRunCommands: false, canReadFiles: true },
    };
    setAgentMcpEndpoint(endpoint);
  });
  afterEach(() => {
    stopAllSessions();
    setAgentMcpEndpoint(undefined);
    Object.assign(mocks.settings, originalSettings);
    vi.clearAllMocks();
  });

  async function launch(proc: FakeAcpProcess, resume = false) {
    mocks.spawnResults.push(proc);
    const started = startSession(['/repo'], ['r1'], 'coder', {
      ...options,
      ...(resume ? { providerThreadId: 'native' } : {}),
    });
    await waitForSpawn();
    const init = writtenRequests(proc, 'initialize')[0];
    emit(proc, {
      jsonrpc: '2.0',
      id: init.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true, mcpCapabilities: { http: true } },
      },
    });
    const request = writtenRequests(proc, resume ? 'session/load' : 'session/new')[0];
    expect(request.params).toMatchObject({
      cwd: '/repo',
      _meta: { systemPrompt: 'system prompt' },
      mcpServers: [
        {
          type: 'http',
          url: endpoint.url,
          name: 'mezair',
          headers: [{ name: 'Authorization', value: expect.stringMatching(/^Bearer .+/) }],
        },
      ],
      ...(resume ? { sessionId: 'native' } : {}),
    });
    emit(proc, {
      jsonrpc: '2.0',
      id: request.id,
      result: { sessionId: 'native', modes: { availableModes: [{ id: 'on-request' }] } },
    });
    return started;
  }

  it('passes only the quota category to turn history', async () => {
    const proc = createFakeAcpProcess();
    const session = await launch(proc);
    const events: CodexEventSubscription[] = [];
    const unsubscribe = subscribeToCodexEvents((event) => events.push(event));
    try {
      const sending = sendMessage(session.id, 'hello', [], { model: 'auto' });
      await acknowledgeLastRequest(proc, 'session/set_mode');
      await acknowledgeLastRequest(proc, 'session/set_config_option');
      await sending;
      emit(proc, {
        jsonrpc: '2.0',
        id: writtenRequests(proc, 'session/prompt')[0].id,
        error: { code: -32029, message: 'provider details' },
      });
      expect(events.find(({ event }) => event.type === 'turn_outcome')?.event).toEqual({
        type: 'turn_outcome',
        turnOutcome: 'failed',
        turnFailure: 'muse-quota',
      });
    } finally {
      unsubscribe();
    }
  });

  it.each([false, true])(
    'uses one scoped MCP server, native persona and explicit model effort (resume=%s)',
    async (resume) => {
      const proc = createFakeAcpProcess();
      const session = await launch(proc, resume);
      expect(session).toMatchObject({
        provider: 'muse',
        continuity: resume ? 'resumed' : 'new',
        resumable: true,
      });
      expect(claimSessionForBrowser(session.id)).toBeNull();
      await expect(
        sendMessage(session.id, 'no', [], { collaborationMode: 'plan' }),
      ).rejects.toThrow('on-request');
      const sending = sendMessage(session.id, 'hello', [], {
        model: 'muse-spark-1.3',
        reasoningEffort: 'low',
      });
      await acknowledgeLastRequest(proc, 'session/set_mode');
      await acknowledgeLastRequest(proc, 'session/set_config_option');
      await sending;
      expect(writtenRequests(proc, 'session/set_mode')[0].params).toMatchObject({
        modeId: 'on-request',
      });
      expect(writtenRequests(proc, 'session/set_config_option')[0].params).toMatchObject({
        configId: 'model',
        value: 'muse-spark-1.3',
      });
      const prompt = writtenRequests(proc, 'session/prompt')[0];
      expect(prompt.params).toEqual({
        sessionId: 'native',
        prompt: [{ type: 'text', text: 'hello' }],
        _meta: { reasoningEffort: 'low' },
      });
      expect(getAgentToolSessionContext(session.id)).toMatchObject({
        provider: 'muse',
        repoIds: ['r1'],
        mode: 'on-request',
      });
      emit(proc, {
        jsonrpc: '2.0',
        id: 'invalid',
        method: 'session/request_permission',
        params: {
          sessionId: 'native',
          options: [{ optionId: 'allow_once', kind: 'allow_once', name: 'Allow once' }],
        },
      });
      resolveApproval(session.id, 'invalid', 'unexpected' as never);
      expect(JSON.parse(proc.written.at(-1)!)).toMatchObject({
        id: 'invalid',
        result: { outcome: { outcome: 'cancelled' } },
      });
      mocks.settings.enabledLlmProviders = ['codex'];
      expect(getAgentToolSessionContext(session.id)).toBeUndefined();
      mocks.settings.enabledLlmProviders = ['codex', 'muse'];
      interruptTurn(session.id);
      expect(writtenRequests(proc, 'session/cancel')).toHaveLength(1);
      expect(getAgentToolSessionContext(session.id)).toBeUndefined();
      emit(proc, { jsonrpc: '2.0', id: prompt.id, result: { stopReason: 'cancelled' } });
      await tick();
      expect(getSessionStatus(session.id)).toBe('ready');
    },
  );

  it('keeps an unbound question open until the submitted selections fit its limits', async () => {
    const proc = createFakeAcpProcess();
    const session = await launch(proc);
    emit(proc, {
      jsonrpc: '2.0',
      id: 'pick',
      method: 'item/tool/requestUserInput',
      params: {
        questions: [
          {
            id: 'features',
            header: 'Checks',
            question: 'Which checks?',
            allowMultiple: true,
            options: [{ label: 'Lint' }, { label: 'Test' }],
            limits: { minSelections: 2, maxSelections: 2, maxTextLength: 500 },
          },
        ],
      },
    });
    const answer = (features: string[]) =>
      resolveInputRequest(session.id, 'pick', { kind: 'user_input', answers: { features } });
    expect(() => answer(['Lint'])).toThrow('selection count');
    expect(() => answer(['Lint', 'Other'])).toThrow('selection count');
    answer(['Lint', 'Test']);
    expect(JSON.parse(proc.written.at(-1)!)).toMatchObject({
      id: 'pick',
      result: { answers: { features: { answers: ['Lint', 'Test'] } } },
    });
  });

  it('uses the CLI default without forwarding the primary provider reasoning level', async () => {
    const proc = createFakeAcpProcess();
    const session = await launch(proc);
    const sending = sendMessage(session.id, 'hello', [], {
      model: 'auto',
      reasoningEffort: 'persistent',
    });
    await acknowledgeLastRequest(proc, 'session/set_mode');
    await acknowledgeLastRequest(proc, 'session/set_config_option');
    await sending;
    expect(writtenRequests(proc, 'session/set_config_option')[0].params).toMatchObject({
      value: 'auto',
    });
    expect(writtenRequests(proc, 'session/prompt')[0].params).not.toHaveProperty('_meta');
  });

  it('fails closed before trust or startup outside the supported local scope', async () => {
    for (const codexMode of ['read-only', 'workspace-auto', 'full-access'] as const)
      await expect(
        startSession(['/repo'], ['r1'], 'coder', { ...options, codexMode }),
      ).rejects.toThrow();
    await expect(startSession(['/repo'], ['r1'], 'reader', options)).rejects.toThrow(
      'read-only sandbox',
    );
    await expect(
      startSession(['/repo'], ['r1'], 'coder', { ...options, origin: 'browser' }),
    ).rejects.toThrow('local Desktop');
    await expect(
      startSession(['/repo'], ['r1'], 'coder', options, {
        ...options,
        headless: true,
        model: 'auto',
        codexMode: 'on-request',
        bypassEnabledProviderGate: true,
      }),
    ).rejects.toThrow('local Desktop');
    await expect(startSession(['/repo', '/repo2'], ['r1', 'r2'], 'coder', options)).rejects.toThrow(
      'one local repository',
    );
    setAgentMcpEndpoint(undefined);
    await expect(startSession(['/repo'], ['r1'], 'coder', options)).rejects.toThrow('MCP server');
    mocks.settings.enabledLlmProviders = ['codex'];
    await expect(startSession(['/repo'], ['r1'], 'coder', options)).rejects.toThrow('not enabled');
    expect(confirmMuseWorkspace).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
  });
});

describe('Antigravity ACP', () => {
  beforeEach(() => {
    mocks.settings.llmProvider = 'agy';
    mocks.settings.openaiModel = 'auto';
    mocks.settings.enabledLlmProviders = [
      ...(mocks.settings.enabledLlmProviders as string[]).filter((provider) => provider !== 'agy'),
      'agy',
    ];
    mocks.settings.codexMode = 'on-request';
    mocks.membershipAllowed = true;
    mocks.continuation = '';
    mocks.personas['reader'] = {
      capabilities: { canWriteFiles: false, canRunCommands: false, canReadFiles: true },
    };
  });

  afterEach(() => {
    stopAllSessions();
    setAgentMcpEndpoint(undefined);
    vi.clearAllMocks();
    vi.unstubAllEnvs();
  });

  function launch(proc: FakeAcpProcess, options?: Parameters<typeof startSession>[3]) {
    mocks.spawnResults.push(proc);
    return startSession(['/repo'], ['r1'], 'coder', options);
  }

  async function initialize(proc: FakeAcpProcess, capabilities: Record<string, unknown> = {}) {
    await waitForSpawn();
    const request = writtenRequests(proc, 'initialize')[0];
    emit(proc, {
      jsonrpc: '2.0',
      id: request.id,
      result: { protocolVersion: 1, agentCapabilities: capabilities },
    });
  }

  const variant = 'gemini-4-hydrogen-medium';
  const original = 'gemini-helium-high';
  async function openWithModels(proc: FakeAcpProcess, resume = false) {
    const started = launch(proc, {
      providerThreadId: resume ? 'agy-local' : undefined,
      model: variant,
    });
    await initialize(proc, { loadSession: true });
    const request = writtenRequests(proc, resume ? 'session/load' : 'session/new')[0];
    emit(proc, {
      jsonrpc: '2.0',
      id: request.id,
      result: {
        ...(!resume ? { sessionId: 'agy-local' } : {}),
        models: {
          currentModelId: original,
          availableModels: [original, variant].map((modelId) => ({ modelId })),
        },
      },
    });
    return started;
  }

  function configuration(family: string, level: string, mode = 'default') {
    return {
      configOptions: [
        { id: 'model', currentValue: family },
        { id: 'thought_level', currentValue: level },
        { id: 'mode', currentValue: mode },
      ],
    };
  }

  it.each([false, true])(
    'applies the exact model before a prompt and can return to the session default (resume=%s)',
    async (resume) => {
      const proc = createFakeAcpProcess();
      const session = await openWithModels(proc, resume);
      const sending = sendMessage(session.id, 'first');
      await acknowledgeLastRequest(proc, 'session/set_mode');
      const change = writtenRequests(proc, 'session/set_config_option')[0];
      expect(change.params).toEqual({ sessionId: 'agy-local', configId: 'model', value: variant });
      expect(writtenRequests(proc, 'session/prompt')).toHaveLength(0);
      emit(proc, {
        jsonrpc: '2.0',
        id: change.id,
        result: configuration('gemini-4-hydrogen', 'medium'),
      });
      await sending;
      expect(getCodexSessionModel(session.id)).toBe(variant);
      const prompt = writtenRequests(proc, 'session/prompt')[0];
      emit(proc, { jsonrpc: '2.0', id: prompt.id, result: { stopReason: 'end_turn' } });

      const reset = sendMessage(session.id, 'second', [], { model: 'auto' });
      await vi.waitFor(() => expect(writtenRequests(proc, 'session/set_mode')).toHaveLength(2));
      await acknowledgeLastRequest(proc, 'session/set_mode');
      const restore = writtenRequests(proc, 'session/set_config_option')[1];
      expect(restore.params).toMatchObject({ configId: 'model', value: original });
      emit(proc, {
        jsonrpc: '2.0',
        id: restore.id,
        result: configuration('gemini-helium', 'high'),
      });
      await reset;
      expect(getCodexSessionModel(session.id)).toBe('auto');
      expect(writtenRequests(proc, 'session/prompt')).toHaveLength(2);
    },
  );

  it.each([
    { error: { code: -32602, message: 'private' } },
    { result: {} },
    { result: configuration('gemini-4-hydrogen', 'high') },
    { result: configuration(variant, 'low') },
    {
      result: {
        configOptions: [
          ...configuration('gemini-4-hydrogen', 'medium').configOptions,
          { id: 'mode', currentValue: 'auto' },
        ],
      },
    },
    { result: configuration('gemini-helium', 'medium') },
    { result: configuration('gemini-4-hydrogen', 'medium', 'auto') },
  ])('blocks the prompt on rejected or mismatched model confirmation (%j)', async (reply) => {
    const proc = createFakeAcpProcess();
    const session = await openWithModels(proc);
    const sending = expect(sendMessage(session.id, 'sensitive')).rejects.toThrow(
      /Antigravity.*model/,
    );
    await acknowledgeLastRequest(proc, 'session/set_mode');
    const change = writtenRequests(proc, 'session/set_config_option')[0];
    emit(proc, { jsonrpc: '2.0', id: change.id, ...reply });
    await sending;
    expect(writtenRequests(proc, 'session/prompt')).toHaveLength(0);
  });

  it('shares a deadline across both phone confirmations and ignores a late model reply', async () => {
    const proc = createFakeAcpProcess();
    const session = await openWithModels(proc);
    vi.useFakeTimers();
    try {
      const sending = expect(
        sendMessage(session.id, 'phone', [], { companion: true }),
      ).rejects.toThrow(/did not acknowledge|timed out/);
      await vi.advanceTimersByTimeAsync(8_000);
      const mode = writtenRequests(proc, 'session/set_mode')[0];
      emit(proc, { jsonrpc: '2.0', id: mode.id, result: {} });
      await vi.advanceTimersByTimeAsync(3_000);
      const change = writtenRequests(proc, 'session/set_config_option')[0];
      await sending;
      emit(proc, {
        jsonrpc: '2.0',
        id: change.id,
        result: configuration('gemini-4-hydrogen', 'medium'),
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(writtenRequests(proc, 'session/prompt')).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([true, false])(
    'only commits queued phone work on confirmed dispatch (accepted=%s)',
    async (accepted) => {
      const proc = createFakeAcpProcess();
      const session = await openWithModels(proc);
      const first = sendMessage(session.id, 'first', [], { model: 'auto' });
      await acknowledgeLastRequest(proc, 'session/set_mode');
      await first;
      const onQueuedDispatch = vi.fn();
      const request = {
        sessionId: session.id,
        requestId: 'phone-2',
        intent: 'queue' as const,
        message: 'second',
      };
      const queued = await followUpTurn(request, {
        model: variant,
        companion: true,
        onQueuedDispatch,
      });
      expect(queued.status).toBe('queued');
      const firstPrompt = writtenRequests(proc, 'session/prompt')[0];
      emit(proc, { jsonrpc: '2.0', id: firstPrompt.id, result: { stopReason: 'end_turn' } });
      await vi.waitFor(() => expect(writtenRequests(proc, 'session/set_mode')).toHaveLength(2));
      await acknowledgeLastRequest(proc, 'session/set_mode');
      const change = writtenRequests(proc, 'session/set_config_option')[0];
      expect(onQueuedDispatch).not.toHaveBeenCalled();
      emit(proc, {
        jsonrpc: '2.0',
        id: change.id,
        result: configuration('gemini-4-hydrogen', accepted ? 'medium' : 'low'),
      });
      await vi.waitFor(async () =>
        expect(await followUpTurn(request)).toMatchObject({
          status: accepted ? 'delivered' : 'failed',
        }),
      );
      expect(writtenRequests(proc, 'session/prompt')).toHaveLength(accepted ? 2 : 1);
      expect(onQueuedDispatch).toHaveBeenCalledTimes(accepted ? 1 : 0);
    },
  );

  it('honours cancellation while the model confirmation is pending', async () => {
    const proc = createFakeAcpProcess();
    const session = await openWithModels(proc);
    const sending = expect(sendMessage(session.id, 'sensitive')).rejects.toThrow(
      /cancelled|stopped/,
    );
    await acknowledgeLastRequest(proc, 'session/set_mode');
    const change = writtenRequests(proc, 'session/set_config_option')[0];
    interruptTurn(session.id);
    emit(proc, {
      jsonrpc: '2.0',
      id: change.id,
      result: configuration('gemini-4-hydrogen', 'medium'),
    });
    await sending;
    expect(writtenRequests(proc, 'session/prompt')).toHaveLength(0);
  });

  it('runs the CLI default with one-time approval, streaming and cancellation', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'another-provider-key');
    vi.stubEnv('GEMINI_API_KEY', 'ambient-google-key');
    setAgentMcpEndpoint({ port: 4455, url: 'http://127.0.0.1:4455/mcp', shimPath: '/shim' });
    const proc = createFakeAcpProcess();
    const started = launch(proc);
    await waitForSpawn();
    expect(vi.mocked(spawn)).toHaveBeenCalledWith(
      'agy',
      ['acp', '--stdio', '--sandbox', '--disable-telemetry'],
      expect.objectContaining({ cwd: '/repo' }),
    );
    const env = vi.mocked(spawn).mock.calls[0][2]?.env;
    expect(env).not.toHaveProperty('OPENAI_API_KEY');
    expect(env).not.toHaveProperty('GEMINI_API_KEY');
    emit(proc, INIT_RESULT(true)); // Unrelated reply cannot enable resume or open a session.
    expect(writtenRequests(proc, 'session/new')).toHaveLength(0);
    await initialize(proc);
    const request = writtenRequests(proc, 'session/new')[0];
    expect(request.params).toEqual({
      cwd: '/repo',
      mcpServers: [
        {
          name: 'mezair',
          command: process.execPath,
          args: ['/shim'],
          env: [
            { name: 'ELECTRON_RUN_AS_NODE', value: '1' },
            { name: 'MEZAIR_MCP_URL', value: 'http://127.0.0.1:4455/mcp' },
            { name: 'MEZAIR_MCP_TOKEN', value: expect.any(String) },
          ],
        },
      ],
    });
    expect(env).not.toHaveProperty('MEZAIR_MCP_TOKEN');
    emit(proc, { jsonrpc: '2.0', id: request.id, result: { sessionId: 'agy-local' } });
    const session = await started;
    expect(session).toMatchObject({
      provider: 'agy',
      resumable: false,
      capabilities: { accessModes: [], midTurnSend: 'queue', readOnlySession: false },
    });
    expect(claimSessionForBrowser(session.id)).toBeNull();
    await expect(
      sendMessage(session.id, 'plan', [], { collaborationMode: 'plan' }),
    ).rejects.toThrow('on-request');
    await expect(sendMessage(session.id, 'switch', [], { model: 'custom' })).rejects.toThrow('CLI');

    const events: CodexEventSubscription[] = [];
    const unsubscribe = subscribeToCodexEvents((event) => events.push(event));
    try {
      const sending = sendMessage(session.id, 'hello');
      await vi.waitFor(() => expect(writtenRequests(proc, 'session/set_mode')).toHaveLength(1));
      const mode = writtenRequests(proc, 'session/set_mode')[0];
      expect(mode.params).toEqual({ sessionId: 'agy-local', modeId: 'default' });
      expect(writtenRequests(proc, 'session/prompt')).toHaveLength(0);
      emit(proc, { jsonrpc: '2.0', id: mode.id, result: {} });
      await sending;
      const prompt = writtenRequests(proc, 'session/prompt')[0];
      await expect(sendMessage(session.id, 'overlapping')).rejects.toThrow('Queue a follow-up');
      expect(writtenRequests(proc, 'session/prompt')).toHaveLength(1);
      expect(prompt.params).toEqual({
        sessionId: 'agy-local',
        prompt: [{ type: 'text', text: '[System instructions]\nsystem prompt\n\nhello' }],
      });
      expect(writtenRequests(proc, 'authenticate')).toHaveLength(0);
      expect(writtenRequests(proc, 'session/set_config_option')).toHaveLength(0);
      emit(proc, {
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: 'agy-local',
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'Hello' },
          },
        },
      });
      expect(events.map(({ event }) => event)).toContainEqual(
        expect.objectContaining({ type: 'text', text: 'Hello', agentLabel: 'Antigravity' }),
      );
      emit(proc, {
        jsonrpc: '2.0',
        id: 'permission',
        method: 'session/request_permission',
        params: {
          sessionId: 'agy-local',
          toolCall: {
            title: 'git status',
            name: 'run_command',
            kind: 'execute',
            args: { CommandLine: 'git status', WaitMsBeforeAsync: 5000, toolSummary: 'Git status' },
            rawInput: {
              CommandLine: 'git status',
              WaitMsBeforeAsync: 5000,
              toolSummary: 'Git status',
            },
          },
          options: [
            { optionId: 'always', kind: 'allow_always' },
            { optionId: 'once', kind: 'allow_once' },
          ],
        },
      });
      expect(listPendingApprovalRequests()).toMatchObject([
        { command: 'git status', oneTime: { provider: 'agy', reviewId: expect.any(String) } },
      ]);
      resolveApproval(session.id, 'permission', 'acceptForSession');
      expect(JSON.parse(proc.written.at(-1)!)).toMatchObject({
        id: 'permission',
        result: { outcome: { outcome: 'selected', optionId: 'once' } },
      });
      emit(proc, {
        jsonrpc: '2.0',
        id: 'pending-on-cancel',
        method: 'session/request_permission',
        params: {
          sessionId: 'agy-local',
          options: [{ optionId: 'once', kind: 'allow_once' }],
        },
      });
      expect(listPendingApprovalRequests()).toHaveLength(1);
      interruptTurn(session.id);
      expect(writtenRequests(proc, 'session/cancel')).toEqual([
        expect.objectContaining({ params: { sessionId: 'agy-local' } }),
      ]);
      expect(JSON.parse(proc.written.at(-1)!)).toMatchObject({
        id: 'pending-on-cancel',
        result: { outcome: { outcome: 'cancelled' } },
      });
      expect(listPendingApprovalRequests()).toHaveLength(0);
      expect(events.map(({ event }) => event)).toContainEqual(
        expect.objectContaining({
          type: 'request_resolved',
          resolvedRequestId: 'pending-on-cancel',
        }),
      );
      emit(proc, { jsonrpc: '2.0', id: prompt.id, result: { stopReason: 'cancelled' } });
      expect(events.map(({ event }) => event)).toContainEqual(
        expect.objectContaining({ type: 'turn_outcome', turnOutcome: 'interrupted' }),
      );
      expect(getCodexSession(session.id)?.status).toBe('ready');
    } finally {
      unsubscribe();
    }
  });

  it.each([
    { error: { code: -32602, message: 'invalid mode' } },
    { result: { stopReason: 'end_turn' } },
    { result: true },
  ])('stops a prompt if mode setup fails (%j)', async (reply) => {
    const proc = createFakeAcpProcess();
    const started = launch(proc, { providerThreadId: 'previous' });
    await initialize(proc, { loadSession: true });
    const load = writtenRequests(proc, 'session/load')[0];
    emit(proc, { jsonrpc: '2.0', id: load.id, result: {} });
    const session = await started;
    const sending = expect(sendMessage(session.id, 'hello')).rejects.toThrow('approval mode');
    await vi.waitFor(() => expect(writtenRequests(proc, 'session/set_mode')).toHaveLength(1));
    const mode = writtenRequests(proc, 'session/set_mode')[0];
    emit(proc, {
      jsonrpc: '2.0',
      id: 'unsolicited',
      method: 'session/request_permission',
      params: {
        sessionId: 'previous',
        options: [{ optionId: 'accept', kind: 'allow_once' }],
      },
    });
    expect(JSON.parse(proc.written.at(-1)!)).toEqual({
      jsonrpc: '2.0',
      id: 'unsolicited',
      result: { outcome: { outcome: 'cancelled' } },
    });
    expect(listPendingApprovalRequests()).toHaveLength(0);
    emit(proc, { jsonrpc: '2.0', id: mode.id, ...reply });
    await sending;
    expect(writtenRequests(proc, 'session/prompt')).toHaveLength(0);
  });

  it('does not dispatch a prompt after cancellation during send preparation', async () => {
    const proc = createFakeAcpProcess();
    const started = launch(proc);
    await initialize(proc);
    const request = writtenRequests(proc, 'session/new')[0];
    emit(proc, { jsonrpc: '2.0', id: request.id, result: { sessionId: 'agy-local' } });
    const session = await started;
    let finishPreparation!: (handled: boolean) => void;
    const prepare = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          finishPreparation = resolve;
        }),
    );
    const sending = expect(
      sendMessage(session.id, 'hello', [], undefined, undefined, prepare),
    ).rejects.toThrow('cancelled before it started');
    await vi.waitFor(() => expect(prepare).toHaveBeenCalledTimes(1));
    interruptTurn(session.id);
    finishPreparation(false);
    await sending;
    expect(writtenRequests(proc, 'session/set_mode')).toHaveLength(0);
    expect(writtenRequests(proc, 'session/prompt')).toHaveLength(0);
  });

  it('gates resume and HTTP MCP on initialize capabilities and accepts an empty load reply', async () => {
    setAgentMcpEndpoint({ port: 4455, url: 'http://127.0.0.1:4455/mcp' });
    const proc = createFakeAcpProcess();
    const started = launch(proc, { providerThreadId: 'previous' });
    await initialize(proc, { loadSession: true, mcpCapabilities: { http: true } });
    const load = writtenRequests(proc, 'session/load')[0];
    expect(load.params).toEqual({
      cwd: '/repo',
      sessionId: 'previous',
      mcpServers: [
        {
          type: 'http',
          name: 'mezair',
          url: 'http://127.0.0.1:4455/mcp',
          headers: [{ name: 'Authorization', value: expect.stringMatching(/^Bearer /) }],
        },
      ],
    });
    emit(proc, { jsonrpc: '2.0', id: load.id, result: null });
    await expect(started).resolves.toMatchObject({
      providerThreadId: 'previous',
      continuity: 'resumed',
      resumable: true,
    });
  });

  it('starts fresh when native resume is absent', async () => {
    const proc = createFakeAcpProcess();
    const started = launch(proc, { providerThreadId: 'previous' });
    await initialize(proc);
    expect(writtenRequests(proc, 'session/load')).toHaveLength(0);
    const request = writtenRequests(proc, 'session/new')[0];
    emit(proc, { jsonrpc: '2.0', id: request.id, result: { sessionId: 'new' } });
    await expect(started).resolves.toMatchObject({
      providerThreadId: 'new',
      continuity: 'transcript-seeded',
      resumable: false,
    });
  });

  it('reports local sign-in when ACP requires auth without sending an authenticate request', async () => {
    const proc = createFakeAcpProcess();
    const started = launch(proc);
    const rejected = expect(started).rejects.toThrow('agy acp --login');
    await initialize(proc);
    const request = writtenRequests(proc, 'session/new')[0];
    emit(proc, {
      jsonrpc: '2.0',
      id: request.id,
      error: { code: -32000, message: 'private data' },
    });
    await rejected;
    expect(writtenRequests(proc, 'authenticate')).toHaveLength(0);
  });

  it('rejects unsupported access and non-Desktop launch before spawning', async () => {
    for (const codexMode of ['read-only', 'workspace-auto', 'full-access'] as const)
      await expect(startSession(['/repo'], ['r1'], 'coder', { codexMode })).rejects.toThrow();
    await expect(startSession(['/repo'], ['r1'], 'reader')).rejects.toThrow('read-only sandbox');
    await expect(startSession(['/repo'], ['r1'], 'coder', { origin: 'browser' })).rejects.toThrow(
      'local Desktop',
    );
    await expect(
      startSession(
        ['/repo'],
        ['r1'],
        'coder',
        {},
        {
          provider: 'agy',
          model: 'auto',
          codexMode: 'on-request',
          headless: true,
          bypassEnabledProviderGate: true,
        },
      ),
    ).rejects.toThrow('local Desktop');
    expect(spawn).not.toHaveBeenCalled();
  });
});
