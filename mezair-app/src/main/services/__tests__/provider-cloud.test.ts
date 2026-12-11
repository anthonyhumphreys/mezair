import { describe, expect, it, vi } from 'vitest';
import { ProviderCloudService } from '../provider-cloud.service.js';
import { cloudArguments, cloudCliEnv } from '../provider-cloud/cli.js';
import { validateTask } from '../provider-cloud/validation.js';
import { devinCloud, disconnected } from '../provider-cloud/devin.js';
import { readCloudResponse } from '../provider-cloud/turn.js';

const uuid = '019b25f3-2ea8-7de3-8ab7-582cc7e314ed';
const task = { provider: 'codex', prompt: 'only this prompt' } as const;
const check = async () => ({ ready: true, detail: 'signed in', binding: 'private' });
const events = async function* (...rows: Record<string, unknown>[]) {
  yield* rows;
};

describe('provider cloud boundaries', () => {
  it('never turns a prompt into an argument or opts in to a local fallback', () => {
    expect(cloudArguments({ ...task, environmentId: 'env_example' })).toEqual([
      'exec',
      '--cloud',
      '--json',
      '--skip-git-repo-check',
      '--env',
      'env_example',
      '-',
    ]);
    expect(cloudArguments({ ...task, sessionId: uuid })).toEqual([
      'exec',
      '--cloud',
      '--json',
      '--skip-git-repo-check',
      'resume',
      uuid,
      '-',
    ]);
    expect(cloudArguments({ ...task, provider: 'devin' })).toEqual(['acp', '--cloud']);
    expect(cloudArguments({ ...task, provider: 'claude', sessionId: 'cse_01' })).toEqual([
      '-p',
      '--cloud',
      'cse_01',
      '--output-format',
      'json',
    ]);
    expect(() => cloudArguments({ ...task, provider: 'claude' })).toThrow();
  });

  it('passes only login paths for the selected provider', () => {
    try {
      for (const key of [
        'CODEX_HOME',
        'CLAUDE_CONFIG_DIR',
        'OPENAI_API_KEY',
        'DEVIN_API_KEY',
        'SSH_AUTH_SOCK',
        'GIT_DIR',
        'NODE_OPTIONS',
        'MEZAIR_KEY',
        'ANTHROPIC_API_KEY',
      ])
        vi.stubEnv(key, process.cwd());
      const env = cloudCliEnv('codex');
      expect(env.CODEX_HOME).toBe(process.cwd());
      for (const key of [
        'CLAUDE_CONFIG_DIR',
        'OPENAI_API_KEY',
        'DEVIN_API_KEY',
        'SSH_AUTH_SOCK',
        'GIT_DIR',
        'NODE_OPTIONS',
        'MEZAIR_KEY',
        'ANTHROPIC_API_KEY',
      ])
        expect(env[key]).toBeUndefined();
      expect(cloudCliEnv('claude').CODEX_HOME).toBeUndefined();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each([
    { provider: 'toString' },
    { provider: 'claude' },
    { sessionId: '--last' },
    { environmentId: '--help' },
    { environmentId: '../../repo' },
    { environmentId: 'env', sessionId: uuid },
    { provider: 'devin', environmentId: 'env' },
    { provider: 'devin', sessionId: '--local' },
    { provider: 'claude', sessionId: 'https://example.org' },
    { prompt: ' ' },
    { prompt: '\0' },
    { prompt: 'sk-' + '0123456789'.repeat(4) },
    { prompt: 'a'.repeat(16001) },
  ])('rejects invalid cloud task %#', (invalid) => {
    expect(() => validateTask({ ...task, ...invalid })).toThrow();
  });

  it('freezes a single-use review, confines output and never returns the account binding', async () => {
    const start = vi.fn(async () => ({ status: 'completed' }) as const);
    const service = new ProviderCloudService(vi.fn(), check, start);
    expect(await service.check('codex')).toEqual({ ready: true, detail: 'signed in' });
    const review = await service.review('one', { ...task, cwd: 'ignored', tools: ['ignored'] });
    expect(review).not.toHaveProperty('cwd');
    review.prompt = 'swapped';
    expect(() => service.confirm('two', review.reviewId)).toThrow();
    expect(start).not.toHaveBeenCalled();
    const run = service.confirm('one', review.reviewId);
    expect(() => service.confirm('one', review.reviewId)).toThrow();
    expect(service.list('two')).toEqual([]);
    expect(run).not.toHaveProperty('prompt');
    expect(start).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining(task),
      'private',
      expect.any(AbortSignal),
      expect.any(Function),
    );
    await vi.waitFor(() => expect(service.list('one')[0].status).toBe('completed'));
    service.dispose();
  });

  it('cannot replay expired, discarded or superseded reviews', async () => {
    const start = vi.fn(async () => disconnected);
    const service = new ProviderCloudService(vi.fn(), check, start);
    const first = await service.review('one', task);
    const second = await service.review('one', task);
    expect(() => service.confirm('one', first.reviewId)).toThrow();
    service.discard(second.reviewId);
    expect(() => service.confirm('one', second.reviewId)).toThrow();
    const expired = await service.review('one', task);
    const time = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 300001);
    try {
      expect(() => service.confirm('one', expired.reviewId)).toThrow();
    } finally {
      time.mockRestore();
    }
    expect(start).not.toHaveBeenCalled();
    service.dispose();
  });

  it('bounds output and never retries or reports cancellation on an unknown outcome', async () => {
    const service = new ProviderCloudService(vi.fn(), check, async (_, __, signal, progress) => {
      progress(uuid, 'a'.repeat(70000));
      await new Promise((resolve) => signal.addEventListener('abort', resolve));
      throw new Error('CLI debug PRIVATE');
    });
    const review = await service.review('one', task);
    const run = service.confirm('one', review.reviewId);
    expect(run.output).toHaveLength(65536);
    expect(run.truncated).toBe(true);
    const second = await service.review('one', { ...task, sessionId: uuid });
    expect(() => service.confirm('one', second.reviewId)).toThrow(/in progress/);
    expect(() => service.stop('two', run.id)).toThrow();
    service.stop('one', run.id);
    await vi.waitFor(() => expect(service.list('one')[0].status).toBe('unknown'));
    expect(JSON.stringify(service.list('one'))).not.toContain('PRIVATE');
    service.dispose();
  });
});

describe('provider receipts', () => {
  it('accepts final Codex messages only on the selected thread', async () => {
    const progress = vi.fn();
    const output = await readCloudResponse(
      task,
      events(
        { type: 'thread.started', thread_id: uuid },
        { type: 'turn.started' },
        { type: 'item.completed', item: { type: 'reasoning', text: 'private' } },
        {
          type: 'item.completed',
          item: { type: 'agent_message', phase: 'commentary', text: 'trace' },
        },
        {
          type: 'item.completed',
          item: { type: 'agent_message', phase: 'final_answer', text: 'answer' },
        },
        { type: 'turn.completed' },
      ),
      progress,
    );
    expect(progress.mock.calls).toEqual([[uuid], [uuid, 'answer\n']]);
    expect(output.status).toBe('completed');
    expect(
      await readCloudResponse(
        { ...task, sessionId: uuid },
        events(
          { type: 'thread.started', thread_id: uuid.replace('019b', '119b') },
          { type: 'turn.started' },
          { type: 'turn.completed' },
        ),
        vi.fn(),
      ),
    ).toBe(disconnected);
    expect(await readCloudResponse(task, events({ type: 'turn.completed' }), vi.fn())).toBe(
      disconnected,
    );
  });

  it('reports a Claude queue receipt only for the reviewed session', async () => {
    const input = { ...task, provider: 'claude', sessionId: 'cse_123' } as const;
    const receipt = { ok: true, session_id: 'cse_123', url: 'untrusted' };
    const queued = await readCloudResponse(input, events(receipt), vi.fn());
    expect(queued.status).toBe('queued');
    expect(queued).not.toHaveProperty('url');
    expect(
      await readCloudResponse(input, events({ ...receipt, session_id: 'session_other' }), vi.fn()),
    ).toBe(disconnected);
  });
});

const result = (id: number, value: unknown) => ({ jsonrpc: '2.0', id, result: value });
const initialized = result(1, {
  protocolVersion: 1,
  agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } },
});
const message = (sessionId: string, text: string) => ({
  jsonrpc: '2.0',
  method: 'session/update',
  params: {
    sessionId,
    update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
  },
});

describe('Devin Cloud ACP', () => {
  it('reports a provider quota rejection without leaking the error or retrying', async () => {
    const send = vi.fn();
    const response = await devinCloud(
      {
        send,
        progress: vi.fn(),
        signal: new AbortController().signal,
        events: events(initialized, result(2, { sessionId: 'devin-2' }), {
          jsonrpc: '2.0',
          id: 3,
          error: {
            code: -32603,
            message: 'remote error: quota exceeded',
            data: { token: 'private' },
          },
        }),
      },
      { kind: 'turn', prompt: 'test' },
    );
    expect(response.status).toBe('failed');
    expect(response.detail).toContain('quota');
    expect(response.detail).not.toContain('private');
    expect(send).toHaveBeenCalledTimes(3);
  });

  it('resumes without replaying history, granting authority or reading unrelated updates', async () => {
    const send = vi.fn();
    const progress = vi.fn();
    const sessionId = 'devin-001';
    const response = await devinCloud(
      {
        send,
        progress,
        signal: new AbortController().signal,
        events: events(
          initialized,
          message(sessionId, 'history'),
          result(2, {}),
          message('other', 'private'),
          { jsonrpc: '2.0', id: 3, method: 'session/request_permission' },
          { jsonrpc: '2.0', id: 4, method: 'fs/read_text_file' },
          message(sessionId, 'hello'),
          result(3, { stopReason: 'end_turn' }),
        ),
      },
      { kind: 'turn', prompt: 'hello?', sessionId },
    );
    expect(progress.mock.calls).toEqual([[sessionId], [sessionId, 'hello']]);
    expect(send.mock.calls.map(([value]) => value)).toMatchObject([
      { method: 'initialize', params: { clientCapabilities: {} } },
      { method: 'session/load', params: { cwd: '/', sessionId, mcpServers: [] } },
      {
        method: 'session/prompt',
        params: { sessionId, prompt: [{ type: 'text', text: 'hello?' }] },
      },
      { id: 3, result: { outcome: { outcome: 'cancelled' } } },
      { id: 4, error: { code: -32601 } },
    ]);
    expect(response.status).toBe('completed');
  });
  it('lists only public session fields without sending a turn', async () => {
    const send = vi.fn();
    const receive = vi.fn();
    await devinCloud(
      {
        send,
        progress: vi.fn(),
        signal: new AbortController().signal,
        events: events(
          initialized,
          result(2, {
            sessions: [
              { sessionId: 'devin-1', title: 'Session', private: true },
              { sessionId: '--unsafe' },
            ],
          }),
        ),
      },
      { kind: 'list', receive },
    );
    expect(receive).toHaveBeenCalledWith([{ id: 'devin-1', title: 'Session' }]);
    expect(send.mock.calls.map(([v]) => v.method)).toEqual(['initialize', 'session/list']);
  });
  it('requires load capability and does not create a fresh session as fallback', async () => {
    const send = vi.fn();
    const response = await devinCloud(
      {
        send,
        progress: vi.fn(),
        signal: new AbortController().signal,
        events: events(result(1, { protocolVersion: 1, agentCapabilities: {} })),
      },
      { kind: 'turn', prompt: 'x', sessionId: 'devin-1' },
    );
    expect(response.status).toBe('failed');
    expect(send).toHaveBeenCalledTimes(1);
  });
  it('requires cancellation acknowledgement', async () => {
    const controller = new AbortController();
    const send = vi.fn();
    async function* stream() {
      yield initialized;
      yield result(2, { sessionId: 'devin-2' });
      controller.abort();
      yield result(3, { stopReason: 'cancelled' });
    }
    const response = await devinCloud(
      { send, progress: vi.fn(), signal: controller.signal, events: stream() },
      { kind: 'turn', prompt: 'test' },
    );
    expect(send).toHaveBeenCalledWith({
      jsonrpc: '2.0',
      method: 'session/cancel',
      params: { sessionId: 'devin-2' },
    });
    expect(response.status).toBe('cancelled');
  });
});

it.skipIf(process.platform === 'win32')(
  'executes a real isolated child through stdin, checks login again and fails closed after a change',
  async () => {
    const fs = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { join, delimiter } = await import('node:path');
    const bin = await fs.mkdtemp(join(tmpdir(), 'mezair-cli-check-'));
    const service = new ProviderCloudService(vi.fn());
    try {
      vi.stubEnv('PATH', bin + delimiter + process.env.PATH);
      vi.stubEnv('GH_TOKEN', 'must-not-reach-process');
      const command = join(bin, 'codex');
      const cli = async (label: string) =>
        fs.writeFile(
          command,
          [
            '#!/usr/bin/env node',
            'const flags=process.argv.slice(2).join(" ");',
            'if(flags==="exec --help") console.log("--cloud --env ENV --json --skip-git-repo-check");',
            'else if(flags==="login status") console.error("Logged in using ChatGPT ' +
              label +
              '");',
            'else if(flags==="exec --cloud --json --skip-git-repo-check -" && !process.env.GH_TOKEN && process.cwd().includes("mezair-provider-")){',
            '  let text="";process.stdin.on("data",chunk=>text+=chunk);',
            '  process.stdin.on("end",()=>{if(text!=="only this prompt")process.exit(1);',
            '    const emit=x=>console.log(JSON.stringify(x));',
            '    emit({type:"thread.started",thread_id:"' +
              uuid +
              '"});emit({type:"turn.started"});',
            '    emit({type:"item.completed",item:{type:"agent_message",text:"ok"}});emit({type:"turn.completed"});',
            '  });',
            '}else process.exit(1);',
          ].join('\n'),
          { mode: 0o700 },
        );
      await cli('A');
      const first = await service.review('one', task);
      service.confirm('one', first.reviewId);
      await vi.waitFor(
        () =>
          expect(service.list('one')[0]).toMatchObject({
            status: 'completed',
            output: 'ok\n',
            sessionId: uuid,
          }),
        { timeout: 5000 },
      );
      const next = await service.review('one', task);
      await cli('B');
      service.confirm('one', next.reviewId);
      await vi.waitFor(
        () => expect(service.list('one')[0]).toMatchObject({ status: 'failed', output: '' }),
        { timeout: 5000 },
      );
    } finally {
      service.dispose();
      vi.unstubAllEnvs();
      await fs.rm(bin, { recursive: true, force: true });
    }
  },
  15000,
);
