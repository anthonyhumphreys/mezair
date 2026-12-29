import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { PassThrough } from 'node:stream';
import { handleCodexServerLine } from '../codex-protocol.service';
import { adaptProviderEventToAgentUIIntent } from '../codex-agent-ui.adapter';
import { MuseAgentProcess } from '../muse-agent-process';
import { getMuseCliStatus, museSpawnEnv, resolveMuseExecutable } from '../muse-bridge.service';
import { buildAcpMcpServers } from '../agent-mcp/injection';
import {
  mintAgentMcpToken,
  recordAgentMcpToolsListed,
  resetAgentMcpRegistryForTests,
  resolveAgentMcpToken,
  revokeAgentMcpToken,
  setAgentMcpEndpoint,
} from '../agent-mcp/registry';

const spawn = vi.hoisted(() => vi.fn());
vi.mock('@muse-code/sdk', () => ({ MuseClient: { spawn } }));

const permissionState = {
  profileId: ':ask-me',
  reviewerAuthority: 'human',
  reviewerAttached: true,
  axes: { approval: 'onRequest', reviewer: 'human', filesystem: 'sandboxed', network: 'off' },
};
const choice = {
  approvalId: 'approval',
  sessionId: 'native',
  toolName: 'bash',
  toolCallId: 'call',
  rawArgs: '{"command":"pwd"}',
  subject: { kind: 'shell', command: 'pwd' },
  availableChoices: [
    { choiceId: 'allow_session', decision: 'approvedForSession', scope: 'session' },
    { choiceId: 'allow_once', decision: 'approved', scope: 'once' },
    { choiceId: 'abort', decision: 'abort', scope: 'once' },
  ],
};
const url = 'http://127.0.0.1:4111/mcp';
const sessionId = 'native';
let cwd: string;
let token: string;
let proc: MuseAgentProcess;
type Json = Record<string, unknown>;
interface Message {
  id?: string;
  method?: string;
  params?: { update?: Json; options?: Json[]; requestId?: string };
  result?: Json;
  error?: { message: string };
}
let output: Message[];
const scope = vi.fn();
const wait = async (id: string) => {
  await vi.waitFor(() => expect(output.some((m) => m.id === id)).toBe(true), { interval: 2 });
  return output.find((m) => m.id === id)!;
};

function write(message: Json) {
  proc.stdin.write(JSON.stringify(message) + '\n');
}
function request(id: string, method: string, params: Json = {}) {
  write({ id, method, params: { sessionId, ...params } });
  return wait(id);
}

function fixture() {
  const frames = new PassThrough({ objectMode: true });
  const frame = (method: string, params: Json = {}, item?: Json) =>
    frames.write({
      frame: { method, params: { sessionId, ...params } },
      item,
    });
  const completion = Promise.withResolvers<Json>();
  const finish = (terminal: string, error?: Json) => {
    const params = { sessionId, turnId: 'turn', terminal, error };
    frame('turn/completed', params);
    completion.resolve({ kind: 'completed', params });
  };
  const state = {
    sessionId,
    workspaceRoot: cwd,
    activeTurnId: null,
    createdByClient: { name: 'mezair' },
    providerId: 'meta',
    modelId: 'sample',
    approvalMode: { mode: 'onRequest' },
    permissionState: structuredClone(permissionState),
  };
  const account = { state: 'accountLogin', credentialRequired: true, label: 'private identity' };
  const usage: Json = { subscriptionActive: true, tierName: 'Example' };
  const approval = vi.fn();
  const questions: Json[] = [];
  const cancel = vi.fn(async () => {
    finish('cancelled');
  });
  const session = {
    sessionId,
    onApproval: approval,
    onApprovalError: vi.fn(),
    onGapError: vi.fn(),
    fold: { pendingUserInputs: () => questions },
    answerUserInput: vi.fn(async () => ({ status: 'accepted' })),
    events: () => frames[Symbol.asyncIterator](),
    sendUserTurn: vi.fn(async () => ({ turnId: 'turn', completed: completion.promise, cancel })),
    setModel: vi.fn(async ({ modelId }: { modelId: string }) => {
      state.modelId = modelId;
    }),
  };
  const open = async ({ modelId }: { modelId?: string }) => {
    if (modelId) state.modelId = modelId;
    const live = resolveAgentMcpToken(token);
    if (live) recordAgentMcpToolsListed(live.context);
    return session;
  };
  const closed = Promise.withResolvers<void>();
  const client = {
    initializeResult: {
      sandboxAvailability: 'available',
      experimentalApi: true,
      grantedCapabilities: ['sessionMcp'],
      serverInfo: { version: '1.5.5' },
    },
    startSession: vi.fn(open),
    resumeSession: vi.fn(open),
    request: vi.fn(async (method: string) => {
      switch (method) {
        case 'account/read':
          return account;
        case 'usage/refresh':
          return usage;
        case 'session/read':
          return { session: state, pendingRequests: [] };
        case 'item/readOutput':
          return {
            eof: true,
            encoding: 'utf8',
            content: JSON.stringify({
              files: [
                {
                  path: 'file.txt',
                  hunks: [
                    { oldStart: 1, oldLines: 0, newStart: 1, newLines: 1, lines: ['+hello'] },
                  ],
                },
                { path: '../outside', hunks: [] },
              ],
            }),
          };
        default:
          throw new Error('Unexpected method');
      }
    }),
    command: vi.fn(async () => ({})),
    listModels: vi.fn(async () => ({
      models: [
        {
          providerId: 'meta',
          modelId: 'sample',
          displayLabel: 'Example',
          isDefault: true,
          variants: ['low', 'max'],
          reasoningEffortVariants: [],
          defaultReasoningEffort: 'max',
        },
        {
          providerId: 'meta',
          modelId: 'other',
          displayLabel: 'Other',
          variants: ['low', 'persistent', 'unknown'],
          defaultReasoningEffort: 'low',
        },
        { providerId: 'other', modelId: 'excluded' },
      ],
    })),
    onNotification: vi.fn(),
    close: vi.fn(async () => {
      closed.resolve();
      frames.end();
    }),
    closed: closed.promise,
  };
  const probe = {
    initializeResult: { ...client.initializeResult, sessionDurability: 'ephemeral' },
    startSession: vi.fn(async () => ({
      opening: { result: { session: { providerId: 'meta', modelId: 'other' } } },
    })),
    close: vi.fn(async () => {}),
  };
  spawn.mockImplementation(async ({ args }: { args: string[] }) =>
    args.includes('--no-session-log') ? { ...client, ...probe } : client,
  );
  return { client, session, state, account, usage, frame, finish, questions, cancel, probe };
}

let host: ReturnType<typeof fixture>;
function initialize() {
  return request('init', 'initialize', { clientInfo: { version: '1.2.3' } });
}
async function open(resume = false) {
  expect(await initialize()).toMatchObject({
    result: { agentCapabilities: { loadSession: true, mcpCapabilities: { http: true } } },
  });
  return request('open', resume ? 'session/load' : 'session/new', {
    cwd,
    _meta: { systemPrompt: 'Fixture persona' },
    mcpServers: buildAcpMcpServers({
      url,
      token,
      capabilities: { http: true, sse: false },
      execPath: process.execPath,
    }),
  });
}
async function begin() {
  expect(await open()).toMatchObject({ result: { sessionId } });
  write({
    id: 'prompt',
    method: 'session/prompt',
    params: { sessionId, prompt: [{ type: 'text', text: 'hello' }] },
  });
  await vi.waitFor(() => expect(host.session.sendUserTurn).toHaveBeenCalled(), { interval: 2 });
}

beforeEach(() => {
  cwd = realpathSync(mkdtempSync(join(tmpdir(), 'mezair-muse-')));
  const bin = join(cwd, '.local', 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, process.platform === 'win32' ? 'muse.exe' : 'muse'), '', { mode: 0o700 });
  vi.stubEnv('HOME', cwd);
  vi.stubEnv('USERPROFILE', cwd);
  vi.stubEnv('PATH', '.:relative');
  vi.stubEnv('META_API_KEY', 'ambient-key');
  vi.stubEnv('OPENAI_API_KEY', 'ambient-key');
  vi.stubEnv('SSH_AUTH_SOCK', 'private-agent');
  setAgentMcpEndpoint({ url, port: 4111 });
  token = mintAgentMcpToken('managed', () => ({
    sessionId: 'managed',
    repoIds: ['r'],
    provider: 'muse',
    mode: 'on-request',
    features: [],
  }));
  host = fixture();
  output = [];
  proc = new MuseAgentProcess('managed', cwd, 'auto', scope);
  proc.stdout.on('data', (chunk) => output.push(JSON.parse(chunk.toString())));
});
afterEach(async () => {
  if (proc.exitCode === null && proc.signalCode === null) {
    const ended = once(proc, 'exit');
    proc.kill();
    await ended;
  }
  expect(JSON.stringify(output)).not.toContain(token);
  resetAgentMcpRegistryForTests();
  vi.unstubAllEnvs();
  vi.resetAllMocks();
  rmSync(cwd, { force: true, recursive: true });
});

describe('Muse Code subscription and CLI discovery', () => {
  it('probes a native installation outside the repository and reports only public model and allowance fields', async () => {
    const allowance = {
      observedAtMs: 1,
      window: { windowDurationMins: 300, usedPercent: 4, resetsAtMs: 5 },
      weekly: { usedPercent: 102, resetsAtMs: 33 },
    };
    host.usage.usage = { ...allowance, unknown: 'private field' };
    const status = await getMuseCliStatus('1.2.3', true);
    expect(status).toMatchObject({
      state: 'ready',
      version: '1.5.5',
      tierName: 'Example',
      allowance,
    });
    expect(JSON.stringify(status)).not.toContain('private');
    expect(status.models.map((m) => [m.id, m.supportedReasoningEfforts])).toEqual([
      ['sample', ['low', 'max']],
      ['other', ['low']],
    ]);
    expect(spawn.mock.calls[0][0].cwd).not.toBe(cwd);
    expect(spawn.mock.calls[0][0].args).not.toContain('--trust-workspace');
    expect(host.probe.startSession).not.toHaveBeenCalled();
    expect(host.probe.close).toHaveBeenCalledOnce();
    expect(await resolveMuseExecutable({ PATH: '.' })).toBeUndefined();
    expect(museSpawnEnv().PATH.split(':')).not.toContain('.');
  });
  it.each([
    ['loggedOut', 'signed-out'],
    ['apiKey', 'api-key'],
    ['envKey', 'api-key'],
    ['future', 'unavailable'],
  ])('blocks the %s lane before any session', async (state, expected) => {
    host.account.state = state;
    expect(await getMuseCliStatus('desktop', true)).toMatchObject({ state: expected, models: [] });
    expect(host.client.request).not.toHaveBeenCalledWith('usage/refresh');
    expect(host.probe.startSession).not.toHaveBeenCalled();
  });
  it.each([false, undefined])(
    'requires positive entitlement even for a browser login (%s)',
    async (active) => {
      host.usage.subscriptionActive = active;
      expect(await initialize()).toHaveProperty('error');
      expect(host.client.startSession).not.toHaveBeenCalled();
    },
  );
  it('rejects unverified tooling without exposing stderr', async () => {
    host.client.initializeResult.grantedCapabilities = [];
    expect(await initialize()).toHaveProperty('error');
    expect(host.client.close).toHaveBeenCalled();
    spawn.mockRejectedValueOnce(new Error('private host diagnostic'));
    const status = await getMuseCliStatus('desktop', true);
    expect(status.state).toBe('incompatible');
    expect(JSON.stringify(status)).not.toContain('private host');
  });
});

describe('Muse Code session adapter', () => {
  it.each([false, true])(
    'passes a live HTTP bearer and persona over stdin on open (resume %s)',
    async (resume) => {
      expect(await open(resume)).toMatchObject({
        result: { sessionId, modes: { availableModes: [{ id: 'on-request' }] } },
      });
      const opts = spawn.mock.calls[0][0];
      expect(opts.museBin).toBe(await resolveMuseExecutable());
      expect(opts.args).toEqual([
        'serve',
        '--provider',
        'meta',
        '--contributor-mode',
        'off',
        '-c',
        'telemetry.enabled=false',
        '--trust-workspace',
      ]);
      expect(opts.env).toMatchObject({ MUSE_NO_AUTO_UPDATE: '1' });
      expect(JSON.stringify(opts)).not.toMatch(/ambient-key|private-agent/);
      expect(JSON.stringify(opts)).not.toContain(token);
      const common = {
        permissionProfile: ':ask-me',
        config: {
          developerPrompt: 'Fixture persona',
          mcpServers: {
            mezair: {
              mode: 'required',
              transport: 'streamableHttp',
              url,
              headers: { Authorization: 'Bearer ' + token },
            },
          },
        },
      };
      if (resume) {
        const probe = spawn.mock.calls[1][0];
        expect(probe.cwd).not.toBe(cwd);
        expect(probe.args).not.toContain('--trust-workspace');
        expect(host.probe.startSession).toHaveBeenCalledWith({ workspaceRoot: probe.cwd });
        expect(host.probe.close).toHaveBeenCalledOnce();
        expect(host.state.modelId).toBe('other');
        expect(host.client.resumeSession).toHaveBeenCalledWith(
          expect.objectContaining({
            ...common,
            modelId: 'other',
            sessionId,
            onApproval: expect.any(Function),
            onApprovalError: expect.any(Function),
          }),
        );
      } else
        expect(host.client.startSession).toHaveBeenCalledWith({
          ...common,
          approvalMode: 'onRequest',
          requirePermissionProfile: true,
          workspaceRoot: cwd,
        });
      expect(await request('mode', 'session/set_mode', { modeId: 'plan' })).toHaveProperty('error');
    },
  );
  it('rechecks checkout trust after async discovery and before spawning the host', async () => {
    const starting = initialize();
    scope.mockImplementationOnce(() => {
      throw new Error('checkout replaced');
    });
    expect((await starting).error?.message).toContain('repository or access changed');
    expect(spawn).not.toHaveBeenCalled();
  });
  it('rechecks the grant when the SDK is about to create the child process', async () => {
    spawn.mockImplementationOnce(async ({ spawnFn }) => {
      await Promise.resolve();
      scope.mockImplementationOnce(() => {
        throw new Error('checkout replaced');
      });
      return spawnFn('');
    });
    expect((await initialize()).error?.message).toContain('repository or access changed');
    expect(host.client.startSession).not.toHaveBeenCalled();
  });
  it('refuses an unavailable sandbox', async () => {
    host.client.initializeResult.sandboxAvailability = 'unavailable';
    expect(await initialize()).toHaveProperty('error');
    expect(host.client.startSession).not.toHaveBeenCalled();
  });
  it('rejects a different checkout before loading and never attempts a fresh chat on resume failure', async () => {
    host.state.workspaceRoot = tmpdir();
    expect((await open(true)).error?.message).toContain('resume');
    expect(host.client.resumeSession).not.toHaveBeenCalled();
    expect(host.client.startSession).not.toHaveBeenCalled();
  });
  it('surfaces a duplicate server without leaking rejected configuration', async () => {
    host.client.startSession.mockRejectedValueOnce(new Error('duplicate server ' + token));
    expect((await open()).error?.message).toContain('conflicting MCP');
  });
  it('never creates a saved conversation to resolve Auto on resume', async () => {
    host.probe.initializeResult.sessionDurability = 'persistent';
    expect((await open(true)).error?.message).toContain('resolve Auto');
    expect(host.probe.startSession).not.toHaveBeenCalled();
    expect(host.probe.close).toHaveBeenCalledOnce();
    expect(host.client.resumeSession).not.toHaveBeenCalled();
  });
  it('rejects a reviewer downgrade on resume', async () => {
    host.state.permissionState.reviewerAuthority = 'automatic';
    expect((await open(true)).error?.message).toContain('human reviewer');
    expect(host.session.sendUserTurn).not.toHaveBeenCalled();
  });
  it('checks the winning login and permission profile again before inference', async () => {
    await open();
    host.account.state = 'apiKey';
    const prompt = { prompt: [{ type: 'text', text: 'private' }] };
    expect((await request('p1', 'session/prompt', prompt)).error?.message).toContain('API key');
    host.account.state = 'accountLogin';
    host.state.permissionState.axes.network = 'all';
    expect((await request('p2', 'session/prompt', prompt)).error?.message).toContain(
      'human reviewer',
    );
    expect(host.session.sendUserTurn).not.toHaveBeenCalled();
  });
  it('changes models, restores the real Auto model, and refuses stale models and unsupported efforts', async () => {
    await open();
    const select = (id: string, value: string) =>
      request(id, 'session/set_config_option', { configId: 'model', value });
    expect(await select('bad', 'stale')).toHaveProperty('error');
    expect(await select('m1', 'other')).toHaveProperty('result');
    expect(await select('m2', 'auto')).toHaveProperty('result');
    expect(host.session.setModel.mock.calls.map(([m]) => m.modelId)).toEqual(['other', 'sample']);
    expect(host.probe.startSession).not.toHaveBeenCalled();
    await select('m3', 'sample');
    const prompt = [{ type: 'text', text: 'fixture' }];
    expect(
      await request('unsupported', 'session/prompt', {
        prompt,
        _meta: { reasoningEffort: 'persistent' },
      }),
    ).toHaveProperty('error');
    const sent = request('sent', 'session/prompt', { prompt, _meta: { reasoningEffort: 'max' } });
    host.finish('completed');
    expect((await sent).result).toEqual({ stopReason: 'end_turn' });
    expect(host.session.sendUserTurn).toHaveBeenCalledExactlyOnceWith({
      input: prompt,
      reasoningEffort: 'max',
    });
  });
  it('streams only message text, reads bounded patch receipts and accounts once per usage cursor', async () => {
    await begin();
    const item = { itemId: 'a', kind: 'agentMessage' };
    host.frame('item/started', {}, item);
    host.frame('item/delta', { itemId: 'a', field: 'args', delta: 'private arguments' });
    host.frame('item/delta', { itemId: 'a', field: 'text', delta: 'Hello' });
    host.frame('item/completed', {}, { ...item, text: 'Hello world' });
    host.frame('item/completed', {}, { itemId: 'b', kind: 'agentMessage', text: '!' });
    host.frame(
      'item/completed',
      {},
      {
        itemId: 'edit',
        kind: 'toolCall',
        tool: 'write_file',
        args: '{"path":"file.txt"}',
        status: 'completed',
        patchRef: { kind: 'tool_patch', id: 'p', byteLen: 200 },
      },
    );
    host.frame(
      'item/completed',
      {},
      {
        itemId: 'failed',
        kind: 'toolCall',
        tool: 'write_file',
        status: 'failed',
        patchRef: { kind: 'tool_patch', id: 'p', byteLen: 200 },
      },
    );
    for (let i = 0; i < 2; i++)
      host.frame('session/tokenUsage', {
        viewCursor: 'id',
        promptTokens: 40,
        usage: { inputTokens: 32, cachedTokens: 8, outputTokens: 10 },
      });
    host.frame('session/contextUsage', { usedTokens: 50, windowTokens: 100 });
    host.frame('turn/foregroundCompleted', { turnId: 'turn' });
    host.finish('completed');
    await wait('prompt');
    const updates = output.flatMap((m) => (m.params?.update ? [m.params.update] : []));
    expect(
      updates
        .filter((m) => m.sessionUpdate === 'agent_message_chunk')
        .map((m) => (m.content as Json).text)
        .join(''),
    ).toBe('Hello world!');
    expect(JSON.stringify(updates)).not.toContain('private arguments');
    expect(updates.find((m) => m.toolCallId === 'edit')?.content).toEqual([
      expect.objectContaining({
        path: join(cwd, 'file.txt'),
        unifiedDiff: expect.stringContaining('+hello'),
      }),
    ]);
    expect(updates.find((m) => m.toolCallId === 'failed')?.content).toBeUndefined();
    expect(updates.filter((m) => m.tokens)).toMatchObject([
      { usageId: 'id', tokens: { inputTokens: 40, outputTokens: 10, cachedInputTokens: 8 } },
    ]);
    expect(updates).toContainEqual({ sessionUpdate: 'usage_update', used: 50, size: 100 });
  });
  it.each(['allow_once', 'allow_session', 'abort'])(
    'accepts only a one-time grant (%s)',
    async (optionId) => {
      await begin();
      const decision = host.session.onApproval.mock.calls[0][0](choice);
      const question = output.find((m) => m.method === 'session/request_permission')!;
      expect(question.params?.options?.map((o) => o.kind)).toEqual(['allow_once', 'reject_once']);
      write({ id: question.id, result: { outcome: { outcome: 'selected', optionId } } });
      expect(await decision).toEqual({
        choiceId: optionId === 'allow_once' ? 'allow_once' : 'abort',
      });
      host.frame('approval/resolved', { approvalId: choice.approvalId });
      expect(
        output.filter((m) => m.method === 'serverRequest/resolved').map((m) => m.params?.requestId),
      ).toEqual([question.id]);
      host.finish('completed');
      await wait('prompt');
    },
  );
  it('does not grant stale approval after scope revocation', async () => {
    await begin();
    const decision = host.session.onApproval.mock.calls[0][0](choice);
    const id = output.find((m) => m.method === 'session/request_permission')?.id;
    revokeAgentMcpToken('managed');
    write({ id, result: { outcome: { outcome: 'selected', optionId: 'allow_once' } } });
    await expect(decision).rejects.toThrow('access changed');
    host.finish('cancelled');
    await wait('prompt');
  });
  it('settles a pending decision and reports interruption only on confirmed cancellation', async () => {
    await begin();
    const decision = host.session.onApproval.mock.calls[0][0](choice);
    write({ method: 'session/cancel', params: { sessionId } });
    expect(await decision).toEqual({ choiceId: 'abort' });
    expect((await wait('prompt')).result).toEqual({ stopReason: 'cancelled' });
    expect(host.cancel).toHaveBeenCalledOnce();
    expect(output.some((m) => m.method === 'serverRequest/resolved')).toBe(true);
  });
  it('answers native Muse questions using selected labels or free text', async () => {
    await begin();
    const question = {
      id: 'choose',
      header: 'Scope',
      question: 'Which?',
      options: [{ label: 'First' }, { label: 'Second (Recommended)' }],
      selection: { mode: 'single' },
    };
    host.questions.push({
      sessionId,
      userInputId: 'q',
      questions: [
        question,
        {
          ...question,
          id: 'many',
          selection: { mode: 'multiple', minSelections: 2, maxSelections: 2 },
        },
        { ...question, id: 'custom' },
      ],
    });
    host.frame('userInput/requested', { userInputId: 'q' });
    await vi.waitFor(
      () => expect(output.some((m) => m.method === 'item/tool/requestUserInput')).toBe(true),
      { interval: 2 },
    );
    const message = output.find((m) => m.method === 'item/tool/requestUserInput')!;
    const { id } = message;
    const onEvent = vi.fn();
    handleCodexServerLine(
      { threadId: sessionId, turnId: 'turn', initialized: true },
      JSON.stringify(message),
      { onEvent },
    );
    const intent = adaptProviderEventToAgentUIIntent(onEvent.mock.calls[0][0], {
      sessionId,
      appThreadId: 'thread',
      provider: 'muse',
    })?.intent;
    expect(intent?.payload).toMatchObject({
      questions: [
        { kind: 'single_choice', limits: { maxTextLength: 500 } },
        {
          kind: 'multiple_choice',
          limits: { minSelections: 2, maxSelections: 2 },
          options: [{ value: 'First' }, { value: 'Second (Recommended)', label: 'Second' }],
        },
        { allowOther: true },
      ],
    });
    write({
      id,
      result: {
        answers: {
          choose: { answers: ['Second (Recommended)'] },
          many: { answers: ['First', 'Second (Recommended)'] },
          custom: { answers: ['Another'] },
        },
      },
    });
    expect(
      output.filter((m) => m.method === 'serverRequest/resolved').map((m) => m.params?.requestId),
    ).toEqual([id]);
    await vi.waitFor(
      () =>
        expect(host.session.answerUserInput).toHaveBeenCalledWith('q', [
          { questionId: 'choose', selectedLabel: 'Second (Recommended)' },
          { questionId: 'many', selectedLabels: ['First', 'Second (Recommended)'] },
          { questionId: 'custom', freeText: 'Another' },
        ]),
      { interval: 2 },
    );
    host.frame('userInput/requested', { userInputId: 'q' });
    host.finish('completed');
    await wait('prompt');
    expect(output.filter((m) => m.method === 'item/tool/requestUserInput')).toHaveLength(1);
    expect(host.session.answerUserInput).toHaveBeenCalledOnce();
  });
  it('refuses a replaced bearer even when the new one belongs to the same managed session', async () => {
    await open();
    mintAgentMcpToken('managed', () => undefined);
    const result = await request('turn', 'session/prompt', {
      prompt: [{ type: 'text', text: 'hello' }],
    });
    expect(result.error?.message).toContain('access changed');
    expect(host.session.sendUserTurn).not.toHaveBeenCalled();
  });

  it.each([
    ['account/changed', { state: 'apiKey' }, 'muse login'],
    ['account/changed', { state: 'accountLogin' }, 'account changed'],
    ['session/permissionProfileChanged', { sessionId, profileId: ':auto' }, 'sandboxed access'],
    [
      'session/statusChanged',
      { sessionId, permissionState: { ...permissionState, reviewerAttached: false } },
      'sandboxed access',
    ],
  ] as const)(
    'closes an active host on a relevant %s notification',
    async (method, params, detail) => {
      await begin();
      const notify = host.client.onNotification.mock.calls[0][0];
      notify({
        method: 'session/permissionProfileChanged',
        params: { sessionId: 'unrelated', profileId: ':auto' },
      });
      expect(host.client.close).not.toHaveBeenCalled();
      notify({ method, params });
      expect((await wait('prompt')).error?.message).toContain(detail);
      await vi.waitFor(() => expect(host.client.close).toHaveBeenCalledOnce(), { interval: 2 });
    },
  );

  it('closes a host with ambiguous turn acceptance and never resubmits', async () => {
    await open();
    host.session.sendUserTurn.mockRejectedValueOnce(new Error('private diagnostic ' + token));
    const result = await request('turn', 'session/prompt', {
      prompt: [{ type: 'text', text: 'hello' }],
    });
    expect(result.error?.message).toContain('Lost contact');
    expect(JSON.stringify(output)).not.toContain('private diagnostic');
    expect(host.session.sendUserTurn).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(host.client.close).toHaveBeenCalledOnce(), { interval: 2 });
  });

  it('bounds a stalled submission without imposing a timer on a normal model turn', async () => {
    await open();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      host.session.sendUserTurn.mockImplementationOnce(() => new Promise(() => {}));
      write({
        id: 'turn',
        method: 'session/prompt',
        params: { sessionId, prompt: [{ type: 'text', text: 'hello' }] },
      });
      await vi.advanceTimersByTimeAsync(12001);
      expect(output.find((m) => m.id === 'turn')?.error?.message).toContain('stopped responding');
      expect(host.client.close).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('maps a typed quota failure without forwarding model diagnostics or reset details', async () => {
    await begin();
    host.finish('failed', {
      kind: 'modelError',
      message: 'private diagnostic ' + token,
      quota: { limitKind: 'tierLimit', resetsAtMs: 234567890 },
    });
    const response = await wait('prompt');
    expect(response.error).toMatchObject({
      code: -32029,
      message: expect.stringContaining('muse usage'),
    });
    expect(JSON.stringify(response)).not.toMatch(/private diagnostic|234567890/);
  });

  it('interprets failed terminals even when the SDK outcome is completed', async () => {
    await begin();
    host.finish('failed', { kind: 'authRequired', message: 'private diagnostic ' + token });
    expect((await wait('prompt')).error?.message).toContain('muse login');
  });
});
